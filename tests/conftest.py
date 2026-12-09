"""Shared pytest fixtures: an in-memory DuckDB with the schema, a throwaway user, and the 4 test cards.

Test cards come only from tests/fixtures/ (never config/), loaded with strict_labels=True.
"""

from __future__ import annotations

import csv
from pathlib import Path

import duckdb
import pytest

from cc_engine.config_loader import init_schema, load_user_config, register_user, save_config
from cc_engine.control import start_run

ROOT = Path(__file__).resolve().parents[1]
SQL_DIR = ROOT / "sql"
FIXTURES_DIR = ROOT / "tests" / "fixtures"
TEST_USER = "TEST_USER"
OTHER_USER = "OTHER_USER"

CSV_HEADER = ["card_id", "txn_date", "posted_date", "merchant", "description", "amount", "txn_type",
              "txn_ref", "ref_txn_id", "is_emi_converted", "emi_tenure_months"]


@pytest.fixture
def con():
    c = duckdb.connect(":memory:")
    init_schema(c, SQL_DIR)
    yield c
    c.close()


@pytest.fixture
def db(con):
    """Schema + TEST_USER registered with the 4 fixture cards / rules / mappings."""
    register_user(con, TEST_USER, "Test User")
    save_config(con, load_user_config(TEST_USER, FIXTURES_DIR, strict_labels=True))
    return con


@pytest.fixture
def run_id(db):
    return start_run(db, TEST_USER)


def txn(card_id: str, txn_date: str, amount: str, txn_type: str = "PURCHASE", *, merchant: str = "",
        posted_date: str = "", description: str = "", txn_ref: str = "", ref_txn_id: str = "",
        emi: str = "", tenure: str = "") -> list[str]:
    """One CSV data row in CSV_HEADER order."""
    return [card_id, txn_date, posted_date, merchant, description, amount, txn_type, txn_ref, ref_txn_id, emi, tenure]


def write_csv(path: Path, rows: list[list[str]], header: list[str] | None = None) -> Path:
    with path.open("w", encoding="utf-8", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(header or CSV_HEADER)
        w.writerows(rows)
    return path


def fetch_dicts(con: duckdb.DuckDBPyConnection, sql: str, params: list | dict | None = None) -> list[dict]:
    cur = con.execute(sql, params or [])
    cols = [d[0] for d in cur.description]
    return [dict(zip(cols, r)) for r in cur.fetchall()]


def build_all(con: duckdb.DuckDBPyConnection, tmp_path: Path, rows: list[list[str]], *, as_of: str,
              name: str = "stmt.csv", user_id: str = TEST_USER) -> str:
    """Land ``rows`` as one CSV and rebuild silver + gold under a fresh run. Returns the run_id."""
    from datetime import date

    from cc_engine.bronze import ingest_file
    from cc_engine.gold import build_gold
    from cc_engine.silver import build_silver

    run_id = start_run(con, user_id)
    ingest_file(con, user_id, write_csv(tmp_path / name, rows), run_id)
    build_silver(con, user_id, run_id, date.fromisoformat(as_of))
    build_gold(con, user_id, run_id)
    return run_id


def ledger_by_ref(con: duckdb.DuckDBPyConnection, user_id: str = TEST_USER) -> dict[str, dict]:
    """gold_reward_ledger rows keyed by the source txn_ref of the transaction that produced them."""
    rows = fetch_dicts(con, "SELECT s.source_txn_ref AS ref, l.* FROM gold_reward_ledger l"
                            " JOIN silver_transactions s ON s.user_id = l.user_id AND s.txn_id = l.txn_id"
                            " WHERE l.user_id = ?", [user_id])
    out = {r["ref"]: r for r in rows}
    assert len(out) == len(rows), "every test transaction needs a unique txn_ref"
    return out


def snapshot(con: duckdb.DuckDBPyConnection, table: str, order: str, user_id: str = TEST_USER,
             drop: tuple[str, ...] = ("run_id",)) -> list[dict]:
    rows = fetch_dicts(con, f"SELECT * FROM {table} WHERE user_id = ? ORDER BY {order}", [user_id])
    return [{k: v for k, v in r.items() if k not in drop} for r in rows]
