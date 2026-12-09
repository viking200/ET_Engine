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


def fetch_dicts(con: duckdb.DuckDBPyConnection, sql: str, params: list | None = None) -> list[dict]:
    cur = con.execute(sql, params or [])
    cols = [d[0] for d in cur.description]
    return [dict(zip(cols, r)) for r in cur.fetchall()]
