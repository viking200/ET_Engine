"""Bronze: append-only landing, deterministic row_hash, file-level idempotency, quarantine counts."""

from __future__ import annotations

import pytest

from cc_engine import parsing as p
from cc_engine.bronze import BronzeFileError, ingest_dir, ingest_file
from cc_engine.config_loader import ConfigError, register_user
from cc_engine.control import start_run

from conftest import OTHER_USER, TEST_USER, fetch_dicts, txn, write_csv

GOOD = [
    txn("SLICE", "2026-03-05", "1,299.00", merchant="Myntra", txn_ref="R1"),
    txn("SLICE", "05/03/2026", "₹ 49.5", merchant="  swiggy   instamart "),
    txn("SLICE", "2026-03-06", "500", "REFUND", ref_txn_id="R1"),
    txn("FLIPKART_AXIS", "2026-03-10", "24,000", merchant="Flipkart", emi="Y", tenure="6"),
]


def _count(con, table, user=TEST_USER):
    return con.execute(f"SELECT count(*) FROM {table} WHERE user_id = ?", [user]).fetchone()[0]


# --- parsers ------------------------------------------------------------------------------------
@pytest.mark.parametrize("raw, paise", [
    ("1299", 129900), ("1,299.00", 129900), ("12,34,567.89", 123456789), ("1,234,567.8", 123456780),
    ("₹ 49.5", 4950), ("INR 0.01", 1), ("Rs. 10", 1000), (" 7.05 ", 705),
    ("10000000000.00", 10**12), ("0" * 5000 + "7", 700),  # the limit itself; leading zeros are not length
])
def test_amount_parser_exact_integer_paise(raw, paise):
    got = p.parse_amount_paise(raw)
    assert got == paise and type(got) is int


@pytest.mark.parametrize("raw", ["", "abc", "-100", "0", "0.00", "1.005", "12,34", "1,23,4567", "1e3", "1.2.3",
                                 "10000000000.01", "10000000001", "99999999999999999999", "9" * 5000])
def test_amount_parser_rejects(raw):
    with pytest.raises(p.ParseError) as exc:
        p.parse_amount_paise(raw)
    assert exc.value.code == "BAD_AMOUNT"


@pytest.mark.parametrize("raw, iso", [("2024-02-29", "2024-02-29"), ("29-02-2024", "2024-02-29"),
                                      ("29/02/2024", "2024-02-29"), ("1970-01-01", "1970-01-01"),
                                      ("31/12/2099", "2099-12-31")])
def test_date_parser(raw, iso):
    assert p.parse_date(raw).isoformat() == iso


@pytest.mark.parametrize("raw", ["2023-02-29", "31/04/2026", "2026/03/05", "03-05-26", "March 5",
                                 "0001-01-01", "1969-12-31", "01/01/2100", "9999-12-31"])
def test_date_parser_rejects(raw):
    with pytest.raises(p.ParseError) as exc:
        p.parse_date(raw)
    assert exc.value.code == "BAD_DATE"


def test_tenure_parser_bounds():
    assert p.parse_optional_positive_int("0012") == 12 and p.parse_optional_positive_int("2147483647") == p.INT32_MAX
    for raw in ("0", "-3", "2147483648", "9" * 5000):
        with pytest.raises(p.ParseError) as exc:
            p.parse_optional_positive_int(raw)
        assert exc.value.code == "BAD_EMI"


def test_text_check_refuses_nul_only():
    for ok in (None, "", "Café ₹ \t x"):
        p.check_text(ok)
    with pytest.raises(p.ParseError) as exc:
        p.check_text("a\x00b", "merchant")
    assert exc.value.code == "BAD_TEXT" and "merchant" in str(exc.value)


# --- landing ------------------------------------------------------------------------------------
def test_ingest_lands_raw_strings_and_records_run(db, run_id, tmp_path):
    f = write_csv(tmp_path / "stmt.csv", GOOD)
    r = ingest_file(db, TEST_USER, f, run_id)
    assert (r.status, r.rows_read, r.rows_loaded, r.rows_quarantined, r.rows_duplicate) == ("LOADED", 4, 4, 0, 0)
    rows = fetch_dicts(db, "SELECT * FROM bronze_transactions ORDER BY source_row_number")
    assert [x["amount_raw"] for x in rows] == ["1,299.00", "₹ 49.5", "500", "24,000"]  # verbatim, unparsed
    assert rows[1]["merchant_raw"] == "  swiggy   instamart "
    assert all(len(x["row_hash"]) == 64 and x["run_id"] == run_id for x in rows)
    (ing,) = fetch_dicts(db, "SELECT * FROM bronze_ingestion_runs")
    assert (ing["status"], ing["rows_read"], ing["rows_loaded"]) == ("LOADED", 4, 4)
    assert _count(db, "ctl_file_ingest") == 1


def test_reingesting_same_file_is_a_recorded_noop(db, run_id, tmp_path):
    f = write_csv(tmp_path / "stmt.csv", GOOD)
    ingest_file(db, TEST_USER, f, run_id)
    copy = tmp_path / "renamed_copy.csv"
    copy.write_bytes(f.read_bytes())
    again = ingest_file(db, TEST_USER, copy, start_run(db, TEST_USER))
    assert (again.status, again.rows_read, again.rows_loaded) == ("SKIPPED_DUPLICATE_FILE", 0, 0)
    assert _count(db, "bronze_transactions") == 4
    assert [r[0] for r in db.execute("SELECT status FROM bronze_ingestion_runs ORDER BY started_at").fetchall()] == [
        "LOADED", "SKIPPED_DUPLICATE_FILE"]


def test_row_hash_is_deterministic_and_overlap_is_counted(db, run_id, tmp_path):
    a = write_csv(tmp_path / "a.csv", GOOD[:3])
    # Overlapping export: different file bytes (reordered, extra row, reformatted amount and date),
    # same business content for the 3 shared rows.
    b_rows = [GOOD[3], txn("SLICE", "2026-03-05", "1299", merchant="MYNTRA", txn_ref="R1"),
              txn("SLICE", "2026-03-05", "49.50", merchant="Swiggy Instamart"), GOOD[2]]
    b = write_csv(tmp_path / "b.csv", b_rows)
    ingest_file(db, TEST_USER, a, run_id)
    rb = ingest_file(db, TEST_USER, b, run_id)
    assert (rb.rows_loaded, rb.rows_duplicate) == (4, 3)
    hashes = db.execute("SELECT source_file, row_hash FROM bronze_transactions").fetchall()
    assert len({h for _, h in hashes}) == 4  # 7 bronze rows, 4 distinct business rows
    assert _count(db, "bronze_transactions") == 7  # bronze stays append-only; silver dedups


def test_identical_rows_in_one_file_stay_distinct(db, run_id, tmp_path):
    coffee = txn("SLICE", "2026-03-05", "180", merchant="CAFE")
    r = ingest_file(db, TEST_USER, write_csv(tmp_path / "x.csv", [coffee, coffee]), run_id)
    assert r.rows_loaded == 2 and r.rows_duplicate == 0
    assert db.execute("SELECT count(DISTINCT row_hash) FROM bronze_transactions").fetchone()[0] == 2
    # ...and a later export containing the same two coffees adds no new business rows
    r2 = ingest_file(db, TEST_USER, write_csv(tmp_path / "y.csv", [coffee, coffee, coffee]), run_id)
    assert r2.rows_duplicate == 2
    assert db.execute("SELECT count(DISTINCT row_hash) FROM bronze_transactions").fetchone()[0] == 3


def test_quarantine_counts_and_reasons(db, run_id, tmp_path):
    rows = GOOD[:1] + [
        txn("SLICE", "2026-02-30", "100"),                                    # BAD_DATE
        txn("SLICE", "2026-03-05", "12.345"),                                 # BAD_AMOUNT
        txn("SLICE", "2026-03-05", "-100"),                                   # BAD_AMOUNT
        txn("", "2026-03-05", "100"),                                         # MISSING_REQUIRED
        txn("SLICE", "2026-03-05", "100", "CHARGEBACK"),                      # BAD_TXN_TYPE
        txn("SLICE", "2026-03-05", "100", "REFUND"),                          # REFUND_WITHOUT_REF
        txn("SLICE", "2026-03-05", "100", "PAYMENT", emi="Y", tenure="3"),    # BAD_EMI (EMI on payment)
        txn("SLICE", "2026-03-05", "100", emi="Y"),                           # BAD_EMI (no tenure)
        txn("SLICE", "2026-03-05", "100", emi="maybe", tenure="3"),           # BAD_EMI (flag)
        txn("SLICE", "2026-03-05", "100", posted_date="2026-03-01"),          # BAD_DATE (posted < txn)
        txn("SLICE", "2026-03-05", "100", ref_txn_id="R9"),                   # UNEXPECTED_REF
        ["SLICE", "2026-03-05", "100"],                                       # FIELD_COUNT
    ]
    r = ingest_file(db, TEST_USER, write_csv(tmp_path / "bad.csv", rows), run_id)
    assert (r.rows_read, r.rows_loaded, r.rows_quarantined) == (13, 1, 12)
    reasons = [x[0] for x in db.execute("SELECT reason_code FROM bronze_quarantine ORDER BY source_row_number").fetchall()]
    assert reasons == ["BAD_DATE", "BAD_AMOUNT", "BAD_AMOUNT", "MISSING_REQUIRED", "BAD_TXN_TYPE",
                       "REFUND_WITHOUT_REF", "BAD_EMI", "BAD_EMI", "BAD_EMI", "BAD_DATE", "UNEXPECTED_REF",
                       "FIELD_COUNT"]
    (ing,) = fetch_dicts(db, "SELECT * FROM bronze_ingestion_runs")
    assert (ing["rows_read"], ing["rows_loaded"], ing["rows_quarantined"]) == (13, 1, 12)
    raw = db.execute("SELECT raw_record FROM bronze_quarantine WHERE reason_code = 'FIELD_COUNT'").fetchone()[0]
    assert raw == '["SLICE", "2026-03-05", "100"]'


def test_negative_amounts_only_as_refunds(db, run_id, tmp_path):
    rows = [
        txn("SLICE", "2026-03-06", "500", "REFUND", ref_txn_id="R1"),
        txn("SLICE", "2026-03-06", "-500", "PURCHASE", ref_txn_id="R1"),   # reversal == the refund above
        txn("SLICE", "2026-03-06", "-500", "REFUND", ref_txn_id="R1", merchant="X"),
        txn("SLICE", "2026-03-06", "-500", "FEE"),
        txn("SLICE", "2026-03-06", "-500", "PAYMENT"),
    ]
    r = ingest_file(db, TEST_USER, write_csv(tmp_path / "neg.csv", rows), run_id)
    assert (r.rows_loaded, r.rows_quarantined) == (3, 2)
    hashes = [h for (h,) in db.execute("SELECT row_hash FROM bronze_transactions ORDER BY source_row_number").fetchall()]
    assert hashes[0] != hashes[1]       # identical business rows in ONE file stay distinct (occurrence 1 vs 2)
    other = write_csv(tmp_path / "pos.csv", [txn("SLICE", "2026-03-06", "-500", "PURCHASE", ref_txn_id="R1")])
    assert ingest_file(db, TEST_USER, other, run_id).rows_duplicate == 1   # same business row as the REFUND
    assert p.parse_signed_amount_paise("-1,299.50") == -129950 and p.parse_signed_amount_paise("7") == 700


@pytest.mark.parametrize("header, msg", [
    (["card_id", "txn_date", "amount"], "missing required columns ['txn_type']"),
    (["card_id", "txn_date", "amount", "txn_type", "mcc"], "unknown columns ['mcc']"),
    (["card_id", "txn_date", "amount", "txn_type", "AMOUNT"], "duplicate columns ['amount']"),
])
def test_bad_header_rejects_whole_file_and_writes_nothing(db, run_id, tmp_path, header, msg):
    f = write_csv(tmp_path / "h.csv", [["SLICE", "2026-03-05", "1", "PURCHASE", "x"][: len(header)]], header=header)
    with pytest.raises(BronzeFileError, match=msg.replace("[", r"\[").replace("]", r"\]")):
        ingest_file(db, TEST_USER, f, run_id)
    for t in ("bronze_transactions", "bronze_quarantine", "ctl_file_ingest", "bronze_ingestion_runs"):
        assert _count(db, t) == 0


def test_minimal_header_and_header_case_insensitive(db, run_id, tmp_path):
    f = write_csv(tmp_path / "m.csv", [["SLICE", "2026-03-05", "10", "purchase"]],
                  header=["Card_ID", "TXN_DATE", "Amount", "txn_type"])
    r = ingest_file(db, TEST_USER, f, run_id)
    assert r.rows_loaded == 1


def test_user_scoping(db, tmp_path):
    register_user(db, OTHER_USER, "Other")
    f = write_csv(tmp_path / "s.csv", GOOD)
    ingest_file(db, TEST_USER, f, start_run(db, TEST_USER))
    r = ingest_file(db, OTHER_USER, f, start_run(db, OTHER_USER))  # same bytes, other user: not a duplicate
    assert r.status == "LOADED" and r.rows_duplicate == 0
    mine = {h for (h,) in db.execute("SELECT row_hash FROM bronze_transactions WHERE user_id = ?", [TEST_USER]).fetchall()}
    theirs = {h for (h,) in db.execute("SELECT row_hash FROM bronze_transactions WHERE user_id = ?", [OTHER_USER]).fetchall()}
    assert len(mine) == len(theirs) == 4 and mine.isdisjoint(theirs)


def test_run_must_belong_to_user(db, tmp_path):
    register_user(db, OTHER_USER, "Other")
    foreign_run = start_run(db, OTHER_USER)
    with pytest.raises(ConfigError, match="belongs to another user"):
        ingest_file(db, TEST_USER, write_csv(tmp_path / "s.csv", GOOD), foreign_run)


def test_ingest_dir_is_ordered_and_idempotent(db, run_id, tmp_path):
    write_csv(tmp_path / "02.csv", GOOD[2:])
    write_csv(tmp_path / "01.csv", GOOD[:2])
    first = ingest_dir(db, TEST_USER, tmp_path, run_id)
    assert [r.source_file for r in first] == ["01.csv", "02.csv"]
    second = ingest_dir(db, TEST_USER, tmp_path, start_run(db, TEST_USER))
    assert {r.status for r in second} == {"SKIPPED_DUPLICATE_FILE"}
    assert _count(db, "bronze_transactions") == 4
