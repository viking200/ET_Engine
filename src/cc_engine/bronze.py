"""Bronze layer: append-only landing of transaction CSV files, scoped per user.

Input file contract (CSV, UTF-8, header row required, header names case-insensitive):
    required : card_id, txn_date, amount, txn_type
    optional : posted_date, merchant, description, txn_ref, ref_txn_id, is_emi_converted, emi_tenure_months,
               category, is_unlinked_refund, mcc_code
Unknown header columns are an error for the whole file (nothing is silently dropped).
Amounts are positive magnitudes; a leading '-' is accepted on REFUND rows and on PURCHASE rows that carry
ref_txn_id (normalized to REFUND), and quarantined (BAD_AMOUNT) anywhere else.
A REFUND names its original purchase (ref_txn_id) or is explicitly booked unlinked (is_unlinked_refund = true,
ref_txn_id blank); a REFUND with neither is quarantined (REFUND_WITHOUT_REF). ``category`` is the statement's
own label (normalized like cfg match keys); silver uses it only when no merchant mapping applies.
``mcc_code`` is an optional 4-digit merchant category code (blank = not given; anything else is quarantined
BAD_MCC). category, is_unlinked_refund and mcc_code are not part of the row identity (``business_key``), so
hashes of files without these columns are unchanged.

Guarantees
  * Append-only: bronze never updates rows and deletes them only when the user deletes a transaction
    (``remove_landed_rows``: every copy of that row_hash goes, a tombstone in ctl_deleted_transactions stays).
    A tombstoned row met again in a later file is quarantined as DELETED_BY_USER, never re-landed, unless the
    file is ingested with ``revive`` (the user re-imports those rows on purpose: the web import). Then the
    tombstoned rows land again and their tombstones are lifted in the same transaction; for a file whose exact
    bytes were ingested before, only those rows are re-landed. Raw strings are stored verbatim.
  * File-level idempotency: (user_id, sha256(file bytes)) is recorded in ctl_file_ingest. Re-ingesting the
    same bytes writes nothing but a SKIPPED_DUPLICATE_FILE row in bronze_ingestion_runs.
  * Row-level idempotency: ``row_hash`` = sha256 of user_id + normalized business columns + the occurrence
    number of that exact tuple within its file. Overlapping exports therefore produce identical hashes
    (silver keeps one), while two genuinely identical purchases in one file stay two rows.
  * Structurally malformed rows go to bronze_quarantine with a reason code and are counted; they never
    enter bronze_transactions (NUL bytes: BAD_TEXT; dates and amounts outside the parser's limits: BAD_DATE /
    BAD_AMOUNT). A file that is not readable CSV, or has more than ``max_upload_rows()`` data rows, is refused as a
    whole (BronzeFileError, nothing written). Referential checks (does the card exist?) belong to silver, so that a later
    config change can re-admit rows without re-ingesting.
  * Undo: when the run that landed a file fails later on, ``rollback_ingestion`` takes back everything that run
    landed from it, so the file can be uploaded again and cannot break later runs.

No card-, merchant- or category-specific logic lives here.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import os
from collections import Counter
from collections.abc import Collection
from dataclasses import dataclass
from datetime import date
from pathlib import Path

import duckdb

from . import parsing as p
from .control import require_run, utc_now

REQUIRED_COLUMNS = ("card_id", "txn_date", "amount", "txn_type")
OPTIONAL_COLUMNS = ("posted_date", "merchant", "description", "txn_ref", "ref_txn_id",
                    "is_emi_converted", "emi_tenure_months", "category", "is_unlinked_refund", "mcc_code")
MAX_CATEGORY_LEN = 120  # same bound as cfg match keys (models.MatchKey)
ALL_COLUMNS = REQUIRED_COLUMNS + OPTIONAL_COLUMNS
MAX_ROWS_ENV = "CARDLEDGER_MAX_UPLOAD_ROWS"
DEFAULT_MAX_ROWS = 1000  # rows are inserted one by one, so a big file blocks the store; raise once inserts are bulk
DELETED_BY_USER = "DELETED_BY_USER"  # quarantine reason for a tombstoned row met again (not a data problem)

# CSV column -> bronze_transactions column
RAW_COLUMNS = {
    "card_id": "card_id_raw",
    "txn_date": "txn_date_raw",
    "posted_date": "posted_date_raw",
    "merchant": "merchant_raw",
    "description": "description_raw",
    "amount": "amount_raw",
    "txn_type": "txn_type_raw",
    "txn_ref": "txn_ref_raw",
    "ref_txn_id": "ref_txn_id_raw",
    "is_emi_converted": "is_emi_converted_raw",
    "emi_tenure_months": "emi_tenure_months_raw",
    "category": "category_raw",
    "is_unlinked_refund": "is_unlinked_refund_raw",
    "mcc_code": "mcc_code_raw",
}


class BronzeFileError(Exception):
    """The file as a whole cannot be landed (bad header, not UTF-8, ...). Nothing is written."""


@dataclass(frozen=True)
class ParsedRow:
    """Typed view of one raw record. Produced by ``parse_record``; reused by silver."""

    card_id: str
    txn_date: date
    posted_date: date | None
    merchant_norm: str
    amount_paise: int
    txn_type: str
    txn_ref: str | None
    ref_txn_id: str | None
    is_emi_converted: bool
    emi_tenure_months: int | None
    category: str | None = None        # normalized statement category (None when blank)
    is_unlinked_refund: bool = False   # REFUND explicitly booked without an original purchase
    mcc_code: str | None = None        # MCC given with the row (None when omitted)

    def business_key(self) -> list[str]:
        """Normalized business columns that define row identity (description is free text: excluded; category,
        the unlinked flag and the MCC are annotations, excluded so older files keep their hashes)."""
        return [
            self.card_id,
            self.txn_date.isoformat(),
            self.posted_date.isoformat() if self.posted_date else "",
            self.merchant_norm,
            str(self.amount_paise),
            self.txn_type,
            self.txn_ref or "",
            self.ref_txn_id or "",
            "1" if self.is_emi_converted else "0",
            str(self.emi_tenure_months or ""),
        ]


@dataclass(frozen=True)
class RowIssue:
    code: str
    message: str


@dataclass(frozen=True)
class IngestResult:
    ingestion_id: str
    file_hash: str
    source_file: str
    status: str  # LOADED | SKIPPED_DUPLICATE_FILE
    rows_read: int
    rows_loaded: int
    rows_quarantined: int
    rows_duplicate: int


# --- record validation -------------------------------------------------------------------------
def parse_record(rec: dict[str, str | None]) -> tuple[ParsedRow | None, list[RowIssue]]:
    """Type one raw record. Returns (row, []) when valid, else (None, every issue found)."""
    issues: list[RowIssue] = []

    def attempt(fn, *args):
        try:
            return fn(*args)
        except p.ParseError as exc:
            issues.append(RowIssue(exc.code, str(exc)))
            return None

    for col, value in rec.items():
        attempt(p.check_text, value, col)
    for col in REQUIRED_COLUMNS:
        if p.clean(rec.get(col)) == "":
            issues.append(RowIssue("MISSING_REQUIRED", f"required field {col!r} is blank"))
    if issues:
        return None, issues

    card_id = p.clean(rec.get("card_id"))
    txn_date = attempt(p.parse_date, rec.get("txn_date"), "txn_date")
    posted_date = attempt(p.parse_optional_date, rec.get("posted_date"), "posted_date")
    signed_amount = attempt(p.parse_signed_amount_paise, rec.get("amount"), "amount")
    txn_type = attempt(p.parse_txn_type, rec.get("txn_type"))
    is_emi = attempt(p.parse_bool, rec.get("is_emi_converted"), "is_emi_converted")
    tenure = attempt(p.parse_optional_positive_int, rec.get("emi_tenure_months"), "emi_tenure_months")
    txn_ref = p.clean(rec.get("txn_ref")) or None
    ref_txn_id = p.clean(rec.get("ref_txn_id")) or None
    unlinked = attempt(p.parse_bool, rec.get("is_unlinked_refund"), "is_unlinked_refund", "BAD_REFUND")
    category = p.normalize_text(rec.get("category")) or None
    mcc_code = attempt(p.parse_optional_mcc, rec.get("mcc_code"))
    if category is not None and len(category) > MAX_CATEGORY_LEN:
        issues.append(RowIssue("BAD_CATEGORY", f"category is longer than {MAX_CATEGORY_LEN} characters"))

    # Negative amounts: a REFUND may be written negative, and a negative PURCHASE that names the purchase it
    # reverses (ref_txn_id) IS a refund. Silver/gold only ever see a positive magnitude + txn_type.
    amount = signed_amount
    if signed_amount is not None and signed_amount < 0:
        amount = -signed_amount
        if txn_type == "PURCHASE" and ref_txn_id is not None:
            txn_type = "REFUND"
        elif txn_type is not None and txn_type != "REFUND":
            issues.append(RowIssue("BAD_AMOUNT", f"negative amount {rec.get('amount')!r} is only valid for a REFUND "
                                                 "or a PURCHASE reversal that has ref_txn_id"))

    if txn_date and posted_date and posted_date < txn_date:
        issues.append(RowIssue("BAD_DATE", f"posted_date {posted_date} is before txn_date {txn_date}"))
    if is_emi:
        if txn_type is not None and txn_type != "PURCHASE":
            issues.append(RowIssue("BAD_EMI", f"is_emi_converted is only valid on PURCHASE, not {txn_type}"))
        if tenure is None and not any(i.code == "BAD_EMI" for i in issues):
            issues.append(RowIssue("BAD_EMI", "is_emi_converted requires emi_tenure_months"))
    elif is_emi is False and tenure is not None:
        issues.append(RowIssue("BAD_EMI", "emi_tenure_months given but is_emi_converted is false"))
    if unlinked:
        if txn_type is not None and txn_type != "REFUND":
            issues.append(RowIssue("BAD_REFUND", f"is_unlinked_refund is only valid on REFUND, not {txn_type}"))
        if ref_txn_id is not None:
            issues.append(RowIssue("BAD_REFUND", "an unlinked refund cannot also name ref_txn_id"))
    elif txn_type == "REFUND" and ref_txn_id is None:
        issues.append(RowIssue("REFUND_WITHOUT_REF", "REFUND requires ref_txn_id (txn_ref of the original purchase)"
                                                     " or is_unlinked_refund = true"))
    if txn_type is not None and txn_type != "REFUND" and ref_txn_id is not None:
        issues.append(RowIssue("UNEXPECTED_REF", f"ref_txn_id is only valid on REFUND, not {txn_type}"))

    if issues:
        return None, issues
    return ParsedRow(card_id, txn_date, posted_date, p.normalize_text(rec.get("merchant")), amount, txn_type,
                     txn_ref, ref_txn_id, bool(is_emi), tenure, category, bool(unlinked), mcc_code), []


def compute_row_hash(user_id: str, row: ParsedRow, occurrence: int) -> str:
    payload = json.dumps([user_id, *row.business_key(), occurrence], separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def file_sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


# --- file reading ------------------------------------------------------------------------------
def max_upload_rows() -> int:
    """Most data rows accepted in one file: $CARDLEDGER_MAX_UPLOAD_ROWS, else DEFAULT_MAX_ROWS (also when the
    variable is not a positive whole number, so a typo never removes the cap)."""
    try:
        return p.parse_optional_positive_int(os.environ.get(MAX_ROWS_ENV), MAX_ROWS_ENV) or DEFAULT_MAX_ROWS
    except p.ParseError:
        return DEFAULT_MAX_ROWS


def _read_csv(data: bytes, source: str) -> tuple[list[str], list[list[str]]]:
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise BronzeFileError(f"{source}: not valid UTF-8 ({exc})") from exc
    limit, rows = max_upload_rows(), []
    try:
        for r in csv.reader(io.StringIO(text, newline="")):
            if any(f.strip() for f in r):
                rows.append(r)
                if len(rows) > limit + 1:  # + the header; stop reading here
                    raise BronzeFileError(f"{source}: more than {limit} rows; split it into smaller files")
    except csv.Error as exc:
        raise BronzeFileError(f"{source}: not a readable CSV file ({exc})") from exc
    if not rows:
        raise BronzeFileError(f"{source}: empty file (a header row is required)")
    header = [h.strip().lower() for h in rows[0]]
    dupes = sorted(h for h, n in Counter(header).items() if n > 1)
    unknown = sorted(set(header) - set(ALL_COLUMNS))
    missing = [c for c in REQUIRED_COLUMNS if c not in header]
    problems = []
    if dupes:
        problems.append(f"duplicate columns {dupes}")
    if unknown:
        problems.append(f"unknown columns {unknown}")
    if missing:
        problems.append(f"missing required columns {missing}")
    if problems:
        raise BronzeFileError(f"{source}: bad header: " + "; ".join(problems))
    return header, rows[1:]


# --- ingestion ---------------------------------------------------------------------------------
_BRONZE_INSERT = (
    "INSERT INTO bronze_transactions (user_id, file_hash, source_file, source_row_number, "
    + ", ".join(RAW_COLUMNS[c] for c in ALL_COLUMNS)
    + ", row_hash, run_id, ingested_at) VALUES (" + ", ".join("?" * (len(ALL_COLUMNS) + 7)) + ")"
)


def ingest_file(con: duckdb.DuckDBPyConnection, user_id: str, path: str | Path, run_id: str, *,
                revive: bool = False) -> IngestResult:
    """Land one CSV file for ``user_id`` under ``run_id`` (atomic per file). ``revive``: re-land the rows of this
    file the user had deleted (see the module docstring)."""
    require_run(con, user_id, run_id)
    path = Path(path)
    data = path.read_bytes()
    fhash = file_sha256(data)
    source = path.name
    started = utc_now()
    attempt_no = con.execute("SELECT count(*) FROM bronze_ingestion_runs WHERE run_id = ?", [run_id]).fetchone()[0] + 1
    ingestion_id = f"{run_id}:{attempt_no}"

    already = con.execute("SELECT 1 FROM ctl_file_ingest WHERE user_id = ? AND file_hash = ?",
                          [user_id, fhash]).fetchone() is not None
    if already and _is_rollback_leftover(con, user_id, fhash):
        con.execute("DELETE FROM ctl_file_ingest WHERE user_id = ? AND file_hash = ?", [user_id, fhash])
        already = False
    skipped = IngestResult(ingestion_id, fhash, source, "SKIPPED_DUPLICATE_FILE", 0, 0, 0, 0)
    if already and not revive:
        _record_ingestion(con, user_id, run_id, skipped, started)
        return skipped

    header, records = _read_csv(data, source)
    deleted = {h for (h,) in con.execute("SELECT row_hash FROM ctl_deleted_transactions WHERE user_id = ?",
                                         [user_id]).fetchall()}
    loaded: list[list[object]] = []
    quarantined: list[list[object]] = []
    revived: list[str] = []
    occurrences: Counter[tuple[str, ...]] = Counter()
    for row_no, fields in enumerate(records, start=1):
        raw_json = json.dumps(fields, ensure_ascii=False)
        if len(fields) != len(header):
            quarantined.append([row_no, raw_json, "FIELD_COUNT",
                                f"expected {len(header)} fields, found {len(fields)}"])
            continue
        rec = dict(zip(header, fields))
        parsed, issues = parse_record(rec)
        if parsed is None:
            quarantined.append([row_no, raw_json, issues[0].code, "; ".join(i.message for i in issues)])
            continue
        key = tuple(parsed.business_key())
        occurrences[key] += 1
        row_hash = compute_row_hash(user_id, parsed, occurrences[key])
        if row_hash in deleted:
            if not revive:
                quarantined.append([row_no, raw_json, DELETED_BY_USER, "the user deleted this transaction"])
                continue
            revived.append(row_hash)
        elif already:
            continue  # identical file ingested before: only the rows the user deleted are landed again
        loaded.append([row_no, [rec.get(c) for c in ALL_COLUMNS], row_hash])

    if already:
        if not loaded:
            _record_ingestion(con, user_id, run_id, skipped, started)
            return skipped
        quarantined = []  # this file's bad rows were quarantined when it was first ingested
    hashes = [r[2] for r in loaded]
    existing = {h for (h,) in con.execute(
        "SELECT DISTINCT row_hash FROM bronze_transactions WHERE user_id = ? AND list_contains(?, row_hash)",
        [user_id, hashes]).fetchall()} if hashes else set()
    read = len(loaded) if already else len(records)
    result = IngestResult(ingestion_id, fhash, source, "LOADED", read, len(loaded), len(quarantined),
                          sum(1 for h in hashes if h in existing))
    now = utc_now()
    con.begin()
    try:
        if not already:
            con.execute("INSERT INTO ctl_file_ingest (user_id, file_hash, source_file, first_run_id, row_count,"
                        " ingested_at) VALUES (?, ?, ?, ?, ?, ?)", [user_id, fhash, source, run_id, len(records), now])
        if revived:
            con.execute("DELETE FROM ctl_deleted_transactions WHERE user_id = ? AND list_contains(?, row_hash)",
                        [user_id, revived])
        if loaded:
            con.executemany(_BRONZE_INSERT, [[user_id, fhash, source, row_no, *raw, row_hash, run_id, now]
                                             for row_no, raw, row_hash in loaded])
        if quarantined:
            con.executemany(
                "INSERT INTO bronze_quarantine (user_id, file_hash, source_file, source_row_number, raw_record,"
                " reason_code, reason_detail, run_id, ingested_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [[user_id, fhash, source, *q, run_id, now] for q in quarantined])
        _record_ingestion(con, user_id, run_id, result, started)
        con.commit()
    except Exception:
        con.rollback()
        raise
    return result


def _is_rollback_leftover(con: duckdb.DuckDBPyConnection, user_id: str, file_hash: str) -> bool:
    """A ctl_file_ingest row whose file is not landed: ``rollback_ingestion`` was cut off between its two
    transactions. Every landed file has a LOADED row in bronze_ingestion_runs, even if all its rows were bad."""
    return not any(con.execute(f"SELECT 1 FROM {table} WHERE user_id = ? AND file_hash = ? {extra} LIMIT 1",
                               [user_id, file_hash]).fetchone()
                   for table, extra in (("bronze_ingestion_runs", "AND status = 'LOADED'"),
                                        ("bronze_transactions", ""), ("bronze_quarantine", "")))


def read_tombstones(con: duckdb.DuckDBPyConnection, user_id: str) -> list[tuple]:
    """The user's ctl_deleted_transactions rows, to hand to ``rollback_ingestion`` should the run fail."""
    return con.execute("SELECT * FROM ctl_deleted_transactions WHERE user_id = ?", [user_id]).fetchall()


def rollback_ingestion(con: duckdb.DuckDBPyConnection, user_id: str, run_id: str, file_hash: str,
                       tombstones: Collection[tuple] = ()) -> None:
    """Take back what ``run_id`` landed from one file (its run failed after bronze had committed).

    Only rows written by that run for that file go: bronze_transactions, bronze_quarantine, bronze_ingestion_runs
    and, when this run was the first to land the file, its ctl_file_ingest row. Other files and earlier landings
    of the same file are untouched. ``tombstones`` (``read_tombstones`` before the run): those a ``revive`` lifted
    are put back, so rows the user had deleted stay deleted and can still be restored later."""
    key = [user_id, run_id, file_hash]
    con.begin()
    try:
        for table in ("bronze_transactions", "bronze_quarantine", "bronze_ingestion_runs"):
            con.execute(f"DELETE FROM {table} WHERE user_id = ? AND run_id = ? AND file_hash = ?", key)
        if tombstones:
            marks = ", ".join("?" * len(next(iter(tombstones))))
            con.executemany(f"INSERT INTO ctl_deleted_transactions VALUES ({marks}) ON CONFLICT DO NOTHING",
                            [list(t) for t in tombstones])
        con.commit()
    except Exception:
        con.rollback()
        raise
    # Its own transaction: DuckDB checks the foreign key against committed children. If this one never happens,
    # the next ingest of the file recognises the leftover (_is_rollback_leftover).
    con.execute("DELETE FROM ctl_file_ingest WHERE user_id = ? AND first_run_id = ? AND file_hash = ?", key)


def remove_landed_rows(con: duckdb.DuckDBPyConnection, user_id: str, row_hash: str,
                       tombstone: dict[str, object]) -> list[tuple]:
    """Delete every bronze copy of ``row_hash`` and record the tombstone, in one transaction.

    ``tombstone`` holds the ctl_deleted_transactions columns describing the transaction (txn_id, card_id,
    txn_type, txn_date, amount_paise, merchant_raw, source_txn_ref, is_emi_converted). Returns the removed rows
    (full bronze_transactions tuples) so the caller can ``restore_landed_rows`` if the rebuild fails.
    """
    rows = con.execute("SELECT * FROM bronze_transactions WHERE user_id = ? AND row_hash = ?"
                       " ORDER BY file_hash, source_row_number", [user_id, row_hash]).fetchall()
    cols = ("txn_id", "card_id", "txn_type", "txn_date", "amount_paise", "merchant_raw", "source_txn_ref",
            "is_emi_converted")
    con.begin()
    try:
        con.execute("DELETE FROM bronze_transactions WHERE user_id = ? AND row_hash = ?", [user_id, row_hash])
        con.execute("INSERT INTO ctl_deleted_transactions (user_id, row_hash, " + ", ".join(cols)
                    + ", bronze_rows_removed, deleted_at) VALUES (" + ", ".join("?" * (len(cols) + 4)) + ")",
                    [user_id, row_hash, *(tombstone[c] for c in cols), len(rows), utc_now()])
        con.commit()
    except Exception:
        con.rollback()
        raise
    return rows


def restore_landed_rows(con: duckdb.DuckDBPyConnection, user_id: str, row_hash: str, rows: list[tuple]) -> None:
    """Undo ``remove_landed_rows`` (used when the rebuild after a delete fails)."""
    con.begin()
    try:
        con.execute("DELETE FROM ctl_deleted_transactions WHERE user_id = ? AND row_hash = ?", [user_id, row_hash])
        if rows:
            con.executemany(f"INSERT INTO bronze_transactions VALUES ({', '.join('?' * len(rows[0]))})", rows)
        con.commit()
    except Exception:
        con.rollback()
        raise


def ingest_dir(con: duckdb.DuckDBPyConnection, user_id: str, input_dir: str | Path, run_id: str,
               revive: Collection[str] = ()) -> list[IngestResult]:
    """Land every ``*.csv`` in ``input_dir`` in file-name order; files named in ``revive`` with ``revive=True``."""
    return [ingest_file(con, user_id, f, run_id, revive=f.name in revive)
            for f in sorted(Path(input_dir).glob("*.csv"))]


def _record_ingestion(con: duckdb.DuckDBPyConnection, user_id: str, run_id: str, r: IngestResult, started) -> None:
    con.execute(
        "INSERT INTO bronze_ingestion_runs (user_id, ingestion_id, run_id, file_hash, source_file, status, rows_read,"
        " rows_loaded, rows_quarantined, rows_duplicate, started_at, finished_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
        [user_id, r.ingestion_id, run_id, r.file_hash, r.source_file, r.status, r.rows_read, r.rows_loaded,
         r.rows_quarantined, r.rows_duplicate, started, utc_now()],
    )
