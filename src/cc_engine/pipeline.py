"""End-to-end pipeline for one user: [config import] -> bronze -> silver -> gold -> dq.

    python -m cc_engine.pipeline --user-id <id> --input-dir data/fixtures [--config-dir config]
                                 [--display-name "Name"] [--db data/warehouse/cc_engine.duckdb]
                                 [--as-of YYYY-MM-DD] [--unmapped-warn-bps 2000]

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
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

import duckdb

from .bronze import IngestResult, ingest_dir
from .config_loader import ConfigError, import_config, init_schema, load_user_config, register_user
from .control import finish_run, start_run
from .dq import DEFAULT_UNMAPPED_WARN_BPS, DqResult, gate_status, run_dq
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


def run_pipeline(con: duckdb.DuckDBPyConnection, user_id: str, input_dir: str | Path, *,
                 config_dir: str | Path | None = None, display_name: str | None = None,
                 as_of: date | None = None, unmapped_warn_bps: int = DEFAULT_UNMAPPED_WARN_BPS) -> PipelineResult:
    """Run every layer for ``user_id``. The schema must already exist on ``con`` (see ``init_schema``)."""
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
        result.ingest = ingest_dir(con, user_id, input_dir, run_id)
        result.silver = build_silver(con, user_id, run_id, as_of)
        result.gold = build_gold(con, user_id, run_id)
        result.dq = run_dq(con, user_id, run_id, unmapped_warn_bps=unmapped_warn_bps)
        result.status = gate_status(result.dq)
    except Exception as exc:
        finish_run(con, run_id, status="FAILED", rows_bronze=sum(r.rows_loaded for r in result.ingest),
                   error_message=f"{type(exc).__name__}: {exc}")
        raise PipelineError(f"run {run_id} failed: {type(exc).__name__}: {exc}", run_id) from exc
    finish_run(con, run_id, status=result.status, rows_bronze=sum(r.rows_loaded for r in result.ingest),
               rows_silver=result.silver.loaded, rows_gold=result.gold.rows)
    return result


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
    ap.add_argument("--unmapped-warn-bps", type=int, default=DEFAULT_UNMAPPED_WARN_BPS)
    return ap.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = _parse_args(argv)
    Path(args.db).parent.mkdir(parents=True, exist_ok=True)
    con = duckdb.connect(args.db)
    try:
        init_schema(con, args.sql_dir)
        result = run_pipeline(con, args.user_id, args.input_dir, config_dir=args.config_dir,
                              display_name=args.display_name, as_of=args.as_of,
                              unmapped_warn_bps=args.unmapped_warn_bps)
    except (PipelineError, ConfigError) as exc:
        print(f"status FAILED: {exc}", file=sys.stderr)
        return EXIT_CODES["FAILED"]
    finally:
        con.close()
    print(format_report(result))
    return result.exit_code


if __name__ == "__main__":
    sys.exit(main())
