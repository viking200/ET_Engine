"""CSV import: the statement's category column, refunds matched to a purchase of the same file, and refunds the
user adds without an original purchase ("Add anyways" -> is_unlinked_refund)."""

from __future__ import annotations

import io
from datetime import date

import duckdb
import pytest
from fastapi.testclient import TestClient

from cc_engine.api import create_app
from cc_engine.bronze import _read_csv, parse_record
from cc_engine.config_loader import init_schema, load_user_config, missing_columns, register_user, save_config
from cc_engine.control import finish_run, start_run
from cc_engine.pipeline import run_pipeline

from conftest import CSV_HEADER, FIXTURES_DIR, SQL_DIR, TEST_USER, fetch_dicts, snapshot, write_csv

HEADER = CSV_HEADER + ["category", "is_unlinked_refund"]


def row(card: str, d: str, amount: str, txn_type: str = "PURCHASE", *, merchant: str = "", txn_ref: str = "",
        ref: str = "", category: str = "", unlinked: str = "") -> list[str]:
    """One data row in HEADER order."""
    return [card, d, "", merchant, "", amount, txn_type, txn_ref, ref, "", "", category, unlinked]


def run(con, tmp_path, rows, *, as_of="2026-04-30", name="stmt.csv"):
    """Land ``rows`` as one more file of the user's inbox and run the whole pipeline (bronze -> DQ)."""
    inbox = tmp_path / "inbox"
    inbox.mkdir(exist_ok=True)
    write_csv(inbox / name, rows, header=HEADER)
    result = run_pipeline(con, TEST_USER, inbox, as_of=date.fromisoformat(as_of))
    assert result.status in ("SUCCESS", "WARN"), [d for d in result.dq if not d.passed]
    return result


def silver(con) -> dict[str, dict]:
    return {r["source_txn_ref"]: r for r in fetch_dicts(
        con, "SELECT * FROM silver_transactions WHERE user_id = ?", [TEST_USER])}


def ledger(con) -> dict[str, dict]:
    return {r["ref"]: r for r in fetch_dicts(
        con, "SELECT s.source_txn_ref AS ref, l.* FROM gold_reward_ledger l JOIN silver_transactions s"
             " ON s.user_id = l.user_id AND s.txn_id = l.txn_id WHERE l.user_id = ?", [TEST_USER])}


def refunded_by_purchase(con) -> dict[str, int]:
    """Refunds recorded against each purchase, as the API's refundable amount computes it."""
    return dict(con.execute("""
        SELECT p.source_txn_ref, COALESCE(SUM(r.amount_paise), 0)::BIGINT FROM silver_transactions p
        LEFT JOIN silver_transactions r ON r.user_id = p.user_id AND r.txn_type = 'REFUND' AND r.ref_txn_id = p.txn_id
        WHERE p.user_id = ? AND p.txn_type = 'PURCHASE' GROUP BY p.source_txn_ref""", [TEST_USER]).fetchall())


def orphan_check(result):
    return next(d for d in result.dq if d.check_name == "ORPHAN_REFUND")


# --- bronze contract ------------------------------------------------------------------------------------------
def rec(**over) -> dict[str, str]:
    base = dict(zip(HEADER, row("SLICE", "2026-03-06", "250", "REFUND")))
    base.update(over)
    return base


def test_refund_needs_an_original_or_the_explicit_unlinked_flag():
    assert [i.code for i in parse_record(rec())[1]] == ["REFUND_WITHOUT_REF"]
    parsed, issues = parse_record(rec(is_unlinked_refund="true"))
    assert issues == [] and parsed.is_unlinked_refund and parsed.ref_txn_id is None
    assert [i.code for i in parse_record(rec(is_unlinked_refund="true", ref_txn_id="P1"))[1]] == ["BAD_REFUND"]
    assert [i.code for i in parse_record(rec(txn_type="PURCHASE", is_unlinked_refund="Y"))[1]] == ["BAD_REFUND"]
    assert [i.code for i in parse_record(rec(is_unlinked_refund="maybe"))[1]][0] == "BAD_REFUND"


def test_category_is_normalized_and_not_part_of_row_identity():
    plain, _ = parse_record(rec(txn_type="PURCHASE", merchant="Corner Store"))
    tagged, _ = parse_record(rec(txn_type="PURCHASE", merchant="Corner Store", category="  food   &  dining "))
    assert plain.category is None and tagged.category == "FOOD & DINING"
    assert tagged.business_key() == plain.business_key()  # older files keep their row hashes
    assert [i.code for i in parse_record(rec(txn_type="PURCHASE", category="x" * 121))[1]] == ["BAD_CATEGORY"]
    # both header shapes are accepted
    assert _read_csv(",".join(CSV_HEADER).encode() + b"\n", "old.csv")[0] == CSV_HEADER
    assert _read_csv(",".join(HEADER).encode() + b"\n", "new.csv")[0] == HEADER


# --- category ---------------------------------------------------------------------------------------------------
def test_file_category_replaces_other_for_unmapped_merchants_and_mapping_wins(db, tmp_path):
    run(db, tmp_path, [
        row("SLICE", "2026-03-02", "1,000", merchant="Corner Boutique", txn_ref="C1", category="fashion"),
        row("SLICE", "2026-03-03", "2,000", merchant="MYNTRA", txn_ref="C2", category="Groceries"),
        row("SLICE", "2026-03-04", "500", merchant="Corner Cafe", txn_ref="C3"),
    ])
    s = silver(db)
    assert {k: (v["category"], v["merchant_map_id"]) for k, v in s.items()} == {
        "C1": ("FASHION", None),   # the file's category, normalized like cfg match keys
        "C2": ("FASHION", "M002"),  # a merchant mapping always beats the file's category
        "C3": ("OTHER", None),     # no category anywhere
    }
    g = ledger(db)
    assert (g["C1"]["rule_id"], g["C1"]["capped_reward_paise"]) == ("SLICE.FASHION", 5_000)  # category rule applies
    assert (g["C3"]["rule_id"], g["C3"]["capped_reward_paise"]) == ("SLICE.DEFAULT", 1_000)


# --- refunds matched inside one CSV -------------------------------------------------------------------------------
def test_refund_matches_a_purchase_earlier_in_the_same_csv(db, tmp_path):
    # what the import writes for a 02 Dec purchase and a 06 Dec refund picked from the same statement
    result = run(db, tmp_path, [
        row("SLICE", "2026-12-02", "1,000", merchant="Corner Store", txn_ref="csv-aaaa000000000001"),
        row("SLICE", "2026-12-06", "400", "REFUND", merchant="Corner Store", txn_ref="csv-aaaa000000000002",
            ref="csv-aaaa000000000001"),
    ], as_of="2026-12-31")
    s = silver(db)
    assert s["csv-aaaa000000000002"]["ref_txn_id"] == s["csv-aaaa000000000001"]["txn_id"]
    assert not s["csv-aaaa000000000002"]["is_unlinked_refund"]
    g = ledger(db)
    assert g["csv-aaaa000000000001"]["capped_reward_paise"] == 2_000  # 2% of 1,000
    claw = g["csv-aaaa000000000002"]
    assert (claw["entry_type"], claw["ref_txn_id"], claw["capped_reward_paise"]) == (
        "CLAWBACK", s["csv-aaaa000000000001"]["txn_id"], 800)  # 400/1000 of the accrual
    assert refunded_by_purchase(db) == {"csv-aaaa000000000001": 40_000}
    assert orphan_check(result).passed


# --- unlinked refunds ("Add anyways") --------------------------------------------------------------------------------
def test_unlinked_refund_posts_with_standard_clawback_and_touches_no_purchase(db, tmp_path):
    run(db, tmp_path, [
        row("SLICE", "2026-03-02", "1,000", merchant="Corner Store", txn_ref="P1"),
        row("SLICE", "2026-03-05", "2,000", merchant="MYNTRA", txn_ref="P2"),
    ], name="a.csv")
    accruals_before = snapshot(db, "gold_reward_ledger", "ledger_id")
    caps_before = snapshot(db, "gold_cap_usage", "cap_group, cap_window_key")
    refunded_before = refunded_by_purchase(db)

    result = run(db, tmp_path, [row("SLICE", "2026-03-10", "300", "REFUND", merchant="Corner Store", txn_ref="U1",
                                    unlinked="true")], name="b.csv")
    u = silver(db)["U1"]
    assert (u["txn_type"], u["ref_txn_id"], u["is_unlinked_refund"], u["amount_paise"]) == ("REFUND", None, True, 30_000)
    claw = ledger(db)["U1"]
    assert {k: claw[k] for k in ("entry_type", "rule_id", "reward_rate_bps", "eligible_spend_paise", "raw_reward_paise",
                                 "capped_reward_paise", "signed_reward_paise", "cap_status", "ref_txn_id",
                                 "ref_billing_cycle")} == {
        "entry_type": "CLAWBACK", "rule_id": "SLICE.DEFAULT", "reward_rate_bps": 200, "eligible_spend_paise": 30_000,
        "raw_reward_paise": 600, "capped_reward_paise": 600, "signed_reward_paise": -600, "cap_status": "APPLIED",
        "ref_txn_id": None, "ref_billing_cycle": None}
    # no purchase changed: accruals, cap usage and refunded amounts are exactly as before
    assert [r for r in snapshot(db, "gold_reward_ledger", "ledger_id") if r["entry_type"] == "ACCRUAL"] == accruals_before
    assert snapshot(db, "gold_cap_usage", "cap_group, cap_window_key") == caps_before
    assert refunded_by_purchase(db) == refunded_before == {"P1": 0, "P2": 0}
    # the ledger and the statement both carry it: the credit lowers spend, the clawback lowers rewards
    cyc = fetch_dicts(db, "SELECT * FROM gold_cycle_summary WHERE user_id = ? AND card_id = 'SLICE'"
                          " AND billing_cycle = '2026-03'", [TEST_USER])[0]
    assert (cyc["purchases_paise"], cyc["refunds_paise"], cyc["net_spend_paise"]) == (300_000, 30_000, 270_000)
    assert (cyc["rewards_earned_paise"], cyc["rewards_clawed_back_paise"], cyc["net_rewards_paise"]) == (12_000, 600, 11_400)
    assert orphan_check(result).passed and orphan_check(result).failed_rows == 0
    # idempotent: a rebuild with nothing new yields the same silver / gold rows
    before = snapshot(db, "gold_reward_ledger", "ledger_id"), snapshot(db, "silver_transactions", "txn_id")
    run(db, tmp_path, [], name="empty.csv")
    assert (snapshot(db, "gold_reward_ledger", "ledger_id"), snapshot(db, "silver_transactions", "txn_id")) == before


def test_unlinked_refunds_under_a_capped_rule_never_reverse_more_than_the_window_granted(db, tmp_path):
    run(db, tmp_path, [
        row("SLICE", "2026-03-02", "12,000", merchant="MYNTRA", txn_ref="P1"),  # 5% = 600 raw, cap 500 -> 500
        row("SLICE", "2026-03-20", "4,000", "REFUND", merchant="MYNTRA", txn_ref="U1", unlinked="true"),
        row("SLICE", "2026-03-21", "8,000", "REFUND", merchant="MYNTRA", txn_ref="U2", unlinked="true"),
        row("SLICE", "2026-03-22", "100", "REFUND", merchant="MYNTRA", txn_ref="U3", unlinked="true"),
        row("SLICE", "2026-03-23", "100", "REFUND", merchant="HPCL", txn_ref="U4", unlinked="Y"),  # FUEL excluded
    ])
    g = ledger(db)
    assert (g["P1"]["capped_reward_paise"], g["P1"]["cap_status"]) == (50_000, "PARTIAL_CAP")
    assert [(g[k]["raw_reward_paise"], g[k]["capped_reward_paise"], g[k]["cap_status"]) for k in ("U1", "U2", "U3", "U4")] == [
        (20_000, 20_000, "APPLIED"),      # within what the cycle granted
        (40_000, 30_000, "PARTIAL_CAP"),  # bounded by what is left of the 50,000 granted
        (500, 0, "CAPPED"),               # nothing left to reverse in this window
        (0, 0, "EXCLUDED"),
    ]
    assert all(g[k]["cap_window_key"] == "2026-03" for k in ("U1", "U2", "U3"))
    usage = fetch_dicts(db, "SELECT * FROM gold_cap_usage WHERE user_id = ? AND cap_group = 'SLICE_FASHION'", [TEST_USER])
    assert [(u["accrued_paise"], u["clawed_back_paise"], u["used_paise"]) for u in usage] == [(50_000, 0, 50_000)]
    assert refunded_by_purchase(db) == {"P1": 0}


# --- through the API (what the web import uploads) ----------------------------------------------------------------------
def test_api_upload_links_same_file_refund_and_adds_unlinked_refund(tmp_path):
    with TestClient(create_app(":memory:", sql_dir=SQL_DIR, inbox_dir=tmp_path / "inbox")) as c:
        assert c.post("/users", json={"user_id": "alice", "display_name": "Alice"}).status_code == 201
        assert c.post("/users/alice/cards", json={
            "card_id": "C1", "display_name": "My Card", "issuer": "Bank", "cycle_start_day": 1,
            "due_days_after_cycle_end": 15, "reward_unit": "CASHBACK", "unit_value_paise_num": 1,
            "unit_value_paise_den": 1}).status_code == 201
        assert c.post("/users/alice/reward-rules", json={"rule_id": "R", "card_id": "C1", "rule_name": "Base",
                                                         "match_type": "DEFAULT", "reward_rate_bps": 100}).status_code == 201
        buf = io.StringIO()
        import csv
        w = csv.writer(buf)
        w.writerow(HEADER)
        w.writerows([
            ["C1", "2026-12-02", "", "Corner Store", "", "1000", "PURCHASE", "csv-p", "", "", "", "Shopping", ""],
            ["C1", "2026-12-06", "", "Corner Store", "", "400", "REFUND", "csv-r", "csv-p", "", "", "", ""],
            ["C1", "2026-12-06", "", "Unknown credit", "", "250", "REFUND", "csv-u", "", "", "", "", "true"],
        ])
        r = c.post("/users/alice/ingest/csv", files={"file": ("stmt-import.csv", buf.getvalue().encode(), "text/csv")},
                   data={"as_of": "2026-12-31"})
        assert r.status_code == 200, r.text
        assert r.json()["status"] in ("SUCCESS", "WARN")
        txns = {t["source_txn_ref"]: t for t in c.get("/users/alice/silver/transactions").json()["data"]}
        assert txns["csv-p"]["category"] == "SHOPPING"
        assert (txns["csv-p"]["refunded_paise"], txns["csv-p"]["refundable_paise"]) == (40_000, 60_000)  # unlinked not counted
        assert txns["csv-r"]["ref_txn_id"] == txns["csv-p"]["txn_id"]
        assert (txns["csv-u"]["ref_txn_id"], txns["csv-u"]["is_unlinked_refund"]) == (None, True)
        led = {e["txn_id"]: e for e in c.get("/users/alice/gold/reward-ledger").json()["data"]}
        u = led[txns["csv-u"]["txn_id"]]
        assert (u["entry_type"], u["capped_reward_paise"], u["ref_txn_id"]) == ("CLAWBACK", 250, None)  # 1% of 250
        assert u["merchant"] == "UNKNOWN CREDIT"  # named after its own row, not some purchase
        # a refund naming the purchase for more than is left is still refused, unlinked ones never count against it
        buf2 = "\n".join([",".join(HEADER), "C1,2026-12-07,,Corner Store,,700,REFUND,csv-r2,csv-p,,,,"]) + "\n"
        r2 = c.post("/users/alice/ingest/csv", files={"file": ("more.csv", buf2.encode(), "text/csv")},
                    data={"as_of": "2026-12-31"})
        assert r2.status_code == 422 and "600.00 still refundable" in r2.text


def test_linked_refund_shows_the_category_of_its_purchase_and_an_unlinked_one_its_own(tmp_path):
    """A refund entered by hand has no category of its own, and its merchant may be typed another way: wherever it is
    read it is in the category of the purchase it reverses. What is shown changes no reward."""
    with TestClient(create_app(":memory:", sql_dir=SQL_DIR, inbox_dir=tmp_path / "inbox")) as c:
        assert c.post("/users", json={"user_id": "alice", "display_name": "Alice"}).status_code == 201
        assert c.post("/users/alice/cards", json={
            "card_id": "C1", "display_name": "My Card", "issuer": "Bank", "cycle_start_day": 1,
            "due_days_after_cycle_end": 15, "reward_unit": "CASHBACK", "unit_value_paise_num": 1,
            "unit_value_paise_den": 1}).status_code == 201
        for rule in ({"rule_id": "U", "rule_name": "Bills", "match_type": "CATEGORY", "match_value": "UTILITIES",
                      "reward_rate_bps": 500, "is_capped": True, "cap_amount_paise": 100_000,
                      "cap_window_type": "CYCLE", "cap_group": "BILLS"},
                     {"rule_id": "R", "rule_name": "Base", "match_type": "DEFAULT", "reward_rate_bps": 100}):
            r = c.post("/users/alice/reward-rules", json={"card_id": "C1", **rule})
            assert r.status_code == 201, r.text
        statement = "\n".join([
            ",".join(HEADER + ["mcc_code"]),
            "C1,2026-07-01,,Phone Company,,799,PURCHASE,csv-p,,,,Utilities,,4814",
            "C1,2026-07-02,,Phone Company,,50,REFUND,csv-u,,,,,true,",
            "C1,2026-07-03,,Phone Company,,40,REFUND,csv-s,csv-p,,,Shopping,,",  # its own line says something else
        ]) + "\n"
        r = c.post("/users/alice/ingest/csv", files={"file": ("s.csv", statement.encode(), "text/csv")},
                   data={"as_of": "2026-07-31"})
        assert r.status_code == 200, r.text
        r = c.post("/users/alice/transactions", json={
            "card_id": "C1", "txn_date": "2026-07-05", "merchant": "Phone Co Reversal", "amount_paise": 10_000,
            "txn_type": "REFUND", "ref_txn_id": "csv-p", "as_of": "2026-07-31"})
        assert r.status_code == 200, r.text
        manual = r.json()["txn_ref"]
        assert r.json()["transaction"]["category"] == "UTILITIES"  # as the answer to the save has it too

        def look() -> tuple[dict[str, str], dict[str, str]]:
            """The category of each row in the history, and of each in the rewards ledger, by reference."""
            rows = c.get("/users/alice/silver/transactions").json()["data"]
            ref = {t["txn_id"]: t["source_txn_ref"] for t in rows}
            return ({t["source_txn_ref"]: t["category"] for t in rows},
                    {ref[e["txn_id"]]: e["category"] for e in c.get("/users/alice/gold/reward-ledger").json()["data"]})

        want = {"csv-p": "UTILITIES", manual: "UTILITIES", "csv-s": "UTILITIES", "csv-u": "OTHER"}
        assert look() == (want, want)
        only = c.get("/users/alice/silver/transactions", params={"card_id": "C1", "txn_type": "REFUND"}).json()["data"]
        assert {t["source_txn_ref"]: t["category"] for t in only} == {k: v for k, v in want.items() if k != "csv-p"}
        assert {t["merchant_raw"] for t in only} == {"Phone Company", "Phone Co Reversal"}  # the name stays its own
        led = {e["txn_id"]: e for e in c.get("/users/alice/gold/reward-ledger").json()["data"]}
        txns = {t["source_txn_ref"]: t for t in c.get("/users/alice/silver/transactions").json()["data"]}
        # 5% of 799 is 39.95, and 5% of the 40 and the 100 goes back; the unlinked one takes 1% of its own 50
        assert {k: (led[txns[k]["txn_id"]]["rule_id"], led[txns[k]["txn_id"]]["signed_reward_paise"]) for k in want} == {
            "csv-p": ("U", 3_995), "csv-s": ("U", -200), manual: ("U", -500), "csv-u": ("R", -50)}
        (cap,) = c.get("/users/alice/gold/cap-usage").json()["data"]
        assert (cap["categories"], cap["merchants"]) == (["UTILITIES"], ["PHONE COMPANY"])  # nothing was bought in OTHER

        # a mapping of the purchase's merchant takes its refunds along, whatever they are called
        assert c.post("/users/alice/merchant-map", json={
            "map_id": "M1", "match_kind": "EXACT", "merchant_pattern": "phone company", "priority": 10,
            "canonical_merchant": "Phone Company", "category": "Telecom"}).status_code == 201
        assert c.post("/users/alice/pipeline/run", json={"as_of": "2026-07-31"}).status_code == 200
        assert look() == (dict.fromkeys(want, "TELECOM"),) * 2


# --- schema upgrade of an older database file ------------------------------------------------------------------------
_OLD = {
    "02_": [("    category_raw         VARCHAR,                       -- statement's own category (optional; fallback when unmapped)\n", ""),
            ("    is_unlinked_refund_raw VARCHAR,                     -- REFUND explicitly booked without an original purchase\n", "")],
    "03_": [("    is_unlinked_refund  BOOLEAN  NOT NULL DEFAULT FALSE, -- REFUND the user booked without an original purchase\n", ""),
            ("    -- a refund names its purchase, or is explicitly unlinked: never both, never neither\n"
             "    CHECK (txn_type <> 'REFUND' OR (ref_txn_id IS NOT NULL) <> is_unlinked_refund),\n"
             "    CHECK (NOT is_unlinked_refund OR txn_type = 'REFUND'),\n",
             "    CHECK (txn_type <> 'REFUND' OR ref_txn_id IS NOT NULL),\n")],
    "04_": [("    CHECK (entry_type = 'CLAWBACK' OR ref_txn_id IS NULL),\n"
             "    CHECK ((ref_txn_id IS NULL) = (ref_billing_cycle IS NULL)),\n",
             "    CHECK ((entry_type = 'CLAWBACK') = (ref_txn_id IS NOT NULL AND ref_billing_cycle IS NOT NULL)),\n")],
}


def test_older_database_gains_the_columns_keeps_rows_and_accepts_unlinked_refunds(tmp_path):
    old_sql = tmp_path / "old_sql"
    old_sql.mkdir()
    for p in SQL_DIR.glob("[0-9][0-9]_*.sql"):
        text = p.read_text(encoding="utf-8-sig").replace("\r\n", "\n")
        for new, old in _OLD.get(p.name[:3], []):
            assert new in text, (p.name, new)
            text = text.replace(new, old)
        (old_sql / p.name).write_text(text, encoding="utf-8")
    con = duckdb.connect(str(tmp_path / "old.duckdb"))
    for p in sorted(old_sql.glob("*.sql")):
        con.execute(p.read_text(encoding="utf-8"))
    assert {t for t, _ in missing_columns(con)} == {"bronze_transactions", "silver_transactions"}
    register_user(con, TEST_USER, "Test User")
    save_config(con, load_user_config(TEST_USER, FIXTURES_DIR, strict_labels=True))
    # a purchase as the previous version landed it (old bronze / silver shape), plus its accrual
    run_id = start_run(con, TEST_USER)
    con.execute("INSERT INTO ctl_file_ingest (user_id, file_hash, source_file, first_run_id, row_count, ingested_at)"
                " VALUES (?, 'f1', 'a.csv', ?, 1, now())", [TEST_USER, run_id])
    con.execute("INSERT INTO bronze_transactions (user_id, file_hash, source_file, source_row_number, card_id_raw,"
                " txn_date_raw, merchant_raw, amount_raw, txn_type_raw, txn_ref_raw, row_hash, run_id, ingested_at)"
                " VALUES (?, 'f1', 'a.csv', 1, 'SLICE', '2026-03-02', 'Corner Store', '1,000', 'PURCHASE', 'P1', 'h1', ?,"
                " now())", [TEST_USER, run_id])
    con.execute("INSERT INTO silver_billing_cycles VALUES (?, 'SLICE', '2026-03', '2026-03-01', '2026-03-31', '2026-04-15')",
                [TEST_USER])
    con.execute("INSERT INTO silver_transactions (user_id, txn_id, row_hash, card_id, txn_date, billing_cycle, merchant_key,"
                " category, txn_type, amount_paise, source_txn_ref, source_file, run_id) VALUES (?, 'txn_h1', 'h1', 'SLICE',"
                " '2026-03-02', '2026-03', 'CORNER STORE', 'OTHER', 'PURCHASE', 100000, 'P1', 'a.csv', ?)", [TEST_USER, run_id])
    finish_run(con, run_id)
    before = {t: con.execute(f"SELECT count(*) FROM {t}").fetchone()[0]
              for t in ("bronze_transactions", "silver_transactions", "silver_billing_cycles", "cfg_reward_rules")}

    init_schema(con, SQL_DIR)  # as the API / pipeline do on open
    assert missing_columns(con) == []
    assert {t: con.execute(f"SELECT count(*) FROM {t}").fetchone()[0] for t in before} == before
    assert con.execute("SELECT category_raw, is_unlinked_refund_raw FROM bronze_transactions").fetchall() == [(None, None)]
    assert con.execute("SELECT is_unlinked_refund FROM silver_transactions").fetchall() == [(False,)]

    inbox = tmp_path / "inbox"
    inbox.mkdir()
    write_csv(inbox / "b.csv", [row("SLICE", "2026-03-10", "300", "REFUND", merchant="Corner Store", txn_ref="U1",
                                    unlinked="true")], header=HEADER)
    result = run_pipeline(con, TEST_USER, inbox, as_of=date(2026, 4, 30))
    assert result.status in ("SUCCESS", "WARN") and orphan_check(result).passed
    assert con.execute("SELECT is_unlinked_refund, ref_txn_id FROM silver_transactions WHERE source_txn_ref = 'U1'"
                       ).fetchone() == (True, None)
    assert con.execute("SELECT ref_txn_id, capped_reward_paise FROM gold_reward_ledger WHERE entry_type = 'CLAWBACK'"
                       ).fetchall() == [(None, 600)]
    init_schema(con, SQL_DIR)  # second init: no-op
    assert con.execute("SELECT count(*) FROM silver_transactions").fetchone()[0] == 2
    con.close()


# --- re-importing after deletes (the tester's sampleTransactionsTesting_02.csv) ---------------------------------------
SAMPLE_02 = [  # date, merchant, category, type, amount, description
    ("2026-12-01", "FLIPKART", "Electronics", "PURCHASE", "2450.00", "Wireless mechanical keyboard"),
    ("2026-12-03", "Swiggy", "Dining", "PURCHASE", "520.00", "Evening snacks order"),
    ("2026-12-04", "FLIPKART", "Home & Kitchen", "PURCHASE", "3180.00", "Electric kettle and canisters"),
    ("2026-12-06", "FLIPKART", "Electronics", "REFUND", "2450.00", "Return for wireless mechanical keyboard"),
    ("2026-12-07", "Ola Cabs", "Commute", "PURCHASE", "275.50", "Office commute ride"),
    ("2026-12-08", "Jio Fiber", "Bills", "PURCHASE", "1199.00", "Monthly fiber plan"),
    ("2026-12-10", "FLIPKART", "Accessories", "PURCHASE", "1640.00", "Laptop sleeve and mouse"),
    ("2026-12-11", "Zomato", "Dining", "PURCHASE", "785.00", "Weekend dinner"),
    ("2026-12-12", "FLIPKART", "Books", "PURCHASE", "930.00", "Technical reference books"),
    ("2026-12-14", "PVR Cinemas", "Movies", "PURCHASE", "660.00", "Two cinema tickets"),
]
ENGINE = ["card_id", "txn_date", "amount", "txn_type", "posted_date", "merchant", "description", "txn_ref", "ref_txn_id",
          "is_emi_converted", "emi_tenure_months", "category", "is_unlinked_refund"]


def sample_upload(refund: str) -> bytes:
    """What the web import uploads for the sample: refund 'link:<index of its purchase>', 'unlinked' or 'drop'."""
    buf = io.StringIO()
    import csv
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(ENGINE)
    for i, (d, m, cat, t, amt, desc) in enumerate(SAMPLE_02):
        if t == "REFUND" and refund == "drop":
            continue
        link = f"csv-{int(refund[5:]):016x}" if t == "REFUND" and refund.startswith("link:") else ""
        flag = "true" if t == "REFUND" and refund == "unlinked" else ""
        w.writerow(["C1", d, amt, t, "", m, desc, f"csv-{i:016x}", link, "", "", cat, flag])
    return buf.getvalue().encode()


@pytest.fixture
def web(tmp_path):
    with TestClient(create_app(":memory:", sql_dir=SQL_DIR, inbox_dir=tmp_path / "inbox")) as c:
        assert c.post("/users", json={"user_id": "tester", "display_name": "Tester"}).status_code == 201
        assert c.post("/users/tester/cards", json={
            "card_id": "C1", "display_name": "Card", "issuer": "Bank", "cycle_start_day": 1, "due_days_after_cycle_end": 15,
            "reward_unit": "CASHBACK", "unit_value_paise_num": 1, "unit_value_paise_den": 1}).status_code == 201
        assert c.post("/users/tester/reward-rules", json={"rule_id": "R", "card_id": "C1", "rule_name": "Base",
                                                          "match_type": "DEFAULT", "reward_rate_bps": 100}).status_code == 201
        yield c


def web_upload(c, data: bytes, restore: bool = True):
    form = {"as_of": "2026-12-14", **({"restore_deleted": "true"} if restore else {})}
    return c.post("/users/tester/ingest/csv", files={"file": ("stmt-import.csv", data, "text/csv")}, data=form)


def web_txns(c) -> dict[str, dict]:
    return {t["description"]: t for t in c.get("/users/tester/silver/transactions").json()["data"]}


def web_failing(c) -> list[str]:
    return [d["check_name"] for d in c.get("/users/tester/gold/dq-results").json()["failing_checks"]]


def delete_everything(c) -> None:
    txns = c.get("/users/tester/silver/transactions").json()["data"]
    for t in sorted(txns, key=lambda t: t["txn_type"] != "REFUND"):  # refunds before their purchases
        assert c.delete(f"/users/tester/transactions/{t['txn_id']}").status_code == 200
    assert web_txns(c) == {}


def test_case2_reimport_after_delete_restores_the_purchase_and_links_the_refund(web):
    assert web_upload(web, sample_upload("link:2")).json()["status"] in ("SUCCESS", "WARN")
    delete_everything(web)
    # same statement again, refund now linked to the 3,180 purchase: every row comes back, no orphan
    r = web_upload(web, sample_upload("link:2"))
    assert r.status_code == 200 and r.json()["status"] in ("SUCCESS", "WARN"), r.text
    txns = web_txns(web)
    assert len(txns) == 10
    refund, kettle = txns["Return for wireless mechanical keyboard"], txns["Electric kettle and canisters"]
    assert refund["ref_txn_id"] == kettle["txn_id"] and not refund["is_unlinked_refund"]
    assert (kettle["refunded_paise"], kettle["refundable_paise"]) == (245_000, 73_000)  # partial: 3,180 >= 2,450
    assert "ORPHAN_REFUND" not in web_failing(web)


def test_byte_identical_reimport_after_delete_relands_only_the_deleted_rows(web):
    data = sample_upload("link:2")
    web_upload(web, data)
    refund = web_txns(web)["Return for wireless mechanical keyboard"]
    assert web.delete(f"/users/tester/transactions/{refund['txn_id']}").status_code == 200
    assert len(web_txns(web)) == 9
    # without restore (CLI / plain API semantics) a deleted row stays deleted
    assert web_upload(web, data, restore=False).json()["ingest"][0]["status"] == "SKIPPED_DUPLICATE_FILE"
    assert len(web_txns(web)) == 9
    # the web import restores it: only that row is landed again, nothing is duplicated
    r = web_upload(web, data).json()
    assert [(i["status"], i["rows_loaded"]) for i in r["ingest"]] == [("LOADED", 1)]
    assert len(web_txns(web)) == 10 and "ORPHAN_REFUND" not in web_failing(web)
    assert web_upload(web, data).json()["ingest"][0]["status"] == "SKIPPED_DUPLICATE_FILE"  # nothing left to restore


def test_case4_add_anyways_lands_the_whole_batch_even_after_deletes(web):
    web_upload(web, sample_upload("drop"))  # first try: refund left out
    delete_everything(web)
    r = web_upload(web, sample_upload("unlinked"))
    assert r.status_code == 200 and r.json()["status"] in ("SUCCESS", "WARN"), r.text
    txns = web_txns(web)
    assert len(txns) == 10  # 9 purchases + the unlinked refund
    refund = txns["Return for wireless mechanical keyboard"]
    assert (refund["ref_txn_id"], refund["is_unlinked_refund"]) == (None, True)
    assert all(t["refunded_paise"] == 0 for t in txns.values() if t["txn_type"] == "PURCHASE")
    assert "ORPHAN_REFUND" not in web_failing(web)


def test_case3_over_refund_against_a_recorded_purchase_is_refused_and_nothing_is_stored(web):
    web_upload(web, sample_upload("drop"))
    before = web_txns(web)
    r = web_upload(web, sample_upload("link:1"))  # refund 2,450 -> recorded Swiggy purchase of 520
    assert r.status_code == 422
    assert "is more than the ₹520.00 still refundable" in r.json()["detail"][0]
    assert web_txns(web) == before
    # within the bound it goes through (0 < 2,450 <= 2,450)
    assert web_upload(web, sample_upload("link:0")).status_code == 200
    assert web_txns(web)["Return for wireless mechanical keyboard"]["ref_txn_id"] == before["Wireless mechanical keyboard"]["txn_id"]


def test_refund_naming_a_deleted_purchase_is_refused_unless_the_upload_restores_it(web):
    web_upload(web, sample_upload("drop"))
    kettle = web_txns(web)["Electric kettle and canisters"]
    assert web.delete(f"/users/tester/transactions/{kettle['txn_id']}").status_code == 200
    only_refund = b"\n".join(sample_upload("link:2").split(b"\n")[:1] + [l for l in sample_upload("link:2").split(b"\n")
                                                                          if b",REFUND," in l]) + b"\n"
    r = web_upload(web, only_refund)
    assert r.status_code == 422 and "original purchase was deleted" in r.json()["detail"][0]
    assert "ORPHAN_REFUND" not in web_failing(web)  # nothing landed, so no orphan
    assert web_upload(web, sample_upload("link:2")).status_code == 200  # the statement brings the purchase back
    assert web_txns(web)["Return for wireless mechanical keyboard"]["ref_txn_id"] == web_txns(web)["Electric kettle and canisters"]["txn_id"]


def test_stuck_orphan_from_before_clears_when_the_statement_is_imported_again(web, tmp_path):
    web_upload(web, sample_upload("drop"))
    kettle = web_txns(web)["Electric kettle and canisters"]
    web.delete(f"/users/tester/transactions/{kettle['txn_id']}")
    # an orphan as earlier versions let in: a refund naming the deleted purchase, landed without the upload check
    lines = sample_upload("link:2").split(b"\n")
    (tmp_path / "inbox" / "tester" / "zz-old.csv").write_bytes(b"\n".join([lines[0]] + [l for l in lines if b",REFUND," in l]) + b"\n")
    assert web.post("/users/tester/pipeline/run", json={"as_of": "2026-12-14"}).json()["status"] == "DQ_FAILED"
    assert "ORPHAN_REFUND" in web_failing(web)
    # importing the statement again restores the purchase: the refund links, the run passes, the banner has nothing to show
    r = web_upload(web, sample_upload("drop"))
    assert r.json()["status"] in ("SUCCESS", "WARN")
    env = web.get("/users/tester/gold/dq-results").json()
    assert env["dq_failed"] is False and env["failing_checks"] == []