"""Billing-cycle mapper: cycle_start_day -> billing_cycle ('YYYY-MM'), cycle_start/end_date, due_date.

Also loads the 4 fixture cards with strict_labels=True and asserts the claims in the fixture file headers.
"""

from __future__ import annotations

from datetime import date, timedelta

import pytest

from cc_engine.bronze import ingest_file
from cc_engine.config_loader import lint_config, load_user_config
from cc_engine.silver import (
    build_silver, cycle_key_add, cycle_range, cycle_start_date, cycle_window, days_in_month, map_cycle,
)

from conftest import FIXTURES_DIR, TEST_USER, fetch_dicts, txn, write_csv

D = date.fromisoformat


@pytest.fixture(scope="module")
def fixture_cfg():
    return load_user_config(TEST_USER, FIXTURES_DIR, strict_labels=True)


@pytest.fixture(scope="module")
def card_terms(fixture_cfg):
    """card_id -> (cycle_start_day, due_days_after_cycle_end), read from the fixture config, not hard-coded."""
    return {c.card_id: (c.cycle_start_day, c.due_days_after_cycle_end) for c in fixture_cfg.cards}


# --- fixture loading + header claims ----------------------------------------------------------
class TestFixtureHeaderClaims:
    def test_strict_label_load_has_no_label_issues(self, fixture_cfg):
        assert fixture_cfg.user_id == TEST_USER
        assert {c.card_id for c in fixture_cfg.cards} == {"SLICE", "FLIPKART_AXIS", "AURORA_TRAVEL", "NOVA_CASHBACK"}
        assert [i for i in lint_config(fixture_cfg) if i.code.startswith("LABEL_")] == []
        assert all(c.user_id == TEST_USER for c in fixture_cfg.cards)

    def test_cycle_start_days(self, card_terms):
        assert {k: v[0] for k, v in card_terms.items()} == {
            "SLICE": 1, "FLIPKART_AXIS": 9, "AURORA_TRAVEL": 16, "NOVA_CASHBACK": 25}

    def test_slice_exclusions_and_fashion_cycle_cap(self, fixture_cfg):
        rules = [r for r in fixture_cfg.rules if r.card_id == "SLICE"]
        assert {r.match_value for r in rules if r.is_excluded} == {"FUEL", "WALLET", "RENT"}
        assert all(r.reward_rate_bps == 0 for r in rules if r.is_excluded)
        (fashion,) = [r for r in rules if r.match_value == "FASHION"]
        assert (fashion.match_type, fashion.is_capped, fashion.cap_amount_paise, fashion.cap_window_type) == (
            "CATEGORY", True, 50_000, "CYCLE")

    def test_flipkart_myntra_share_one_quarter_cap_food_separate(self, fixture_cfg):
        rules = {r.match_value: r for r in fixture_cfg.rules if r.card_id == "FLIPKART_AXIS"}
        fk, myn, food = rules["FLIPKART"], rules["MYNTRA"], rules["FOOD"]
        assert fk.cap_group == myn.cap_group == "FK_5PCT"
        assert (fk.cap_amount_paise, fk.cap_window_type) == (myn.cap_amount_paise, myn.cap_window_type)
        assert fk.cap_window_type == "QUARTER"
        assert food.cap_group == "FK_4PCT" != fk.cap_group
        assert food.match_type == "CATEGORY" and food.reward_rate_bps == 400

    def test_aurora_points_min_gate_month_and_year_caps(self, fixture_cfg):
        (card,) = [c for c in fixture_cfg.cards if c.card_id == "AURORA_TRAVEL"]
        assert (card.reward_unit, card.unit_value_paise_num, card.unit_value_paise_den) == ("POINTS", 25, 1)
        rules = {r.match_value: r for r in fixture_cfg.rules if r.card_id == "AURORA_TRAVEL"}
        assert rules["TRAVEL"].min_txn_paise == 50_000 and rules["TRAVEL"].cap_window_type == "MONTH"
        assert rules["FOOD"].cap_window_type == "YEAR"

    def test_nova_cycle_and_quarter_caps_zero_emi_fee(self, fixture_cfg):
        (card,) = [c for c in fixture_cfg.cards if c.card_id == "NOVA_CASHBACK"]
        assert (card.emi.processing_fee_bps, card.emi.processing_fee_min_paise) == (0, 0)
        windows = {r.cap_window_type for r in fixture_cfg.rules if r.card_id == "NOVA_CASHBACK" and r.is_capped}
        assert windows == {"CYCLE", "QUARTER"}

    def test_every_card_has_exactly_one_default_rule(self, fixture_cfg):
        for card in fixture_cfg.cards:
            defaults = [r for r in fixture_cfg.rules if r.card_id == card.card_id and r.match_type == "DEFAULT"]
            assert len(defaults) == 1, card.card_id


# --- pure mapper: hand-checked boundaries -----------------------------------------------------
@pytest.mark.parametrize("card_id, d, key, start, end, due", [
    # SLICE: calendar month (start 1st), due +15
    ("SLICE", "2028-02-29", "2028-02", "2028-02-01", "2028-02-29", "2028-03-15"),   # leap day
    ("SLICE", "2027-02-28", "2027-02", "2027-02-01", "2027-02-28", "2027-03-15"),   # non-leap February
    ("SLICE", "2026-12-31", "2026-12", "2026-12-01", "2026-12-31", "2027-01-15"),   # due crosses year
    ("SLICE", "2026-01-01", "2026-01", "2026-01-01", "2026-01-31", "2026-02-15"),
    # FLIPKART_AXIS: 9th -> 8th, due +18, crossing month and year ends
    ("FLIPKART_AXIS", "2025-12-31", "2025-12", "2025-12-09", "2026-01-08", "2026-01-26"),
    ("FLIPKART_AXIS", "2026-01-08", "2025-12", "2025-12-09", "2026-01-08", "2026-01-26"),  # last day -> prior key
    ("FLIPKART_AXIS", "2026-01-09", "2026-01", "2026-01-09", "2026-02-08", "2026-02-26"),  # start day -> new key
    ("FLIPKART_AXIS", "2024-02-29", "2024-02", "2024-02-09", "2024-03-08", "2024-03-26"),
    # AURORA_TRAVEL: 16th -> 15th, due +20 (due date lands differently in leap / non-leap Feb)
    ("AURORA_TRAVEL", "2024-02-15", "2024-01", "2024-01-16", "2024-02-15", "2024-03-06"),
    ("AURORA_TRAVEL", "2023-02-15", "2023-01", "2023-01-16", "2023-02-15", "2023-03-07"),
    ("AURORA_TRAVEL", "2024-02-16", "2024-02", "2024-02-16", "2024-03-15", "2024-04-04"),
    # NOVA_CASHBACK: 25th -> 24th, due +21
    ("NOVA_CASHBACK", "2024-02-24", "2024-01", "2024-01-25", "2024-02-24", "2024-03-16"),
    ("NOVA_CASHBACK", "2024-02-25", "2024-02", "2024-02-25", "2024-03-24", "2024-04-14"),
    ("NOVA_CASHBACK", "2025-12-25", "2025-12", "2025-12-25", "2026-01-24", "2026-02-14"),
    ("NOVA_CASHBACK", "2026-01-01", "2025-12", "2025-12-25", "2026-01-24", "2026-02-14"),
])
def test_fixture_card_boundaries(card_terms, card_id, d, key, start, end, due):
    start_day, due_days = card_terms[card_id]
    w = map_cycle(D(d), start_day, due_days)
    assert (w.billing_cycle, w.cycle_start_date, w.cycle_end_date, w.due_date) == (key, D(start), D(end), D(due))


# --- pure mapper: exhaustive properties -------------------------------------------------------
@pytest.mark.parametrize("start_day", range(1, 32))
def test_every_day_maps_into_a_contiguous_cycle(start_day):
    due_days = 21
    d, last = date(2023, 1, 1), date(2025, 12, 31)  # includes leap year 2024
    prev = None
    while d <= last:
        w = map_cycle(d, start_day, due_days)
        assert w.cycle_start_date <= d <= w.cycle_end_date
        # start day is the configured day, clamped to the month's last day when the month is shorter
        s = w.cycle_start_date
        assert s.day == min(start_day, days_in_month(s.year, s.month))
        assert w.billing_cycle == f"{w.cycle_start_date.year:04d}-{w.cycle_start_date.month:02d}"
        assert w.due_date - w.cycle_end_date == timedelta(days=due_days)
        nxt = map_cycle(w.cycle_end_date + timedelta(days=1), start_day, due_days)
        assert nxt.cycle_start_date == w.cycle_end_date + timedelta(days=1)  # no gap, no overlap
        if prev is not None and prev != w:
            assert prev.cycle_end_date + timedelta(days=1) == w.cycle_start_date
            assert prev.billing_cycle < w.billing_cycle  # ISO keys sort chronologically
        prev = w
        d += timedelta(days=1)


@pytest.mark.parametrize("bad", [0, 32, -1])
def test_start_day_outside_1_to_31_is_rejected(bad):
    with pytest.raises(ValueError):
        map_cycle(date(2026, 1, 15), bad, 10)


# --- month-end clamping for cycle_start_day 29 / 30 / 31 ----------------------------------------
@pytest.mark.parametrize("y, m, start_day, expected", [
    (2025, 2, 29, "2025-02-28"), (2024, 2, 29, "2024-02-29"),      # non-leap / leap February
    (2025, 2, 30, "2025-02-28"), (2024, 2, 30, "2024-02-29"),
    (2025, 2, 31, "2025-02-28"), (2024, 2, 31, "2024-02-29"),
    (2026, 4, 31, "2026-04-30"), (2026, 6, 31, "2026-06-30"),      # 30-day months
    (2026, 9, 30, "2026-09-30"), (2026, 11, 29, "2026-11-29"),
    (2026, 3, 31, "2026-03-31"), (2026, 5, 31, "2026-05-31"),      # 31-day months: no clamp, back to the 31st
])
def test_cycle_start_date_clamps_to_month_end(y, m, start_day, expected):
    assert cycle_start_date(y, m, start_day) == D(expected)


@pytest.mark.parametrize("start_day, d, key, start, end", [
    # 31: Feb clamps to 28 (non-leap) / 29 (leap); the cycle before ends the day before that clamped start
    (31, "2025-02-27", "2025-01", "2025-01-31", "2025-02-27"),
    (31, "2025-02-28", "2025-02", "2025-02-28", "2025-03-30"),
    (31, "2025-03-30", "2025-02", "2025-02-28", "2025-03-30"),
    (31, "2025-03-31", "2025-03", "2025-03-31", "2025-04-29"),
    (31, "2024-02-28", "2024-01", "2024-01-31", "2024-02-28"),
    (31, "2024-02-29", "2024-02", "2024-02-29", "2024-03-30"),
    (31, "2026-04-30", "2026-04", "2026-04-30", "2026-05-30"),     # 30-day month clamps to the 30th
    (31, "2026-05-31", "2026-05", "2026-05-31", "2026-06-29"),
    # 30
    (30, "2025-02-28", "2025-02", "2025-02-28", "2025-03-29"),
    (30, "2024-02-29", "2024-02", "2024-02-29", "2024-03-29"),
    (30, "2024-02-28", "2024-01", "2024-01-30", "2024-02-28"),
    (30, "2026-04-30", "2026-04", "2026-04-30", "2026-05-29"),
    (30, "2026-05-31", "2026-05", "2026-05-30", "2026-06-29"),
    # 29
    (29, "2025-02-28", "2025-02", "2025-02-28", "2025-03-28"),     # non-leap: clamps to 28th
    (29, "2025-02-27", "2025-01", "2025-01-29", "2025-02-27"),
    (29, "2024-02-29", "2024-02", "2024-02-29", "2024-03-28"),     # leap: the 29th exists
    (29, "2024-02-28", "2024-01", "2024-01-29", "2024-02-28"),
    (29, "2026-04-29", "2026-04", "2026-04-29", "2026-05-28"),
])
def test_month_end_clamped_cycle_boundaries(start_day, d, key, start, end):
    w = map_cycle(D(d), start_day, 20)
    assert (w.billing_cycle, w.cycle_start_date, w.cycle_end_date) == (key, D(start), D(end))
    assert w.due_date == D(end) + timedelta(days=20)
    assert cycle_window(key, start_day, 20) == w


def test_clamped_card_31st_through_silver(db, run_id, tmp_path):
    """A user card created with cycle_start_day 31 maps Feb / 30-day-month spend through build_silver."""
    from cc_engine.config_loader import save_config
    from cc_engine.models import CardSpec, UserConfig

    card = CardSpec(card_id="EOM", display_name="Month-end card", issuer="Bank", cycle_start_day=31,
                    due_days_after_cycle_end=20, reward_unit="CASHBACK", unit_value_paise_num=1,
                    unit_value_paise_den=1).bind(TEST_USER)
    save_config(db, UserConfig(user_id=TEST_USER, cards=(card,)))
    f = write_csv(tmp_path / "eom.csv", [
        txn("EOM", "2025-02-27", "100", merchant="AMAZON"),
        txn("EOM", "2025-02-28", "100", merchant="AMAZON"),
        txn("EOM", "2025-04-30", "100", merchant="AMAZON"),
    ])
    ingest_file(db, TEST_USER, f, run_id)
    build_silver(db, TEST_USER, run_id, as_of=date(2025, 7, 1))
    got = [(str(r["txn_date"]), r["billing_cycle"]) for r in fetch_dicts(
        db, "SELECT txn_date, billing_cycle FROM silver_transactions WHERE card_id = 'EOM' ORDER BY txn_date")]
    assert got == [("2025-02-27", "2025-01"), ("2025-02-28", "2025-02"), ("2025-04-30", "2025-04")]
    cycles = {r["billing_cycle"]: (str(r["cycle_start_date"]), str(r["cycle_end_date"]))
              for r in fetch_dicts(db, "SELECT * FROM silver_billing_cycles WHERE card_id = 'EOM'")}
    assert cycles == {
        "2025-01": ("2025-01-31", "2025-02-27"), "2025-02": ("2025-02-28", "2025-03-30"),
        "2025-03": ("2025-03-31", "2025-04-29"), "2025-04": ("2025-04-30", "2025-05-30"),
    }


@pytest.mark.parametrize("due_days, expected", [(0, "2026-01-31"), (60, "2026-04-01")])
def test_due_day_bounds(due_days, expected):
    assert map_cycle(date(2026, 1, 10), 1, due_days).due_date == D(expected)


def test_cycle_key_arithmetic_and_range():
    assert cycle_key_add("2025-11", 1) == "2025-12"
    assert cycle_key_add("2025-12", 1) == "2026-01"
    assert cycle_key_add("2026-01", -1) == "2025-12"
    assert cycle_key_add("2026-03", 23) == "2028-02"
    keys = [w.billing_cycle for w in cycle_range("2025-11", "2026-02", 9, 18)]
    assert keys == ["2025-11", "2025-12", "2026-01", "2026-02"]
    assert cycle_window("2025-12", 9, 18).cycle_end_date == D("2026-01-08")


# --- integration: cycle mapping inside build_silver ---------------------------------------------
def test_silver_maps_cycles_from_cfg_cards(db, run_id, tmp_path):
    f = write_csv(tmp_path / "boundaries.csv", [
        txn("SLICE", "2028-02-29", "100", merchant="AMAZON"),
        txn("FLIPKART_AXIS", "2025-12-31", "100", merchant="FLIPKART"),
        txn("FLIPKART_AXIS", "2026-01-08", "100", merchant="FLIPKART"),
        txn("FLIPKART_AXIS", "2026-01-09", "100", merchant="FLIPKART"),
        # posted_date (statement cut) wins over txn_date: swiped on the 15th, posted on the 16th
        txn("AURORA_TRAVEL", "2024-02-15", "100", posted_date="2024-02-16", merchant="UBER"),
        txn("NOVA_CASHBACK", "2024-02-24", "100", merchant="NETFLIX"),
        # three-cycle gap on NOVA: intermediate empty cycles must still exist (contiguous)
        txn("NOVA_CASHBACK", "2024-05-30", "100", merchant="NETFLIX"),
    ])
    ingest_file(db, TEST_USER, f, run_id)
    build_silver(db, TEST_USER, run_id, as_of=date(2028, 6, 1))

    got = [(r["card_id"], str(r["txn_date"]), r["billing_cycle"]) for r in fetch_dicts(
        db, "SELECT card_id, txn_date, billing_cycle FROM silver_transactions ORDER BY card_id, txn_date")]
    assert got == [
        ("AURORA_TRAVEL", "2024-02-15", "2024-02"),
        ("FLIPKART_AXIS", "2025-12-31", "2025-12"),
        ("FLIPKART_AXIS", "2026-01-08", "2025-12"),
        ("FLIPKART_AXIS", "2026-01-09", "2026-01"),
        ("NOVA_CASHBACK", "2024-02-24", "2024-01"),
        ("NOVA_CASHBACK", "2024-05-30", "2024-05"),
        ("SLICE", "2028-02-29", "2028-02"),
    ]
    cycles = {(r["card_id"], r["billing_cycle"]): (str(r["cycle_start_date"]), str(r["cycle_end_date"]), str(r["due_date"]))
              for r in fetch_dicts(db, "SELECT * FROM silver_billing_cycles")}
    assert cycles[("SLICE", "2028-02")] == ("2028-02-01", "2028-02-29", "2028-03-15")
    assert cycles[("FLIPKART_AXIS", "2025-12")] == ("2025-12-09", "2026-01-08", "2026-01-26")
    assert cycles[("AURORA_TRAVEL", "2024-02")] == ("2024-02-16", "2024-03-15", "2024-04-04")
    nova = sorted(k[1] for k in cycles if k[0] == "NOVA_CASHBACK")
    assert nova == ["2024-01", "2024-02", "2024-03", "2024-04", "2024-05"]
    # every cycle row is consistent with the pure mapper and with cfg_cards
    terms = {c: (sd, dd) for c, sd, dd in db.execute(
        "SELECT card_id, cycle_start_day, due_days_after_cycle_end FROM cfg_cards WHERE user_id = ?",
        [TEST_USER]).fetchall()}
    for (card_id, key), (s, e, due) in cycles.items():
        w = cycle_window(key, *terms[card_id])
        assert (str(w.cycle_start_date), str(w.cycle_end_date), str(w.due_date)) == (s, e, due)
