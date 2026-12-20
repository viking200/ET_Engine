"""Gold rewards: rule precedence, exclusions, min_txn gate, 0 bps fallback, stateful/pooled caps for every
window type, proportional clawbacks that restore headroom, cross-cycle refunds on CLEARED cycles, EMI billing,
and the cycle summary (all 4 fixture cards). Every expected number is hand-computed in integer paise."""

from __future__ import annotations

import random
from datetime import date, timedelta

import pytest

from cc_engine.gold import (
    CapBook, Rule, build_gold, cap_status, order_rules, raw_reward_paise, reward_units, select_rule, window_key,
)
from cc_engine.config_loader import read_config, save_config
from cc_engine.models import CardSpec, RewardRuleSpec, UserConfig

from conftest import TEST_USER, build_all, fetch_dicts, ledger_by_ref, snapshot, txn

D = date.fromisoformat


def buy(card, d, amount, merchant, ref, **kw):
    return txn(card, d, amount, merchant=merchant, txn_ref=ref, **kw)


def refund(card, d, amount, of, ref):
    return txn(card, d, amount, "REFUND", ref_txn_id=of, txn_ref=ref)


def pay(card, d, amount, ref):
    return txn(card, d, amount, "PAYMENT", txn_ref=ref)


def _r(led, ref):
    x = led[ref]
    return (x["rule_id"], x["raw_reward_paise"], x["capped_reward_paise"], x["cap_status"])


def _usage(con, group):
    return {r["cap_window_key"]: (r["accrued_paise"], r["clawed_back_paise"], r["used_paise"], r["remaining_paise"])
            for r in fetch_dicts(con, "SELECT * FROM gold_cap_usage WHERE cap_group = ?", [group])}


def _add_rules(con, *specs: dict):
    """Simulate a user creating rules at runtime (validated against the stored config first)."""
    rules = tuple(RewardRuleSpec(**s).bind(TEST_USER) for s in specs)
    stored = read_config(con, TEST_USER)
    UserConfig(user_id=TEST_USER, cards=stored.cards, rules=stored.rules + rules, mappings=stored.mappings)
    save_config(con, UserConfig.model_construct(user_id=TEST_USER, cards=(), rules=rules, mappings=()))


# --- pure helpers --------------------------------------------------------------------------------
def test_pure_helpers_are_integer_and_floor():
    assert raw_reward_paise(9_999, 200) == 199          # 199.98 -> floor
    assert raw_reward_paise(33_333, 200) == 666
    assert reward_units(57_000, 25, 1) == 2_280 and reward_units(499, 25, 1) == 19
    assert reward_units(7, 1, 3) == 21                  # 1 unit = 1/3 paise
    assert cap_status(100, 100) == "APPLIED" and cap_status(100, 0) == "CAPPED" and cap_status(100, 1) == "PARTIAL_CAP"
    assert cap_status(0, 0) == "APPLIED"
    d = D("2026-03-31")
    assert window_key("CYCLE", d, "2026-03") == "2026-03"
    assert window_key("MONTH", d, "2026-02") == "2026-03"
    assert window_key("QUARTER", d, "x") == "2026-Q1" and window_key("QUARTER", D("2026-04-01"), "x") == "2026-Q2"
    assert window_key("YEAR", d, "x") == "2026"
    assert window_key("ROLLING_90D", d, "x") == "2026-01-01..2026-03-31"


def _rule(rid, mt, mv, prio, bps, min_txn=0, excluded=False):
    return Rule(rid, "C", mt, mv, prio, bps, excluded, min_txn, False, None, "NONE", None)


def test_rule_precedence_by_type_then_min_txn_fallthrough():
    # stored priorities are deliberately "wrong": precedence is derived from the rule type only
    rules = order_rules([_rule("d", "DEFAULT", None, 0, 100), _rule("c", "CATEGORY", "SHOPPING", 1, 300),
                         _rule("m", "MERCHANT", "FLIPKART", 99, 500), _rule("g", "CATEGORY", "TRAVEL", 10, 600, 50_000)])
    assert [r.rule_id for r in rules] == ["m", "c", "g", "d"]
    assert select_rule(rules, "FLIPKART", "SHOPPING", 100).rule_id == "m"   # MERCHANT beats CATEGORY
    assert select_rule(rules, "AMAZON", "SHOPPING", 100).rule_id == "c"     # CATEGORY beats DEFAULT
    assert select_rule(rules, "UBER", "TRAVEL", 49_999).rule_id == "d"      # gated by min_txn -> falls through
    assert select_rule(rules, "UBER", "TRAVEL", 50_000).rule_id == "g"
    assert select_rule([r for r in rules if r.match_type != "DEFAULT"], "X", "OTHER", 100) is None


def test_excluded_beats_merchant_beats_category_beats_default():
    rules = order_rules([
        _rule("base", "DEFAULT", None, 0, 100),
        _rule("cat_fuel", "CATEGORY", "FUEL", 0, 300),
        _rule("m_hpcl", "MERCHANT", "HPCL", 0, 500),
        _rule("x_fuel", "CATEGORY", "FUEL_EXCL", 500, 0, excluded=True),
        _rule("x_wallet", "CATEGORY", "WALLET", 500, 0, excluded=True),
        _rule("x_m", "MERCHANT", "PAYTM", 500, 0, excluded=True),
    ])
    assert [r.rule_id for r in rules] == ["x_m", "x_fuel", "x_wallet", "m_hpcl", "cat_fuel", "base"]
    # an excluded category outranks a positive merchant rule for the same transaction
    assert select_rule(rules, "HPCL", "WALLET", 10_000).rule_id == "x_wallet"
    assert select_rule(rules, "HPCL", "FUEL", 10_000).rule_id == "m_hpcl"
    assert select_rule(rules, "PAYTM", "FUEL", 10_000).rule_id == "x_m"
    assert select_rule(rules, "SHELL", "FUEL", 10_000).rule_id == "cat_fuel"
    assert select_rule(rules, "SHELL", "OTHER", 10_000).rule_id == "base"


def test_rule_rank_is_auto_assigned_on_specs():
    from cc_engine.models import rule_rank
    spec = RewardRuleSpec(rule_id="r", card_id="C", rule_name="Fuel excluded", match_type="CATEGORY",
                          match_value="FUEL", priority=999, reward_rate_bps=0, is_excluded=True)
    assert spec.priority == rule_rank("CATEGORY", True) == 20
    no_prio = RewardRuleSpec(rule_id="r", card_id="C", rule_name="Base", match_type="DEFAULT", reward_rate_bps=100)
    assert no_prio.priority == 100 and no_prio.bind(TEST_USER).priority == 100
    assert rule_rank("DEFAULT", True) == 100  # an excluded DEFAULT still ranks last
    assert rule_rank("MERCHANT", True) < rule_rank("CATEGORY", True) < rule_rank("MERCHANT", False) \
        < rule_rank("CATEGORY", False) < rule_rank("DEFAULT", False)


def test_card_fees_accrue_zero_even_when_rules_match(db, tmp_path):
    """FEE rows (card fees) never reach rule matching: no ledger row, 0 reward, whatever matches."""
    build_all(db, tmp_path, [
        txn("FLIPKART_AXIS", "2026-03-10", "1,000", "FEE", merchant="Flipkart", txn_ref="FEE1"),  # MERCHANT 5% rule
        txn("FLIPKART_AXIS", "2026-03-10", "500", "FEE", merchant="Swiggy", txn_ref="FEE2"),      # CATEGORY 4% rule
        txn("FLIPKART_AXIS", "2026-03-10", "250", "FEE", merchant="", txn_ref="FEE3"),            # DEFAULT 1.5%
        buy("FLIPKART_AXIS", "2026-03-10", "1,000", "Flipkart", "B1"),
    ], as_of="2026-05-01")
    led = ledger_by_ref(db)
    assert set(led) == {"B1"} and _r(led, "B1") == ("FLIPKART_AXIS.FLIPKART", 5000, 5000, "APPLIED")
    cs = fetch_dicts(db, "SELECT * FROM gold_cycle_summary WHERE card_id = 'FLIPKART_AXIS' AND billing_cycle = '2026-03'")[0]
    assert cs["fees_paise"] == 175_000 and cs["rewards_earned_paise"] == 5_000
    assert _usage(db, "FK_5PCT") == {"2026-Q1": (5000, 0, 5000, 395000)}  # fees consumed no cap headroom


# --- SLICE -------------------------------------------------------------------------------------------
def test_slice_default_exclusions_and_fashion_cycle_cap(db, tmp_path):
    build_all(db, tmp_path, [
        buy("SLICE", "2026-03-02", "1,000", "AMAZON", "S1"),
        buy("SLICE", "2026-03-02", "2,000", "HPCL", "S2"),
        buy("SLICE", "2026-03-02", "500", "PAYTM WALLET LOAD", "S3"),
        buy("SLICE", "2026-03-03", "10,000", "NoBroker RENT", "S4"),
        buy("SLICE", "2026-03-05", "6,000", "Myntra", "S5"),
        buy("SLICE", "2026-03-06", "5,000", "AJIO", "S6"),      # crosses the 50,000 paise cycle cap
        buy("SLICE", "2026-03-07", "1,000", "Myntra", "S7"),    # cap exhausted
        buy("SLICE", "2026-04-01", "1,000", "Myntra", "S8"),    # next billing cycle: fresh cap
        buy("SLICE", "2026-03-08", "99.99", "Corner Cafe", "S9"),
    ], as_of="2026-05-01")
    led = ledger_by_ref(db)
    assert _r(led, "S1") == ("SLICE.DEFAULT", 2000, 2000, "APPLIED")
    assert _r(led, "S2") == ("SLICE.EXCL_FUEL", 0, 0, "EXCLUDED")
    assert _r(led, "S3") == ("SLICE.EXCL_WALLET", 0, 0, "EXCLUDED")
    assert _r(led, "S4") == ("SLICE.EXCL_RENT", 0, 0, "EXCLUDED")
    assert _r(led, "S5") == ("SLICE.FASHION", 30000, 30000, "APPLIED")
    assert _r(led, "S6") == ("SLICE.FASHION", 25000, 20000, "PARTIAL_CAP")
    assert _r(led, "S7") == ("SLICE.FASHION", 5000, 0, "CAPPED")
    assert _r(led, "S8") == ("SLICE.FASHION", 5000, 5000, "APPLIED")
    assert _r(led, "S9") == ("SLICE.DEFAULT", 199, 199, "APPLIED")
    assert [led[k]["cap_headroom_before_paise"] for k in ("S5", "S6", "S7", "S8")] == [50000, 20000, 0, 50000]
    assert led["S6"]["cap_window_type"] == "CYCLE" and led["S6"]["cap_window_key"] == "2026-03"
    assert led["S1"]["cap_group"] is None and led["S1"]["cap_headroom_before_paise"] is None
    assert all(x["reward_units"] == x["capped_reward_paise"] for x in led.values())  # cashback: 1 unit = 1 paise
    assert _usage(db, "SLICE_FASHION") == {"2026-03": (50000, 0, 50000, 0), "2026-04": (5000, 0, 5000, 45000)}


# --- FLIPKART_AXIS -----------------------------------------------------------------------------------
def test_flipkart_myntra_pool_one_quarter_cap_food_separate(db, tmp_path):
    build_all(db, tmp_path, [
        buy("FLIPKART_AXIS", "2026-01-15", "60,000", "Flipkart", "F1"),   # 300000 of the 400000 pool
        buy("FLIPKART_AXIS", "2026-02-10", "30,000", "MYNTRA", "F2"),     # 150000 raw, 100000 left -> partial
        buy("FLIPKART_AXIS", "2026-03-20", "10,000", "Swiggy", "F5"),     # FOOD: its own FK_4PCT bucket
        buy("FLIPKART_AXIS", "2026-03-31", "1,000", "Flipkart", "F3"),    # pool exhausted
        buy("FLIPKART_AXIS", "2026-04-05", "1,000", "Flipkart", "F4"),    # cycle 2026-03 but calendar Q2
        buy("FLIPKART_AXIS", "2026-04-05", "1,000", "AMAZON", "F6"),
    ], as_of="2026-05-01")
    led = ledger_by_ref(db)
    assert _r(led, "F1") == ("FLIPKART_AXIS.FLIPKART", 300000, 300000, "APPLIED")
    assert _r(led, "F2") == ("FLIPKART_AXIS.MYNTRA", 150000, 100000, "PARTIAL_CAP")
    assert _r(led, "F3") == ("FLIPKART_AXIS.FLIPKART", 5000, 0, "CAPPED")
    assert _r(led, "F4") == ("FLIPKART_AXIS.FLIPKART", 5000, 5000, "APPLIED")
    assert _r(led, "F5") == ("FLIPKART_AXIS.FOOD", 40000, 40000, "APPLIED")
    assert _r(led, "F6") == ("FLIPKART_AXIS.DEFAULT", 1500, 1500, "APPLIED")
    assert (led["F4"]["billing_cycle"], led["F4"]["cap_window_key"]) == ("2026-03", "2026-Q2")
    assert {led[k]["cap_group"] for k in ("F1", "F2", "F3", "F4")} == {"FK_5PCT"}
    assert _usage(db, "FK_5PCT") == {"2026-Q1": (400000, 0, 400000, 0), "2026-Q2": (5000, 0, 5000, 395000)}
    assert _usage(db, "FK_4PCT") == {"2026-Q1": (40000, 0, 40000, 360000)}


def test_user_created_rule_specificity_and_zero_bps_fallback(db, tmp_path):
    _add_rules(db, dict(rule_id="FK.SHOP", card_id="FLIPKART_AXIS", rule_name="Shopping 3%", match_type="CATEGORY",
                        match_value="SHOPPING", priority=20, reward_rate_bps=300))
    bare = CardSpec(card_id="BARE", display_name="No rules yet", issuer="Bank", cycle_start_day=1,
                    due_days_after_cycle_end=15, reward_unit="CASHBACK", unit_value_paise_num=1,
                    unit_value_paise_den=1).bind(TEST_USER)
    save_config(db, UserConfig(user_id=TEST_USER, cards=(bare,)))
    build_all(db, tmp_path, [
        buy("FLIPKART_AXIS", "2026-03-10", "1,000", "Flipkart", "X1"),  # MERCHANT 500 beats CATEGORY 300 at prio 20
        buy("FLIPKART_AXIS", "2026-03-10", "1,000", "AMAZON", "X2"),    # CATEGORY 300 beats DEFAULT 150
        buy("BARE", "2026-03-10", "1,000", "AMAZON", "X3"),             # card with no rules: 0 bps fallback
    ], as_of="2026-05-01")
    led = ledger_by_ref(db)
    assert _r(led, "X1") == ("FLIPKART_AXIS.FLIPKART", 5000, 5000, "APPLIED")
    assert _r(led, "X2") == ("FK.SHOP", 3000, 3000, "APPLIED")
    x3 = led["X3"]
    assert (x3["match_type"], x3["rule_id"], x3["reward_rate_bps"], x3["capped_reward_paise"], x3["cap_status"]) == (
        "NONE", None, 0, 0, "APPLIED")
    assert x3["eligible_spend_paise"] == 100000


# --- AURORA_TRAVEL ----------------------------------------------------------------------------------
def test_aurora_points_min_gate_month_and_year_caps(db, tmp_path):
    build_all(db, tmp_path, [
        buy("AURORA_TRAVEL", "2026-03-10", "499.99", "Uber", "A1"),        # below min_txn -> DEFAULT 1%
        buy("AURORA_TRAVEL", "2026-03-10", "500.00", "Uber", "A2"),        # TRAVEL 6%
        buy("AURORA_TRAVEL", "2026-03-12", "40,000", "MakeMyTrip", "A3"),
        buy("AURORA_TRAVEL", "2026-03-14", "20,000", "IndiGo", "A4"),      # month cap boundary -> partial
        buy("AURORA_TRAVEL", "2026-03-20", "1,000", "IRCTC", "A5"),        # month cap exhausted (cycle 2026-03)
        buy("AURORA_TRAVEL", "2026-04-01", "1,000", "IRCTC", "A6"),        # SAME billing cycle, new calendar month
        buy("AURORA_TRAVEL", "2026-06-01", "8,10,000", "Zomato", "A7"),    # year cap boundary -> partial
        buy("AURORA_TRAVEL", "2026-12-31", "1,000", "Swiggy", "A8"),       # year cap exhausted
        buy("AURORA_TRAVEL", "2027-01-01", "1,000", "Swiggy", "A9"),       # new calendar year
        buy("AURORA_TRAVEL", "2026-03-20", "2,000", "HPCL", "A10"),
    ], as_of="2027-02-01")
    led = ledger_by_ref(db)
    assert _r(led, "A1") == ("AURORA_TRAVEL.DEFAULT", 499, 499, "APPLIED")
    assert _r(led, "A2") == ("AURORA_TRAVEL.TRAVEL", 3000, 3000, "APPLIED")
    assert _r(led, "A3") == ("AURORA_TRAVEL.TRAVEL", 240000, 240000, "APPLIED")
    assert _r(led, "A4") == ("AURORA_TRAVEL.TRAVEL", 120000, 57000, "PARTIAL_CAP")
    assert _r(led, "A5") == ("AURORA_TRAVEL.TRAVEL", 6000, 0, "CAPPED")
    assert _r(led, "A6") == ("AURORA_TRAVEL.TRAVEL", 6000, 6000, "APPLIED")
    assert _r(led, "A7") == ("AURORA_TRAVEL.DINING", 2430000, 2400000, "PARTIAL_CAP")
    assert _r(led, "A8") == ("AURORA_TRAVEL.DINING", 3000, 0, "CAPPED")
    assert _r(led, "A9") == ("AURORA_TRAVEL.DINING", 3000, 3000, "APPLIED")
    assert _r(led, "A10") == ("AURORA_TRAVEL.EXCL_FUEL", 0, 0, "EXCLUDED")
    # POINTS: 1 point = 25 paise, units = floor(granted / 25)
    assert {k: led[k]["reward_units"] for k in ("A1", "A2", "A4", "A6", "A7")} == {
        "A1": 19, "A2": 120, "A4": 2280, "A6": 240, "A7": 96000}
    assert (led["A5"]["billing_cycle"], led["A6"]["billing_cycle"]) == ("2026-03", "2026-03")
    assert (led["A6"]["cap_window_key"], led["A7"]["cap_window_key"], led["A9"]["cap_window_key"]) == (
        "2026-04", "2026", "2027")
    assert _usage(db, "AURORA_TRAVEL_MONTHLY")["2026-03"] == (300000, 0, 300000, 0)


def test_rolling_90_day_cap_window_slides(db, tmp_path):
    _add_rules(db, dict(rule_id="AURORA.SHOP_R90", card_id="AURORA_TRAVEL", rule_name="Shopping 10% (rolling cap)",
                        match_type="CATEGORY", match_value="SHOPPING", priority=25, reward_rate_bps=1000,
                        is_capped=True, cap_amount_paise=10_000, cap_window_type="ROLLING_90D",
                        cap_group="AURORA_SHOP_R90"))
    build_all(db, tmp_path, [
        buy("AURORA_TRAVEL", "2026-01-01", "600", "AMAZON", "R1"),
        buy("AURORA_TRAVEL", "2026-03-01", "600", "AMAZON", "R2"),  # R1 in window: 4000 headroom
        buy("AURORA_TRAVEL", "2026-03-31", "600", "AMAZON", "R3"),  # window 01-01..03-31 still holds R1
        buy("AURORA_TRAVEL", "2026-04-01", "600", "AMAZON", "R4"),  # R1 slides out
        buy("AURORA_TRAVEL", "2026-04-02", "600", "AMAZON", "R5"),
    ], as_of="2026-05-01")
    led = ledger_by_ref(db)
    assert [led[k]["cap_status"] for k in ("R1", "R2", "R3", "R4", "R5")] == [
        "APPLIED", "PARTIAL_CAP", "CAPPED", "APPLIED", "CAPPED"]
    assert [led[k]["capped_reward_paise"] for k in ("R1", "R2", "R3", "R4", "R5")] == [6000, 4000, 0, 6000, 0]
    assert led["R3"]["cap_window_key"] == "2026-01-01..2026-03-31"
    assert D(led["R4"]["cap_window_key"][:10]) == D("2026-04-01") - timedelta(days=89)
    usage = _usage(db, "AURORA_SHOP_R90")
    assert len(usage) == 5 and all(used <= 10_000 for _, _, used, _ in usage.values())
    assert usage["2026-01-02..2026-04-01"] == (10000, 0, 10000, 0)


@pytest.mark.parametrize("window", ["CYCLE", "MONTH", "BILLING_QUARTER", "QUARTER", "YEAR", "ROLLING_90D"])
def test_cap_book_totals_equal_a_rescan_of_every_purchase(window):
    """The running totals against the definition: add up each purchase (or unlinked clawback) inside the window."""
    rnd, caps, cap = random.Random(window), CapBook(), 5_000
    rule = Rule("R", "C", "DEFAULT", None, 100, 100, False, 0, True, cap, window, "G")
    bought, unlinked, slots = [], [], []  # [window key, date, accrued, net] per purchase / unlinked clawback

    def total(rows, key, d, col=3):
        return sum(r[col] for r in rows if (d - timedelta(days=89) <= r[1] <= d if window == "ROLLING_90D" else r[0] == key))

    for d in sorted(D("2025-01-01") + timedelta(days=rnd.randrange(500)) for _ in range(600)):  # with same-day ties
        key = window_key(window, d, f"{d:%Y-%m}", 1)
        if bought and rnd.random() < 0.3:  # refund of any earlier purchase, whatever window it was in
            i = rnd.randrange(len(bought))
            claw = rnd.randint(0, bought[i][3])
            bought[i][3] -= claw
            slots[i].net -= claw
        room = max(total(bought, key, d) - total(unlinked, key, d), 0)
        assert caps.unlinked_room("C", rule, key, d) == room
        if room and rnd.random() < 0.2:
            claw = rnd.randint(1, room)
            caps.take_unlinked("C", rule, key, d, claw)
            unlinked.append([key, d, claw, claw])
        headroom = caps.headroom("C", rule, key, d)
        assert headroom == max(cap - total(bought, key, d), 0)
        granted = min(rnd.randrange(1_500), headroom)
        slots.append(caps.consume("C", rule, key, d, granted))
        bought.append([key, d, granted, granted])
    assert caps.usage_rows() == [
        ("C", "G", window, key, cap, total(bought, key, d, 2), total(bought, key, d, 2) - total(bought, key, d),
         total(bought, key, d)) for key, d in sorted({r[0]: r[1] for r in bought}.items())]


# --- NOVA_CASHBACK ----------------------------------------------------------------------------------
def test_nova_cycle_cap_resets_on_cycle_not_month_and_quarter_cap(db, tmp_path):
    build_all(db, tmp_path, [
        buy("NOVA_CASHBACK", "2026-03-20", "3,000", "BigBasket", "N1"),   # cycle 2026-02 (02-25..03-24)
        buy("NOVA_CASHBACK", "2026-03-24", "2,000", "Blinkit", "N2"),     # same cycle: partial
        buy("NOVA_CASHBACK", "2026-03-25", "1,000", "Blinkit", "N3"),     # same month, NEW cycle: fresh cap
        buy("NOVA_CASHBACK", "2026-01-10", "38,000", "BookMyShow", "N4"),
        buy("NOVA_CASHBACK", "2026-02-10", "4,000", "Netflix", "N5"),     # quarter cap boundary
        buy("NOVA_CASHBACK", "2026-04-01", "500", "Netflix", "N6"),       # Q2
        buy("NOVA_CASHBACK", "2026-03-01", "5,000", "ELECTRICITY BOARD", "N7"),
        buy("NOVA_CASHBACK", "2026-03-01", "1,000", "PHONEPE WALLET", "N8"),
        buy("NOVA_CASHBACK", "2026-03-01", "1,234.56", "AMAZON", "N9"),
    ], as_of="2026-05-01")
    led = ledger_by_ref(db)
    assert _r(led, "N1") == ("NOVA_CASHBACK.GROCERY", 15000, 15000, "APPLIED")
    assert _r(led, "N2") == ("NOVA_CASHBACK.GROCERY", 10000, 5000, "PARTIAL_CAP")
    assert _r(led, "N3") == ("NOVA_CASHBACK.GROCERY", 5000, 5000, "APPLIED")
    assert (led["N2"]["cap_window_key"], led["N3"]["cap_window_key"]) == ("2026-02", "2026-03")
    assert _r(led, "N4") == ("NOVA_CASHBACK.ENTERTAINMENT", 95000, 95000, "APPLIED")
    assert _r(led, "N5") == ("NOVA_CASHBACK.ENTERTAINMENT", 10000, 5000, "PARTIAL_CAP")
    assert _r(led, "N6") == ("NOVA_CASHBACK.ENTERTAINMENT", 1250, 1250, "APPLIED")
    assert _r(led, "N7") == ("NOVA_CASHBACK.EXCL_UTIL", 0, 0, "EXCLUDED")
    assert _r(led, "N8") == ("NOVA_CASHBACK.EXCL_WALLET", 0, 0, "EXCLUDED")
    assert _r(led, "N9") == ("NOVA_CASHBACK.DEFAULT", 1234, 1234, "APPLIED")


# --- refunds / clawbacks --------------------------------------------------------------------------
def test_proportional_clawback_partial_full_and_over_refund(db, tmp_path):
    build_all(db, tmp_path, [
        buy("SLICE", "2026-03-02", "333.33", "AMAZON", "P"),
        refund("SLICE", "2026-03-05", "111.11", "P", "RF1"),
        refund("SLICE", "2026-03-06", "222.22", "P", "RF2"),
        refund("SLICE", "2026-03-07", "10", "P", "RF3"),            # refunds beyond the purchase amount
    ], as_of="2026-05-01")
    led = ledger_by_ref(db)
    assert led["P"]["capped_reward_paise"] == 666
    claws = [(led[k]["entry_type"], led[k]["eligible_spend_paise"], led[k]["capped_reward_paise"],
              led[k]["signed_reward_paise"]) for k in ("RF1", "RF2", "RF3")]
    assert claws == [("CLAWBACK", 11111, 222, -222), ("CLAWBACK", 22222, 444, -444), ("CLAWBACK", 0, 0, 0)]
    assert all(led[k]["ref_txn_id"] == led["P"]["txn_id"] for k in ("RF1", "RF2", "RF3"))
    assert sum(x["signed_reward_paise"] for x in led.values()) == 0  # full refund claws back exactly the accrual
    assert sum(x["signed_reward_units"] for x in led.values()) == 0


def test_clawback_restores_cap_headroom_without_regranting_history(db, tmp_path):
    build_all(db, tmp_path, [
        buy("SLICE", "2026-03-02", "10,000", "Myntra", "M1"),       # fills the 50000 cycle cap
        buy("SLICE", "2026-03-03", "2,000", "Myntra", "M2"),        # CAPPED
        refund("SLICE", "2026-03-04", "4,000", "M1", "RF"),         # claws back 20000 -> headroom 20000
        buy("SLICE", "2026-03-05", "2,000", "Myntra", "M3"),        # now fully granted
        buy("SLICE", "2026-03-06", "5,000", "AJIO", "M4"),          # 25000 raw vs 10000 headroom
    ], as_of="2026-05-01")
    led = ledger_by_ref(db)
    assert _r(led, "M1") == ("SLICE.FASHION", 50000, 50000, "APPLIED")
    assert _r(led, "M2") == ("SLICE.FASHION", 10000, 0, "CAPPED")       # not re-granted retroactively
    assert led["RF"]["capped_reward_paise"] == 20000 and led["RF"]["cap_window_key"] == "2026-03"
    assert _r(led, "M3") == ("SLICE.FASHION", 10000, 10000, "APPLIED")
    assert led["M3"]["cap_headroom_before_paise"] == 20000
    assert _r(led, "M4") == ("SLICE.FASHION", 25000, 10000, "PARTIAL_CAP")
    assert _usage(db, "SLICE_FASHION") == {"2026-03": (70000, 20000, 50000, 0)}


def test_clawback_of_partial_cap_is_proportional_to_what_was_earned(db, tmp_path):
    build_all(db, tmp_path, [
        buy("SLICE", "2026-03-02", "6,000", "Myntra", "Q1"),
        buy("SLICE", "2026-03-03", "5,000", "AJIO", "Q2"),          # earned 20000 of 25000 raw
        refund("SLICE", "2026-03-10", "2,500", "Q2", "QR"),
        buy("SLICE", "2026-03-11", "2,000", "HPCL", "Q3"),
        refund("SLICE", "2026-03-12", "-500", "Q3", "QR3"),         # negative-amount refund of an excluded buy
    ], as_of="2026-05-01")
    led = ledger_by_ref(db)
    assert (led["QR"]["raw_reward_paise"], led["QR"]["capped_reward_paise"], led["QR"]["cap_status"]) == (
        12500, 10000, "PARTIAL_CAP")
    assert (led["QR3"]["capped_reward_paise"], led["QR3"]["cap_status"], led["QR3"]["eligible_spend_paise"]) == (
        0, "EXCLUDED", 50000)


def test_negative_purchase_with_ref_is_a_refund(db, tmp_path):
    build_all(db, tmp_path, [
        buy("SLICE", "2026-03-02", "1,000", "AMAZON", "NP"),
        txn("SLICE", "2026-03-04", "-1,000", "PURCHASE", merchant="AMAZON", ref_txn_id="NP", txn_ref="NPR"),
    ], as_of="2026-05-01")
    led = ledger_by_ref(db)
    assert led["NPR"]["entry_type"] == "CLAWBACK" and led["NPR"]["capped_reward_paise"] == 2000
    assert db.execute("SELECT txn_type FROM silver_transactions WHERE source_txn_ref = 'NPR'").fetchone()[0] == "REFUND"


BASE_CLEARED = [
    buy("SLICE", "2026-03-05", "1,000", "AMAZON", "X"),
    buy("SLICE", "2026-03-06", "500", "AMAZON", "Y"),
    pay("SLICE", "2026-04-03", "1,500", "PAY1"),                    # clears the March statement
]
CYCLE_ORDER = "card_id, billing_cycle"


def test_cross_cycle_refund_on_cleared_cycle_keeps_history_intact(db, tmp_path):
    build_all(db, tmp_path, BASE_CLEARED, as_of="2026-06-01", name="a.csv")
    march_before = [r for r in snapshot(db, "gold_cycle_summary", CYCLE_ORDER) if r["billing_cycle"] == "2026-03"]
    assert march_before[0]["cycle_status"] == "CLEARED"

    build_all(db, tmp_path, [refund("SLICE", "2026-05-10", "400", "X", "XR"),
                             refund("SLICE", "2026-03-20", "100", "Y", "YR")], as_of="2026-06-01", name="b.csv")
    rows = {r["billing_cycle"]: r for r in snapshot(db, "gold_cycle_summary", CYCLE_ORDER)}
    led = ledger_by_ref(db)
    xr, yr = led["XR"], led["YR"]
    assert (xr["billing_cycle"], xr["ref_billing_cycle"], xr["capped_reward_paise"], xr["clawback_on_cleared_cycle"]) == (
        "2026-05", "2026-03", 800, True)
    assert (yr["billing_cycle"], yr["clawback_on_cleared_cycle"]) == ("2026-03", False)  # same-cycle refund
    may = rows["2026-05"]
    assert (may["refunds_paise"], may["rewards_clawed_back_paise"], may["cleared_cycle_clawback_paise"],
            may["net_rewards_paise"]) == (40000, 800, 800, -800)
    # the March statement only changes by its own same-cycle refund; the May clawback never touches it
    march = rows["2026-03"]
    for col in ("purchases_paise", "payments_paise", "fees_paise", "rewards_earned_paise", "opening_balance_paise"):
        assert march[col] == march_before[0][col]
    assert (march["refunds_paise"], march["rewards_clawed_back_paise"]) == (10000, 200)
    assert (rows["2026-04"]["closing_balance_paise"], may["closing_balance_paise"], may["total_due_paise"]) == (
        -10000, -50000, 0)


def test_refund_of_billed_but_unpaid_cycle_is_not_flagged(db, tmp_path):
    build_all(db, tmp_path, [buy("SLICE", "2026-03-05", "1,000", "AMAZON", "U"),
                             buy("SLICE", "2026-03-06", "2,000", "AMAZON", "V"),
                             refund("SLICE", "2026-04-10", "500", "U", "UR")], as_of="2026-06-01")
    status, credit, paid = db.execute("SELECT status, credit_applied_paise, payments_applied_paise"
                                      " FROM silver_cycle_status WHERE billing_cycle = '2026-03'").fetchone()
    # the refund credit covers only part of March; carried credit is not a payment, so it stays BILLED (unpaid)
    assert (status, credit, paid) == ("BILLED", 50_000, 0)
    led = ledger_by_ref(db)
    assert led["UR"]["clawback_on_cleared_cycle"] is False and led["UR"]["capped_reward_paise"] == 1000


# --- cycle summary: EMI billing, separated ledgers, settlement ------------------------------------------
def test_cycle_summary_bills_emi_installments_and_keeps_rewards_out_of_balance(db, tmp_path):
    build_all(db, tmp_path, [
        buy("FLIPKART_AXIS", "2025-11-20", "24,000", "Flipkart", "E1", emi="Y", tenure="6"),
        buy("FLIPKART_AXIS", "2025-11-22", "1,000", "AMAZON", "E2"),
        txn("FLIPKART_AXIS", "2025-11-25", "500", "FEE", txn_ref="E3"),
        pay("FLIPKART_AXIS", "2025-12-20", "2,000", "E4"),
    ], as_of="2026-06-01")
    sched = fetch_dicts(db, "SELECT * FROM silver_emi_schedules ORDER BY installment_no")
    rows = snapshot(db, "gold_cycle_summary", CYCLE_ORDER)
    assert [r["billing_cycle"] for r in rows] == ["2025-11", "2025-12", "2026-01", "2026-02", "2026-03", "2026-04"]
    first = rows[0]
    inst1 = sched[0]["principal_component_paise"] + sched[0]["interest_component_paise"]
    assert (first["purchases_paise"], first["emi_installments_paise"], first["fees_paise"]) == (
        100000, inst1, 50000 + 24000)                               # principal never billed as spend
    assert first["net_spend_paise"] == 100000 + inst1
    assert [r["emi_installments_paise"] for r in rows] == [
        s["principal_component_paise"] + s["interest_component_paise"] for s in sched]
    assert [r["emi_outstanding_principal_paise"] for r in rows] == [s["remaining_principal_paise"] for s in sched]
    prev = 0
    for r in rows:                                                  # balance chain, rewards never netted in
        assert r["opening_balance_paise"] == prev
        assert r["closing_balance_paise"] == (r["opening_balance_paise"] + r["net_spend_paise"] + r["fees_paise"]
                                              - r["payments_paise"])
        prev = r["closing_balance_paise"]
    assert prev == 100000 + 50000 + sum(s["monthly_installment_paise"] for s in sched) - 200000
    assert (first["rewards_earned_paise"], first["net_reward_units"]) == (120000 + 1500, 121500)
    led = ledger_by_ref(db)
    assert _r(led, "E1") == ("FLIPKART_AXIS.FLIPKART", 120000, 120000, "APPLIED")  # earns on principal once


def test_settlement_status_follows_silver_is_settled(db, tmp_path):
    build_all(db, tmp_path, BASE_CLEARED + [buy("SLICE", "2026-04-10", "100", "AMAZON", "Z")], as_of="2026-04-20")
    led = ledger_by_ref(db)
    assert (led["X"]["settlement_status"], led["Y"]["settlement_status"], led["Z"]["settlement_status"]) == (
        "SETTLED", "SETTLED", "UNSETTLED")


def test_gold_rebuild_is_deterministic(db, tmp_path):
    run_id = build_all(db, tmp_path, BASE_CLEARED + [refund("SLICE", "2026-05-10", "400", "X", "XR")],
                       as_of="2026-06-01")
    tables = {"gold_reward_ledger": "ledger_id", "gold_cap_usage": "card_id, cap_group, cap_window_key",
              "gold_cycle_summary": CYCLE_ORDER}
    before = {t: snapshot(db, t, o, drop=()) for t, o in tables.items()}
    build_gold(db, TEST_USER, run_id)
    assert {t: snapshot(db, t, o, drop=()) for t, o in tables.items()} == before
