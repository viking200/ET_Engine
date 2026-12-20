"""Pipeline run bookkeeping (ctl_pipeline_runs). Every bronze/silver write is attributed to a run_id.
Also home of ``insert_rows``, the batched insert all layers share."""

from __future__ import annotations

import hashlib
import uuid
from collections.abc import Sequence
from datetime import datetime, timezone

import duckdb

from .config_loader import ConfigError, read_config

INSERT_BATCH_ROWS = 10_000  # bounds the column lists built for one INSERT statement


def utc_now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def insert_rows(con: duckdb.DuckDBPyConnection, into: str, rows: Sequence[Sequence[object]],
                on_conflict: str = "") -> None:
    """INSERT ``rows``, in order, INTO ``into`` ('table' or 'table (col, ...)'), one statement per batch.

    DuckDB's ``executemany`` runs one statement per row; here every column travels as one list that ``unnest`` turns
    back into rows. Keys and checks are enforced as usual. The caller owns the transaction, so a failing batch takes
    the earlier ones with it. ``into`` and ``on_conflict`` are SQL text: never pass user input."""
    for i in range(0, len(rows), INSERT_BATCH_ROWS):
        columns = [list(c) for c in zip(*rows[i:i + INSERT_BATCH_ROWS], strict=True)]
        con.execute(f"INSERT INTO {into} SELECT {', '.join(['unnest(?)'] * len(columns))} {on_conflict}", columns)


def config_hash(con: duckdb.DuckDBPyConnection, user_id: str) -> str:
    """sha256 of the user's canonical cfg_* content: identical config -> identical hash."""
    cfg = read_config(con, user_id)
    return hashlib.sha256(cfg.model_dump_json().encode("utf-8")).hexdigest()


def start_run(con: duckdb.DuckDBPyConnection, user_id: str) -> str:
    if not con.execute("SELECT 1 FROM users WHERE user_id = ?", [user_id]).fetchone():
        raise ConfigError(f"user {user_id!r} is not registered")
    run_id = uuid.uuid4().hex
    con.execute(
        "INSERT INTO ctl_pipeline_runs (run_id, user_id, started_at, status, config_hash) VALUES (?, ?, ?, 'RUNNING', ?)",
        [run_id, user_id, utc_now(), config_hash(con, user_id)],
    )
    return run_id


def finish_run(con: duckdb.DuckDBPyConnection, run_id: str, *, status: str = "SUCCESS",
               rows_bronze: int = 0, rows_silver: int = 0, rows_gold: int = 0,
               error_message: str | None = None) -> None:
    con.execute(
        "UPDATE ctl_pipeline_runs SET finished_at = ?, status = ?, rows_bronze = ?, rows_silver = ?, rows_gold = ?,"
        " error_message = ? WHERE run_id = ?",
        [utc_now(), status, rows_bronze, rows_silver, rows_gold, error_message, run_id],
    )


def require_run(con: duckdb.DuckDBPyConnection, user_id: str, run_id: str) -> None:
    """The run must exist, belong to ``user_id`` and still be RUNNING."""
    row = con.execute("SELECT user_id, status FROM ctl_pipeline_runs WHERE run_id = ?", [run_id]).fetchone()
    if row is None:
        raise ConfigError(f"run {run_id!r} does not exist")
    if row[0] != user_id:
        raise ConfigError(f"run {run_id!r} belongs to another user")
    if row[1] != "RUNNING":
        raise ConfigError(f"run {run_id!r} is {row[1]}, not RUNNING")
