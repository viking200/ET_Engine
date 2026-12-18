"""BILLING_QUARTER cap window: statement quarters of 3 billing cycles starting in Mar / Jun / Sep / Dec."""

from __future__ import annotations

from datetime import date

import duckdb
import pytest
from fastapi.testclient import TestClient

from cc_engine.api import create_app
from cc_engine.config_loader import init_schema, lint_config, load_user_config, register_user, save_config, stale_checks
from cc_engine.models import UserConfig
from cc_engine.silver import map_cycle, statement_quarter

from conftest import FIXTURES_DIR, SQL_DIR, TEST_USER, build_all, txn

D = date.fromisoformat
U = "/users/alice"
MERCHANTS = ("FLIPKART", "CLEARTRIP", "MYNTRA")


# --- boundaries (statement on the 5th, so cycles start on the 6th) -----------------------------------
@pytest.mark.parametrize("day,first,last", [
    ("2026-03-05", "2025-12-06", "2026-03-05"),  # before the cutover: still the previous quarter
    ("2026-03-06", "2026-03-06", "2026-06-05"),
    ("2026-06-05", "2026-03-06", "2026-06-05"),
    ("2026-06-06", "2026-06-06", "2026-09-05"),
    ("2026-09-05", "2026-06-06", "2026-09-05"),
    ("2026-09-06", "2026-09-06", "2026-12-05"),
    ("2026-12-05", "2026-09-06", "2026-12-05"),
    ("2026-12-06", "2026-12-06", "2027-03-05"),
    ("2027-01-15", "2026-12-06", "2027-03-05"),
    ("2027-03-05", "2026-12-06", "2027-03-05"),
])
def test_statement_quarter_boundaries(day, first, last):
    cycle = map_cycle(D(day), 6, 20).billing_cycle
    assert statement_quarter(cycle, 6) == (D(first), D(last))


@pytest.mark.parametrize("cycle,start_day,first,last", [
    ("2026-04", 1, "2026-03-01", "2026-05-31"),
    ("2028-01", 1, "2027-12-01", "2028-02-29"),
    ("2026-05", 31, "2026-03-31", "2026-06-29"),  # short months clamp the cycle start
])
def test_statement_quarter_follows_the_cards_cycle_day(cycle, start_day, first, last):
    assert statement_quarter(cycle, start_day) == (D(first), D(last))


# --- through the API ----------------------------------------------------------------------------------
@pytest.fixture
def client(tmp_path):
    app = create_app(":memory:", inbox_dir=tmp_path / "inbox")
    with TestClient(app) as c:
        assert c.post("/users", json={"user_id": "alice", "display_name": "Alice"}).status_code == 201
        card = {"card_id": "C1", "display_name": "Card", "cycle_start_day": 6, "due_days_after_cycle_end": 20}
        assert c.post(f"{U}/cards", json=card).status_code == 201
        for m in MERCHANTS:
            rule = {"rule_id": m, "card_id": "C1", "rule_name": f"{m} quarterly", "match_type": "MERCHANT",
                    "match_value": m, "reward_rate_bps": 1_000, "is_capped": True, "cap_amount_paise": 10_000,
                    "cap_window_type": "BILLING_QUARTER", "cap_group": m}
            res = c.post(f"{U}/reward-rules", json=rule)
            assert res.status_code == 201, res.text
            assert res.json()["lint_warnings"] == [w for w in res.json()["lint_warnings"] if "LABEL_WINDOW" not in w]
        yield c


def buy(client, ref, day, merchant="FLIPKART", amount=80_000, **kw):
    body = {"card_id": "C1", "txn_date": day, "merchant": merchant, "amount_paise": amount, "txn_ref": ref,
            "as_of": "2026-07-01", **kw}
    res = client.post(f"{U}/transactions", json=body)
    assert res.status_code == 200 and res.json()["status"] == "SUCCESS", res.text


def ledger(client):
    refs = {t["txn_id"]: t["source_txn_ref"] for t in client.get(f"{U}/silver/transactions").json()["data"]}
    return {refs[r["txn_id"]]: r for r in client.get(f"{U}/gold/reward-ledger").json()["data"]}


def usage(client):
    return {(r["cap_group"], r["cap_window_key"]): r["used_paise"]
            for r in client.get(f"{U}/gold/cap-usage").json()["data"]}


Q_DEC, Q_MAR, Q_JUN = "2025-12-06..2026-03-05", "2026-03-06..2026-06-05", "2026-06-06..2026-09-05"


def test_cap_resets_on_the_statement_quarter_not_on_first_purchase(client):
    buy(client, "before", "2026-03-05")
    buy(client, "first", "2026-05-20")             # first purchase of the quarter is late in it
    buy(client, "edge", "2026-06-05")              # last day: same bucket, only 2,000 left
    buy(client, "full", "2026-06-05", amount=50_000)
    buy(client, "after", "2026-06-06")             # new quarter, full cap again
    got = {k: (v["cap_window_key"], v["capped_reward_paise"], v["cap_status"]) for k, v in ledger(client).items()}
    assert got == {
        "before": (Q_DEC, 8_000, "APPLIED"), "first": (Q_MAR, 8_000, "APPLIED"), "edge": (Q_MAR, 2_000, "PARTIAL_CAP"),
        "full": (Q_MAR, 0, "CAPPED"), "after": (Q_JUN, 8_000, "APPLIED"),
    }
    assert usage(client) == {("FLIPKART", Q_DEC): 8_000, ("FLIPKART", Q_MAR): 10_000, ("FLIPKART", Q_JUN): 8_000}


def test_quarter_follows_the_billing_cycle_of_the_posting_date(client):
    buy(client, "late", "2026-06-05", posted_date="2026-06-06")
    assert ledger(client)["late"]["cap_window_key"] == Q_JUN


def test_each_merchant_rule_keeps_its_own_quarterly_cap(client):
    for m in MERCHANTS:
        buy(client, f"{m}-1", "2026-04-10", m, 200_000)
    buy(client, "FLIPKART-2", "2026-04-11")
    assert usage(client) == {(m, Q_MAR): 10_000 for m in MERCHANTS}
    led = ledger(client)
    assert [led[f"{m}-1"]["capped_reward_paise"] for m in MERCHANTS] == [10_000] * 3
    assert led["FLIPKART-2"]["cap_status"] == "CAPPED"


def test_refund_frees_room_in_the_original_quarter(client):
    buy(client, "a", "2026-04-10", amount=100_000)
    buy(client, "back", "2026-04-20", amount=50_000, txn_type="REFUND", ref_txn_id="a")
    buy(client, "b", "2026-05-01")
    assert usage(client)[("FLIPKART", Q_MAR)] == 10_000
    assert ledger(client)["b"]["capped_reward_paise"] == 5_000


# --- lint and existing database files -----------------------------------------------------------------
def test_quarter_in_a_rule_name_accepts_either_kind_of_quarter():
    cfg = load_user_config(TEST_USER, FIXTURES_DIR)
    rules = tuple(r.model_copy(update={"cap_window_type": "BILLING_QUARTER"}) if r.cap_window_type == "QUARTER" else r
                  for r in cfg.rules)
    switched = UserConfig(user_id=TEST_USER, cards=cfg.cards, rules=rules, mappings=cfg.mappings)
    assert [i for i in lint_config(switched) if i.code == "LABEL_WINDOW"] == []


def test_database_without_billing_quarter_is_upgraded_keeping_rows(tmp_path):
    old = tmp_path / "old_sql"
    old.mkdir()
    for p in SQL_DIR.glob("[0-9][0-9]_*.sql"):
        text = p.read_text(encoding="utf-8-sig").replace("'BILLING_QUARTER', ", "")
        (old / p.name).write_text(text, encoding="utf-8")
    con = duckdb.connect(str(tmp_path / "old.duckdb"))
    for p in sorted(old.glob("*.sql")):
        con.execute(p.read_text(encoding="utf-8"))
    register_user(con, TEST_USER, "Test User")
    save_config(con, load_user_config(TEST_USER, FIXTURES_DIR))
    build_all(con, tmp_path, [txn("SLICE", "2026-03-02", "1,000", merchant="AMAZON", txn_ref="S1")], as_of="2026-05-01")
    before = con.execute("SELECT * FROM gold_reward_ledger ORDER BY ledger_id").fetchall()
    assert len(stale_checks(con)) == 3

    init_schema(con, SQL_DIR)
    assert stale_checks(con) == []
    assert con.execute("SELECT * FROM gold_reward_ledger ORDER BY ledger_id").fetchall() == before
    con.execute("UPDATE cfg_reward_rules SET cap_window_type = 'BILLING_QUARTER' WHERE is_capped AND rule_id NOT IN"
                " (SELECT rule_id FROM gold_reward_ledger WHERE rule_id IS NOT NULL)")
    assert con.execute("SELECT count(*) FROM cfg_reward_rules WHERE cap_window_type = 'BILLING_QUARTER'").fetchone()[0]
    con.close()
