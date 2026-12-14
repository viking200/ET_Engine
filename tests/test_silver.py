"""Silver: dedup, merchant resolution, conformance rejects, cycle status transitions, is_settled sync."""

from __future__ import annotations

from datetime import date

import pytest

from cc_engine.bronze import ingest_file
from cc_engine.config_loader import load_user_config, register_user, save_config
from cc_engine.control import start_run
from cc_engine.models import CardSpec, UserConfig
from cc_engine.silver import build_silver, refresh_cycle_status

from conftest import FIXTURES_DIR, OTHER_USER, TEST_USER, fetch_dicts, txn, write_csv

D = date.fromisoformat


def _snapshot(con, table, order, drop=()):
    rows = fetch_dicts(con, f"SELECT * FROM {table} WHERE user_id = ? ORDER BY {order}", [TEST_USER])
    return [{k: v for k, v in r.items() if k not in drop} for r in rows]


SILVER_TABLES = {
    "silver_billing_cycles": "card_id, billing_cycle",
    "silver_transactions": "txn_id",
    "silver_emi_schedules": "emi_id, installment_no",
    "silver_cycle_status": "card_id, billing_cycle",
    "silver_rejects": "row_hash",
}


# --- dedup + determinism ---------------------------------------------------------------------
def test_dedup_and_deterministic_rebuild(db, run_id, tmp_path):
    a = [txn("SLICE", "2026-03-05", "1000", merchant="AMAZON"),
         txn("FLIPKART_AXIS", "2026-03-10", "24,000", merchant="FLIPKART", emi="Y", tenure="6"),
         txn("SLICE", "2026-04-03", "500", "PAYMENT")]
    b = [a[2], a[0], txn("SLICE", "2026-03-06", "10", merchant="CAFE")]  # overlapping export
    ingest_file(db, TEST_USER, write_csv(tmp_path / "a.csv", a), run_id)
    ingest_file(db, TEST_USER, write_csv(tmp_path / "b.csv", b), run_id)
    r1 = build_silver(db, TEST_USER, run_id, as_of=D("2026-05-01"))
    assert (r1.bronze_rows, r1.unique_rows, r1.loaded, r1.rejected) == (6, 4, 4, 0)
    assert db.execute("SELECT count(*) - count(DISTINCT row_hash) FROM silver_transactions").fetchone()[0] == 0

    before = {t: _snapshot(db, t, o) for t, o in SILVER_TABLES.items()}
    build_silver(db, TEST_USER, run_id, as_of=D("2026-05-01"))
    assert {t: _snapshot(db, t, o) for t, o in SILVER_TABLES.items()} == before

    # a fresh run over the same bronze differs only in lineage (run_id)
    build_silver(db, TEST_USER, start_run(db, TEST_USER), as_of=D("2026-05-01"))
    for t, o in SILVER_TABLES.items():
        assert _snapshot(db, t, o, drop={"run_id"}) == [{k: v for k, v in r.items() if k != "run_id"} for r in before[t]]


def test_silver_is_user_scoped(db, tmp_path):
    register_user(db, OTHER_USER, "Other")
    save_config(db, load_user_config(OTHER_USER, FIXTURES_DIR))
    rows = [txn("SLICE", "2026-03-05", "1000", merchant="AMAZON")]
    ingest_file(db, OTHER_USER, write_csv(tmp_path / "o.csv", rows), r_other := start_run(db, OTHER_USER))
    build_silver(db, OTHER_USER, r_other, as_of=D("2026-05-01"))
    mine = start_run(db, TEST_USER)
    result = build_silver(db, TEST_USER, mine, as_of=D("2026-05-01"))
    assert result.bronze_rows == 0 and result.loaded == 0
    assert db.execute("SELECT count(*) FROM silver_transactions WHERE user_id = ?", [OTHER_USER]).fetchone()[0] == 1


# --- merchant resolution ---------------------------------------------------------------------
def test_merchant_key_category_and_mcc_from_cfg_merchant_map(db, run_id, tmp_path):
    rows = [
        txn("SLICE", "2026-03-01", "1", merchant="  swiggy   instamart "),  # CONTAINS, whitespace collapsed
        txn("SLICE", "2026-03-01", "2", merchant="Myntra Designs"),         # PREFIX
        txn("SLICE", "2026-03-01", "3", merchant="HPCL PETROL PUMP"),       # PETROL (p20) vs HPCL (p10): HPCL wins
        txn("SLICE", "2026-03-01", "4", merchant="NoBroker RENT"),          # mapped, but mapping has no mcc_code
        txn("SLICE", "2026-03-01", "5", merchant="Corner  Cafe"),           # unmapped
        txn("SLICE", "2026-03-01", "6", "FEE"),                             # blank merchant
    ]
    ingest_file(db, TEST_USER, write_csv(tmp_path / "m.csv", rows), run_id)
    build_silver(db, TEST_USER, run_id, as_of=D("2026-05-01"))
    got = {r["amount_paise"]: (r["merchant_key"], r["category"], r["mcc_code"], r["merchant_map_id"])
           for r in fetch_dicts(db, "SELECT * FROM silver_transactions")}
    assert got == {
        100: ("SWIGGY", "FOOD", "5814", "M005"),
        200: ("MYNTRA", "FASHION", "5651", "M002"),
        300: ("HPCL", "FUEL", "5541", "M014"),
        400: ("RENT_PAYMENT", "RENT", None, "M017"),
        500: ("CORNER CAFE", "OTHER", None, None),
        600: ("UNKNOWN", "OTHER", None, None),
    }
    assert db.execute("SELECT merchant_raw FROM silver_transactions WHERE amount_paise = 100").fetchone()[0] == \
        "  swiggy   instamart "


# --- conformance rejects -----------------------------------------------------------------------
def test_unknown_card_rejected_then_readmitted_after_config_change(db, run_id, tmp_path):
    rows = [txn("NEW_CARD", "2026-03-05", "100", merchant="AMAZON"), txn("SLICE", "2026-03-05", "100")]
    ingest_file(db, TEST_USER, write_csv(tmp_path / "u.csv", rows), run_id)
    r = build_silver(db, TEST_USER, run_id, as_of=D("2026-05-01"))
    assert (r.loaded, r.rejected) == (1, 1)
    assert db.execute("SELECT reason_code FROM silver_rejects").fetchone()[0] == "UNKNOWN_CARD"

    card = CardSpec(card_id="NEW_CARD", display_name="New", issuer="Bank", cycle_start_day=5,
                    due_days_after_cycle_end=20, reward_unit="CASHBACK", unit_value_paise_num=1,
                    unit_value_paise_den=1).bind(TEST_USER)
    save_config(db, UserConfig(user_id=TEST_USER, cards=(card,)))
    r2 = build_silver(db, TEST_USER, start_run(db, TEST_USER), as_of=D("2026-05-01"))
    assert (r2.loaded, r2.rejected) == (2, 0)
    assert db.execute("SELECT billing_cycle FROM silver_transactions WHERE card_id = 'NEW_CARD'").fetchone()[0] == "2026-03"


def test_refund_links_to_original_purchase(db, run_id, tmp_path):
    rows = [
        txn("SLICE", "2026-03-05", "1000", merchant="AJIO", txn_ref="ORD-1"),
        txn("SLICE", "2026-03-20", "400", "REFUND", ref_txn_id="ORD-1"),
        txn("SLICE", "2026-03-21", "50", "REFUND", ref_txn_id="ORD-404"),       # no such purchase
        txn("FLIPKART_AXIS", "2026-03-21", "50", "REFUND", ref_txn_id="ORD-1"),  # ref is on another card
    ]
    ingest_file(db, TEST_USER, write_csv(tmp_path / "r.csv", rows), run_id)
    build_silver(db, TEST_USER, run_id, as_of=D("2026-05-01"))
    (purchase,) = fetch_dicts(db, "SELECT * FROM silver_transactions WHERE txn_type = 'PURCHASE'")
    (refund,) = fetch_dicts(db, "SELECT * FROM silver_transactions WHERE txn_type = 'REFUND'")
    assert refund["ref_txn_id"] == purchase["txn_id"] and refund["amount_paise"] == 40000
    assert sorted(r[0] for r in db.execute("SELECT reason_code FROM silver_rejects").fetchall()) == [
        "REFUND_REF_UNRESOLVED", "REFUND_REF_UNRESOLVED"]


# --- cycle status transitions + is_settled ------------------------------------------------------
@pytest.fixture
def slice_statement(db, run_id, tmp_path):
    # SLICE: calendar-month cycle, due 15 days after cycle end (read from cfg_cards by silver).
    rows = [
        txn("SLICE", "2026-03-05", "1000", merchant="AMAZON"),   # cycle 2026-03
        txn("SLICE", "2026-03-20", "100", "FEE"),                # cycle 2026-03 -> statement 110000
        txn("SLICE", "2026-04-05", "400", "PAYMENT"),
        txn("SLICE", "2026-04-08", "200", merchant="AMAZON"),    # cycle 2026-04
        txn("SLICE", "2026-04-12", "700", "PAYMENT"),
        txn("SLICE", "2026-05-03", "300", "PAYMENT"),            # overpays: 10000 credit left over
    ]
    ingest_file(db, TEST_USER, write_csv(tmp_path / "s.csv", rows), run_id)
    build_silver(db, TEST_USER, run_id, as_of=D("2026-03-20"))
    return db, run_id


def _status(con):
    return {r["billing_cycle"]: (r["status"], r["statement_due_paise"], r["paid_applied_paise"], r["outstanding_paise"])
            for r in fetch_dicts(con, "SELECT * FROM silver_cycle_status WHERE card_id = 'SLICE'")}


def _settled(con):
    return {(str(r["txn_date"]), r["txn_type"]): r["is_settled"]
            for r in fetch_dicts(con, "SELECT txn_date, txn_type, is_settled FROM silver_transactions")}


def test_cycle_status_transitions_open_billed_partial_cleared(slice_statement):
    con, run_id = slice_statement
    assert _status(con)["2026-03"] == ("OPEN", 110000, 0, 110000)
    assert _status(con)["2026-04"] == ("OPEN", 0, 0, 0)  # future cycle: nothing posted yet as of 2026-03-20

    refresh_cycle_status(con, TEST_USER, run_id, D("2026-04-01"))   # statement cut on 2026-03-31
    assert _status(con)["2026-03"] == ("BILLED", 110000, 0, 110000)
    assert _settled(con)[("2026-03-05", "PURCHASE")] is False

    refresh_cycle_status(con, TEST_USER, run_id, D("2026-04-05"))
    assert _status(con)["2026-03"] == ("PARTIAL", 110000, 40000, 70000)
    assert _settled(con)[("2026-04-05", "PAYMENT")] is True
    assert _settled(con)[("2026-04-12", "PAYMENT")] is False         # not posted yet as of 04-05

    refresh_cycle_status(con, TEST_USER, run_id, D("2026-04-12"))
    s = _status(con)
    assert s["2026-03"] == ("CLEARED", 110000, 110000, 0)
    assert s["2026-04"] == ("OPEN", 20000, 0, 20000)                 # payments went to the oldest cycle first
    settled = _settled(con)
    assert settled[("2026-03-05", "PURCHASE")] and settled[("2026-03-20", "FEE")]
    assert settled[("2026-04-08", "PURCHASE")] is False

    refresh_cycle_status(con, TEST_USER, run_id, D("2026-05-01"))
    assert _status(con)["2026-04"] == ("BILLED", 20000, 0, 20000)

    refresh_cycle_status(con, TEST_USER, run_id, D("2026-06-01"))
    s = _status(con)
    assert s["2026-04"] == ("CLEARED", 20000, 20000, 0)
    assert s["2026-05"] == ("CLEARED", 0, 0, 0)                       # zero statement; 10000 credit carried
    assert all(_settled(con).values())


def test_refresh_matches_full_rebuild(slice_statement):
    con, run_id = slice_statement
    refresh_cycle_status(con, TEST_USER, run_id, D("2026-04-05"))
    refreshed = (_status(con), _settled(con))
    build_silver(con, TEST_USER, run_id, as_of=D("2026-04-05"))
    assert (_status(con), _settled(con)) == refreshed


def test_refund_credit_settles_oldest_cycle_first(db, run_id, tmp_path):
    rows = [
        txn("SLICE", "2026-03-05", "1000", merchant="AJIO", txn_ref="A"),
        txn("SLICE", "2026-03-06", "500", merchant="AMAZON"),
        txn("SLICE", "2026-04-02", "1000", "REFUND", ref_txn_id="A"),  # April cycle nets to -100000
    ]
    ingest_file(db, TEST_USER, write_csv(tmp_path / "c.csv", rows), run_id)
    build_silver(db, TEST_USER, run_id, as_of=D("2026-05-01"))
    s = _status(db)
    # April's surplus credit settles March first; credit is not a payment, so March stays BILLED (unpaid)
    assert s["2026-03"] == ("BILLED", 150000, 100000, 50000)
    assert s["2026-04"] == ("CLEARED", 0, 0, 0)
    net = {r["billing_cycle"]: (r["credit_applied_paise"], r["net_due_paise"]) for r in fetch_dicts(
        db, "SELECT * FROM silver_cycle_status WHERE card_id = 'SLICE'")}
    assert net == {"2026-03": (100000, 50000), "2026-04": (0, -100000)}
