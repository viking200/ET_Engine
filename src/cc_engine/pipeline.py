"""End-to-end pipeline for one user: [config import] -> bronze -> silver -> gold -> dq.

    python -m cc_engine.pipeline --user-id <id> --input-dir data/fixtures [--config-dir config]
                                 [--display-name "Name"] [--db data/warehouse/cc_engine.duckdb]
                                 [--as-of YYYY-MM-DD]

Run status (ctl_pipeline_runs.status) and CLI exit code:
    SUCCESS   0   every DQ check passed
    WARN      0   only WARN-level checks failed
    DQ_FAILED 2   an ERROR-level DQ gate failed (silver/gold are written but flagged)
    FAILED    1   the run raised (or could not start: unregistered user, bad config, bad input file)

Idempotent: re-running on the same inputs re-lands nothing (file hash), and silver/gold are deterministic
rebuilds, so the only difference between two runs is the run_id lineage column.
"""

from __future__ import annotations

import argparse
import sys
from collections.abc import Collection
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

import duckdb

from .bronze import IngestResult, ingest_dir, remove_landed_rows, restore_landed_rows
from .config_loader import ConfigError, import_config, init_schema, load_user_config, register_user
from .control import finish_run, start_run
from .dq import DqResult, gate_status, run_dq
from .gold import GoldResult, build_gold
from .silver import SilverResult, build_silver

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_SQL_DIR = PROJECT_ROOT / "sql"
DEFAULT_DB = PROJECT_ROOT / "data" / "warehouse" / "cc_engine.duckdb"
EXIT_CODES = {"SUCCESS": 0, "WARN": 0, "DQ_FAILED": 2, "FAILED": 1}


class PipelineError(Exception):
    """The run failed. ``run_id`` is set when a ctl_pipeline_runs row was created (and marked FAILED)."""

    def __init__(self, message: str, run_id: str | None = None) -> None:
        super().__init__(message)
        self.run_id = run_id


@dataclass
class PipelineResult:
    run_id: str
    user_id: str
    as_of: date
    status: str
    config_import: dict[str, int] | None = None
    ingest: list[IngestResult] = field(default_factory=list)
    silver: SilverResult | None = None
    gold: GoldResult | None = None
    dq: list[DqResult] = field(default_factory=list)

    @property
    def exit_code(self) -> int:
        return EXIT_CODES[self.status]


def connect(db_path: str) -> duckdb.DuckDBPyConnection:
    """Open the store: the one way in for the API and the CLI.

    DICT_FSST is off because deleting rows it compressed is very slow in DuckDB 2.0.1 (keyed tables, i.e. the
    silver/gold cleanup before every rebuild: 41 s instead of 3 s at 100k rows). The price is a larger file. Data an
    older file holds in that format stays readable and is rewritten without it as it is rebuilt."""
    con = duckdb.connect(db_path)
    con.execute("SET disabled_compression_methods='dict_fsst'")
    return con


def run_pipeline(con: duckdb.DuckDBPyConnection, user_id: str, input_dir: str | Path, *,
                 config_dir: str | Path | None = None, display_name: str | None = None,
                 as_of: date | None = None,
                 revive_files: Collection[str] = ()) -> PipelineResult:
    """Run every layer for ``user_id``. The schema must already exist on ``con`` (see ``init_schema``).
    ``revive_files``: names of input files the user is re-importing on purpose; rows of them the user had deleted
    are landed again (``bronze.ingest_file(revive=True)``). Every other file keeps deleted rows out."""
    as_of = as_of or date.today()
    input_dir = Path(input_dir)
    if not input_dir.is_dir():
        raise PipelineError(f"input dir {input_dir} does not exist")
    if not con.execute("SELECT 1 FROM users WHERE user_id = ?", [user_id]).fetchone():
        if display_name is None:
            raise PipelineError(f"user {user_id!r} is not registered (pass --display-name to register it)")
        register_user(con, user_id, display_name)
    try:
        imported = import_config(con, load_user_config(user_id, config_dir)) if config_dir is not None else None
    except ConfigError as exc:
        raise PipelineError(f"config import failed: {exc}") from exc

    run_id = start_run(con, user_id)
    result = PipelineResult(run_id, user_id, as_of, "RUNNING", imported)
    try:
        result.ingest = ingest_dir(con, user_id, input_dir, run_id, revive=revive_files)
        result.silver = build_silver(con, user_id, run_id, as_of)
        result.gold = build_gold(con, user_id, run_id)
        result.dq = run_dq(con, user_id, run_id)
        result.status = gate_status(result.dq)
    except Exception as exc:
        finish_run(con, run_id, status="FAILED", rows_bronze=sum(r.rows_loaded for r in result.ingest),
                   error_message=f"{type(exc).__name__}: {exc}")
        raise PipelineError(f"run {run_id} failed: {type(exc).__name__}: {exc}", run_id) from exc
    finish_run(con, run_id, status=result.status, rows_bronze=sum(r.rows_loaded for r in result.ingest),
               rows_silver=result.silver.loaded, rows_gold=result.gold.rows)
    return result


class DeleteRefused(Exception):
    """A transaction cannot be deleted: ``code`` is NOT_FOUND or HAS_REFUNDS (nothing was changed)."""

    def __init__(self, message: str, code: str, refunds: list[dict[str, object]] | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.refunds = refunds or []


def delete_transaction(con: duckdb.DuckDBPyConnection, user_id: str, txn_id: str, input_dir: str | Path, *,
                       as_of: date | None = None) -> tuple[dict[str, object], PipelineResult]:
    """Delete one transaction (silver ``txn_id``) and everything derived from it, then rebuild.

    * Refused (``DeleteRefused``) when the txn does not exist or is a purchase that refunds still point at:
      delete those refunds first, so no refund is ever left without its purchase.
    * Every bronze copy of the row is removed and tombstoned in ``ctl_deleted_transactions`` (one transaction);
      the pipeline then rebuilds silver and gold deterministically without it: its EMI plan and every
      installment (posted or scheduled), its ledger entries, the cap headroom it consumed (later transactions in
      the window are re-evaluated), cycle balances and statuses.
    * If that rebuild fails, the bronze rows and tombstone are restored and the previous state is rebuilt; the
      ``PipelineError`` is re-raised.
    Returns (the tombstone row as a dict, the rebuild's PipelineResult).
    """
    cols = ("row_hash", "txn_id", "card_id", "txn_type", "txn_date", "amount_paise", "merchant_raw",
            "source_txn_ref", "is_emi_converted")
    row = con.execute(f"SELECT {', '.join(cols)} FROM silver_transactions WHERE user_id = ? AND txn_id = ?",
                      [user_id, txn_id]).fetchone()
    if row is None:
        raise DeleteRefused(f"transaction {txn_id!r} not found", "NOT_FOUND")
    txn = dict(zip(cols, row))
    refunds = [dict(zip(("txn_id", "txn_date", "amount_paise"), r)) for r in con.execute(
        "SELECT txn_id, txn_date, amount_paise FROM silver_transactions"
        " WHERE user_id = ? AND txn_type = 'REFUND' AND ref_txn_id = ? ORDER BY txn_date, txn_id",
        [user_id, txn_id]).fetchall()]
    if refunds:
        raise DeleteRefused(f"transaction {txn_id!r} has {len(refunds)} refund(s) linked to it; delete the"
                            " refund(s) first", "HAS_REFUNDS", refunds)
    removed = remove_landed_rows(con, user_id, txn["row_hash"], txn)
    try:
        result = run_pipeline(con, user_id, input_dir, as_of=as_of)
    except PipelineError:
        restore_landed_rows(con, user_id, txn["row_hash"], removed)
        try:
            run_pipeline(con, user_id, input_dir, as_of=as_of)
        except PipelineError:
            pass  # the original failure is what the caller needs; derived data is rebuilt by the next run
        raise
    return {**txn, "bronze_rows_removed": len(removed)}, result


def format_report(r: PipelineResult) -> str:
    lines = [f"run {r.run_id}  user {r.user_id}  as_of {r.as_of}  status {r.status}"]
    if r.config_import is not None:
        c = r.config_import
        lines.append(f"config : +{c['cards']} cards, +{c['rules']} rules, +{c['mappings']} mappings"
                     f" ({c['unchanged']} unchanged)")
    loaded = [i for i in r.ingest if i.status == "LOADED"]
    lines.append(f"bronze : {len(r.ingest)} file(s), {len(loaded)} loaded, {len(r.ingest) - len(loaded)} skipped;"
                 f" rows read {sum(i.rows_read for i in r.ingest)}, loaded {sum(i.rows_loaded for i in r.ingest)},"
                 f" quarantined {sum(i.rows_quarantined for i in r.ingest)},"
                 f" already seen {sum(i.rows_duplicate for i in r.ingest)}")
    if r.silver:
        s = r.silver
        lines.append(f"silver : {s.unique_rows} unique of {s.bronze_rows} bronze rows, {s.loaded} loaded,"
                     f" {s.rejected} rejected, {s.emi_plans} EMI plan(s) / {s.emi_installments} installments,"
                     f" {s.cycles} cycles")
    if r.gold:
        g = r.gold
        lines.append(f"gold   : {g.accruals} accruals, {g.clawbacks} clawbacks, {g.cap_usage_rows} cap windows,"
                     f" {g.cycle_summaries} cycle summaries")
    for d in r.dq:
        mark = "PASS" if d.passed else "FAIL"
        lines.append(f"dq     : [{mark}] {d.severity:<5} {d.check_name:<25} {d.detail}")
    return "\n".join(lines)


def _parse_args(argv: list[str] | None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(prog="python -m cc_engine.pipeline", description=__doc__.split("\n\n")[0])
    ap.add_argument("--user-id", required=True)
    ap.add_argument("--input-dir", required=True, help="directory of *.csv statement files")
    ap.add_argument("--config-dir", help="import cards/rules/mappings YAML (idempotent; new ids only)")
    ap.add_argument("--display-name", help="register --user-id with this name if it does not exist yet")
    ap.add_argument("--db", default=str(DEFAULT_DB), help="DuckDB file (default: %(default)s)")
    ap.add_argument("--sql-dir", default=str(DEFAULT_SQL_DIR))
    ap.add_argument("--as-of", type=date.fromisoformat, help="statement status date (default: today)")
    return ap.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = _parse_args(argv)
    Path(args.db).parent.mkdir(parents=True, exist_ok=True)
    con = connect(args.db)
    try:
        init_schema(con, args.sql_dir)
        result = run_pipeline(con, args.user_id, args.input_dir, config_dir=args.config_dir,
                              display_name=args.display_name, as_of=args.as_of)
    except (PipelineError, ConfigError) as exc:
        print(f"status FAILED: {exc}", file=sys.stderr)
        return EXIT_CODES["FAILED"]
    finally:
        con.close()
    print(format_report(result))
    return result.exit_code


if __name__ == "__main__":
    sys.exit(main())
