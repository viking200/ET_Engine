"""End-to-end pipeline (config import -> bronze -> silver -> gold -> dq): run status, DQ gates, re-run
idempotency, incremental == from-scratch, user isolation, and the CLI."""

from __future__ import annotations

import shutil
from datetime import date

import duckdb
import pytest

from cc_engine import pipeline as pl
from cc_engine.config_loader import init_schema
from cc_engine.control import start_run
from cc_engine.dq import gate_status, run_dq
from cc_engine.pipeline import PipelineError, main, run_pipeline

from conftest import FIXTURES_DIR, SQL_DIR, fetch_dicts, snapshot, txn, write_csv

USER = "PIPE_USER"
AS_OF = date(2026, 6, 1)


def buy(card, d, amount, merchant, ref, **kw):
    return txn(card, d, amount, merchant=merchant, txn_ref=ref, **kw)


STATEMENT_1 = [
    buy("SLICE", "2026-03-05", "6,000", "Myntra", "S-M1"),
    buy("SLICE", "2026-03-06", "5,000", "AJIO", "S-A1"),                       # PARTIAL_CAP
    txn("SLICE", "2026-04-05", "11,000", "PAYMENT", txn_ref="S-P1"),           # clears March
    buy("FLIPKART_AXIS", "2026-01-15", "60,000", "Flipkart", "F-1"),
    buy("FLIPKART_AXIS", "2026-02-10", "30,000", "MYNTRA", "F-2"),             # pooled cap boundary
    buy("FLIPKART_AXIS", "2026-01-20", "24,000", "Flipkart", "F-EMI", emi="Y", tenure="6"),
    txn("FLIPKART_AXIS", "2026-01-25", "500", "FEE", txn_ref="F-FEE"),
    buy("AURORA_TRAVEL", "2026-03-12", "40,000", "MakeMyTrip", "A-1"),
    buy("AURORA_TRAVEL", "2026-03-14", "20,000", "IndiGo", "A-2"),             # month cap boundary
    buy("NOVA_CASHBACK", "2026-03-20", "3,000", "BigBasket", "N-1"),
    buy("NOVA_CASHBACK", "2026-03-24", "2,000", "Blinkit", "N-2"),             # cycle cap boundary
]
STATEMENT_2 = [
    txn("SLICE", "2026-05-10", "1,000", "REFUND", ref_txn_id="S-M1", txn_ref="S-R1"),   # cross-cycle, cleared
    txn("FLIPKART_AXIS", "2026-03-01", "-10,000", "PURCHASE", ref_txn_id="F-1", txn_ref="F-R1"),
    buy("NOVA_CASHBACK", "2026-04-02", "500", "Netflix", "N-3"),
]

SILVER_GOLD = {
    "silver_billing_cycles": "card_id, billing_cycle",
    "silver_transactions": "txn_id",
    "silver_emi_schedules": "emi_id, installment_no",
    "silver_cycle_status": "card_id, billing_cycle",
    "silver_rejects": "row_hash",
    "gold_reward_ledger": "ledger_id",
    "gold_cap_usage": "card_id, cap_group, cap_window_key",
    "gold_cycle_summary": "card_id, billing_cycle",
}


@pytest.fixture
def con():
    c = duckdb.connect(":memory:")
    init_schema(c, SQL_DIR)
    yield c
    c.close()


@pytest.fixture
def inbox(tmp_path):
    d = tmp_path / "inbox"
    d.mkdir()
    write_csv(d / "01_statement.csv", STATEMENT_1)
    write_csv(d / "02_statement.csv", STATEMENT_2)
    return d


def _run(con, input_dir, user=USER, **kw):
    kw.setdefault("config_dir", FIXTURES_DIR)
    kw.setdefault("display_name", f"Pipeline User {user}")  # profile names are unique (case-insensitive)
    kw.setdefault("as_of", AS_OF)
    return run_pipeline(con, user, input_dir, **kw)


def _state(con, user=USER):
    return {t: snapshot(con, t, o, user_id=user) for t, o in SILVER_GOLD.items()}


def _dq(result):
    return {d.check_name: d for d in result.dq}


# --- happy path ----------------------------------------------------------------------------------
def test_full_run_all_four_cards_success(con, inbox):
    r = _run(con, inbox)
    assert r.status == "SUCCESS" and r.exit_code == 0
    assert r.config_import == {"cards": 4, "rules": 22, "mappings": 20, "unchanged": 0}
    assert all(d.passed for d in r.dq) and len(r.dq) == 8
    assert (r.silver.loaded, r.silver.rejected, r.gold.accruals, r.gold.clawbacks) == (14, 0, 10, 2)
    run = fetch_dicts(con, "SELECT * FROM ctl_pipeline_runs WHERE run_id = ?", [r.run_id])[0]
    assert (run["status"], run["rows_bronze"], run["rows_silver"], run["rows_gold"]) == (
        "SUCCESS", 14, 14, r.gold.rows)
    assert run["finished_at"] is not None and run["error_message"] is None
    statuses = {x[0]: x[1] for x in con.execute(
        "SELECT card_id, list(DISTINCT cap_status ORDER BY cap_status) FROM gold_reward_ledger"
        " WHERE entry_type = 'ACCRUAL' GROUP BY card_id").fetchall()}
    assert set(statuses) == {"SLICE", "FLIPKART_AXIS", "AURORA_TRAVEL", "NOVA_CASHBACK"}
    assert all("PARTIAL_CAP" in s for s in statuses.values())
    assert con.execute("SELECT count(*) FROM gold_dq_results WHERE run_id = ?", [r.run_id]).fetchone()[0] == 8
    report = pl.format_report(r)
    assert "status SUCCESS" in report and "[FAIL]" not in report


# --- idempotency -------------------------------------------------------------------------------
def test_rerun_on_same_inputs_changes_nothing_but_lineage(con, inbox):
    first = _run(con, inbox)
    before = _state(con)
    second = _run(con, inbox)
    assert second.status == "SUCCESS"
    assert second.config_import == {"cards": 0, "rules": 0, "mappings": 0, "unchanged": 46}
    assert [i.status for i in second.ingest] == ["SKIPPED_DUPLICATE_FILE"] * 2
    assert _state(con) == before
    for table, key in (("silver_transactions", "txn_id"), ("gold_reward_ledger", "ledger_id"),
                       ("gold_cycle_summary", "card_id || billing_cycle")):
        total, distinct = con.execute(f"SELECT count(*), count(DISTINCT {key}) FROM {table}").fetchone()
        assert total == distinct
    assert con.execute("SELECT count(*) FROM bronze_transactions").fetchone()[0] == 14
    assert [s for (s,) in con.execute("SELECT status FROM ctl_pipeline_runs ORDER BY started_at").fetchall()] == [
        "SUCCESS", "SUCCESS"]
    assert {x for (x,) in con.execute("SELECT DISTINCT run_id FROM gold_reward_ledger").fetchall()} == {second.run_id}
    assert first.run_id != second.run_id


def test_overlapping_export_adds_no_duplicates(con, inbox, tmp_path):
    _run(con, inbox)
    before = _state(con)
    overlap = [buy("SLICE", "05/03/2026", "6000.00", "MYNTRA", "S-M1"),       # same rows, reformatted
               buy("NOVA_CASHBACK", "2026-03-20", "3000", "BIGBASKET", "N-1")]
    write_csv(inbox / "03_overlap.csv", overlap)
    r = _run(con, inbox)
    assert r.status == "SUCCESS"
    loaded = [i for i in r.ingest if i.status == "LOADED"]
    assert [(i.rows_loaded, i.rows_duplicate) for i in loaded] == [(2, 2)]
    after = _state(con)
    assert after == before   # silver/gold identical: the overlap was deduplicated by row_hash
    assert _dq(r)["DUPLICATE_TXN"].passed


def test_incremental_runs_equal_one_run_from_scratch(con, tmp_path):
    a, b = tmp_path / "a", tmp_path / "b"
    a.mkdir(), b.mkdir()
    write_csv(a / "01_statement.csv", STATEMENT_1)
    _run(con, a)
    write_csv(a / "02_statement.csv", STATEMENT_2)
    _run(con, a)
    incremental = _state(con)

    scratch = duckdb.connect(":memory:")
    init_schema(scratch, SQL_DIR)
    shutil.copy(a / "01_statement.csv", b / "01_statement.csv")
    shutil.copy(a / "02_statement.csv", b / "02_statement.csv")
    _run(scratch, b)
    assert _state(scratch) == incremental
    scratch.close()


def test_users_are_isolated(con, inbox):
    _run(con, inbox)
    mine = _state(con)
    r = _run(con, inbox, user="SECOND_USER")
    assert r.status == "SUCCESS" and [i.status for i in r.ingest] == ["LOADED", "LOADED"]
    assert _state(con) == mine
    theirs = _state(con, "SECOND_USER")
    assert {t: len(v) for t, v in theirs.items()} == {t: len(v) for t, v in mine.items()}


# --- DQ gates ------------------------------------------------------------------------------------
def test_orphan_refund_fails_the_gate(con, tmp_path):
    write_csv(tmp_path / "x.csv", STATEMENT_1 + [
        txn("SLICE", "2026-04-10", "100", "REFUND", ref_txn_id="NO-SUCH-PURCHASE", txn_ref="ORPHAN")])
    r = _run(con, tmp_path)
    dq = _dq(r)
    assert r.status == "DQ_FAILED" and r.exit_code == 2
    assert not dq["ORPHAN_REFUND"].passed and dq["ORPHAN_REFUND"].failed_rows == 1
    assert "rejected_unlinked_refunds=1" in dq["ORPHAN_REFUND"].detail
    assert con.execute("SELECT status FROM ctl_pipeline_runs WHERE run_id = ?", [r.run_id]).fetchone()[0] == "DQ_FAILED"
    assert con.execute("SELECT count(*) FROM gold_reward_ledger").fetchone()[0] > 0   # written, but flagged


def test_duplicate_source_reference_fails_the_gate(con, tmp_path):
    # the same bank reference exported twice with different posting dates (pending vs posted)
    write_csv(tmp_path / "x.csv", [buy("SLICE", "2026-03-05", "100", "AMAZON", "DUP-1"),
                                   buy("SLICE", "2026-03-05", "100", "AMAZON", "DUP-1", posted_date="2026-03-06")])
    r = _run(con, tmp_path)
    dq = _dq(r)
    assert r.status == "DQ_FAILED"
    assert not dq["DUPLICATE_TXN"].passed and "duplicate_source_txn_ref=1" in dq["DUPLICATE_TXN"].detail


def test_unmapped_merchant_rate_warns_and_threshold_is_configurable(con, tmp_path):
    write_csv(tmp_path / "x.csv", [buy("SLICE", "2026-03-05", "100", "AMAZON", "U1"),
                                   buy("SLICE", "2026-03-05", "100", "Corner Cafe", "U2"),
                                   buy("SLICE", "2026-03-05", "100", "NoBroker RENT", "U3"),   # mapped, no MCC
                                   buy("SLICE", "2026-03-05", "100", "Local Kirana", "U4")])
    r = _run(con, tmp_path)
    d = _dq(r)["UNMAPPED_MERCHANT_RATE"]
    assert r.status == "WARN" and r.exit_code == 0
    assert (d.passed, d.checked_rows, d.failed_rows, d.metric_bps, d.threshold_bps) == (False, 4, 3, 7500, 2000)
    relaxed = _run(con, tmp_path, unmapped_warn_bps=7500)
    assert relaxed.status == "SUCCESS"


def test_quarantined_rows_warn(con, tmp_path):
    write_csv(tmp_path / "x.csv", STATEMENT_1 + [txn("SLICE", "2026-13-01", "100", merchant="AMAZON")])
    r = _run(con, tmp_path)
    assert r.status == "WARN" and not _dq(r)["BRONZE_QUARANTINE"].passed
    assert _dq(r)["BRONZE_QUARANTINE"].failed_rows == 1


def _rerun_dq(con, user=USER):
    results = run_dq(con, user, start_run(con, user))
    return gate_status(results), {d.check_name: d for d in results}


def test_tampered_statement_fails_reconciliation(con, inbox):
    _run(con, inbox)
    con.execute("""UPDATE gold_cycle_summary
                   SET payments_paise = payments_paise + 100, closing_balance_paise = closing_balance_paise - 100,
                       total_due_paise = GREATEST(closing_balance_paise - 100, 0)
                   WHERE card_id = 'SLICE' AND billing_cycle = '2026-04'""")
    status, dq = _rerun_dq(con)
    rec = dq["STATEMENT_RECONCILIATION"]
    assert status == "DQ_FAILED" and not rec.passed
    assert "totals_vs_silver=1" in rec.detail and "opening_chain=1" in rec.detail


def test_tampered_reward_over_cap_fails_bounds(con, inbox):
    _run(con, inbox)
    con.execute("""UPDATE gold_reward_ledger
                   SET raw_reward_paise = 40000, capped_reward_paise = 40000, signed_reward_paise = 40000,
                       reward_units = 40000, signed_reward_units = 40000
                   WHERE ledger_id IN (SELECT 'ACCRUAL:' || txn_id FROM silver_transactions WHERE source_txn_ref = 'S-M1')""")
    status, dq = _rerun_dq(con)
    assert status == "DQ_FAILED" and "over_cap_windows=1" in dq["REWARD_BOUNDS"].detail


def test_clawback_larger_than_accrual_fails_bounds(con, inbox):
    _run(con, inbox)
    con.execute("""UPDATE gold_reward_ledger SET capped_reward_paise = 999999, signed_reward_paise = -999999
                   WHERE ledger_id IN (SELECT 'CLAWBACK:' || txn_id FROM silver_transactions WHERE source_txn_ref = 'S-R1')""")
    status, dq = _rerun_dq(con)
    assert status == "DQ_FAILED" and "negative_or_overgranted=1" in dq["REWARD_BOUNDS"].detail


# --- failure handling ----------------------------------------------------------------------------
def test_exception_marks_run_failed(con, inbox, monkeypatch):
    def boom(*a, **kw):
        raise RuntimeError("boom")
    monkeypatch.setattr(pl, "build_gold", boom)
    with pytest.raises(PipelineError, match="boom") as exc:
        _run(con, inbox)
    run = fetch_dicts(con, "SELECT * FROM ctl_pipeline_runs WHERE run_id = ?", [exc.value.run_id])[0]
    assert run["status"] == "FAILED" and "RuntimeError: boom" in run["error_message"]
    assert run["rows_bronze"] == 14 and run["finished_at"] is not None


def test_unregistered_user_needs_display_name(con, inbox):
    with pytest.raises(PipelineError, match="not registered"):
        _run(con, inbox, display_name=None)
    assert con.execute("SELECT count(*) FROM ctl_pipeline_runs").fetchone()[0] == 0


def test_changed_config_is_refused_not_silently_applied(con, inbox, tmp_path):
    _run(con, inbox)
    cfg = tmp_path / "cfg"
    shutil.copytree(FIXTURES_DIR, cfg)
    cards = (cfg / "cards.yaml").read_text(encoding="utf-8")
    (cfg / "cards.yaml").write_text(cards.replace("due_days_after_cycle_end: 15", "due_days_after_cycle_end: 20"),
                                    encoding="utf-8")
    with pytest.raises(PipelineError, match="card_id=SLICE"):
        _run(con, inbox, config_dir=cfg)


def test_blank_slate_config_rejects_every_card(con, inbox):
    r = _run(con, inbox, config_dir=FIXTURES_DIR.parents[1] / "config")
    assert r.config_import == {"cards": 0, "rules": 0, "mappings": 0, "unchanged": 0}
    assert r.silver.loaded == 0 and r.status == "WARN" and not _dq(r)["SILVER_REJECTS"].passed


# --- CLI -------------------------------------------------------------------------------------------
def test_cli_end_to_end(inbox, tmp_path, capsys):
    db = tmp_path / "wh" / "cc.duckdb"
    base = ["--user-id", USER, "--input-dir", str(inbox), "--db", str(db), "--as-of", "2026-06-01"]
    assert main(base + ["--config-dir", str(FIXTURES_DIR), "--display-name", "CLI User"]) == 0
    out = capsys.readouterr().out
    assert "status SUCCESS" in out and "2 loaded, 0 skipped" in out and "[PASS] ERROR STATEMENT_RECONCILIATION" in out

    assert main(base) == 0                                         # re-run: everything skipped, still SUCCESS
    assert "0 loaded, 2 skipped" in capsys.readouterr().out
    c = duckdb.connect(str(db))
    assert c.execute("SELECT count(*), count(DISTINCT txn_id) FROM silver_transactions").fetchone() == (14, 14)
    c.close()

    assert main(["--user-id", "NOBODY", "--input-dir", str(inbox), "--db", str(db)]) == 1
    assert "not registered" in capsys.readouterr().err

    bad = tmp_path / "bad"
    bad.mkdir()
    write_csv(bad / "x.csv", [txn("SLICE", "2026-04-10", "100", "REFUND", ref_txn_id="NOPE", txn_ref="O")])
    assert main(["--user-id", USER, "--input-dir", str(bad), "--db", str(db), "--as-of", "2026-06-01"]) == 2
    assert "status DQ_FAILED" in capsys.readouterr().out
