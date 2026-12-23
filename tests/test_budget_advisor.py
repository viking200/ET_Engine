"""Budget & Savings Plotter: the pure planner, the silver reader and GET /users/{id}/budget-plan (read only)."""

from __future__ import annotations

import json
import re
from datetime import date

import pytest
from fastapi.testclient import TestClient

import cc_engine.api as api_module
from cc_engine.api import create_app
from cc_engine.budget_advisor import (
    RECOMMENDED_TIERS, TIERS, BudgetInputError, Instalment, SpendTxn, get_budget_plan, median_paise, parse_request,
    percentile_paise, plan_budget, share_out,
)
from cc_engine.control import finish_run, start_run

from conftest import SQL_DIR, TEST_USER, build_all, txn

AS_OF = date(2026, 12, 15)  # November 2026 is the latest complete month


def month_key(back: int) -> str:
    """The complete month ``back`` months before December 2026: 1 -> 2026-11."""
    n = 2026 * 12 + 11 - back
    return f"{n // 12}-{n % 12 + 1:02d}"


def spend(month: str, rupees: int, category: str = "DINING", merchant: str = "CAFE", kind: str = "PURCHASE", day: int = 10,
          **kw) -> SpendTxn:
    y, m = map(int, month.split("-"))
    kw.setdefault("txn_id", f"{kind}-{month}-{day}-{merchant}-{category}")
    return SpendTxn(txn_date=date(y, m, day), txn_type=kind, merchant=merchant, category=category,
                    amount_paise=rupees * 100, **kw)


def history(*rupees: int, **kw) -> list[SpendTxn]:
    """One purchase in each of the latest complete months, oldest first."""
    return [spend(month_key(len(rupees) - i), r, **kw) for i, r in enumerate(rupees)]


def plan(txns, instalments=(), **kw):
    kw.setdefault("as_of", AS_OF)
    return plan_budget(txns, instalments, **kw)


def notes(p):
    return [(n["code"], n["month"], n["spent_paise"]) for n in p["notes"]]


def category(p, name):
    return next(c for c in p["categories"] if c["category"] == name)


def no_floats(value) -> bool:
    if isinstance(value, dict):
        return all(map(no_floats, value.values()))
    if isinstance(value, (list, tuple)):
        return all(map(no_floats, value))
    return not isinstance(value, float)


# --- integer arithmetic -----------------------------------------------------------------------------------
def test_medians_percentiles_and_shares_are_whole_paise():
    assert [median_paise(v) for v in ([5], [1, 2], [3, 1, 2], [1, 2, 3, 10**13 + 1])] == [5, 2, 2, 3]
    assert [percentile_paise([10, 20, 30], p) for p in (1, 30, 34, 100)] == [10, 10, 20, 30]
    assert share_out(100, {"A": 50, "B": 50, "C": 50}) == {"A": 34, "B": 33, "C": 33}  # to the last paisa
    assert share_out(100, {"A": 1, "B": 1, "C": 1}) == {"A": 1, "B": 1, "C": 1}  # never above anyone's room
    shares = share_out(1000, {"A": 700, "B": 701, "C": 0})
    assert sum(shares.values()) == 1000 and shares["C"] == 0 and all(isinstance(v, int) for v in shares.values())
    assert share_out(10**6, {"A": 5, "B": 7}) == {"A": 5, "B": 7}
    assert share_out(10, {}) == {}


# --- complete months: 0, 1, 3, 4, 6, 7 ------------------------------------------------------------------------
@pytest.mark.parametrize("n,state,level,floor,used3,used6", [
    (0, "NO_HISTORY", "LOW", "NOT_ENOUGH_HISTORY", 0, 0),
    (1, "PARTIAL_WINDOW", "LOW", "NOT_ENOUGH_HISTORY", 1, 1),
    (3, "PARTIAL_WINDOW", "LOW", "NOT_ENOUGH_HISTORY", 3, 3),
    (4, "READY", "MEDIUM", "CALIBRATED", 3, 4),
    (6, "READY", "MEDIUM", "CALIBRATED", 3, 6),
    (7, "READY", "HIGH", "CALIBRATED", 3, 6),
])
def test_state_window_floor_and_confidence_by_history(n, state, level, floor, used3, used6):
    txns = [*history(*[50_000 + 1_000 * i for i in range(n)]), spend("2026-12", 700)]
    for months, used in ((3, used3), (6, used6)):
        p = plan(txns, months=months, target_max=4_000_000, target_min=3_500_000, priority_overrides={"DINING": "LOW"})
        assert (p["data_state"], p["confidence"]["level"], p["floor"]["state"]) == (state, level, floor)
        assert p["window"] == {"months_requested": months, "complete_months": n, "excluded": [],
                               "used": [month_key(b) for b in range(used, 0, -1)]}  # the latest ones, oldest first
        assert p["floor"]["months_needed"] == 4 and (p["floor"]["paise"] is None) == (n < 4)
        # the month in progress is apart and never in the window
        assert p["current_month"] == {"month": "2026-12", "spent_paise": 70_000, "emi_paise": 0, "fees_paise": 0}
        assert [m["month"] for m in p["months"]] == p["window"]["used"]
        paused = n < 4
        assert (p["savings"]["kind"] == "PAUSED") == paused
        assert (p["gap"]["total_paise"] is None) == paused and (category(p, "DINING")["suggested_cap_paise"] is None) == paused
        assert no_floats(p)


def test_paused_figures_are_null_never_zero():
    for txns in ([], history(50_000), history(1, 2, 3)):
        p = plan(txns, target_max=100, target_min=100, priority_overrides={"DINING": "LOW"})
        assert p["savings"] == {"kind": "PAUSED", "amount_paise": None}
        assert p["gap"] == {"total_paise": None, "covered_paise": None, "remaining_uncovered_gap_paise": None,
                            "target_to_close_paise": None, "culprits": []}
        assert p["floor"]["paise"] is None


def test_no_history_offers_the_recommended_mapping_and_applies_none_of_it():
    p = plan([])
    assert {c["category"]: c["suggested_tier"] for c in p["categories"]} == {c: t for c, t, _ in RECOMMENDED_TIERS}
    assert all(c["tier"] is None and c["median_paise"] is None for c in p["categories"])
    assert p["totals"] == {"median_paise": None, "months_over_target": None, "max_month": None}
    assert {t for _, t, _ in RECOMMENDED_TIERS} == set(TIERS) == {"HIGH", "MEDIUM", "LOW"}
    spellings = [s for c, _, more in RECOMMENDED_TIERS for s in (c, *more)]
    assert len(spellings) == len(set(spellings)) and all(s == s.upper() for s in spellings)


def test_months_without_activity_count_and_spend_after_today_does_not():
    p = plan([spend(month_key(4), 40_000), spend(month_key(1), 40_000), spend("2026-12", 100, day=16)], months=6)
    assert p["window"]["complete_months"] == 4 and [m["spent_paise"] for m in p["months"]] == [4_000_000, 0, 0, 4_000_000]
    assert p["current_month"]["spent_paise"] == 0


def test_the_window_rolls_when_a_month_ends():
    txns = history(10, 20, 30, 40)
    assert plan(txns, as_of=date(2026, 11, 30))["window"]["used"] == ["2026-08", "2026-09", "2026-10"]
    assert plan(txns, as_of=date(2026, 12, 1))["window"]["used"] == ["2026-09", "2026-10", "2026-11"]


# --- TC_A, TC_B, TC_C -----------------------------------------------------------------------------------------
def test_tc_a_months_over_target_and_the_largest_month():
    p = plan(history(39_000, 46_000, 45_000, 61_000), months=6, target_min=4_000_000, target_max=4_500_000)
    assert p["totals"]["months_over_target"] == 2  # 45,000 is on the target, not over it
    assert p["totals"]["max_month"] == {"month": month_key(1), "spent_paise": 6_100_000}
    assert plan(history(39_000, 46_000))["totals"]["months_over_target"] is None  # no target, nothing to be over


def test_tc_b_the_anchor_is_the_full_window_median_not_the_mean_of_the_other_months():
    p = plan(history(1, 30_000, 90_000, 40_000), target_max=5_000_000)
    assert p["window"]["used"] == [month_key(3), month_key(2), month_key(1)]
    assert p["totals"]["median_paise"] == 4_000_000  # the other two average 35,000


def test_tc_b_leaving_a_month_out_pulls_in_the_next_older_one():
    txns = history(20_000, 30_000, 90_000, 40_000)
    p = plan(txns, exclude_months=[month_key(2)])
    assert p["window"]["used"] == [month_key(4), month_key(3), month_key(1)] and p["window"]["excluded"] == [month_key(2)]
    assert p["totals"]["median_paise"] == 3_000_000 and p["data_state"] == "READY"
    assert [(m["month"], m["included"]) for m in p["months"]] == [
        (month_key(4), True), (month_key(3), True), (month_key(2), False), (month_key(1), True)]
    assert p["floor"] == plan(txns)["floor"]  # the floor describes the history, not the choice
    # without an older month to pull in there are too few left to suggest anything
    short = plan(txns, exclude_months=[month_key(2), month_key(1)], target_max=100)
    assert (short["data_state"], len(short["window"]["used"]), short["savings"]["kind"]) == ("PARTIAL_WINDOW", 2, "PAUSED")
    none = plan(txns, exclude_months=[month_key(b) for b in (1, 2, 3, 4)], target_max=100)
    assert (none["data_state"], none["window"]["used"], none["totals"]["median_paise"]) == ("PARTIAL_WINDOW", [], None)
    assert plan(txns, exclude_months=["2019-01", "2026-12"])["window"]["excluded"] == []  # not complete months here


@pytest.mark.parametrize("last,target,spike", [
    (56_000, 45_000, True),    # exactly 1.4x the median of 40,000, and over the target
    (55_999, 45_000, False),   # just under 1.4x
    (56_000, 56_000, False),   # 1.4x, but on the target: "above your target" would be false
    (56_000, 60_000, False),   # 1.4x, under the target
    (56_000, None, False),     # no target to be above
])
def test_tc_c_a_spike_needs_the_ratio_and_the_target(last, target, spike):
    p = plan(history(40_000, 40_000, 40_000, last), target_min=target and target * 100, target_max=target and target * 100)
    assert notes(p) == ([("HIGH_SPIKE", month_key(1), last * 100)] if spike else [])
    assert month_key(1) in p["window"]["used"]  # noted, never left out


def test_tc_c_once_calibrated_a_spike_must_also_clear_the_floor():
    # every month swings by 60,000 or more, so 30,000 above the median is ordinary for this user
    swingy = history(130_000, 10_000, 70_000, 5_000, 70_000, 100_000)
    p = plan(swingy, months=6, target_max=1_000_000)
    assert p["totals"]["median_paise"] == 7_000_000 and p["floor"]["paise"] == 6_000_000
    assert ("HIGH_SPIKE", month_key(1), 10_000_000) not in notes(p)     # +30,000: at least 1.4x, below the floor
    assert ("HIGH_SPIKE", month_key(6), 13_000_000) in notes(p)         # +60,000: reaches it
    # before calibration the ratio and the target are enough
    early = plan(history(40_000, 41_000, 90_000), target_max=4_500_000)
    assert early["floor"]["paise"] is None and notes(early) == [("HIGH_SPIKE", month_key(1), 9_000_000)]


def test_one_spike_in_four_months_does_not_raise_the_floor_that_must_catch_it():
    p = plan(history(40_000, 90_000, 41_000, 42_000), months=6, target_max=4_500_000)
    assert p["floor"]["paise"] == 100_000 and notes(p) == [("HIGH_SPIKE", month_key(3), 9_000_000)]


@pytest.mark.parametrize("last,low", [(16_000, True), (16_001, False), (0, True)])
def test_low_outlier_is_noted_and_kept(last, low):
    txns = [spend(month_key(back), 40_000) for back in (4, 3, 2)]
    p = plan([*txns, spend(month_key(1), last)] if last else txns)  # 0: a month nothing was imported for
    assert notes(p) == ([("LOW_OUTLIER", month_key(1), last * 100)] if low else [])
    assert p["window"]["used"][-1] == month_key(1) and p["window"]["excluded"] == []


# --- refunds, EMIs, fees, repayments --------------------------------------------------------------------------------
def test_a_refund_takes_the_category_and_merchant_of_its_purchase():
    bought = spend(month_key(2), 9_000, "SHOPPING", "STORE", txn_id="P1")
    back = spend(month_key(1), 4_000, "OTHER", "SOME CREDIT", "REFUND", txn_id="R1", ref_txn_id="P1")
    p = plan([bought, back, *history(1_000, 1_000, 1_000)])
    assert [m["spent_paise"] for m in category(p, "SHOPPING")["months"]] == [0, 900_000, -400_000]  # in its own month
    assert "OTHER" not in {c["category"] for c in p["categories"]}
    assert {m["merchant"] for m in p["merchants"]} == {"STORE", "CAFE"}
    # it follows its purchase when that merchant is moved for this plan
    moved = plan([bought, back, *history(1_000, 1_000, 1_000)], category_overrides={"STORE": "TRAVEL"})
    assert [m["spent_paise"] for m in category(moved, "TRAVEL")["months"]] == [0, 900_000, -400_000]
    # an unlinked refund has only its own category
    loose = plan([spend(month_key(1), 500, "OTHER", "CREDIT", "REFUND")])
    assert category(loose, "OTHER")["months"] == [{"month": month_key(1), "spent_paise": -50_000}]


EMI_BUY = spend("2026-08", 24_000, "SHOPPING", "STORE", txn_id="E1", is_emi=True)
EMI_PLAN = [Instalment("E1", date(2026, 8, 10), 400_000, 20_000),
            *(Instalment("E1", date(2026 + (m > 12), (m - 1) % 12 + 1, 1), 400_000) for m in range(9, 14))]


def test_emis_count_per_instalment_on_their_own_line():
    p = plan([EMI_BUY], EMI_PLAN, months=6)
    assert [(m["month"], m["spent_paise"], m["emi_paise"], m["fees_paise"]) for m in p["months"]] == [
        ("2026-08", 420_000, 400_000, 20_000), ("2026-09", 400_000, 400_000, 0), ("2026-10", 400_000, 400_000, 0),
        ("2026-11", 400_000, 400_000, 0)]
    assert p["current_month"]["emi_paise"] == 400_000  # 1 December has posted, January has not
    assert p["committed"] == {"emi_paise": 400_000, "fees_paise": 0}
    assert p["categories"] == [] and p["merchants"] == []  # no tier can be set on them


def test_a_refunded_emi_cancels_what_was_still_to_come_and_credits_the_rest():
    full = spend("2026-10", 24_000, "OTHER", "CREDIT", "REFUND", day=5, txn_id="R1", ref_txn_id="E1")
    p = plan([EMI_BUY, full], EMI_PLAN, months=6)
    # Oct 1 had posted; Nov, Dec and Jan are cancelled (12,000), the other 12,000 comes back in October
    assert [m["emi_paise"] for m in p["months"]] == [400_000, 400_000, 400_000 - 1_200_000, 0]
    assert p["current_month"]["emi_paise"] == 0 and sum(m["emi_paise"] for m in p["months"]) == 0
    assert p["categories"] == []  # never a negative category
    part = spend("2026-10", 6_000, "OTHER", "CREDIT", "REFUND", day=5, txn_id="R1", ref_txn_id="E1")
    p = plan([EMI_BUY, part], EMI_PLAN, months=6)
    assert [m["emi_paise"] for m in p["months"]] == [400_000, 400_000, 400_000, 0] and p["current_month"]["emi_paise"] == 200_000


def test_fees_have_their_own_line_and_repayments_are_ignored():
    p = plan([*history(1_000, 1_000, 1_000), spend(month_key(1), 499, "OTHER", "UNKNOWN", "FEE"),
              spend(month_key(1), 50_000, "OTHER", "UNKNOWN", "PAYMENT")])
    assert p["months"][-1] == {"month": month_key(1), "spent_paise": 149_900, "emi_paise": 0, "fees_paise": 49_900, "included": True}
    assert [c["category"] for c in p["categories"]] == ["DINING"]


# --- tiers, caps and the gap ------------------------------------------------------------------------------------------
def basket(*months: dict[str, int]) -> list[SpendTxn]:
    return [spend(month_key(len(months) - i), r, c, f"{c} SHOP") for i, m in enumerate(months) for c, r in m.items()]


BASKET = basket({"RENT": 20_000, "DINING": 6_000, "FUEL": 5_000, "SHOPPING": 9_000}, {"RENT": 20_000, "DINING": 8_000, "FUEL": 5_000, "SHOPPING": 9_000},
                {"RENT": 20_000, "DINING": 9_000, "FUEL": 4_000, "SHOPPING": 7_000}, {"RENT": 20_000, "DINING": 8_000, "FUEL": 5_000, "SHOPPING": 12_000})
ALL_TIERS = {"RENT": "HIGH", "FUEL": "MEDIUM", "DINING": "LOW", "SHOPPING": "LOW"}


def test_nothing_is_tiered_or_capped_until_the_user_says_so():
    p = plan(BASKET, target_max=3_000_000, target_min=2_500_000)
    assert p["gap"]["total_paise"] == p["gap"]["remaining_uncovered_gap_paise"] == 1_200_000 and p["gap"]["covered_paise"] == 0
    assert all(c["tier"] is None and c["suggested_cap_paise"] is None for c in p["categories"])
    assert {c["category"]: c["suggested_tier"] for c in p["categories"]} == {
        "RENT": "HIGH", "DINING": "LOW", "SHOPPING": "LOW", "FUEL": "MEDIUM"}
    assert p["savings"] == {"kind": "OVER_BUDGET", "amount_paise": None}  # nothing suggested yet: not "0 saved"


def test_only_low_is_cut_and_never_below_its_lowest_month():
    p = plan(BASKET, months=6, target_max=2_000_000, target_min=2_000_000, priority_overrides=ALL_TIERS)
    caps = {c["category"]: c["suggested_cap_paise"] for c in p["categories"]}
    assert caps == {"RENT": None, "FUEL": None, "DINING": 600_000, "SHOPPING": 700_000}  # both at their lowest month
    assert p["gap"]["covered_paise"] == 200_000 + 200_000 == p["savings"]["amount_paise"]
    assert p["gap"]["remaining_uncovered_gap_paise"] == p["gap"]["total_paise"] - 400_000
    assert p["gap"]["target_to_close_paise"] == 2_000_000 + p["gap"]["remaining_uncovered_gap_paise"]


def test_a_low_category_that_never_varies_gets_no_cap():
    """A cap equal to a typical month would cut nothing: it is not suggested."""
    p = plan(BASKET, target_max=2_000_000, priority_overrides={"RENT": "LOW", "DINING": "LOW"})
    assert category(p, "RENT")["suggested_cap_paise"] is None and category(p, "RENT")["cap_room_paise"] == 0
    alone = plan(BASKET, target_max=2_000_000, priority_overrides={"RENT": "LOW"})
    assert alone["savings"] == {"kind": "OVER_BUDGET", "amount_paise": None} and alone["gap"]["covered_paise"] == 0


def test_a_small_gap_is_shared_and_closed_exactly():
    p = plan(BASKET, months=6, target_max=3_949_999, target_min=3_900_000, priority_overrides=ALL_TIERS)
    gap = p["gap"]
    assert gap["total_paise"] == gap["covered_paise"] == 150_001  # less than the 4,000 the two could give up
    assert gap["remaining_uncovered_gap_paise"] == 0 and gap["target_to_close_paise"] is None
    cuts = {c["category"]: c["median_paise"] - c["suggested_cap_paise"] for c in p["categories"] if c["suggested_cap_paise"] is not None}
    assert cuts == {"DINING": 75_001, "SHOPPING": 75_000}  # equal room, equal shares, to the last paisa


def test_the_two_ways_to_close_an_uncovered_gap():
    base = dict(months=6, target_min=2_000_000, priority_overrides=ALL_TIERS)
    p = plan(BASKET, target_max=2_000_000, **base)
    assert category(p, "FUEL")["cap_room_paise"] == 100_000
    capped = plan(BASKET, target_max=2_000_000, **{**base, "priority_overrides": {**ALL_TIERS, "FUEL": "LOW"}})
    assert capped["gap"]["covered_paise"] == p["gap"]["covered_paise"] + 100_000
    raised = plan(BASKET, target_max=p["gap"]["target_to_close_paise"], **base)
    assert raised["gap"]["remaining_uncovered_gap_paise"] == 0


def test_the_gap_uses_monthly_totals_not_the_sum_of_category_medians():
    p = plan(basket({"DINING": 10}, {"DINING": 10}, {"FUEL": 10}, {"DINING": 10, "FUEL": 10}, {"DINING": 10}), months=3, target_max=100)
    assert sum(c["median_paise"] for c in p["categories"]) == 2_000 and p["totals"]["median_paise"] == 1_000
    assert p["gap"]["total_paise"] == 900


def test_culprits_are_the_biggest_buckets_that_are_not_locked():
    p = plan(BASKET, months=6, target_max=2_000_000, priority_overrides=ALL_TIERS)
    assert [c["category"] for c in p["gap"]["culprits"]] == ["SHOPPING", "DINING", "FUEL"]


def test_within_target_savings_are_an_avoided_overrun_or_nothing():
    txns = history(40_000, 40_000, 40_000, 47_000)
    assert plan(txns, target_max=4_500_000)["savings"] == {"kind": "AVOIDED_OVERRUN", "amount_paise": 200_000}
    assert plan(txns, target_max=5_000_000)["savings"] == {"kind": "WITHIN_TARGET", "amount_paise": None}
    assert plan(txns)["savings"] == {"kind": "PAUSED", "amount_paise": None}  # no target


def test_the_planner_is_pure():
    txns, tiers, moved = list(BASKET), dict(ALL_TIERS), {"FUEL SHOP": "TRANSPORT"}
    args = dict(target_max=2_000_000, priority_overrides=tiers, category_overrides=moved)
    assert plan(txns, **args) == plan(list(reversed(txns)), **args)
    assert (txns, tiers, moved) == (BASKET, ALL_TIERS, {"FUEL SHOP": "TRANSPORT"})
    assert next(m for m in plan(txns, **args)["merchants"] if m["merchant"] == "FUEL SHOP") == {
        "merchant": "FUEL SHOP", "category": "TRANSPORT", "moved": True, "spent_paise": 1_400_000, "current_paise": 0}


# --- the request ----------------------------------------------------------------------------------------------------------
def test_request_defaults_and_normalization():
    assert parse_request() == {"target_min": None, "target_max": None, "months": 3, "priority_overrides": {},
                               "category_overrides": {}, "exclude_months": ()}
    got = parse_request(target_max="4500000", months="6", priority_overrides='{" dining ": "low"}',
                        category_overrides='{"corner  cafe": "Food & dining"}', exclude_months="2026-03, 2026-05,")
    assert got == {"target_min": 4_500_000, "target_max": 4_500_000, "months": 6, "priority_overrides": {"DINING": "LOW"},
                   "category_overrides": {"CORNER CAFE": "FOOD & DINING"}, "exclude_months": ("2026-03", "2026-05")}


BAD_REQUESTS = [
    {"target_max": "0"}, {"target_max": "-5"}, {"target_max": "45.5"}, {"target_min": "abc"}, {"target_max": "9" * 29},
    {"target_min": "500", "target_max": "400"}, {"months": "4"}, {"months": "three"}, {"months": "6.0"},
    {"exclude_months": "2026-13"}, {"exclude_months": "03-2026"}, {"priority_overrides": "{"}, {"priority_overrides": "[1]"},
    {"priority_overrides": '{"DINING": "TOP"}'}, {"priority_overrides": '{"DINING": 1}'}, {"priority_overrides": "[" * 50_000},
    {"category_overrides": '{"CAFE": ""}'}, {"category_overrides": '{" ": "DINING"}'}, {"category_overrides": '{"CAFE": "' + "x" * 121 + '"}'},
    {"category_overrides": json.dumps({f"M{i}": "X" for i in range(1001)})},
]


@pytest.mark.parametrize("bad", BAD_REQUESTS, ids=lambda b: next(iter(b)) + "=" + next(iter(b.values()))[:14])
def test_a_bad_request_is_refused_in_a_plain_sentence(bad):
    with pytest.raises(BudgetInputError) as exc:
        parse_request(**bad)
    message = str(exc.value)
    assert message[0].isupper() and message.endswith(".")
    assert not re.search(r"_|query|JSON|paise|\bnull\b|\^|\[|\{", message, re.IGNORECASE), message


# --- the reader, on a real silver build -----------------------------------------------------------------------------------
def test_reader_sees_silver_as_the_planner_expects_it(db, tmp_path):
    build_all(db, tmp_path, [
        txn("SLICE", "2026-02-10", "9,000", merchant="Myntra", txn_ref="P1"),
        txn("SLICE", "2026-03-04", "2,000", "REFUND", merchant="Some credit", txn_ref="R1", ref_txn_id="P1"),
        txn("SLICE", "2026-03-05", "499", "FEE", txn_ref="F1"),
        txn("SLICE", "2026-03-06", "9,000", "PAYMENT", txn_ref="PAY"),
        txn("FLIPKART_AXIS", "2026-01-20", "24,000", merchant="Flipkart", txn_ref="E1", emi="Y", tenure="6"),
    ], as_of="2026-04-10")
    finish_run(db, db.execute("SELECT max(run_id) FROM ctl_pipeline_runs").fetchone()[0])
    p = get_budget_plan(db, TEST_USER, as_of=date(2026, 4, 10), **parse_request(months="6"))
    assert p["data_state"] == "PARTIAL_WINDOW" and [m["month"] for m in p["months"]] == ["2026-01", "2026-02", "2026-03"]
    assert [m["spent_paise"] for m in category(p, "FASHION")["months"]] == [0, 900_000, -200_000]
    rows = db.execute("SELECT strftime(posts_on, '%Y-%m'), principal_component_paise + interest_component_paise,"
                      " fee_component_paise FROM silver_emi_schedules ORDER BY installment_no").fetchall()
    fees = {"2026-03": 49_900}
    for month, _, fee in rows:
        fees[month] = fees.get(month, 0) + fee
    assert [(m["emi_paise"], m["fees_paise"]) for m in p["months"]] == [
        (next(a for k, a, _ in rows if k == m["month"]), fees.get(m["month"], 0)) for m in p["months"]]
    assert {c["category"] for c in p["categories"]} == {"FASHION"}


@pytest.mark.parametrize("status", ["FAILED", "RUNNING"])
def test_a_failed_rebuild_is_not_mistaken_for_no_history(db, tmp_path, status):
    build_all(db, tmp_path, [txn("SLICE", "2026-02-10", "9,000", merchant="Myntra")], as_of="2026-04-10")
    finish_run(db, db.execute("SELECT max(run_id) FROM ctl_pipeline_runs").fetchone()[0])
    assert get_budget_plan(db, TEST_USER, as_of=date(2026, 4, 10))["data_state"] == "PARTIAL_WINDOW"
    run = start_run(db, TEST_USER)  # the rebuild empties silver first, then dies
    for table in ("gold_reward_ledger", "gold_cycle_summary", "gold_cap_usage", "silver_cycle_status"):
        db.execute(f"DELETE FROM {table}")
    db.execute("DELETE FROM silver_transactions")
    if status == "FAILED":
        finish_run(db, run, status="FAILED", error_message="boom")
    p = get_budget_plan(db, TEST_USER, as_of=date(2026, 4, 10), target_max=100)
    assert p["data_state"] == "REBUILD_FAILED" and p["current_month"]["spent_paise"] is None
    assert (p["categories"], p["merchants"], p["months"], p["notes"]) == ([], [], [], [])
    assert p["savings"] == {"kind": "PAUSED", "amount_paise": None} and p["gap"]["total_paise"] is None
    finish_run(db, start_run(db, TEST_USER))  # the next good run ends it
    assert get_budget_plan(db, TEST_USER, as_of=date(2026, 4, 10))["data_state"] == "NO_HISTORY"


# --- the route ----------------------------------------------------------------------------------------------------------------
class _Today(date):
    @classmethod
    def today(cls):
        return cls(2026, 12, 15)


U = "/users/alice"


@pytest.fixture
def client(tmp_path, monkeypatch):
    app = create_app(":memory:", sql_dir=SQL_DIR, inbox_dir=tmp_path / "inbox")
    monkeypatch.setattr(api_module, "date", _Today)
    with TestClient(app) as c:
        assert c.post("/users", json={"user_id": "alice", "display_name": "Alice"}).status_code == 201
        card = {"card_id": "C1", "display_name": "Card", "cycle_start_day": 15, "due_days_after_cycle_end": 20,
                "emi": {"allowed_tenures_months": [3]}}
        assert c.post(f"{U}/cards", json=card).status_code == 201
        rule = {"rule_id": "R1", "card_id": "C1", "rule_name": "Dining", "match_type": "CATEGORY", "match_value": "DINING",
                "reward_rate_bps": 500}
        assert c.post(f"{U}/reward-rules", json=rule).status_code == 201
        yield c


def fill(client, amounts=(40_000, 42_000, 41_000, 60_000)):
    head = "card_id,txn_date,amount,txn_type,merchant,txn_ref,ref_txn_id,is_emi_converted,emi_tenure_months"
    rows = [f"C1,{month_key(len(amounts) - i)}-10,{a},PURCHASE,Corner Cafe,P{i},,," for i, a in enumerate(amounts)]
    rows += ["C1,2026-10-12,500,REFUND,Corner Cafe,R1,P2,,", "C1,2026-10-13,199,FEE,,F1,,,",
             "C1,2026-10-14,900,PAYMENT,,PAY,,,", "C1,2026-09-20,3000,PURCHASE,Corner Cafe,E1,,true,3"]
    r = client.post(f"{U}/ingest/csv", files={"file": ("s.csv", "\n".join([head, *rows]), "text/csv")}, data={"as_of": "2026-12-15"})
    assert r.status_code == 200 and r.json()["status"] == "SUCCESS", r.text


def dump(client) -> dict[str, list]:
    """Every row of every table, and the schema itself."""
    con = client.app.state.store._con
    tables = [t for (t,) in con.execute("SELECT table_name FROM duckdb_tables() WHERE schema_name = 'main' ORDER BY 1").fetchall()]
    out = {t: sorted(map(repr, con.execute(f"SELECT * FROM {t}").fetchall())) for t in tables}
    out["(schema)"] = con.execute("SELECT sql FROM duckdb_tables() ORDER BY 1").fetchall()
    return out


def test_the_route_changes_no_table_whatever_is_asked(client, tmp_path):
    fill(client)
    before, files = dump(client), sorted(p.name for p in (tmp_path / "inbox").rglob("*"))
    assert sum(map(len, before.values())) > 40 and before["silver_emi_schedules"] and before["gold_reward_ledger"]
    query = {"target_min": "3000000", "target_max": "3500000", "months": "6", "exclude_months": "2026-11",
             "priority_overrides": json.dumps({"DINING": "LOW", "OTHER": "HIGH"}),
             "category_overrides": json.dumps({"CORNER CAFE": "DINING"})}
    r = client.get(f"{U}/budget-plan", params=query)
    assert r.status_code == 200, r.text
    # moved to DINING for the plan only: the 5% DINING rule still does not see this merchant
    assert category(r.json(), "DINING")["tier"] == "LOW"
    assert client.get(f"{U}/budget-plan").status_code == 200
    for bad in BAD_REQUESTS[:8]:
        assert client.get(f"{U}/budget-plan", params=bad).status_code == 422
    assert dump(client) == before and sorted(p.name for p in (tmp_path / "inbox").rglob("*")) == files
    assert {row["category"] for row in client.get(f"{U}/silver/transactions").json()["data"]} == {"OTHER"}
    assert all(row["capped_reward_paise"] == 0 for row in client.get(f"{U}/gold/reward-ledger").json()["data"])


def test_the_route_answers_with_the_plan_and_no_ids(client):
    assert client.get(f"{U}/budget-plan").json()["data_state"] == "NO_HISTORY"
    fill(client)
    body = client.get(f"{U}/budget-plan", params={"target_max": "4000000", "months": "3"}).json()
    assert (body["data_state"], body["run"]["status"], body["dq_failed"], body["as_of"]) == ("READY", "SUCCESS", False, "2026-12-15")
    assert set(body["run"]) == {"status", "finished_at"} and body["target"] == {"min_paise": 4_000_000, "max_paise": 4_000_000}
    assert not re.search(r"txn_|run_id|row_hash|user_id|C1", json.dumps(body))
    assert no_floats(body)


@pytest.mark.parametrize("bad", BAD_REQUESTS[:15], ids=lambda b: next(iter(b)) + "=" + next(iter(b.values()))[:14])
def test_the_route_refuses_in_words(client, bad):
    r = client.get(f"{U}/budget-plan", params=bad)
    assert r.status_code == 422 and isinstance(r.json()["detail"], str)
    assert not re.search(r"_|query", r.json()["detail"])


def test_the_route_is_scoped_to_the_profile(client):
    fill(client)
    assert client.post("/users", json={"user_id": "bob", "display_name": "Bob"}).status_code == 201
    assert client.get("/users/bob/budget-plan").json()["data_state"] == "NO_HISTORY"
    assert client.get("/users/nobody/budget-plan").status_code == 404
