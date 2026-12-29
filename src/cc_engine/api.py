"""Phase 2: FastAPI thin config / ingest / read layer over the pipeline. No business math lives here.

    uvicorn cc_engine.api:app --reload          (DB: $CC_ENGINE_DB or data/warehouse/cc_engine.duckdb)

Everything is scoped by ``/users/{user_id}``. Money is integer paise (``*_paise``), rates integer bps; JSON
floats / numeric strings for those fields are rejected (the pydantic models are strict).

Derived data (silver/gold) is only ever written by the pipeline. A user's uploaded / manually entered
transactions are kept as CSV files in a per-user inbox (``data/inbox/<user_id>/``) and every run re-reads the
whole inbox, so runs are idempotent (file-hash + row-hash dedup) and a config edit can rebuild silver/gold.

Config mutations (cards / rules / mappings) validate the *whole* resulting config first, then touch DuckDB
only in ways its foreign-key handling tolerates: plain columns are updated in place; an UPDATE of an FK or LIST
column (rule.card_id, card.emi_allowed_tenures_months) is executed by DuckDB as delete+insert, so children
(derived tables, rules) are detached first in separate transactions. DELETE of a card / rule that history
references becomes a soft deactivation (``is_active = FALSE``); unreferenced ones are hard-deleted child-first.
Unless ``?rebuild=false`` the pipeline is then re-run over the inbox (if it holds any file).

Concurrency: one DuckDB connection per app, every use guarded by ``Store.session()`` (a ``threading.Lock``;
rolled back on error). The DB path is ``create_app(db_path)`` > ``$CC_ENGINE_DB`` > data/warehouse; swap the whole
Store in tests with ``app.dependency_overrides[get_store]``. A file locked by another process yields HTTP 503.

Reads return ``{user_id, run, dq_failed, failing_checks, warnings, count, data}``. When the latest run is
``DQ_FAILED`` the Gold data is still returned, with ``dq_failed: true`` and the failing ERROR checks.
"""

from __future__ import annotations

import csv
import hashlib
import io
import os
import shutil
import threading
import uuid
from collections import Counter
from contextlib import asynccontextmanager, contextmanager
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Annotated, Any, Iterator, Literal

import duckdb
from fastapi import Body, Depends, FastAPI, File, Form, HTTPException, Path as PathParam, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import (
    BaseModel, ConfigDict, Field, StringConstraints, ValidationError, field_validator, model_validator,
)

from .bronze import (
    ALL_COLUMNS, BronzeFileError, _read_csv, compute_row_hash, file_sha256, parse_record, read_tombstones,
    rollback_ingestion,
)
from .budget_advisor import BudgetInputError, get_budget_plan, parse_request
from .config_loader import (
    ConfigError, ProfileNameTaken, ProfileNotFound, _insert_entities, delete_profile, init_schema, lint_config,
    read_config, register_user, rename_user,
)
from .contracts import BudgetPlan, MappingDeleted, MappingSaved
from .dq import MccMismatch, mcc_mismatches
from .models import (
    CardSpec, EntityId, Mcc, MerchantMapping, MerchantMappingSpec, Name, PositivePaise, RewardRule, RewardRuleSpec,
    UserConfig, UserId, blank_to_none, split_mccs,
)
from .parsing import normalize_text
from .pipeline import (
    DEFAULT_DB, DEFAULT_SQL_DIR, PROJECT_ROOT, DeleteRefused, PipelineError, PipelineResult, connect,
    delete_transaction, run_pipeline,
)
from .silver import clear_derived

CORS_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"]
EXTRA_CORS_ENV = "CARDLEDGER_EXTRA_CORS_ORIGINS"  # comma-separated, e.g. emulator origins
DEFAULT_INBOX = PROJECT_ROOT / "data" / "inbox"
MAX_UPLOAD_BYTES = 5 * 1024 * 1024

UserPath = Annotated[str, PathParam(pattern=r"^[A-Za-z0-9_-]{1,64}$")]
IdPath = Annotated[str, PathParam(pattern=r"^[A-Za-z0-9_.-]{1,64}$")]
CyclePath = Annotated[str, PathParam(pattern=r"^[0-9]{4}-(0[1-9]|1[0-2])$")]
Limit = Annotated[int, Query(ge=1, le=1000)]
Offset = Annotated[int, Query(ge=0)]


# --- request models -----------------------------------------------------------------------------
class _In(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class UserIn(_In):
    user_id: UserId | None = None  # generated when omitted
    display_name: Name


class UserRenameIn(_In):
    display_name: Name


class RuleMccChangeIn(_In):
    """MCCs to add to one rule's allowlist, or to take back off it (Undo)."""
    add: tuple[Mcc, ...] = ()
    remove: tuple[Mcc, ...] = ()

    @model_validator(mode="after")
    def _something(self) -> RuleMccChangeIn:
        if not (self.add or self.remove):
            raise ValueError("give at least one MCC to add or remove")
        return self


def _name_taken(exc: ProfileNameTaken) -> HTTPException:
    """409 with a machine-readable code so the UI can offer the existing profile instead. A hosted API is shared by
    strangers and has no login, so there it never names the other profile: its user_id is all it takes to use it."""
    if is_hosted():
        return HTTPException(409, {"code": "PROFILE_NAME_TAKEN",
                                   "message": "That name is already taken. Choose a different name."})
    return HTTPException(409, {"code": "PROFILE_NAME_TAKEN", "message": str(exc),
                               "existing": {"user_id": exc.existing_user_id, "display_name": exc.existing_name}})


class TransactionIn(_In):
    """One manually entered transaction. ``amount_paise`` is a positive magnitude; direction = txn_type.

    Bill payments (repayments) are NOT accepted here: they go through ``POST .../cards/{card_id}/payments``
    (or the clear-cycle route). FEE = a card fee; it never earns rewards (see gold.py).
    """

    card_id: EntityId
    txn_date: date
    posted_date: date | None = None
    merchant: Annotated[str, StringConstraints(max_length=200)] = ""
    description: Annotated[str, StringConstraints(max_length=400)] = ""
    amount_paise: PositivePaise
    txn_type: Literal["PURCHASE", "REFUND", "FEE"] = "PURCHASE"
    txn_ref: Annotated[str, StringConstraints(min_length=1, max_length=64)] | None = None  # generated if omitted
    ref_txn_id: Annotated[str, StringConstraints(min_length=1, max_length=64)] | None = None  # REFUND: original txn_ref
    is_emi_converted: bool = False
    emi_tenure_months: Annotated[int, Field(strict=True, gt=0, le=120)] | None = None
    as_of: date | None = None
    mcc_code: Mcc | None = None  # optional merchant category code

    _blank_mcc = field_validator("mcc_code", mode="before")(blank_to_none)

    @model_validator(mode="after")
    def _consistent(self) -> TransactionIn:
        if (self.txn_type == "REFUND") != (self.ref_txn_id is not None):
            raise ValueError("ref_txn_id is required for (and only valid on) a REFUND")
        if self.is_emi_converted and (self.txn_type != "PURCHASE" or self.emi_tenure_months is None):
            raise ValueError("is_emi_converted needs txn_type PURCHASE and emi_tenure_months")
        if not self.is_emi_converted and self.emi_tenure_months is not None:
            raise ValueError("emi_tenure_months given but is_emi_converted is false")
        if self.posted_date and self.posted_date < self.txn_date:
            raise ValueError("posted_date is before txn_date")
        return self


class _PaymentTxn(TransactionIn):
    """Internal only: the PAYMENT row the payment / clear-cycle routes write. Never a request body."""

    txn_type: Literal["PAYMENT"] = "PAYMENT"


class PaymentIn(_In):
    amount_paise: PositivePaise
    payment_date: date | None = None  # default: today
    txn_ref: Annotated[str, StringConstraints(min_length=1, max_length=64)] | None = None
    as_of: date | None = None


class ClearCycleIn(_In):
    payment_date: date | None = None  # default: today
    as_of: date | None = None


class RunIn(_In):
    as_of: date | None = None


# --- store: one DuckDB connection, serialised by a lock ---------------------------------------------
class Store:
    def __init__(self, db_path: str, sql_dir: str | Path, inbox_dir: str | Path) -> None:
        self.db_path, self.sql_dir, self.inbox_dir = db_path, Path(sql_dir), Path(inbox_dir)
        self._lock = threading.Lock()
        self._con: duckdb.DuckDBPyConnection | None = None

    @contextmanager
    def session(self) -> Iterator[duckdb.DuckDBPyConnection]:
        with self._lock:
            if self._con is None:
                if self.db_path != ":memory:":
                    Path(self.db_path).parent.mkdir(parents=True, exist_ok=True)
                self._con = connect(self.db_path)
                init_schema(self._con, self.sql_dir, purge_files=self.purge_inbox)
            try:
                yield self._con
            except BaseException:
                # never leave a half-finished transaction behind for the next request
                try:
                    self._con.rollback()
                except duckdb.Error:
                    pass
                raise

    def close(self) -> None:
        with self._lock:
            if self._con is not None:
                self._con.close()
                self._con = None

    def inbox(self, user_id: str) -> Path:
        return self.inbox_dir / user_id

    def purge_inbox(self, user_id: str) -> None:
        inbox = self.inbox(user_id)  # user_ids match ^[A-Za-z0-9_-]{1,64}$, so this stays inside the inbox root
        if inbox.is_dir():
            shutil.rmtree(inbox)


def get_store(request: Request) -> Store:
    """FastAPI dependency: the app's Store. Override with ``app.dependency_overrides[get_store]`` in tests."""
    return request.app.state.store


StoreDep = Annotated[Store, Depends(get_store)]


def cors_origins() -> list[str]:
    """CORS_ORIGINS plus any origins named in CARDLEDGER_EXTRA_CORS_ORIGINS, without duplicates."""
    extra = (o.strip().rstrip("/") for o in os.environ.get(EXTRA_CORS_ENV, "").split(","))
    return list(dict.fromkeys([*CORS_ORIGINS, *(o for o in extra if o)]))


def is_hosted() -> bool:
    """True when an HTTPS web origin is allowed, i.e. a deployed frontend uses this API (on-device and emulator
    origins are plain http)."""
    return any(o.lower().startswith("https://") for o in cors_origins())


def create_app(db_path: str | None = None, *, sql_dir: str | Path = DEFAULT_SQL_DIR,
               inbox_dir: str | Path | None = None) -> FastAPI:
    store = Store(db_path or os.environ.get("CC_ENGINE_DB") or str(DEFAULT_DB), sql_dir,
                  inbox_dir or os.environ.get("CC_ENGINE_INBOX") or DEFAULT_INBOX)
    @asynccontextmanager
    async def lifespan(_: FastAPI):
        yield
        store.close()

    app = FastAPI(title="cc-engine API", version="0.2.0", lifespan=lifespan)
    app.state.store = store

    @app.exception_handler(BronzeFileError)
    async def _bad_file(_: Request, exc: BronzeFileError) -> JSONResponse:
        return JSONResponse({"detail": str(exc)}, status_code=422)  # the file as a whole; nothing was stored

    @app.exception_handler(duckdb.IOException)
    async def _db_unavailable(_: Request, exc: duckdb.IOException) -> JSONResponse:
        # e.g. another process (the pipeline CLI) holds the database file lock
        return JSONResponse({"detail": f"database unavailable: {exc}"}, status_code=503)

    @app.exception_handler(duckdb.ConstraintException)
    async def _db_constraint(_: Request, exc: duckdb.ConstraintException) -> JSONResponse:
        # Models mirror the DDL, so this only fires on a database file whose CHECKs predate a relaxed rule
        # (e.g. cycle_start_day 29-31 against a pre-1..31 cfg_cards table). Report it, don't 500.
        return JSONResponse({"detail": f"database constraint rejected the change: {exc}"}, status_code=422)
    app.add_middleware(CORSMiddleware, allow_origins=cors_origins(), allow_methods=["*"], allow_headers=["*"])

    _register_routes(app)
    return app


# --- helpers ------------------------------------------------------------------------------------
def _rows(con: duckdb.DuckDBPyConnection, sql: str, params: list[Any] | None = None) -> list[dict[str, Any]]:
    cur = con.execute(sql, params or [])
    cols = [d[0] for d in cur.description]
    return [dict(zip(cols, r)) for r in cur.fetchall()]


def _require_user(con: duckdb.DuckDBPyConnection, user_id: str) -> dict[str, Any]:
    rows = _rows(con, "SELECT user_id, display_name, created_at FROM users WHERE user_id = ?", [user_id])
    if not rows:
        raise HTTPException(404, f"user {user_id!r} not found")
    return rows[0]


def _validation_detail(exc: ValidationError) -> list[dict[str, str]]:
    return [{"loc": ".".join(map(str, e["loc"])), "msg": e["msg"]} for e in exc.errors()]


def _validated(uid: str, cards, rules, mappings) -> UserConfig:
    """The whole config as it would be after the change; any invariant violation is a 422."""
    try:
        return UserConfig(user_id=uid, cards=tuple(cards), rules=tuple(rules), mappings=tuple(mappings))
    except ValidationError as exc:
        raise HTTPException(422, _validation_detail(exc)) from exc


def _clear_derived(con: duckdb.DuckDBPyConnection, uid: str) -> None:
    """Empty the user's silver/gold (FK parents of cfg_*), tier by tier. The next pipeline run rebuilds them."""
    clear_derived(con, uid)


def _purge_card_derived(con: duckdb.DuckDBPyConnection, uid: str, card_id: str) -> None:
    """Delete one card's silver/gold rows child-first, one transaction per tier (DuckDB FK limitation)."""
    for tier in (["gold_reward_ledger", "gold_cycle_summary", "gold_cap_usage", "silver_emi_schedules",
                  "silver_emi_plans", "silver_cycle_status"], ["silver_transactions"], ["silver_billing_cycles"]):
        _in_tx(con, lambda tier=tier: [con.execute(f"DELETE FROM {t} WHERE user_id = ? AND card_id = ?", [uid, card_id])
                                       for t in tier])


def _card_has_history(con: duckdb.DuckDBPyConnection, uid: str, card_id: str) -> bool:
    """Any landed transaction (bronze is the source of truth) or derived row refers to the card."""
    for table, col in (("bronze_transactions", "card_id_raw"), ("silver_transactions", "card_id"),
                       ("silver_billing_cycles", "card_id"), ("gold_reward_ledger", "card_id")):
        if con.execute(f"SELECT 1 FROM {table} WHERE user_id = ? AND {col} = ? LIMIT 1", [uid, card_id]).fetchone():
            return True
    return False


def _in_tx(con: duckdb.DuckDBPyConnection, fn) -> None:
    con.begin()
    try:
        fn()
        con.commit()
    except Exception:
        con.rollback()
        raise


def _inbox_files(store: Store, uid: str) -> list[Path]:
    d = store.inbox(uid)
    return sorted(d.glob("*.csv")) if d.is_dir() else []


def _latest_run(con: duckdb.DuckDBPyConnection, uid: str) -> dict[str, Any] | None:
    rows = _rows(con, "SELECT * FROM ctl_pipeline_runs WHERE user_id = ? ORDER BY started_at DESC, run_id DESC LIMIT 1",
                 [uid])
    return rows[0] if rows else None


def _dq_rows(con: duckdb.DuckDBPyConnection, uid: str, run_id: str) -> list[dict[str, Any]]:
    return _rows(con, "SELECT * FROM gold_dq_results WHERE user_id = ? AND run_id = ?"
                      " ORDER BY (CASE severity WHEN 'ERROR' THEN 0 ELSE 1 END), check_name", [uid, run_id])


def _run_payload(con: duckdb.DuckDBPyConnection, uid: str, result: PipelineResult | None = None,
                 error: PipelineError | None = None) -> dict[str, Any]:
    """Run status + gold_dq_results of a run (``result``, the run of a failed ``error``, or the latest run)."""
    run_id = result.run_id if result else (error.run_id if error else None)
    run = (_rows(con, "SELECT * FROM ctl_pipeline_runs WHERE run_id = ? AND user_id = ?", [run_id, uid]) or [None])[0] \
        if run_id else (None if error else _latest_run(con, uid))
    out: dict[str, Any] = {
        "run_id": run["run_id"] if run else None,
        "status": run["status"] if run else ("FAILED" if error else None),
        "error": (run["error_message"] if run and run["error_message"] else str(error)) if error else None,
        "as_of": result.as_of if result else None,
        "rows": {"bronze": run["rows_bronze"], "silver": run["rows_silver"], "gold": run["rows_gold"]} if run else None,
        "dq_results": _dq_rows(con, uid, run["run_id"]) if run else [],
    }
    if result:
        out["ingest"] = [vars(i) for i in result.ingest]
        out["silver"] = vars(result.silver) if result.silver else None
        out["gold"] = {**vars(result.gold), "rows": result.gold.rows} if result.gold else None
    return out


def _execute_run(store: Store, con: duckdb.DuckDBPyConnection, uid: str, as_of: date | None,
                 revive: tuple[str, ...] = ()) -> tuple[dict[str, Any], int]:
    store.inbox(uid).mkdir(parents=True, exist_ok=True)
    try:
        result = run_pipeline(con, uid, store.inbox(uid), as_of=as_of, revive_files=revive)
    except PipelineError as exc:
        return _run_payload(con, uid, error=exc), 500
    return _run_payload(con, uid, result), 200


def _execute_new_file(store: Store, con: duckdb.DuckDBPyConnection, uid: str, path: Path, created: bool,
                      as_of: date | None, restore: bool = False) -> tuple[dict[str, Any], int]:
    """Run the pipeline over the inbox with the file just stored at ``path``. If the run fails, what it landed from
    that file is taken back, the file leaves the inbox (when this request put it there) and silver/gold are rebuilt
    without it: a file that cannot be processed never blocks the profile's later writes."""
    tombstones = read_tombstones(con, uid) if restore else []
    payload, code = _execute_run(store, con, uid, as_of, (path.name,) if restore else ())
    if code == 500:
        file_hash = file_sha256(path.read_bytes())
        if created:
            path.unlink(missing_ok=True)
        if payload["run_id"]:
            rollback_ingestion(con, uid, payload["run_id"], file_hash, tombstones)
            _execute_run(store, con, uid, as_of)  # the failed run stays what is reported; the next write rebuilds too
    return payload, code


def _maybe_rebuild(store: Store, con: duckdb.DuckDBPyConnection, uid: str, rebuild: bool) -> dict[str, Any] | None:
    if not rebuild or not _inbox_files(store, uid):
        return None
    return _execute_run(store, con, uid, None)[0]


def _money(paise: int) -> str:
    return f"{paise // 100}.{paise % 100:02d}"


def _write_inbox_csv(store: Store, uid: str, name_prefix: str, rows: list[list[str]]) -> tuple[Path, bool]:
    buf = io.StringIO(newline="")
    w = csv.writer(buf)
    w.writerow(ALL_COLUMNS)
    w.writerows(rows)
    data = buf.getvalue().encode("utf-8")
    return _store_inbox_bytes(store, uid, name_prefix, data)


def _store_inbox_bytes(store: Store, uid: str, prefix: str, data: bytes) -> tuple[Path, bool]:
    d = store.inbox(uid)
    d.mkdir(parents=True, exist_ok=True)
    path = d / f"{prefix}-{hashlib.sha256(data).hexdigest()[:16]}.csv"
    created = not path.exists()
    if created:
        path.write_bytes(data)
    return path, created


@dataclass
class _Original:
    """A purchase a refund can name: its date, amount and what has already been refunded against it."""

    txn_date: date
    amount_paise: int
    refunded_paise: int

    @property
    def refundable_paise(self) -> int:
        return max(self.amount_paise - self.refunded_paise, 0)


def _rupees(paise: int) -> str:
    """Integer paise -> '₹1,23,456.78' (Indian grouping) for error messages; integer math only."""
    whole, frac = divmod(paise, 100)
    digits = str(whole)
    head, tail = digits[:-3], digits[-3:]
    groups = []
    while len(head) > 2:
        groups.insert(0, head[-2:])
        head = head[:-2]
    if head:
        groups.insert(0, head)
    return f"₹{','.join(groups + [tail])}.{frac:02d}"


def _originals(con: duckdb.DuckDBPyConnection, uid: str) -> dict[tuple[str, str], list[_Original]]:
    """(card_id, source txn_ref) -> recorded purchases carrying that reference, with refunds already against them."""
    out: dict[tuple[str, str], list[_Original]] = {}
    for card_id, ref, d, amount, refunded in con.execute("""
            SELECT p.card_id, p.source_txn_ref, p.txn_date, p.amount_paise, COALESCE(SUM(r.amount_paise), 0)
            FROM silver_transactions p
            LEFT JOIN silver_transactions r
              ON r.user_id = p.user_id AND r.txn_type = 'REFUND' AND r.ref_txn_id = p.txn_id
            WHERE p.user_id = ? AND p.txn_type = 'PURCHASE' AND p.source_txn_ref IS NOT NULL
            GROUP BY p.txn_id, p.card_id, p.source_txn_ref, p.txn_date, p.amount_paise""", [uid]).fetchall():
        out.setdefault((card_id, ref), []).append(_Original(d, amount, int(refunded)))
    return out


def _refund_problem(refund_date: date, amount_paise: int, orig: _Original) -> str | None:
    """Why a refund of ``amount_paise`` on ``refund_date`` cannot be booked against ``orig`` (None when it can).

    Bounds: 0 < amount <= remaining refundable (purchase amount - refunds already recorded against it); the
    refund may not predate the purchase. (amount > 0 is also enforced by the request model / bronze parser.)"""
    if refund_date < orig.txn_date:
        return f"a refund cannot be dated before its original purchase ({orig.txn_date})"
    if amount_paise <= 0:
        return "the refund amount must be greater than ₹0.00"
    if orig.refundable_paise == 0:
        return f"the original purchase ({_rupees(orig.amount_paise)}) is already fully refunded"
    if amount_paise > orig.refundable_paise:
        return (f"a refund of {_rupees(amount_paise)} is more than the {_rupees(orig.refundable_paise)} still refundable"
                f" on the original purchase ({_rupees(orig.amount_paise)}, {_rupees(orig.refunded_paise)} already"
                " refunded)")
    return None


def _card_key(text: str) -> str:
    """How a card cell is compared with names and IDs: trimmed, runs of spaces collapsed, case ignored."""
    return " ".join(text.split()).casefold()


def _resolve_card_names(con: duckdb.DuckDBPyConnection, uid: str, data: bytes, name: str) -> bytes:
    """A row may name its card by the display name Setup shows ('F_AXIS') instead of its ID ('f-axis'). Rewrites such
    a card cell to the card's ID (trimmed, any case, spaces collapsed), so nothing after this ever sees the name. An
    exact ID is kept; a cell naming no card, or more than one, is left as written (silver rejects it as
    UNKNOWN_CARD, as before). A file that needs no rewriting comes back byte for byte."""
    header, records = _read_csv(data, name)
    if "card_id" not in header:
        return data
    cards = con.execute("SELECT card_id, display_name FROM cfg_cards WHERE user_id = ?", [uid]).fetchall()
    ids = {card_id for card_id, _ in cards}
    named: dict[str, set[str]] = {}
    for card_id, display_name in cards:
        for text in (card_id, display_name):
            named.setdefault(_card_key(text), set()).add(card_id)
    at, rewritten = header.index("card_id"), False
    for fields in records:
        if len(fields) != len(header):  # a malformed row is bronze's to quarantine
            continue
        cell = fields[at].strip()
        hits = named.get(_card_key(cell), set())
        if cell and cell not in ids and len(hits) == 1:
            fields[at], rewritten = next(iter(hits)), True
    if not rewritten:
        return data
    out = io.StringIO(newline="")
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(header)
    writer.writerows(records)
    return out.getvalue().encode()


def _csv_refund_problems(con: duckdb.DuckDBPyConnection, uid: str, data: bytes, name: str,
                         restore: bool = False) -> list[str]:
    """Refund rows of an upload that break the refund bounds against their original purchase (recorded, or in the
    same file). Rows already landed (a re-upload / overlapping export) are not new refunds and are skipped, so
    idempotent re-uploads stay accepted; so are rows the user deleted, unless ``restore`` (the upload re-lands
    them: they count as new). A refund naming a purchase the user deleted, that this upload does not bring back,
    is a problem (it could never link). Refunds whose purchase cannot be found at all are left to silver
    (REFUND_REF_UNRESOLVED), as before."""
    header, records = _read_csv(data, name)
    deleted = {h for (h,) in con.execute("SELECT row_hash FROM ctl_deleted_transactions WHERE user_id = ?",
                                         [uid]).fetchall()}
    landed = {h for (h,) in con.execute("SELECT row_hash FROM bronze_transactions WHERE user_id = ?",
                                        [uid]).fetchall()} | (set() if restore else deleted)
    deleted_purchases = {(c, r) for c, r in con.execute(
        "SELECT card_id, source_txn_ref FROM ctl_deleted_transactions WHERE user_id = ? AND txn_type = 'PURCHASE'"
        " AND source_txn_ref IS NOT NULL", [uid]).fetchall()}
    occurrences: Counter[tuple[str, ...]] = Counter()
    new_rows = []
    for row_no, fields in enumerate(records, start=1):
        if len(fields) != len(header):
            continue
        p, _issues = parse_record(dict(zip(header, fields)))
        if p is None:
            continue
        key = tuple(p.business_key())
        occurrences[key] += 1
        if compute_row_hash(uid, p, occurrences[key]) not in landed:
            new_rows.append((row_no, p))
    originals = _originals(con, uid)
    for _row_no, p in new_rows:
        if p.txn_type == "PURCHASE" and p.txn_ref:
            originals.setdefault((p.card_id, p.txn_ref), []).append(_Original(p.txn_date, p.amount_paise, 0))
    problems = []
    for row_no, p in new_rows:  # in file order: partial refunds in one file accumulate
        if p.txn_type != "REFUND":
            continue
        cands = originals.get((p.card_id, p.ref_txn_id or ""), [])
        if not cands and (p.card_id, p.ref_txn_id) in deleted_purchases:
            problems.append(f"row {row_no}: its original purchase was deleted; import that purchase again (or pick"
                            " another one) first")
            continue
        if len(cands) != 1:
            continue
        problem = _refund_problem(p.txn_date, p.amount_paise, cands[0])
        if problem:
            problems.append(f"row {row_no}: {problem}")
        else:
            cands[0].refunded_paise += p.amount_paise
    return problems


def _record_transaction(store: Store, con: duckdb.DuckDBPyConnection, uid: str, t: TransactionIn) -> tuple[dict[str, Any], int]:
    if not con.execute("SELECT 1 FROM cfg_cards WHERE user_id = ? AND card_id = ?", [uid, t.card_id]).fetchone():
        raise HTTPException(422, f"card {t.card_id!r} does not exist for user {uid!r}")
    if t.txn_type == "REFUND":
        cands = _originals(con, uid).get((t.card_id, t.ref_txn_id or ""), [])
        if not cands:
            raise HTTPException(422, "the original purchase was not found on this card; pick it from the card's"
                                     " purchases")
        problem = _refund_problem(t.txn_date, t.amount_paise, cands[0]) if len(cands) == 1 else None
        if problem:
            raise HTTPException(422, problem)
    if t.txn_type == "PURCHASE" and not con.execute(
            "SELECT is_active FROM cfg_cards WHERE user_id = ? AND card_id = ?", [uid, t.card_id]).fetchone()[0]:
        raise HTTPException(409, f"card {t.card_id!r} is deactivated; reactivate it before adding purchases")
    txn_ref = t.txn_ref or f"api-{uuid.uuid4().hex[:16]}"
    row_by_col = {
        "card_id": t.card_id, "txn_date": t.txn_date.isoformat(),
        "posted_date": t.posted_date.isoformat() if t.posted_date else "", "merchant": t.merchant,
        "description": t.description, "amount": _money(t.amount_paise), "txn_type": t.txn_type,
        "txn_ref": txn_ref, "ref_txn_id": t.ref_txn_id or "",
        "is_emi_converted": "true" if t.is_emi_converted else "", "emi_tenure_months": str(t.emi_tenure_months or ""),
        "category": "", "is_unlinked_refund": "", "mcc_code": t.mcc_code or "",
    }
    _parsed, issues = parse_record(row_by_col)
    if issues:  # bronze would quarantine it: say so instead of answering 200 without a transaction
        raise HTTPException(422, "; ".join(i.message for i in issues))
    path, created = _write_inbox_csv(store, uid, "manual", [[row_by_col[c] for c in ALL_COLUMNS]])
    payload, code = _execute_new_file(store, con, uid, path, created, t.as_of)
    payload["txn_ref"] = txn_ref
    tx = _rows(con, f"SELECT {_TXN_SHOWN} WHERE t.user_id = ? AND t.card_id = ? AND t.source_txn_ref = ?",
               [uid, t.card_id, txn_ref])
    payload["transaction"] = tx[0] if tx else None  # None: rejected in silver (see dq_results / silver_rejects)
    return payload, code


def _envelope(con: duckdb.DuckDBPyConnection, uid: str, data: list[dict[str, Any]]) -> dict[str, Any]:
    """Wrap a read with the latest run status. DQ_FAILED never hides the data: it flags it."""
    run = _latest_run(con, uid)
    failed = _dq_rows(con, uid, run["run_id"]) if run else []
    failed = [d for d in failed if not d["passed"]]
    return {
        "user_id": uid,
        "run": {k: run[k] for k in ("run_id", "status", "started_at", "finished_at", "error_message")} if run else None,
        "dq_failed": bool(run and run["status"] == "DQ_FAILED"),
        "failing_checks": [d for d in failed if d["severity"] == "ERROR"],
        "warnings": [d for d in failed if d["severity"] == "WARN"],
        "count": len(data),
        "data": data,
    }


def _filtered_read(con: duckdb.DuckDBPyConnection, uid: str, table: str, order: str,
                   filters: dict[str, Any], limit: int, offset: int) -> dict[str, Any]:
    _require_user(con, uid)
    where, params = ["user_id = ?"], [uid]
    for col, val in filters.items():
        if val is not None:
            where.append(f"{col} = ?")
            params.append(val)
    sql = f"SELECT * FROM {table} WHERE {' AND '.join(where)} ORDER BY {order} LIMIT ? OFFSET ?"
    return _envelope(con, uid, _rows(con, sql, params + [limit, offset]))


def _dump(model: Any) -> dict[str, Any]:
    return model.model_dump(mode="json")


# A transaction as it is shown. A linked refund is in the category of the purchase it reverses, as in the rewards ledger
# (_add_ledger_names) and the Budget Plotter: its own row has none when it was entered by hand, and may name the merchant
# another way. Only the reading does this, so refunds recorded before need no rebuild, and nothing gold works with changes.
_ITS_PURCHASE = "LEFT JOIN silver_transactions o ON o.user_id = t.user_id AND o.txn_id = t.ref_txn_id"
_TXN_COLUMNS = "t.* REPLACE (COALESCE(o.category, t.category) AS category)"
_TXN_SHOWN = f"{_TXN_COLUMNS} FROM silver_transactions t {_ITS_PURCHASE}"


def _add_ledger_names(con: duckdb.DuckDBPyConnection, uid: str, rows: list[dict[str, Any]]) -> None:
    """Human-readable attribution per ledger row. A clawback names the merchant/category of the purchase it
    reverses; date and amount are its own transaction (the refund). ``mcc_code`` is the purchase's own: the code
    entered with it, else its merchant mapping's (NULL when neither has one, and on clawbacks)."""
    txns = {r["txn_id"]: r for r in _rows(
        con, "SELECT txn_id, merchant_key, category, amount_paise, coalesce(txn_mcc_code, mcc_code) AS mcc_code"
             " FROM silver_transactions WHERE user_id = ?", [uid])}
    rules = dict(con.execute("SELECT rule_id, rule_name FROM cfg_reward_rules WHERE user_id = ?", [uid]).fetchall())
    for row in rows:
        own = txns.get(row["txn_id"], {})
        source = txns.get(row["ref_txn_id"], own)
        row.update(merchant=source.get("merchant_key"), category=source.get("category"),
                   txn_amount_paise=own.get("amount_paise"), rule_name=rules.get(row["rule_id"]),
                   mcc_code=own.get("mcc_code") if row["entry_type"] == "ACCRUAL" else None)


def _add_cap_names(con: duckdb.DuckDBPyConnection, uid: str, rows: list[dict[str, Any]]) -> None:
    """Per cap bucket: the names of the rules sharing it, and the merchants / categories it covers (rule targets
    plus what was actually spent against this window; a linked refund only gives back what its purchase took)."""
    rules = _rows(con, "SELECT card_id, cap_group, rule_name, match_type, match_value FROM cfg_reward_rules"
                       " WHERE user_id = ? AND is_capped ORDER BY rule_name", [uid])
    spent = _rows(con, "SELECT l.card_id, l.cap_group, l.cap_window_key, t.merchant_key, t.category"
                       " FROM gold_reward_ledger l JOIN silver_transactions t"
                       " ON t.user_id = l.user_id AND t.txn_id = l.txn_id"
                       " WHERE l.user_id = ? AND l.cap_group IS NOT NULL AND l.ref_txn_id IS NULL", [uid])
    for row in rows:
        bucket = (row["card_id"], row["cap_group"])
        mine = [r for r in rules if (r["card_id"], r["cap_group"]) == bucket]
        used = [s for s in spent if (s["card_id"], s["cap_group"]) == bucket
                and s["cap_window_key"] == row["cap_window_key"]]
        targets = lambda kind: {normalize_text(r["match_value"]) for r in mine if r["match_type"] == kind}  # noqa: E731
        row.update(rule_names=list(dict.fromkeys(r["rule_name"] for r in mine)),
                   merchants=sorted(targets("MERCHANT") | {s["merchant_key"] for s in used}),
                   categories=sorted(targets("CATEGORY") | {s["category"] for s in used}))


# --- routes -------------------------------------------------------------------------------------
def _register_routes(app: FastAPI) -> None:  # noqa: C901 (flat route table)

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    # -- users --
    @app.post("/users", status_code=201)
    def create_user(store: StoreDep, body: UserIn) -> dict[str, Any]:
        uid = body.user_id or f"u_{uuid.uuid4().hex[:12]}"
        with store.session() as con:
            try:
                user = register_user(con, uid, body.display_name)
            except ProfileNameTaken as exc:
                raise _name_taken(exc) from exc
            except ConfigError as exc:
                raise HTTPException(409, str(exc)) from exc
            return _dump(user)

    @app.get("/users/{user_id}")
    def get_user(store: StoreDep, user_id: UserPath) -> dict[str, Any]:
        with store.session() as con:
            return _require_user(con, user_id)

    @app.delete("/users/{user_id}")
    def delete_profile_route(store: StoreDep, user_id: UserPath) -> dict[str, Any]:
        """Permanently delete a profile and everything it owns (cards, rules, mappings, transactions, refunds,
        payments, EMI schedules, cycles, rewards, caps, runs, DQ results), plus its inbox files. No other profile's
        rows are touched. All-or-nothing (see ``config_loader.delete_profile``). 404 if the profile does not exist.
        ``inbox_files_pending`` is true when the files could not be removed yet (retried at the next start)."""
        with store.session() as con:
            _require_user(con, user_id)
            inbox = store.inbox(user_id)
            files = len(list(inbox.glob("*"))) if inbox.is_dir() else 0
            try:
                rows = delete_profile(con, user_id, purge_files=store.purge_inbox)
            except ProfileNotFound as exc:
                raise HTTPException(404, str(exc)) from exc
            pending = inbox.is_dir()  # could not be removed now: the journal keeps it for the next start
            return {"deleted": True, "rows_deleted": rows, "inbox_files_deleted": 0 if pending else files,
                    "inbox_files_pending": pending}

    @app.put("/users/{user_id}")
    def rename_profile(store: StoreDep, user_id: UserPath, body: UserRenameIn) -> dict[str, Any]:
        """Rename a profile; the same case/whitespace-insensitive uniqueness as creation applies."""
        with store.session() as con:
            _require_user(con, user_id)
            try:
                return _dump(rename_user(con, user_id, body.display_name))
            except ProfileNameTaken as exc:
                raise _name_taken(exc) from exc

    # -- cards --
    @app.post("/users/{user_id}/cards", status_code=201)
    def create_card(store: StoreDep, user_id: UserPath, body: CardSpec, rebuild: bool = True) -> dict[str, Any]:
        with store.session() as con:
            _require_user(con, user_id)
            cfg = read_config(con, user_id)
            if any(c.card_id == body.card_id for c in cfg.cards):
                raise HTTPException(409, f"card {body.card_id!r} already exists")
            card = body.bind(user_id)
            new = _validated(user_id, cfg.cards + (card,), cfg.rules, cfg.mappings)
            _insert_entities(con, user_id, [card], [], [])
            return _config_response(store, con, user_id, card, new, rebuild, "card", card.card_id)

    @app.get("/users/{user_id}/config-checks")
    def config_checks(store: StoreDep, user_id: UserPath) -> list[dict[str, Any]]:
        """Config lint (rule names vs their settings, dead rules, ...) for System Health. Subjects are named by
        their display/rule names, never internal ids; action toasts only say that something needs a look."""
        with store.session() as con:
            _require_user(con, user_id)
            cfg = read_config(con, user_id)
            names = {f"card {c.card_id}": f"Card “{c.display_name}”" for c in cfg.cards}
            names.update({f"rule {r.rule_id}": f"Rule “{r.rule_name}”" for r in cfg.rules})
            names.update({f"mapping {m.map_id}": f"Merchant mapping “{m.merchant_pattern}”" for m in cfg.mappings})
            return [{"severity": i.severity, "code": i.code, "subject": names.get(i.subject, i.subject.split(" ")[0]),
                     "detail": i.message} for i in lint_config(cfg)]

    @app.get("/users/{user_id}/cards")
    def list_cards(store: StoreDep, user_id: UserPath) -> list[dict[str, Any]]:
        with store.session() as con:
            _require_user(con, user_id)
            return [_dump(c) for c in read_config(con, user_id).cards]

    @app.get("/users/{user_id}/cards/{card_id}")
    def get_card(store: StoreDep, user_id: UserPath, card_id: IdPath) -> dict[str, Any]:
        with store.session() as con:
            _require_user(con, user_id)
            return _dump(_find(read_config(con, user_id).cards, "card_id", card_id, "card"))

    @app.put("/users/{user_id}/cards/{card_id}")
    def update_card(store: StoreDep, user_id: UserPath, card_id: IdPath, body: CardSpec, rebuild: bool = True) -> dict[str, Any]:
        if body.card_id != card_id:
            raise HTTPException(422, "card_id in the body must match the path")
        with store.session() as con:
            _require_user(con, user_id)
            cfg = read_config(con, user_id)
            _find(cfg.cards, "card_id", card_id, "card")
            card = body.bind(user_id)
            new = _validated(user_id, [card if c.card_id == card_id else c for c in cfg.cards], cfg.rules, cfg.mappings)
            e = card.emi
            old = next(c for c in cfg.cards if c.card_id == card_id)
            scalar_sql = (
                "UPDATE cfg_cards SET display_name=?, issuer=?, network=?, currency=?, cycle_start_day=?,"
                " due_days_after_cycle_end=?, reward_unit=?, unit_value_paise_num=?, unit_value_paise_den=?,"
                " emi_processing_fee_bps=?, emi_processing_fee_min_paise=?, emi_processing_fee_flat_paise=?,"
                " emi_interest_rate_bps_annual=?,"
                " is_active=?, credit_limit_paise=? WHERE user_id=? AND card_id=?")
            scalar_args = [card.display_name, card.issuer, card.network, card.currency, card.cycle_start_day,
                           card.due_days_after_cycle_end, card.reward_unit, card.unit_value_paise_num,
                           card.unit_value_paise_den, e.processing_fee_bps, e.processing_fee_min_paise,
                           e.processing_fee_flat_paise, e.interest_rate_bps_annual, card.is_active,
                           card.credit_limit_paise, user_id, card_id]
            # Scalar columns are updated in place (no FK trouble). DuckDB runs an UPDATE of the LIST column
            # emi_allowed_tenures_months as delete+insert, which trips every FK that references the card; so
            # that column is only touched when it changed, and then children go first: derived data is
            # cleared and the card's rules detached (separate transactions), the list updated on its own,
            # and the rules restored in `finally` so a failure never loses them.
            _in_tx(con, lambda: con.execute(scalar_sql, scalar_args))
            if old.emi.allowed_tenures_months != e.allowed_tenures_months:
                card_rules = [r for r in cfg.rules if r.card_id == card_id]
                _clear_derived(con, user_id)
                _in_tx(con, lambda: con.execute("DELETE FROM cfg_reward_rules WHERE user_id=? AND card_id=?",
                                                [user_id, card_id]))
                try:
                    _in_tx(con, lambda: con.execute(
                        "UPDATE cfg_cards SET emi_allowed_tenures_months=? WHERE user_id=? AND card_id=?",
                        [list(e.allowed_tenures_months), user_id, card_id]))
                finally:
                    _insert_entities(con, user_id, [], card_rules, [])
            return _config_response(store, con, user_id, card, new, rebuild, "card", card_id)

    @app.delete("/users/{user_id}/cards/{card_id}")
    def delete_card(store: StoreDep, user_id: UserPath, card_id: IdPath, rebuild: bool = True) -> dict[str, Any]:
        with store.session() as con:
            _require_user(con, user_id)
            cfg = read_config(con, user_id)
            _find(cfg.cards, "card_id", card_id, "card")
            if _card_has_history(con, user_id, card_id):
                # history references the card: retire it (soft delete) instead of orphaning that history
                _in_tx(con, lambda: con.execute("UPDATE cfg_cards SET is_active=FALSE WHERE user_id=? AND card_id=?",
                                                [user_id, card_id]))
                return {"deleted": None, "deactivated": card_id, "action": "deactivated",
                        "pipeline": _maybe_rebuild(store, con, user_id, rebuild)}
            rule_ids = sorted(r.rule_id for r in cfg.rules if r.card_id == card_id)
            if rule_ids:
                raise HTTPException(409, f"card {card_id!r} still has reward rules {rule_ids}; delete them first")
            _purge_card_derived(con, user_id, card_id)  # child-first, then the card itself
            _in_tx(con, lambda: con.execute("DELETE FROM cfg_cards WHERE user_id=? AND card_id=?", [user_id, card_id]))
            return {"deleted": card_id, "deactivated": None, "action": "deleted",
                    "pipeline": _maybe_rebuild(store, con, user_id, rebuild)}

    # -- reward rules --
    @app.post("/users/{user_id}/reward-rules", status_code=201)
    def create_rule(store: StoreDep, user_id: UserPath, body: RewardRuleSpec, rebuild: bool = True) -> dict[str, Any]:
        with store.session() as con:
            _require_user(con, user_id)
            cfg = read_config(con, user_id)
            if any(r.rule_id == body.rule_id for r in cfg.rules):
                raise HTTPException(409, f"rule {body.rule_id!r} already exists")
            rule = body.bind(user_id)
            new = _validated(user_id, cfg.cards, cfg.rules + (rule,), cfg.mappings)
            _insert_entities(con, user_id, [], [rule], [])
            return _config_response(store, con, user_id, rule, new, rebuild, "rule", rule.rule_id)

    @app.get("/users/{user_id}/reward-rules")
    def list_rules(store: StoreDep, user_id: UserPath, card_id: str | None = None) -> list[dict[str, Any]]:
        with store.session() as con:
            _require_user(con, user_id)
            return [_dump(r) for r in read_config(con, user_id).rules if card_id in (None, r.card_id)]

    @app.get("/users/{user_id}/reward-rules/{rule_id}")
    def get_rule(store: StoreDep, user_id: UserPath, rule_id: IdPath) -> dict[str, Any]:
        with store.session() as con:
            _require_user(con, user_id)
            return _dump(_find(read_config(con, user_id).rules, "rule_id", rule_id, "rule"))

    @app.put("/users/{user_id}/reward-rules/{rule_id}")
    def update_rule(store: StoreDep, user_id: UserPath, rule_id: IdPath, body: RewardRuleSpec, rebuild: bool = True) -> dict[str, Any]:
        if body.rule_id != rule_id:
            raise HTTPException(422, "rule_id in the body must match the path")
        with store.session() as con:
            _require_user(con, user_id)
            cfg = read_config(con, user_id)
            _find(cfg.rules, "rule_id", rule_id, "rule")
            rule = body.bind(user_id)
            new = _validated(user_id, cfg.cards, [rule if r.rule_id == rule_id else r for r in cfg.rules], cfg.mappings)
            # Plain columns are updated in place. card_id is an FK column: DuckDB turns an update of it into
            # delete+insert of the (ledger-referenced) rule row, so a re-pointed rule first has the derived
            # tables that reference it cleared (child-first) and is then updated on its own.
            old = next(r for r in cfg.rules if r.rule_id == rule_id)
            _in_tx(con, lambda: con.execute(
                "UPDATE cfg_reward_rules SET rule_name=?, match_type=?, match_value=?, priority=?,"
                " reward_rate_bps=?, is_excluded=?, min_txn_paise=?, is_capped=?, cap_amount_paise=?,"
                " cap_window_type=?, cap_group=?, is_active=?, mcc_code=? WHERE user_id=? AND rule_id=?",
                [rule.rule_name, rule.match_type, rule.match_value, rule.priority,
                 rule.reward_rate_bps, rule.is_excluded, rule.min_txn_paise, rule.is_capped,
                 rule.cap_amount_paise, rule.cap_window_type, rule.cap_group, rule.is_active, rule.mcc_code,
                 user_id, rule_id]))
            if old.card_id != rule.card_id:
                _clear_derived(con, user_id)
                _in_tx(con, lambda: con.execute("UPDATE cfg_reward_rules SET card_id=? WHERE user_id=? AND rule_id=?",
                                                [rule.card_id, user_id, rule_id]))
            return _config_response(store, con, user_id, rule, new, rebuild, "rule", rule_id)

    @app.delete("/users/{user_id}/reward-rules/{rule_id}")
    def delete_rule(store: StoreDep, user_id: UserPath, rule_id: IdPath, rebuild: bool = True) -> dict[str, Any]:
        with store.session() as con:
            _require_user(con, user_id)
            _find(read_config(con, user_id).rules, "rule_id", rule_id, "rule")
            if con.execute("SELECT 1 FROM gold_reward_ledger WHERE user_id=? AND rule_id=? LIMIT 1",
                           [user_id, rule_id]).fetchone():
                # ledger rows reference the rule: deactivate in place rather than delete a referenced parent
                _in_tx(con, lambda: con.execute("UPDATE cfg_reward_rules SET is_active=FALSE"
                                                " WHERE user_id=? AND rule_id=?", [user_id, rule_id]))
                return {"deleted": None, "deactivated": rule_id, "action": "deactivated",
                        "pipeline": _maybe_rebuild(store, con, user_id, rebuild)}
            _in_tx(con, lambda: con.execute("DELETE FROM cfg_reward_rules WHERE user_id=? AND rule_id=?",
                                            [user_id, rule_id]))
            return {"deleted": rule_id, "deactivated": None, "action": "deleted",
                    "pipeline": _maybe_rebuild(store, con, user_id, rebuild)}

    # -- MCC allowlist fix (offered in System Health; never applied by the pipeline) --
    @app.get("/users/{user_id}/mcc-mismatches")
    def mcc_mismatch_list(store: StoreDep, user_id: UserPath) -> list[dict[str, Any]]:
        """The purchases behind the MCC warning, one entry per rule and code, so each can be offered as a fix.
        Reading changes nothing."""
        with store.session() as con:
            _require_user(con, user_id)
            cfg = read_config(con, user_id)
            rules = {r.rule_id: r for r in cfg.rules}
            cards = {c.card_id: c.display_name for c in cfg.cards}
            groups: dict[tuple[str, str], dict[str, Any]] = {}
            for m in mcc_mismatches(con, user_id):
                rule = rules[m.rule_id]
                groups.setdefault((m.rule_id, m.mcc_code), {
                    "rule_id": rule.rule_id, "rule_name": rule.rule_name, "card_id": rule.card_id,
                    "card_name": cards[rule.card_id], "merchant": m.merchant_key, "mcc_code": m.mcc_code,
                    "rule_mcc_code": rule.mcc_code, "purchases": [],
                })["purchases"].append(_mismatch_purchase(m))
            return list(groups.values())

    @app.post("/users/{user_id}/reward-rules/{rule_id}/mcc-codes")
    def change_rule_mccs(store: StoreDep, user_id: UserPath, rule_id: IdPath, body: RuleMccChangeIn,
                         rebuild: bool = True) -> dict[str, Any]:
        """Add codes to (or take them back off) one rule's MCC allowlist, at the user's request. Nothing else about
        the rule changes, so matching and the one-active-rule-per-target check stand as they were."""
        with store.session() as con:
            _require_user(con, user_id)
            cfg = read_config(con, user_id)
            old = _find(cfg.rules, "rule_id", rule_id, "rule")
            before = split_mccs(old.mcc_code)
            after = [c for c in dict.fromkeys([*before, *body.add]) if c not in body.remove]
            rule = RewardRule.model_validate({**old.model_dump(), "mcc_code": ", ".join(after) or None})
            new = _validated(user_id, cfg.cards, [rule if r.rule_id == rule_id else r for r in cfg.rules], cfg.mappings)
            # read before the change: the purchases the added codes take off the warning
            cleared = [_mismatch_purchase(m) for m in mcc_mismatches(con, user_id)
                       if m.rule_id == rule_id and m.mcc_code in body.add]
            if after != before:
                _in_tx(con, lambda: con.execute("UPDATE cfg_reward_rules SET mcc_code=? WHERE user_id=? AND rule_id=?",
                                                [rule.mcc_code, user_id, rule_id]))
            return {**_config_response(store, con, user_id, rule, new, rebuild, "rule", rule_id),
                    "previous_mcc_code": old.mcc_code, "added": [c for c in after if c not in before],
                    "removed": [c for c in before if c not in after], "purchases": cleared}

    # -- merchant mappings (answers: contracts.py) --
    @app.post("/users/{user_id}/merchant-map", status_code=201, response_model=MappingSaved, response_model_exclude_unset=True)
    def create_mapping(store: StoreDep, user_id: UserPath, body: MerchantMappingSpec, rebuild: bool = True) -> dict[str, Any]:
        with store.session() as con:
            _require_user(con, user_id)
            cfg = read_config(con, user_id)
            if any(m.map_id == body.map_id for m in cfg.mappings):
                raise HTTPException(409, f"mapping {body.map_id!r} already exists")
            m = body.bind(user_id)
            new = _validated(user_id, cfg.cards, cfg.rules, cfg.mappings + (m,))
            _insert_entities(con, user_id, [], [], [m])
            return _config_response(store, con, user_id, m, new, rebuild, "mapping", m.map_id)

    @app.get("/users/{user_id}/merchant-map", response_model=list[MerchantMapping])
    def list_mappings(store: StoreDep, user_id: UserPath) -> list[dict[str, Any]]:
        with store.session() as con:
            _require_user(con, user_id)
            return [_dump(m) for m in read_config(con, user_id).mappings]

    @app.get("/users/{user_id}/merchant-map/{map_id}", response_model=MerchantMapping)
    def get_mapping(store: StoreDep, user_id: UserPath, map_id: IdPath) -> dict[str, Any]:
        with store.session() as con:
            _require_user(con, user_id)
            return _dump(_find(read_config(con, user_id).mappings, "map_id", map_id, "mapping"))

    @app.put("/users/{user_id}/merchant-map/{map_id}", response_model=MappingSaved, response_model_exclude_unset=True)
    def update_mapping(store: StoreDep, user_id: UserPath, map_id: IdPath, body: MerchantMappingSpec, rebuild: bool = True) -> dict[str, Any]:
        if body.map_id != map_id:
            raise HTTPException(422, "map_id in the body must match the path")
        with store.session() as con:
            _require_user(con, user_id)
            cfg = read_config(con, user_id)
            _find(cfg.mappings, "map_id", map_id, "mapping")
            m = body.bind(user_id)
            new = _validated(user_id, cfg.cards, cfg.rules, [m if x.map_id == map_id else x for x in cfg.mappings])
            _in_tx(con, lambda: con.execute(
                "UPDATE cfg_merchant_map SET match_kind=?, merchant_pattern=?, canonical_merchant=?, category=?,"
                " mcc_code=?, priority=?, is_active=? WHERE user_id=? AND map_id=?",
                [m.match_kind, m.merchant_pattern, m.canonical_merchant, m.category, m.mcc_code, m.priority,
                 m.is_active, user_id, map_id]))
            return _config_response(store, con, user_id, m, new, rebuild, "mapping", map_id)

    @app.delete("/users/{user_id}/merchant-map/{map_id}", response_model=MappingDeleted, response_model_exclude_unset=True)
    def delete_mapping(store: StoreDep, user_id: UserPath, map_id: IdPath, rebuild: bool = True) -> dict[str, Any]:
        with store.session() as con:
            _require_user(con, user_id)
            _find(read_config(con, user_id).mappings, "map_id", map_id, "mapping")
            _in_tx(con, lambda: con.execute("DELETE FROM cfg_merchant_map WHERE user_id=? AND map_id=?",
                                            [user_id, map_id]))
            return {"deleted": map_id, "pipeline": _maybe_rebuild(store, con, user_id, rebuild)}

    # -- ingestion / pipeline --
    @app.post("/users/{user_id}/transactions")
    def add_transaction(store: StoreDep, user_id: UserPath, body: TransactionIn) -> JSONResponse:
        with store.session() as con:
            _require_user(con, user_id)
            payload, code = _record_transaction(store, con, user_id, body)
            return JSONResponse(_json(payload), status_code=code)

    @app.post("/users/{user_id}/ingest/csv")
    def ingest_csv(store: StoreDep, user_id: UserPath, file: Annotated[UploadFile, File()],
                   as_of: Annotated[date | None, Form()] = None,
                   restore_deleted: Annotated[bool, Form()] = False) -> JSONResponse:
        """Upload a CSV and run the pipeline. ``restore_deleted``: the user is importing these rows on purpose (the
        web import, after reviewing every row), so rows of it they had deleted before are added back instead of
        being skipped as deleted; also when the identical file was uploaded before."""
        data = file.file.read(MAX_UPLOAD_BYTES + 1)
        if len(data) > MAX_UPLOAD_BYTES:
            raise HTTPException(413, f"file larger than {MAX_UPLOAD_BYTES} bytes")
        _read_csv(data, file.filename or "upload.csv")  # whole-file checks before anything is stored (422)
        return _ingest_sync(store, user_id, data, as_of, file.filename or "upload.csv", restore_deleted)

    def _ingest_sync(store: Store, user_id: str, data: bytes, as_of: date | None, name: str,
                     restore: bool = False) -> JSONResponse:
        with store.session() as con:
            _require_user(con, user_id)
            data = _resolve_card_names(con, user_id, data, name)  # before the refund checks: they are keyed by card ID
            problems = _csv_refund_problems(con, user_id, data, name, restore)
            if problems:  # nothing is stored: fix the rows (or the purchase they name) and upload again
                raise HTTPException(422, problems)
            path, created = _store_inbox_bytes(store, user_id, "upload", data)
            payload, code = _execute_new_file(store, con, user_id, path, created, as_of, restore)
            return JSONResponse(_json(payload), status_code=code)

    @app.post("/users/{user_id}/pipeline/run")
    def run_now(store: StoreDep, user_id: UserPath, body: RunIn | None = None) -> JSONResponse:
        with store.session() as con:
            _require_user(con, user_id)
            payload, code = _execute_run(store, con, user_id, body.as_of if body else None)
            return JSONResponse(_json(payload), status_code=code)

    @app.get("/users/{user_id}/runs/latest")
    def latest_run(store: StoreDep, user_id: UserPath) -> dict[str, Any]:
        with store.session() as con:
            _require_user(con, user_id)
            run = _latest_run(con, user_id)
            if run is None:
                raise HTTPException(404, "no pipeline run yet")
            return _run_payload(con, user_id)

    @app.get("/users/{user_id}/quarantine")
    def quarantine(store: StoreDep, user_id: UserPath, reason_code: str | None = None, limit: Limit = 500,
                   offset: Offset = 0) -> dict[str, Any]:
        """Rows bronze refused, latest file first, in file order: the raw fields as uploaded (``raw_record``, a JSON
        array), ``reason_code`` and every problem found (``reason_detail``). Read only. DELETED_BY_USER rows are
        ones the user deleted before, not bad data."""
        with store.session() as con:
            return _filtered_read(con, user_id, "bronze_quarantine", "ingested_at DESC, file_hash, source_row_number",
                                  {"reason_code": reason_code}, limit, offset)

    # -- advice --
    @app.get("/users/{user_id}/budget-plan", response_model=BudgetPlan)
    def budget_plan(store: StoreDep, user_id: UserPath, target_min: str | None = None, target_max: str | None = None,
                    months: str | None = None, priority_overrides: str | None = None,
                    category_overrides: str | None = None, exclude_months: str | None = None) -> dict[str, Any]:
        """Monthly spend against a target, with suggested caps (see budget_advisor.py). Read only: the choices sent
        here shape this answer and are not stored. Amounts are paise; the overrides are JSON objects ({category:
        HIGH|MEDIUM|LOW}, {merchant: category}); ``exclude_months`` is a comma list of YYYY-MM. All are taken as text so
        that a bad one is refused in a plain sentence."""
        try:
            request = parse_request(target_min=target_min, target_max=target_max, months=months,
                                    priority_overrides=priority_overrides, category_overrides=category_overrides,
                                    exclude_months=exclude_months)
        except BudgetInputError as exc:
            raise HTTPException(422, str(exc)) from exc
        with store.session() as con:
            _require_user(con, user_id)
            env = _envelope(con, user_id, [])
            run = env["run"] and {k: env["run"][k] for k in ("status", "finished_at")}
            return {"run": run, "dq_failed": env["dq_failed"],
                    **get_budget_plan(con, user_id, as_of=date.today(), **request)}

    # -- payments / clearing --
    @app.post("/users/{user_id}/cards/{card_id}/payments")
    def record_payment(store: StoreDep, user_id: UserPath, card_id: IdPath, body: PaymentIn) -> JSONResponse:
        with store.session() as con:
            _require_user(con, user_id)
            t = _PaymentTxn(card_id=card_id, txn_date=body.payment_date or date.today(), amount_paise=body.amount_paise,
                            txn_ref=body.txn_ref, as_of=body.as_of)
            payload, code = _record_transaction(store, con, user_id, t)
            return JSONResponse(_json(payload), status_code=code)

    @app.post("/users/{user_id}/cycles/{card_id}/{billing_cycle}/clear")
    def clear_cycle(store: StoreDep, user_id: UserPath, card_id: IdPath, billing_cycle: CyclePath,
                    body: ClearCycleIn | None = None) -> JSONResponse:
        """Record a PAYMENT for everything outstanding on this card up to and including the cycle (payments
        apply oldest-cycle-first), then rebuild. A cycle whose statement is not generated yet cannot be cleared."""
        body = body or ClearCycleIn()
        with store.session() as con:
            _require_user(con, user_id)
            status = _rows(con, "SELECT * FROM silver_cycle_status WHERE user_id=? AND card_id=? AND billing_cycle=?",
                           [user_id, card_id, billing_cycle])
            if not status:
                raise HTTPException(404, f"no cycle {billing_cycle} for card {card_id!r} (run the pipeline first?)")
            if status[0]["status"] == "OPEN":
                raise HTTPException(409, f"cycle {billing_cycle} is still OPEN (statement not generated yet)")
            owed = int(con.execute(
                "SELECT coalesce(sum(outstanding_paise), 0) FROM silver_cycle_status"
                " WHERE user_id=? AND card_id=? AND billing_cycle <= ?", [user_id, card_id, billing_cycle]).fetchone()[0])
            if owed == 0:
                return JSONResponse(_json({"already_cleared": True, "cycle_status": status[0]}))
            t = _PaymentTxn(card_id=card_id, txn_date=body.payment_date or date.today(), amount_paise=owed,
                            as_of=body.as_of)
            payload, code = _record_transaction(store, con, user_id, t)
            after = _rows(con, "SELECT * FROM silver_cycle_status WHERE user_id=? AND card_id=? AND billing_cycle=?",
                          [user_id, card_id, billing_cycle])
            payload.update(already_cleared=False, paid_paise=owed, cycle_status=after[0] if after else None)
            return JSONResponse(_json(payload), status_code=code)

    # -- gold / silver reads --
    @app.get("/users/{user_id}/gold/cycle-summary")
    def gold_cycle_summary(store: StoreDep, user_id: UserPath, card_id: str | None = None, billing_cycle: str | None = None,
                           payment_status: Literal["UNPAID", "PARTIALLY_PAID", "PAID"] | None = None,
                           limit: Limit = 500, offset: Offset = 0) -> dict[str, Any]:
        """Statement per card and cycle. ``payment_status`` (UNPAID / PARTIALLY_PAID / PAID) compares the payments
        applied to the cycle (oldest cycle first) with what it billed, as of ``as_of_date``."""
        with store.session() as con:
            return _filtered_read(con, user_id, "gold_cycle_summary", "card_id, billing_cycle",
                                  {"card_id": card_id, "billing_cycle": billing_cycle,
                                   "payment_status": payment_status}, limit, offset)

    @app.get("/users/{user_id}/gold/reward-ledger")
    def gold_reward_ledger(store: StoreDep, user_id: UserPath, card_id: str | None = None, billing_cycle: str | None = None,
                           entry_type: Literal["ACCRUAL", "CLAWBACK"] | None = None, cap_status: str | None = None,
                           limit: Limit = 500, offset: Offset = 0) -> dict[str, Any]:
        with store.session() as con:
            env = _filtered_read(con, user_id, "gold_reward_ledger", "txn_date, ledger_id",
                                 {"card_id": card_id, "billing_cycle": billing_cycle, "entry_type": entry_type,
                                  "cap_status": cap_status}, limit, offset)
            _add_ledger_names(con, user_id, env["data"])
            return env

    @app.get("/users/{user_id}/gold/cap-usage")
    def gold_cap_usage(store: StoreDep, user_id: UserPath, card_id: str | None = None, limit: Limit = 500,
                       offset: Offset = 0) -> dict[str, Any]:
        with store.session() as con:
            env = _filtered_read(con, user_id, "gold_cap_usage", "card_id, cap_group, cap_window_key",
                                 {"card_id": card_id}, limit, offset)
            _add_cap_names(con, user_id, env["data"])
            return env

    @app.get("/users/{user_id}/silver/emi-schedules")
    def silver_emi_schedules(store: StoreDep, user_id: UserPath, card_id: str | None = None, txn_id: str | None = None,
                             limit: Limit = 500, offset: Offset = 0) -> dict[str, Any]:
        with store.session() as con:
            return _filtered_read(con, user_id, "silver_emi_schedules", "card_id, emi_id, installment_no",
                                  {"card_id": card_id, "txn_id": txn_id}, limit, offset)

    @app.get("/users/{user_id}/silver/cycle-status")
    def silver_cycle_status(store: StoreDep, user_id: UserPath, card_id: str | None = None,
                            status: Literal["OPEN", "BILLED", "PARTIAL", "CLEARED"] | None = None,
                            limit: Limit = 500, offset: Offset = 0) -> dict[str, Any]:
        with store.session() as con:
            return _filtered_read(con, user_id, "silver_cycle_status", "card_id, billing_cycle",
                                  {"card_id": card_id, "status": status}, limit, offset)

    @app.get("/users/{user_id}/silver/transactions")
    def silver_transactions(store: StoreDep, user_id: UserPath, card_id: str | None = None,
                            txn_type: Literal["PURCHASE", "REFUND", "PAYMENT", "FEE"] | None = None,
                            limit: Limit = 500, offset: Offset = 0) -> dict[str, Any]:
        """Cleaned transactions, newest first (history list; the refund picker lists a card's purchases): by date, and
        within a date the one that landed last first (``landed_at``, then its row in the file: in an import the last
        row is the newest). Both come from the first landed copy, so rebuilds and re-imports never reshuffle.

        Each row adds its EMI plan (``emi_id``, ``emi_status`` OPEN/CLOSED, ``emi_installments_posted``),
        ``refund_count`` (refunds pointing at it: a purchase with refunds cannot be deleted before them), for a linked
        refund the ``category`` of its purchase, the
        ``description`` the row was landed with (bronze free text, NULL when blank; the refund form pre-fills it)
        and, for purchases, ``refunded_paise`` / ``refundable_paise`` (amount minus refunds recorded against it)."""
        with store.session() as con:
            _require_user(con, user_id)
            where, params = ["t.user_id = ?"], [user_id]
            for col, val in (("card_id", card_id), ("txn_type", txn_type)):
                if val is not None:
                    where.append(f"t.{col} = ?")
                    params.append(val)
            rows = _rows(con, f"""
                WITH r AS (
                    SELECT ref_txn_id, count(*) AS n, SUM(amount_paise) AS refunded
                    FROM silver_transactions WHERE user_id = ? AND txn_type = 'REFUND' GROUP BY ref_txn_id),
                d AS (  -- description is not part of row identity: take the first landed copy's text. The same copy
                        -- says when and where the row landed (its place among same-day entries, newest last-landed).
                    SELECT row_hash,
                           arg_min(NULLIF(trim(description_raw), ''), (ingested_at, file_hash, source_row_number))
                               AS description,
                           min(strftime(ingested_at, '%Y-%m-%d %H:%M:%S.%f')) AS landed_at,
                           arg_min(source_row_number, (ingested_at, file_hash, source_row_number)) AS landed_row
                    FROM bronze_transactions WHERE user_id = ? GROUP BY row_hash)
                SELECT {_TXN_COLUMNS}, d.description, d.landed_at, d.landed_row, p.emi_id, p.plan_status AS emi_status, p.installments_posted AS emi_installments_posted,
                       COALESCE(r.n, 0) AS refund_count,
                       CASE WHEN t.txn_type = 'PURCHASE' THEN COALESCE(r.refunded, 0) END AS refunded_paise,
                       CASE WHEN t.txn_type = 'PURCHASE'
                            THEN GREATEST(t.amount_paise - COALESCE(r.refunded, 0), 0) END AS refundable_paise
                FROM silver_transactions t
                {_ITS_PURCHASE}
                LEFT JOIN silver_emi_plans p ON p.user_id = t.user_id AND p.txn_id = t.txn_id
                LEFT JOIN r ON r.ref_txn_id = t.txn_id
                LEFT JOIN d ON d.row_hash = t.row_hash
                WHERE {' AND '.join(where)}
                ORDER BY t.txn_date DESC, d.landed_at DESC NULLS LAST, d.landed_row DESC NULLS LAST, t.txn_id
                LIMIT ? OFFSET ?""", [user_id, user_id] + params + [limit, offset])
            return _envelope(con, user_id, rows)

    @app.delete("/users/{user_id}/transactions/{txn_id}")
    def delete_txn(store: StoreDep, user_id: UserPath, txn_id: IdPath) -> JSONResponse:
        """Delete one transaction and everything derived from it (EMI plan + installments, reward ledger entries,
        consumed cap headroom, cycle balances), then rebuild. 409 while refunds still point at the purchase."""
        with store.session() as con:
            _require_user(con, user_id)
            store.inbox(user_id).mkdir(parents=True, exist_ok=True)
            try:
                txn, result = delete_transaction(con, user_id, txn_id, store.inbox(user_id))
            except DeleteRefused as exc:
                raise HTTPException(404 if exc.code == "NOT_FOUND" else 409, str(exc)) from exc
            except PipelineError as exc:  # rebuild failed: the deletion was undone
                return JSONResponse(_json({**_run_payload(con, user_id, error=exc), "deleted": None}), status_code=500)
            return JSONResponse(_json({**_run_payload(con, user_id, result), "deleted": txn}))

    @app.post("/users/{user_id}/pipeline/catch-up")
    def catch_up(store: StoreDep, user_id: UserPath) -> JSONResponse:
        """Re-run the pipeline as of today when the derived data is older than today (or missing), so cycles that
        opened since the last run (and the EMI installments they bill) appear without any new write. No-op
        otherwise. ``ran`` says which."""
        with store.session() as con:
            _require_user(con, user_id)
            last = con.execute("SELECT max(as_of_date) FROM silver_cycle_status WHERE user_id = ?",
                               [user_id]).fetchone()[0]
            if not _inbox_files(store, user_id) or (last is not None and last >= date.today()):
                return JSONResponse({"ran": False, "as_of": last.isoformat() if last else None})
            payload, code = _execute_run(store, con, user_id, None)
            return JSONResponse(_json({**payload, "ran": True}), status_code=code)

    @app.get("/users/{user_id}/silver/emi-plans")
    def silver_emi_plans(store: StoreDep, user_id: UserPath, card_id: str | None = None, txn_id: str | None = None,
                         plan_status: Literal["OPEN", "CLOSED"] | None = None,
                         limit: Limit = 500, offset: Offset = 0) -> dict[str, Any]:
        with store.session() as con:
            return _filtered_read(con, user_id, "silver_emi_plans", "card_id, first_cycle, emi_id",
                                  {"card_id": card_id, "txn_id": txn_id, "plan_status": plan_status}, limit, offset)

    @app.get("/users/{user_id}/merchants")
    def known_merchants(store: StoreDep, user_id: UserPath) -> list[dict[str, Any]]:
        """Merchant suggestions: names seen in the user's history, named by active merchant mappings, or named by
        active merchant reward rules (so a merchant set up before its first transaction is still offered).

        ``entry_text`` is the text to submit so the pipeline resolves the same merchant/category: the latest raw
        text actually seen for a historical merchant, a mapping's own pattern (which every match kind accepts), or
        a rule's merchant name. Categories are those silver/mappings assigned (blank for a rule-only merchant);
        nothing is computed here. ``mcc_codes`` lists the codes known for that merchant alone, for quick-pick: its
        rules', then its mappings', then those given on its transactions (latest first)."""
        with store.session() as con:
            _require_user(con, user_id)
            seen = _rows(con, """
                SELECT merchant_key AS name, arg_max(category, txn_date) AS category,
                       arg_max(merchant_raw, txn_date) AS entry_text, count(*) AS uses, max(txn_date) AS last_used
                FROM silver_transactions
                WHERE user_id = ? AND txn_type IN ('PURCHASE', 'FEE') AND coalesce(merchant_raw, '') <> ''
                GROUP BY merchant_key""", [user_id])
            out = {r["name"]: {**r, "source": "HISTORY"} for r in seen}
            cfg = read_config(con, user_id)
            mappings = [m for m in cfg.mappings if m.is_active]
            # named as in the history: a rule keeps the spaces typed inside its merchant (models.RuleTarget)
            rules = [(normalize_text(r.match_value), r.mcc_code) for r in cfg.rules
                     if r.is_active and r.match_type == "MERCHANT"]
            unused = {"uses": 0, "last_used": None}
            for m in mappings:
                out.setdefault(m.canonical_merchant, {"name": m.canonical_merchant, "category": m.category,
                                                      "entry_text": m.merchant_pattern, **unused, "source": "MAPPING"})
            for name, _ in rules:
                out.setdefault(name, {"name": name, "category": "", "entry_text": name, **unused, "source": "RULE"})
            given = _rows(con, """
                SELECT merchant_key AS name, txn_mcc_code AS mcc_code FROM silver_transactions
                WHERE user_id = ? AND txn_mcc_code IS NOT NULL
                GROUP BY merchant_key, txn_mcc_code ORDER BY max(txn_date) DESC, txn_mcc_code""", [user_id])
            codes: dict[str, dict[str, None]] = {name: {} for name in out}  # per merchant, ordered and de-duplicated
            for name, listed in (rules  # a rule may list several codes
                                 + [(m.canonical_merchant, m.mcc_code) for m in mappings]
                                 + [(g["name"], g["mcc_code"]) for g in given]):
                if name in codes:
                    codes[name].update(dict.fromkeys(split_mccs(listed)))
            return [{**r, "mcc_codes": list(codes[r["name"]])}
                    for r in sorted(out.values(), key=lambda r: (-r["uses"], r["name"]))]

    @app.get("/users/{user_id}/gold/dq-results")
    def gold_dq(store: StoreDep, user_id: UserPath, run_id: str | None = None, only_failed: bool = False) -> dict[str, Any]:
        """DQ checks of one run (default: the latest run)."""
        with store.session() as con:
            _require_user(con, user_id)
            run = (_rows(con, "SELECT * FROM ctl_pipeline_runs WHERE user_id=? AND run_id=?", [user_id, run_id]) or [None])[0] \
                if run_id else _latest_run(con, user_id)
            if run_id and run is None:
                raise HTTPException(404, f"run {run_id!r} not found")
            rows = _dq_rows(con, user_id, run["run_id"]) if run else []
            if only_failed:
                rows = [r for r in rows if not r["passed"]]
            env = _envelope(con, user_id, rows)
            env["run"] = ({k: run[k] for k in ("run_id", "status", "started_at", "finished_at", "error_message")}
                          if run else None)
            env["dq_failed"] = bool(run and run["status"] == "DQ_FAILED")
            return env


def _mismatch_purchase(m: MccMismatch) -> dict[str, Any]:
    return {"txn_id": m.txn_id, "txn_date": m.txn_date, "amount_paise": m.amount_paise,
            "merchant": m.merchant_raw or m.merchant_key}


def _find(items, key: str, value: str, label: str):
    for i in items:
        if getattr(i, key) == value:
            return i
    raise HTTPException(404, f"{label} {value!r} not found")


def _config_response(store: Store, con: duckdb.DuckDBPyConnection, uid: str, entity: Any, cfg: UserConfig,
                     rebuild: bool, kind: str, entity_id: str) -> dict[str, Any]:
    subject = f"{kind} {entity_id}"
    return {
        kind: _dump(entity),
        "lint_warnings": [str(i) for i in lint_config(cfg) if i.subject == subject],
        "pipeline": _maybe_rebuild(store, con, uid, rebuild),
    }


def _json(payload: dict[str, Any]) -> Any:
    from fastapi.encoders import jsonable_encoder

    return jsonable_encoder(payload)


app = create_app()
