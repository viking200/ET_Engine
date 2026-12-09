"""Gold layer: reward ledger (accruals, caps, clawbacks) and statement cycle summary, rebuilt per user.

Integer paise / bps only; every rule, rate, cap and unit conversion comes from the user's cfg_* rows.

Reward evaluation (one ACCRUAL per PURCHASE, EMI-converted purchases earn on their principal):
  * Rule resolution: active rules of the card ordered by (priority ASC, specificity MERCHANT > CATEGORY >
    DEFAULT, rule_id). The first rule whose match applies AND whose ``min_txn_paise`` <= amount wins; a rule
    gated out by ``min_txn_paise`` falls through to the next one. No rule at all -> match_type NONE, 0 bps.
  * raw_reward = floor(amount * bps / 10000). An is_excluded rule -> EXCLUDED, 0.
  * Caps are stateful buckets per (card, cap_group): a single-rule cap is a group of one; rules sharing a
    cap_group share one pool. The window a transaction consumes:
        CYCLE        its billing_cycle (silver)          MONTH    calendar month of txn_date
        QUARTER      calendar quarter of txn_date        YEAR     calendar year of txn_date
        ROLLING_90D  the 90 days ending on txn_date (inclusive)
    granted = min(raw, headroom); APPLIED (granted = raw), PARTIAL_CAP (0 < granted < raw), CAPPED (0).
  * Reward units = floor(granted * unit_value_paise_den / unit_value_paise_num) (points; cashback = paise).
Refunds (one CLAWBACK per REFUND, linked by silver ref_txn_id):
  * Proportional to what the purchase actually earned, on the cumulative refunded amount so that a full refund
    claws back exactly the accrual: clawed_total = floor(granted * min(refunded, amount) / amount).
  * The clawed amount is released from the original accrual's cap bucket (restores headroom for later spend;
    earlier capped transactions are not re-granted).
  * Booked in the refund's own billing cycle. If the purchase's cycle is already CLEARED and the refund lands in
    a later cycle, the row is flagged ``clawback_on_cleared_cycle``; the cleared cycle's totals are untouched.
Events are processed per card in (txn_date, posted date, purchase-before-refund, txn_id) order; a refund is
never processed before its purchase.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta

import duckdb

from .control import require_run

SPECIFICITY = {"MERCHANT": 0, "CATEGORY": 1, "DEFAULT": 2}
ROLLING_WINDOW_DAYS = 90


# =============================================================================================
# Pure building blocks
# =============================================================================================
@dataclass(frozen=True)
class Rule:
    rule_id: str
    card_id: str
    match_type: str
    match_value: str | None
    priority: int
    reward_rate_bps: int
    is_excluded: bool
    min_txn_paise: int
    is_capped: bool
    cap_amount_paise: int | None
    cap_window_type: str
    cap_group: str | None


def order_rules(rules: list[Rule]) -> list[Rule]:
    return sorted(rules, key=lambda r: (r.priority, SPECIFICITY[r.match_type], r.rule_id))


def select_rule(ordered: list[Rule], merchant_key: str, category: str, amount_paise: int) -> Rule | None:
    """First applicable rule in precedence order; ``min_txn_paise`` gates a rule out (falls through)."""
    for r in ordered:
        if r.match_type == "MERCHANT" and r.match_value != merchant_key:
            continue
        if r.match_type == "CATEGORY" and r.match_value != category:
            continue
        if amount_paise < r.min_txn_paise:
            continue
        return r
    return None


def raw_reward_paise(amount_paise: int, rate_bps: int) -> int:
    return amount_paise * rate_bps // 10_000


def reward_units(value_paise: int, unit_value_num: int, unit_value_den: int) -> int:
    """paise -> native units. 1 unit = num/den paise, so units = floor(paise * den / num)."""
    return value_paise * unit_value_den // unit_value_num


def rolling_window(d: date) -> tuple[date, date]:
    return d - timedelta(days=ROLLING_WINDOW_DAYS - 1), d


def window_key(window_type: str, txn_date: date, billing_cycle: str) -> str:
    if window_type == "CYCLE":
        return billing_cycle
    if window_type == "MONTH":
        return f"{txn_date.year:04d}-{txn_date.month:02d}"
    if window_type == "QUARTER":
        return f"{txn_date.year:04d}-Q{(txn_date.month - 1) // 3 + 1}"
    if window_type == "YEAR":
        return f"{txn_date.year:04d}"
    if window_type == "ROLLING_90D":
        lo, hi = rolling_window(txn_date)
        return f"{lo.isoformat()}..{hi.isoformat()}"
    raise ValueError(f"unknown cap window type {window_type!r}")


def cap_status(raw: int, granted: int) -> str:
    if granted == raw:
        return "APPLIED"
    return "CAPPED" if granted == 0 else "PARTIAL_CAP"


@dataclass
class _Slot:
    """One capped accrual's consumption of its bucket. ``net`` drops when the purchase is refunded."""
    window_key: str
    txn_date: date
    accrued: int
    net: int


class CapBook:
    """Stateful cap buckets keyed by (card_id, cap_group)."""

    def __init__(self) -> None:
        self._slots: dict[tuple[str, str], list[_Slot]] = defaultdict(list)
        self._meta: dict[tuple[str, str], tuple[str, int]] = {}

    def headroom(self, card_id: str, rule: Rule, key: str, txn_date: date) -> int:
        return max(rule.cap_amount_paise - self._used(card_id, rule.cap_group, rule.cap_window_type, key, txn_date), 0)

    def _used(self, card_id: str, group: str, window_type: str, key: str, txn_date: date) -> int:
        slots = self._slots[(card_id, group)]
        if window_type == "ROLLING_90D":
            lo, hi = rolling_window(txn_date)
            return sum(s.net for s in slots if lo <= s.txn_date <= hi)
        return sum(s.net for s in slots if s.window_key == key)

    def consume(self, card_id: str, rule: Rule, key: str, txn_date: date, granted: int) -> _Slot:
        slot = _Slot(key, txn_date, granted, granted)
        self._slots[(card_id, rule.cap_group)].append(slot)
        self._meta[(card_id, rule.cap_group)] = (rule.cap_window_type, rule.cap_amount_paise)
        return slot

    def usage_rows(self) -> list[tuple[str, str, str, str, int, int, int, int]]:
        """(card_id, cap_group, window_type, window_key, cap, accrued, clawed_back, used) per bucket window."""
        out = []
        for (card_id, group), slots in sorted(self._slots.items()):
            window_type, cap = self._meta[(card_id, group)]
            if window_type == "ROLLING_90D":
                windows = {}
                for d in sorted({s.txn_date for s in slots}):
                    lo, hi = rolling_window(d)
                    windows[window_key(window_type, d, "")] = [s for s in slots if lo <= s.txn_date <= hi]
            else:
                windows = defaultdict(list)
                for s in slots:
                    windows[s.window_key].append(s)
            for key in sorted(windows):
                ws = windows[key]
                accrued, used = sum(s.accrued for s in ws), sum(s.net for s in ws)
                out.append((card_id, group, window_type, key, cap, accrued, accrued - used, used))
        return out


# =============================================================================================
# Gold build
# =============================================================================================
@dataclass(frozen=True)
class GoldResult:
    accruals: int
    clawbacks: int
    cap_usage_rows: int
    cycle_summaries: int

    @property
    def rows(self) -> int:
        return self.accruals + self.clawbacks + self.cap_usage_rows + self.cycle_summaries


@dataclass
class _Accrual:
    txn_id: str
    billing_cycle: str
    amount: int
    rule: Rule | None
    rate_bps: int
    raw: int
    granted: int
    units: int
    status: str
    cap_key: str | None
    headroom_before: int | None
    slot: _Slot | None
    refunded: int = 0


@dataclass
class _Txn:
    txn_id: str
    card_id: str
    txn_date: date
    anchor: date
    billing_cycle: str
    merchant_key: str
    category: str
    txn_type: str
    amount: int
    ref_txn_id: str | None
    is_settled: bool


_LEDGER_COLUMNS = (
    "user_id", "ledger_id", "txn_id", "card_id", "billing_cycle", "txn_date", "entry_type", "match_type", "rule_id",
    "eligible_spend_paise", "reward_rate_bps", "raw_reward_paise", "capped_reward_paise", "signed_reward_paise",
    "cap_status", "cap_group", "cap_window_type", "cap_window_key", "cap_amount_paise", "cap_headroom_before_paise",
    "reward_units", "signed_reward_units", "ref_txn_id", "ref_billing_cycle", "clawback_on_cleared_cycle",
    "settlement_status", "run_id",
)


def build_gold(con: duckdb.DuckDBPyConnection, user_id: str, run_id: str) -> GoldResult:
    """Rebuild gold_reward_ledger, gold_cap_usage and gold_cycle_summary for ``user_id`` from silver + cfg_*."""
    require_run(con, user_id, run_id)
    units_of = {c: (num, den) for c, num, den in con.execute(
        "SELECT card_id, unit_value_paise_num, unit_value_paise_den FROM cfg_cards WHERE user_id = ?",
        [user_id]).fetchall()}
    rules_by_card: dict[str, list[Rule]] = defaultdict(list)
    for row in con.execute(
            "SELECT rule_id, card_id, match_type, match_value, priority, reward_rate_bps, is_excluded, min_txn_paise,"
            " is_capped, cap_amount_paise, cap_window_type, cap_group FROM cfg_reward_rules"
            " WHERE user_id = ? AND is_active", [user_id]).fetchall():
        rule = Rule(*row)
        rules_by_card[rule.card_id].append(rule)
    ordered = {c: order_rules(rs) for c, rs in rules_by_card.items()}
    status_of = {(c, k): s for c, k, s in con.execute(
        "SELECT card_id, billing_cycle, status FROM silver_cycle_status WHERE user_id = ?", [user_id]).fetchall()}
    txns = [_Txn(*row) for row in con.execute(
        "SELECT txn_id, card_id, txn_date, COALESCE(posted_date, txn_date), billing_cycle, merchant_key, category,"
        " txn_type, amount_paise, ref_txn_id, is_settled FROM silver_transactions"
        " WHERE user_id = ? AND txn_type IN ('PURCHASE', 'REFUND')", [user_id]).fetchall()]
    by_id = {t.txn_id: t for t in txns}

    def sort_key(t: _Txn) -> tuple:
        if t.txn_type == "PURCHASE":
            return (t.txn_date, t.anchor, 0, t.txn_id)
        parent = by_id.get(t.ref_txn_id)
        return (max(t.txn_date, parent.txn_date) if parent else t.txn_date, t.anchor, 1, t.txn_id)

    caps = CapBook()
    accruals: dict[str, _Accrual] = {}
    ledger: list[list[object]] = []
    n_accruals = n_clawbacks = 0

    for t in sorted(txns, key=lambda t: (t.card_id, *sort_key(t))):
        num, den = units_of[t.card_id]
        if t.txn_type == "PURCHASE":
            a = _accrue(t, ordered.get(t.card_id, []), caps, num, den)
            accruals[t.txn_id] = a
            r = a.rule
            capped_rule = r is not None and r.is_capped
            ledger.append([
                user_id, f"ACCRUAL:{t.txn_id}", t.txn_id, t.card_id, t.billing_cycle, t.txn_date, "ACCRUAL",
                r.match_type if r else "NONE", r.rule_id if r else None, t.amount, a.rate_bps, a.raw, a.granted,
                a.granted, a.status, r.cap_group if capped_rule else None, r.cap_window_type if capped_rule else None,
                a.cap_key, r.cap_amount_paise if capped_rule else None, a.headroom_before, a.units, a.units,
                None, None, False, "SETTLED" if t.is_settled else "UNSETTLED", run_id])
            n_accruals += 1
            continue

        a = accruals.get(t.ref_txn_id)
        if a is None:  # orphan refund (no linked purchase): nothing to claw back; dq.py reports it
            continue
        before = min(a.refunded, a.amount)
        a.refunded += t.amount
        after = min(a.refunded, a.amount)
        claw = a.granted * after // a.amount - a.granted * before // a.amount
        claw_raw = a.raw * after // a.amount - a.raw * before // a.amount
        claw_units = a.units * after // a.amount - a.units * before // a.amount
        if a.slot is not None:
            a.slot.net -= claw  # restore headroom in the original window
        r = a.rule
        capped_rule = r is not None and r.is_capped
        on_cleared = status_of.get((t.card_id, a.billing_cycle)) == "CLEARED" and t.billing_cycle != a.billing_cycle
        ledger.append([
            user_id, f"CLAWBACK:{t.txn_id}", t.txn_id, t.card_id, t.billing_cycle, t.txn_date, "CLAWBACK",
            r.match_type if r else "NONE", r.rule_id if r else None, after - before, a.rate_bps, claw_raw, claw,
            -claw, a.status, r.cap_group if capped_rule else None, r.cap_window_type if capped_rule else None,
            a.cap_key, r.cap_amount_paise if capped_rule else None, None, claw_units, -claw_units,
            a.txn_id, a.billing_cycle, on_cleared, "SETTLED" if t.is_settled else "UNSETTLED", run_id])
        n_clawbacks += 1

    usage = caps.usage_rows()
    con.begin()
    try:
        for table in ("gold_reward_ledger", "gold_cap_usage", "gold_cycle_summary"):
            con.execute(f"DELETE FROM {table} WHERE user_id = ?", [user_id])
        if ledger:
            con.executemany(f"INSERT INTO gold_reward_ledger ({', '.join(_LEDGER_COLUMNS)}) VALUES "
                            f"({', '.join('?' * len(_LEDGER_COLUMNS))})", ledger)
        if usage:
            con.executemany(
                "INSERT INTO gold_cap_usage (user_id, card_id, cap_group, cap_window_type, cap_window_key,"
                " cap_amount_paise, accrued_paise, clawed_back_paise, used_paise, remaining_paise, run_id)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [[user_id, c, g, wt, k, cap, acc, claw, used, cap - used, run_id]
                 for c, g, wt, k, cap, acc, claw, used in usage])
        con.execute(_CYCLE_SUMMARY_SQL, {"user_id": user_id, "run_id": run_id})
        n_summaries = con.execute("SELECT count(*) FROM gold_cycle_summary WHERE user_id = ?", [user_id]).fetchone()[0]
        con.commit()
    except Exception:
        con.rollback()
        raise
    return GoldResult(n_accruals, n_clawbacks, len(usage), n_summaries)


def _accrue(t: _Txn, rules: list[Rule], caps: CapBook, num: int, den: int) -> _Accrual:
    rule = select_rule(rules, t.merchant_key, t.category, t.amount)
    headroom = None
    key = None
    slot = None
    if rule is None:
        rate, raw, granted, status = 0, 0, 0, "APPLIED"
    else:
        rate = rule.reward_rate_bps
        raw = raw_reward_paise(t.amount, rate)
        if rule.is_excluded:
            granted, status = 0, "EXCLUDED"
        elif rule.is_capped:
            key = window_key(rule.cap_window_type, t.txn_date, t.billing_cycle)
            headroom = caps.headroom(t.card_id, rule, key, t.txn_date)
            granted = min(raw, headroom)
            status = cap_status(raw, granted)
            slot = caps.consume(t.card_id, rule, key, t.txn_date, granted)
        else:
            granted, status = raw, "APPLIED"
    return _Accrual(t.txn_id, t.billing_cycle, t.amount, rule, rate, raw, granted, reward_units(granted, num, den),
                    status, key, headroom, slot)


_CYCLE_SUMMARY_SQL = """
INSERT INTO gold_cycle_summary (
    user_id, card_id, billing_cycle, cycle_start_date, cycle_end_date, due_date, cycle_status,
    opening_balance_paise, purchases_paise, emi_installments_paise, refunds_paise, net_spend_paise, fees_paise,
    payments_paise, closing_balance_paise, total_due_paise, emi_outstanding_principal_paise,
    rewards_earned_paise, rewards_clawed_back_paise, net_rewards_paise, cleared_cycle_clawback_paise,
    net_reward_units, txn_count, run_id)
WITH cyc AS (
    SELECT c.card_id, c.billing_cycle, c.cycle_start_date, c.cycle_end_date, c.due_date,
           COALESCE(s.status, 'OPEN') AS cycle_status
    FROM silver_billing_cycles c
    LEFT JOIN silver_cycle_status s
      ON s.user_id = c.user_id AND s.card_id = c.card_id AND s.billing_cycle = c.billing_cycle
    WHERE c.user_id = $user_id
),
t AS (
    SELECT card_id, billing_cycle,
           SUM(CASE WHEN txn_type = 'PURCHASE' AND NOT is_emi_converted THEN amount_paise ELSE 0 END) AS purchases,
           SUM(CASE WHEN txn_type = 'REFUND'  THEN amount_paise ELSE 0 END) AS refunds,
           SUM(CASE WHEN txn_type = 'PAYMENT' THEN amount_paise ELSE 0 END) AS payments,
           SUM(CASE WHEN txn_type = 'FEE'     THEN amount_paise ELSE 0 END) AS fee_txns,
           COUNT(*) AS txn_count
    FROM silver_transactions WHERE user_id = $user_id
    GROUP BY card_id, billing_cycle
),
e AS (
    SELECT card_id, billing_cycle,
           SUM(principal_component_paise + interest_component_paise) AS emi,
           SUM(fee_component_paise) AS emi_fees
    FROM silver_emi_schedules WHERE user_id = $user_id
    GROUP BY card_id, billing_cycle
),
eo AS (  -- principal still owed after this cycle's installments, over every plan started by then
    SELECT card_id, billing_cycle, SUM(rem) AS emi_outstanding
    FROM (SELECT c.card_id, c.billing_cycle, i.emi_id, MIN(i.remaining_principal_paise) AS rem
          FROM cyc c
          JOIN silver_emi_schedules i
            ON i.user_id = $user_id AND i.card_id = c.card_id AND i.billing_cycle <= c.billing_cycle
          GROUP BY c.card_id, c.billing_cycle, i.emi_id)
    GROUP BY card_id, billing_cycle
),
r AS (
    SELECT card_id, billing_cycle,
           SUM(CASE WHEN entry_type = 'ACCRUAL'  THEN capped_reward_paise ELSE 0 END) AS earned,
           SUM(CASE WHEN entry_type = 'CLAWBACK' THEN capped_reward_paise ELSE 0 END) AS clawed,
           SUM(CASE WHEN clawback_on_cleared_cycle THEN capped_reward_paise ELSE 0 END) AS cleared_claw,
           SUM(signed_reward_units) AS units
    FROM gold_reward_ledger WHERE user_id = $user_id
    GROUP BY card_id, billing_cycle
),
m AS (
    SELECT cyc.card_id, cyc.billing_cycle, cyc.cycle_start_date, cyc.cycle_end_date, cyc.due_date, cyc.cycle_status,
           COALESCE(t.purchases, 0)                       AS purchases,
           COALESCE(e.emi, 0)                             AS emi,
           COALESCE(t.refunds, 0)                         AS refunds,
           COALESCE(t.fee_txns, 0) + COALESCE(e.emi_fees, 0) AS fees,
           COALESCE(t.payments, 0)                        AS payments,
           COALESCE(eo.emi_outstanding, 0)                AS emi_outstanding,
           COALESCE(r.earned, 0)                          AS earned,
           COALESCE(r.clawed, 0)                          AS clawed,
           COALESCE(r.cleared_claw, 0)                    AS cleared_claw,
           COALESCE(r.units, 0)                           AS units,
           COALESCE(t.txn_count, 0)                       AS txn_count
    FROM cyc
    LEFT JOIN t  ON t.card_id  = cyc.card_id AND t.billing_cycle  = cyc.billing_cycle
    LEFT JOIN e  ON e.card_id  = cyc.card_id AND e.billing_cycle  = cyc.billing_cycle
    LEFT JOIN eo ON eo.card_id = cyc.card_id AND eo.billing_cycle = cyc.billing_cycle
    LEFT JOIN r  ON r.card_id  = cyc.card_id AND r.billing_cycle  = cyc.billing_cycle
),
b AS (
    SELECT *, purchases + emi - refunds AS net_spend, purchases + emi - refunds + fees - payments AS movement FROM m
),
o AS (
    SELECT *, COALESCE(SUM(movement) OVER (PARTITION BY card_id ORDER BY billing_cycle
                                           ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS opening
    FROM b
)
SELECT $user_id, card_id, billing_cycle, cycle_start_date, cycle_end_date, due_date, cycle_status,
       opening, purchases, emi, refunds, net_spend, fees, payments, opening + movement,
       GREATEST(opening + movement, 0), emi_outstanding, earned, clawed, earned - clawed, cleared_claw, units,
       txn_count, $run_id
FROM o
"""
