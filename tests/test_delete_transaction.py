"""Deleting a transaction: every dependent row goes, and the rebuilt silver/gold equal a build that never had it."""

from __future__ import annotations

from datetime import date

import duckdb
import pytest

from cc_engine import pipeline as pl
from cc_engine.config_loader import init_schema, load_user_config, register_user, save_config
from cc_engine.pipeline import DeleteRefused, PipelineError, delete_transaction, run_pipeline

from conftest import FIXTURES_DIR, SQL_DIR, TEST_USER, fetch_dicts, snapshot, txn, write_csv

AS_OF = date(2026, 5, 1)
DERIVED = {
    "silver_transactions": "txn_id",
    "silver_emi_schedules": "emi_id, installment_no",
    "silver_emi_plans": "emi_id",
    "silver_billing_cycles": "card_id, billing_cycle",
    "silver_cycle_status": "card_id, billing_cycle",
    "gold_reward_ledger": "ledger_id",
    "gold_cap_usage": "card_id, cap_group, cap_window_key",
    "gold_cycle_summary": "card_id, billing_cycle",
}
NOT_COMPARED = ("run_id", "source_file")


def _fresh_db() -> duckdb.DuckDBPyConnection:
    con = duckdb.connect(":memory:")
    init_schema(con, SQL_DIR)
    register_user(con, TEST_USER, "Test User")
    save_config(con, load_user_config(TEST_USER, FIXTURES_DIR, strict_labels=True))
    return con


def _land(con, inbox, rows, name="stmt.csv", as_of=AS_OF):
    inbox.mkdir(exist_ok=True)
    write_csv(inbox / name, rows)
    return run_pipeline(con, TEST_USER, inbox, as_of=as_of)


def _txn_id(con, ref: str) -> str:
    return con.execute("SELECT txn_id FROM silver_transactions WHERE source_txn_ref = ?", [ref]).fetchone()[0]


def _derived(con) -> dict[str, list[dict]]:
    return {t: snapshot(con, t, o, drop=NOT_COMPARED) for t, o in DERIVED.items()}


def _as_if_never_entered(tmp_path, rows, as_of=AS_OF) -> dict[str, list[dict]]:
    """Silver/gold of a database that was only ever given ``rows``."""
    con = _fresh_db()
    try:
        _land(con, tmp_path / "control_inbox", rows, as_of=as_of)
        return _derived(con)
    finally:
        con.close()


def _no_trace(con, txn_id: str, row_hash: str) -> None:
    assert con.execute("SELECT count(*) FROM bronze_transactions WHERE row_hash = ?", [row_hash]).fetchone()[0] == 0
    for table in ("silver_transactions", "silver_emi_schedules", "silver_emi_plans", "gold_reward_ledger"):
        assert con.execute(f"SELECT count(*) FROM {table} WHERE txn_id = ?", [txn_id]).fetchone()[0] == 0, table
    assert con.execute("SELECT count(*) FROM gold_reward_ledger WHERE ref_txn_id = ?", [txn_id]).fetchone()[0] == 0


def buy(card, d, amount, merchant, ref, **kw):
    return txn(card, d, amount, merchant=merchant, txn_ref=ref, **kw)


# --- regular purchase ----------------------------------------------------------------------------------
def test_delete_regular_purchase_rebuilds_as_if_it_never_existed(db, tmp_path):
    rows = [buy("SLICE", "2026-03-02", "1,000", "AMAZON", "A"), buy("SLICE", "2026-03-05", "500", "AMAZON", "B"),
            txn("SLICE", "2026-04-03", "200", "PAYMENT", txn_ref="P")]
    _land(db, tmp_path / "inbox", rows)
    a = _txn_id(db, "A")
    row_hash = db.execute("SELECT row_hash FROM silver_transactions WHERE txn_id = ?", [a]).fetchone()[0]

    tomb, result = delete_transaction(db, TEST_USER, a, tmp_path / "inbox", as_of=AS_OF)
    assert result.status in ("SUCCESS", "WARN")
    assert (tomb["txn_id"], tomb["amount_paise"], tomb["bronze_rows_removed"]) == (a, 100_000, 1)
    _no_trace(db, a, row_hash)
    assert db.execute("SELECT txn_id FROM ctl_deleted_transactions").fetchall() == [(a,)]
    (march,) = fetch_dicts(db, "SELECT * FROM gold_cycle_summary WHERE billing_cycle = '2026-03'")
    assert (march["purchases_paise"], march["rewards_earned_paise"]) == (50_000, 1_000)  # 2% of 500 only
    assert _derived(db) == _as_if_never_entered(tmp_path, rows[1:])

    # idempotent: a plain re-run changes nothing
    before = _derived(db)
    run_pipeline(db, TEST_USER, tmp_path / "inbox", as_of=AS_OF)
    assert _derived(db) == before


def test_deleted_row_is_not_relanded_by_an_overlapping_statement(db, tmp_path):
    rows = [buy("SLICE", "2026-03-02", "1,000", "AMAZON", "A"), buy("SLICE", "2026-03-05", "500", "AMAZON", "B")]
    _land(db, tmp_path / "inbox", rows)
    delete_transaction(db, TEST_USER, _txn_id(db, "A"), tmp_path / "inbox", as_of=AS_OF)
    # a later export repeats A and adds C
    result = _land(db, tmp_path / "inbox", rows + [buy("SLICE", "2026-03-09", "300", "AMAZON", "C")], name="later.csv")
    refs = {r for (r,) in db.execute("SELECT source_txn_ref FROM silver_transactions").fetchall()}
    assert refs == {"B", "C"}
    assert db.execute("SELECT reason_code FROM bronze_quarantine").fetchall() == [("DELETED_BY_USER",)]
    quarantine = next(d for d in result.dq if d.check_name == "BRONZE_QUARANTINE")
    assert quarantine.passed  # an expected skip, not a data problem


# --- capped reward purchase ----------------------------------------------------------------------------
def test_delete_capped_purchase_releases_headroom_to_later_spend(db, tmp_path):
    # SLICE FASHION: 5%, capped at 50000 paise per CYCLE
    rows = [buy("SLICE", "2026-03-02", "8,000", "AJIO", "F1"),    # raw 40000 -> APPLIED 40000
            buy("SLICE", "2026-03-05", "4,000", "AJIO", "F2"),    # raw 20000 -> PARTIAL_CAP 10000
            buy("SLICE", "2026-03-08", "2,000", "AJIO", "F3")]    # raw 10000 -> CAPPED 0
    _land(db, tmp_path / "inbox", rows)
    led = {r["txn_id"]: r for r in fetch_dicts(db, "SELECT * FROM gold_reward_ledger")}
    assert [(led[_txn_id(db, f)]["capped_reward_paise"], led[_txn_id(db, f)]["cap_status"]) for f in ("F1", "F2", "F3")] == [
        (40_000, "APPLIED"), (10_000, "PARTIAL_CAP"), (0, "CAPPED")]

    f1 = _txn_id(db, "F1")
    delete_transaction(db, TEST_USER, f1, tmp_path / "inbox", as_of=AS_OF)
    led = {r["txn_id"]: r for r in fetch_dicts(db, "SELECT * FROM gold_reward_ledger")}
    assert f1 not in led
    assert [(led[_txn_id(db, f)]["capped_reward_paise"], led[_txn_id(db, f)]["cap_status"]) for f in ("F2", "F3")] == [
        (20_000, "APPLIED"), (10_000, "APPLIED")]
    (usage,) = fetch_dicts(db, "SELECT * FROM gold_cap_usage")
    assert (usage["used_paise"], usage["remaining_paise"]) == (30_000, 20_000)
    assert _derived(db) == _as_if_never_entered(tmp_path, rows[1:])


# --- EMI-converted purchase ----------------------------------------------------------------------------
def test_delete_emi_purchase_removes_plan_and_every_installment(db, tmp_path):
    as_of = date(2026, 1, 15)  # installments 1-3 posted, 4-6 still scheduled
    rows = [buy("FLIPKART_AXIS", "2025-11-20", "24,000", "Flipkart", "E1", emi="Y", tenure="6"),
            buy("FLIPKART_AXIS", "2025-11-22", "1,000", "AMAZON", "N1")]
    _land(db, tmp_path / "inbox", rows, as_of=as_of)
    e1 = _txn_id(db, "E1")
    (plan,) = fetch_dicts(db, "SELECT * FROM silver_emi_plans")
    assert (plan["installments_posted"], plan["plan_status"]) == (3, "OPEN")
    cycles_before = [r["billing_cycle"] for r in fetch_dicts(db, "SELECT * FROM gold_cycle_summary ORDER BY 1")]
    assert cycles_before == ["2025-11", "2025-12", "2026-01"]  # the later two exist only for installments

    row_hash = db.execute("SELECT row_hash FROM silver_transactions WHERE txn_id = ?", [e1]).fetchone()[0]
    delete_transaction(db, TEST_USER, e1, tmp_path / "inbox", as_of=as_of)
    _no_trace(db, e1, row_hash)
    assert db.execute("SELECT count(*) FROM silver_emi_schedules").fetchone()[0] == 0
    summary = fetch_dicts(db, "SELECT * FROM gold_cycle_summary ORDER BY billing_cycle")
    assert [r["billing_cycle"] for r in summary] == ["2025-11"]
    assert (summary[0]["emi_installments_paise"], summary[0]["emi_outstanding_principal_paise"],
            summary[0]["fees_paise"], summary[0]["closing_balance_paise"]) == (0, 0, 0, 100_000)
    assert _derived(db) == _as_if_never_entered(tmp_path, rows[1:], as_of=as_of)


# --- refunds -------------------------------------------------------------------------------------------
def test_purchase_with_refunds_is_refused_until_the_refunds_are_deleted(db, tmp_path):
    rows = [buy("SLICE", "2026-03-02", "1,000", "AMAZON", "A"),
            txn("SLICE", "2026-03-10", "400", "REFUND", txn_ref="R", ref_txn_id="A")]
    _land(db, tmp_path / "inbox", rows)
    a, r = _txn_id(db, "A"), _txn_id(db, "R")
    before = _derived(db)
    with pytest.raises(DeleteRefused) as exc:
        delete_transaction(db, TEST_USER, a, tmp_path / "inbox", as_of=AS_OF)
    assert exc.value.code == "HAS_REFUNDS" and [x["txn_id"] for x in exc.value.refunds] == [r]
    assert _derived(db) == before and db.execute("SELECT count(*) FROM ctl_deleted_transactions").fetchone()[0] == 0

    delete_transaction(db, TEST_USER, r, tmp_path / "inbox", as_of=AS_OF)  # the refund first: its clawback goes
    assert [x["entry_type"] for x in fetch_dicts(db, "SELECT * FROM gold_reward_ledger")] == ["ACCRUAL"]
    delete_transaction(db, TEST_USER, a, tmp_path / "inbox", as_of=AS_OF)
    assert db.execute("SELECT count(*) FROM silver_transactions").fetchone()[0] == 0
    assert db.execute("SELECT count(*) FROM gold_reward_ledger").fetchone()[0] == 0


def test_unknown_transaction_is_not_found(db, tmp_path):
    _land(db, tmp_path / "inbox", [buy("SLICE", "2026-03-02", "1,000", "AMAZON", "A")])
    with pytest.raises(DeleteRefused) as exc:
        delete_transaction(db, TEST_USER, "txn_nope", tmp_path / "inbox", as_of=AS_OF)
    assert exc.value.code == "NOT_FOUND"


def test_failed_rebuild_restores_the_deleted_transaction(db, tmp_path, monkeypatch):
    rows = [buy("SLICE", "2026-03-02", "1,000", "AMAZON", "A"), buy("SLICE", "2026-03-05", "500", "AMAZON", "B")]
    _land(db, tmp_path / "inbox", rows)
    before = _derived(db)
    real, calls = pl.build_gold, []

    def flaky(con, user_id, run_id):
        calls.append(run_id)
        if len(calls) == 1:
            raise RuntimeError("boom")
        return real(con, user_id, run_id)

    monkeypatch.setattr(pl, "build_gold", flaky)
    with pytest.raises(PipelineError):
        delete_transaction(db, TEST_USER, _txn_id(db, "A"), tmp_path / "inbox", as_of=AS_OF)
    assert len(calls) == 2  # failed rebuild, then the restoring rebuild
    assert db.execute("SELECT count(*) FROM ctl_deleted_transactions").fetchone()[0] == 0
    assert db.execute("SELECT count(*) FROM bronze_transactions").fetchone()[0] == 2
    assert _derived(db) == before
