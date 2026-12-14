"""EMI amortization (silver_emi_schedules). Refund reward reversals are tested with gold later."""

from __future__ import annotations

from datetime import date
from decimal import ROUND_HALF_UP, Decimal, getcontext

import pytest

from cc_engine.bronze import ingest_file
from cc_engine.dq import check_orphan_refunds, check_statement_reconciliation
from cc_engine.silver import amortize, build_silver, processing_fee_paise

from conftest import TEST_USER, build_all, fetch_dicts, ledger_by_ref, txn, write_csv

D = date.fromisoformat


def _check_invariants(sched, principal, tenure, fee):
    assert [i.installment_no for i in sched] == list(range(1, tenure + 1))
    assert sum(i.principal_component_paise for i in sched) == principal
    assert sum(i.fee_component_paise for i in sched) == fee and sched[0].fee_component_paise == fee
    assert sched[-1].remaining_principal_paise == 0
    remaining = principal
    for i in sched:
        remaining -= i.principal_component_paise
        assert i.remaining_principal_paise == remaining
        assert i.monthly_installment_paise == (i.principal_component_paise + i.interest_component_paise
                                               + i.fee_component_paise) > 0
        assert all(type(v) is int for v in vars(i).values())


@pytest.mark.parametrize("principal, tenure", [(1_200_000, 12), (1_000_001, 3), (12, 12), (999_999_999, 24)])
def test_zero_interest_split_last_installment_absorbs_remainder(principal, tenure):
    sched = amortize(principal, tenure, 0)
    _check_invariants(sched, principal, tenure, 0)
    base = principal // tenure
    assert all(i.principal_component_paise == base for i in sched[:-1])
    assert sched[-1].principal_component_paise == principal - base * (tenure - 1)
    assert all(i.interest_component_paise == 0 for i in sched)


@pytest.mark.parametrize("principal, tenure, rate_bps", [
    (1_200_000, 12, 1500), (2_400_000, 6, 1800), (5_000_000, 24, 1400), (99_999, 3, 1200), (1_234_567, 9, 1500)])
def test_reducing_balance_emi_matches_independent_decimal_formula(principal, tenure, rate_bps):
    fee = processing_fee_paise(principal, 100, 9900)
    sched = amortize(principal, tenure, rate_bps, fee)
    _check_invariants(sched, principal, tenure, fee)
    getcontext().prec = 60
    r = Decimal(rate_bps) / Decimal(120_000)
    g = (1 + r) ** tenure
    expected_emi = (Decimal(principal) * r * g / (g - 1)).quantize(Decimal(1), rounding=ROUND_HALF_UP)
    assert all(i.principal_component_paise + i.interest_component_paise == int(expected_emi) for i in sched[:-1])
    assert abs(sched[-1].principal_component_paise + sched[-1].interest_component_paise - int(expected_emi)) <= tenure
    # interest is always on the reducing balance
    remaining = principal
    for i in sched:
        assert i.interest_component_paise == int((Decimal(remaining) * r).quantize(Decimal(1), rounding=ROUND_HALF_UP))
        remaining = i.remaining_principal_paise


@pytest.mark.parametrize("principal, bps, minimum, fee", [
    (1_200_000, 100, 9_900, 12_000),   # 1% wins
    (500_000, 100, 9_900, 9_900),      # minimum wins
    (500_000, 0, 0, 0),                # zero-fee card
    (333_333, 150, 0, 5_000),          # 4999.995 rounds half up
])
def test_processing_fee(principal, bps, minimum, fee):
    assert processing_fee_paise(principal, bps, minimum) == fee


@pytest.mark.parametrize("principal, flat, fee", [(1_200_000, 49_900, 49_900), (100_000, 9_900, 9_900)])
def test_flat_processing_fee_ignores_principal(principal, flat, fee):
    assert processing_fee_paise(principal, 0, 0, flat) == fee


def test_amortize_rejects_degenerate_input():
    with pytest.raises(ValueError):
        amortize(5, 6, 0)
    with pytest.raises(ValueError):
        amortize(0, 6, 0)


def test_emi_purchase_becomes_schedule_not_single_cycle_spend(db, run_id, tmp_path):
    rows = [
        # FLIPKART_AXIS: cycle 9th -> 8th; 6 installments starting in cycle 2025-11 cross the year end.
        txn("FLIPKART_AXIS", "2025-11-20", "24,000", merchant="FLIPKART", emi="Y", tenure="6", txn_ref="TV"),
        # NOVA_CASHBACK: zero processing fee card
        txn("NOVA_CASHBACK", "2026-01-02", "6,000", merchant="AMAZON", emi="TRUE", tenure="3"),
        # SLICE does not offer a 5-month tenure -> rejected
        txn("SLICE", "2026-01-02", "6,000", merchant="AMAZON", emi="Y", tenure="5"),
    ]
    ingest_file(db, TEST_USER, write_csv(tmp_path / "emi.csv", rows), run_id)
    r = build_silver(db, TEST_USER, run_id, as_of=D("2025-12-01"))
    assert (r.emi_plans, r.emi_installments, r.rejected) == (2, 9, 1)
    assert db.execute("SELECT reason_code FROM silver_rejects").fetchone()[0] == "EMI_TENURE_NOT_ALLOWED"

    fk = fetch_dicts(db, "SELECT * FROM silver_emi_schedules WHERE card_id = 'FLIPKART_AXIS' ORDER BY installment_no")
    assert [x["billing_cycle"] for x in fk] == ["2025-11", "2025-12", "2026-01", "2026-02", "2026-03", "2026-04"]
    assert {(x["principal_paise"], x["processing_fee_paise"], x["tenure_months"]) for x in fk} == {(2_400_000, 24_000, 6)}
    assert fk[0]["fee_component_paise"] == 24_000 and all(x["fee_component_paise"] == 0 for x in fk[1:])
    assert fk[-1]["remaining_principal_paise"] == 0
    assert len({x["emi_id"] for x in fk}) == 1

    nova = fetch_dicts(db, "SELECT * FROM silver_emi_schedules WHERE card_id = 'NOVA_CASHBACK' ORDER BY installment_no")
    assert [x["processing_fee_paise"] for x in nova] == [0, 0, 0]
    assert [x["billing_cycle"] for x in nova] == ["2025-12", "2026-01", "2026-02"]  # 2026-01-02 is in the 12-25 cycle

    # the full schedule exists, but as of 2025-12-01 only installment 1 has posted (the 2025-12 cycle opens on
    # 12-09); scheduled installments do not pre-create their future cycles
    assert [x["is_posted"] for x in fk] == [True, False, False, False, False, False]
    assert [str(x["posts_on"]) for x in fk] == ["2025-11-20", "2025-12-09", "2026-01-09", "2026-02-09",
                                                "2026-03-09", "2026-04-09"]
    cycles = {x[0] for x in db.execute("SELECT billing_cycle FROM silver_billing_cycles WHERE card_id='FLIPKART_AXIS'").fetchall()}
    assert cycles == {"2025-11"}
    assert [x["is_posted"] for x in nova] == [False, False, False]  # the purchase itself is dated after as_of
    # the purchase cycle bills installment 1 + fee, never the principal
    (st,) = fetch_dicts(db, "SELECT * FROM silver_cycle_status WHERE card_id = 'FLIPKART_AXIS' AND billing_cycle = '2025-11'")
    assert st["statement_due_paise"] == fk[0]["monthly_installment_paise"] < 2_400_000
    # purchase stays unsettled until the final installment's cycle is cleared
    assert db.execute("SELECT is_settled FROM silver_transactions WHERE card_id = 'FLIPKART_AXIS'").fetchone()[0] is False


# --- time-aware posting -----------------------------------------------------------------------------------
@pytest.mark.parametrize("as_of, posted, cycles, status, next_cycle", [
    ("2025-12-01", 1, ["2025-11"], "OPEN", "2025-12"),                       # 2025-12 opens on 12-09
    ("2025-12-09", 2, ["2025-11", "2025-12"], "OPEN", "2026-01"),            # opens that very day
    ("2026-01-10", 3, ["2025-11", "2025-12", "2026-01"], "OPEN", "2026-02"),
    ("2026-05-01", 6, ["2025-11", "2025-12", "2026-01", "2026-02", "2026-03", "2026-04"], "CLOSED", None),
])
def test_emi_installments_post_only_once_their_cycle_opens(db, tmp_path, as_of, posted, cycles, status, next_cycle):
    build_all(db, tmp_path, [txn("FLIPKART_AXIS", "2025-11-20", "24,000", merchant="FLIPKART", emi="Y", tenure="6",
                                 txn_ref="TV")], as_of=as_of)
    sched = fetch_dicts(db, "SELECT * FROM silver_emi_schedules ORDER BY installment_no")
    assert len(sched) == 6 and [s["is_posted"] for s in sched] == [True] * posted + [False] * (6 - posted)
    (plan,) = fetch_dicts(db, "SELECT * FROM silver_emi_plans")
    assert (plan["installments_posted"], plan["plan_status"], plan["next_cycle"]) == (posted, status, next_cycle)
    assert plan["posted_paise"] == sum(s["monthly_installment_paise"] for s in sched[:posted])
    assert plan["remaining_principal_paise"] == sched[posted - 1]["remaining_principal_paise"]
    assert plan["next_posts_on"] == (sched[posted]["posts_on"] if posted < 6 else None)

    summary = fetch_dicts(db, "SELECT * FROM gold_cycle_summary ORDER BY billing_cycle")
    assert [r["billing_cycle"] for r in summary] == cycles        # no future cycle is pre-created
    assert [r["emi_installments_paise"] for r in summary] == [
        s["principal_component_paise"] + s["interest_component_paise"] for s in sched[:posted]]
    assert summary[-1]["emi_outstanding_principal_paise"] == sched[posted - 1]["remaining_principal_paise"]
    assert summary[-1]["closing_balance_paise"] == sum(s["monthly_installment_paise"] for s in sched[:posted])
    assert check_statement_reconciliation(db, TEST_USER).passed


def test_refund_dated_before_its_purchase_is_rejected_same_day_is_not(db, tmp_path):
    build_all(db, tmp_path, [
        txn("SLICE", "2026-03-10", "1,000", merchant="AMAZON", txn_ref="P"),
        txn("SLICE", "2026-03-09", "100", "REFUND", txn_ref="EARLY", ref_txn_id="P"),
        # same day, but the purchase posts two days later: the refund must still follow it
        txn("SLICE", "2026-03-10", "1,000", merchant="AMAZON", posted_date="2026-03-12", txn_ref="Q"),
        txn("SLICE", "2026-03-10", "200", "REFUND", txn_ref="SAME", ref_txn_id="Q"),
    ], as_of="2026-05-01")
    assert fetch_dicts(db, "SELECT reason_code FROM silver_rejects") == [{"reason_code": "REFUND_REF_BEFORE_PURCHASE"}]
    led = ledger_by_ref(db)
    assert led["SAME"]["entry_type"] == "CLAWBACK" and led["SAME"]["capped_reward_paise"] == 400  # 2% of 200
    assert check_orphan_refunds(db, TEST_USER).failed_rows == 1      # the rejected early refund is an ERROR
