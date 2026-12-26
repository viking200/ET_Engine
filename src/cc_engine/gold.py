"""Gold layer: reward ledger (accruals, caps, clawbacks) and statement cycle summary, rebuilt per user.

Integer paise / bps only; every rule, rate, cap and unit conversion comes from the user's cfg_* rows.

Reward evaluation (one ACCRUAL per PURCHASE, EMI-converted purchases earn on their principal):
  * Only PURCHASE earns (and only REFUND claws back). FEE (card fees) and PAYMENT rows never reach rule
    matching: they get no ledger row, i.e. they always accrue 0, whatever rules match their merchant/category.
  * Rule resolution: active rules of the card in fixed precedence, derived from the rule type alone
    (``models.rule_rank``): excluded MERCHANT > excluded CATEGORY > MERCHANT > CATEGORY > DEFAULT, then rule_id.
    No user-entered priority is consulted. Names match however their spaces and accents were typed
    (``select_rule``). The first rule whose match applies AND whose ``min_txn_paise`` <=
    amount wins; a rule gated out by ``min_txn_paise`` falls through to the next one. No rule at all ->
    match_type NONE, 0 bps.
  * raw_reward = floor(amount * bps / 10000). An is_excluded rule -> EXCLUDED, 0.
  * Caps are stateful buckets per (card, cap_group): a single-rule cap is a group of one; rules sharing a
    cap_group share one pool. The window a transaction consumes:
        CYCLE        its billing_cycle (silver)          MONTH    calendar month of txn_date
        BILLING_QUARTER  the statement quarter of its billing_cycle (silver.statement_quarter)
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
Unlinked refunds (silver is_unlinked_refund, ref_txn_id NULL): one CLAWBACK at the standard rate, i.e. the rule
the refund's own merchant/category resolves to (as a purchase of that amount would): floor(amount * bps / 10000),
0 for EXCLUDED / no rule. Under a capped rule it is bounded by what that cap window has net granted (less earlier
unlinked clawbacks there), so a capped-out window is never over-reversed. No accrual and no cap slot is touched
(the reversed purchase is unknown): purchases' refunded amounts and cap headroom stay as they were.
Events are processed per card in (txn_date, posted date, purchase-before-refund, txn_id) order; a refund is
never processed before its purchase (silver rejects a refund dated before it).
Cycle summary: EMI installments count only once posted (silver ``is_posted``: their cycle has opened), so a
future installment never pre-fills a future cycle.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from functools import cached_property

import duckdb

from .control import insert_rows, require_run
from .models import rule_rank
from .parsing import match_key
from .settlement import AVAILABLE_CREDIT_SQL, PAYMENT_STATUS_SQL, payment_status  # noqa: F401 (re-export)
from .silver import statement_quarter

ROLLING_WINDOW_DAYS = 90
EARNING_TXN_TYPES = ("PURCHASE",)       # only these accrue rewards
REVERSING_TXN_TYPES = ("REFUND",)       # only these claw back


# =============================================================================================
# Pure building blocks
# =============================================================================================
@dataclass(frozen=True)
class Rule:
    rule_id: str
    card_id: str
    match_type: str
    match_value: str | None
    priority: int  # stored internal rank (informational); ordering always re-derives it via rule_rank
    reward_rate_bps: int
    is_excluded: bool
    min_txn_paise: int
    is_capped: bool
    cap_amount_paise: int | None
    cap_window_type: str
    cap_group: str | None

    @cached_property
    def rank(self) -> int:
        return rule_rank(self.match_type, self.is_excluded)

    @cached_property
    def target(self) -> str | None:
        """``match_value`` as it is compared: however its spaces and accents were typed."""
        return None if self.match_value is None else match_key(self.match_value)


def order_rules(rules: list[Rule]) -> list[Rule]:
    return sorted(rules, key=lambda r: (r.rank, r.rule_id))


def select_rule(ordered: list[Rule], merchant_key: str, category: str, amount_paise: int) -> Rule | None:
    """First applicable rule in precedence order; ``min_txn_paise`` gates a rule out (falls through). Among rules of one
    rank, one that names the merchant or category just as the purchase has it comes before one that only matches it
    (``parsing.match_key``), so a second spelling never takes a purchase over from the first."""
    names = {"MERCHANT": merchant_key, "CATEGORY": category}
    keys = {match_type: match_key(name) for match_type, name in names.items()}
    found: Rule | None = None
    for r in ordered:
        if found is not None and r.rank != found.rank:
            break
        if r.target != keys.get(r.match_type) or amount_paise < r.min_txn_paise:
            continue
        if r.match_value == names.get(r.match_type):
            return r
        found = found or r
    return found


def raw_reward_paise(amount_paise: int, rate_bps: int) -> int:
    return amount_paise * rate_bps // 10_000


def reward_units(value_paise: int, unit_value_num: int, unit_value_den: int) -> int:
    """paise -> native units. 1 unit = num/den paise, so units = floor(paise * den / num)."""
    return value_paise * unit_value_den // unit_value_num


def rolling_window(d: date) -> tuple[date, date]:
    return d - timedelta(days=ROLLING_WINDOW_DAYS - 1), d


def window_key(window_type: str, txn_date: date, billing_cycle: str, cycle_start_day: int | None = None) -> str:
    if window_type == "CYCLE":
        return billing_cycle
    if window_type == "BILLING_QUARTER":
        lo, hi = statement_quarter(billing_cycle, cycle_start_day)
        return f"{lo.isoformat()}..{hi.isoformat()}"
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
    """Running totals of the capped accruals of one bucket entry. Its purchases share it: a refund lowers ``net``."""
    accrued: int = 0
    net: int = 0


# One cap bucket, indexed so that a lookup never walks past purchases: by window key, or by txn_date for ROLLING_90D,
# whose window slides. All rules of a cap_group have the same window type (models.py), so a bucket never mixes both.
_Bucket = dict[str | date, _Slot]


def _entry(rule: Rule, key: str, txn_date: date) -> str | date:
    return txn_date if rule.cap_window_type == "ROLLING_90D" else key


def _window_slots(bucket: _Bucket, entry: str | date) -> list[_Slot]:
    """The slots inside one window: the entry itself, or for ROLLING_90D the days of the window ending on it."""
    if isinstance(entry, date):
        lo, _ = rolling_window(entry)
        days = (lo + timedelta(days=n) for n in range(ROLLING_WINDOW_DAYS))
        return [bucket[d] for d in days if d in bucket]
    return [bucket[entry]] if entry in bucket else []


class CapBook:
    """Stateful cap buckets keyed by (card_id, cap_group)."""

    def __init__(self) -> None:
        self._slots: dict[tuple[str, str], _Bucket] = {}
        self._meta: dict[tuple[str, str], tuple[str, int]] = {}
        # clawbacks of unlinked refunds per bucket: bound later unlinked ones, never change usage / headroom
        self._unlinked: dict[tuple[str, str], _Bucket] = {}

    @staticmethod
    def _net(buckets: dict[tuple[str, str], _Bucket], card_id: str, rule: Rule, key: str, txn_date: date) -> int:
        bucket = buckets.get((card_id, rule.cap_group), {})
        return sum(s.net for s in _window_slots(bucket, _entry(rule, key, txn_date)))

    @staticmethod
    def _add(buckets: dict[tuple[str, str], _Bucket], card_id: str, rule: Rule, key: str, txn_date: date,
             amount: int) -> _Slot:
        slot = buckets.setdefault((card_id, rule.cap_group), {}).setdefault(_entry(rule, key, txn_date), _Slot())
        slot.accrued += amount
        slot.net += amount
        return slot

    def headroom(self, card_id: str, rule: Rule, key: str, txn_date: date) -> int:
        return max(rule.cap_amount_paise - self._net(self._slots, card_id, rule, key, txn_date), 0)

    def unlinked_room(self, card_id: str, rule: Rule, key: str, txn_date: date) -> int:
        """What an unlinked refund may still claw back in this window: net granted minus earlier unlinked claws."""
        used = self._net(self._slots, card_id, rule, key, txn_date)
        taken = self._net(self._unlinked, card_id, rule, key, txn_date)
        return max(used - taken, 0)

    def take_unlinked(self, card_id: str, rule: Rule, key: str, txn_date: date, amount: int) -> None:
        self._add(self._unlinked, card_id, rule, key, txn_date, amount)

    def consume(self, card_id: str, rule: Rule, key: str, txn_date: date, granted: int) -> _Slot:
        self._meta[(card_id, rule.cap_group)] = (rule.cap_window_type, rule.cap_amount_paise)
        return self._add(self._slots, card_id, rule, key, txn_date, granted)

    def usage_rows(self) -> list[tuple[str, str, str, str, int, int, int, int]]:
        """(card_id, cap_group, window_type, window_key, cap, accrued, clawed_back, used) per bucket window."""
        out = []
        for card_id, group in sorted(self._slots):
            bucket, (window_type, cap) = self._slots[(card_id, group)], self._meta[(card_id, group)]
            # ROLLING_90D: one window per day with a purchase, ending on that day
            windows = {window_key(window_type, e, "") if isinstance(e, date) else e: e for e in bucket}
            for key in sorted(windows):
                ws = _window_slots(bucket, windows[key])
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
    units_of, start_day_of = {}, {}
    for c, num, den, start_day in con.execute(
            "SELECT card_id, unit_value_paise_num, unit_value_paise_den, cycle_start_day FROM cfg_cards"
            " WHERE user_id = ?", [user_id]).fetchall():
        units_of[c], start_day_of[c] = (num, den), start_day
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
        " WHERE user_id = ? AND list_contains(?, txn_type)",
        [user_id, list(EARNING_TXN_TYPES + REVERSING_TXN_TYPES)]).fetchall()]
    by_id = {t.txn_id: t for t in txns}

    def sort_key(t: _Txn) -> tuple:
        if t.txn_type == "PURCHASE":
            return (t.txn_date, t.anchor, 0, t.txn_id)
        parent = by_id.get(t.ref_txn_id)
        if parent is None:
            return (t.txn_date, t.anchor, 1, t.txn_id)
        # never before its purchase: both date keys are at least the parent's (a later-posted purchase on the
        # same day must not sort after its refund)
        return (max(t.txn_date, parent.txn_date), max(t.anchor, parent.anchor), 1, t.txn_id)

    caps = CapBook()
    accruals: dict[str, _Accrual] = {}
    ledger: list[list[object]] = []
    n_accruals = n_clawbacks = 0

    for t in sorted(txns, key=lambda t: (t.card_id, *sort_key(t))):
        num, den = units_of[t.card_id]
        if t.txn_type == "PURCHASE":
            a = _accrue(t, ordered.get(t.card_id, []), caps, num, den, start_day_of[t.card_id])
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

        if t.ref_txn_id is None:  # explicitly unlinked refund: standard clawback, no purchase touched
            ledger.append(_unlinked_clawback(user_id, run_id, t, ordered.get(t.card_id, []), caps, num, den,
                                             start_day_of[t.card_id]))
            n_clawbacks += 1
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
            insert_rows(con, f"gold_reward_ledger ({', '.join(_LEDGER_COLUMNS)})", ledger)
        if usage:
            insert_rows(
                con, "gold_cap_usage (user_id, card_id, cap_group, cap_window_type, cap_window_key,"
                " cap_amount_paise, accrued_paise, clawed_back_paise, used_paise, remaining_paise, run_id)",
                [[user_id, c, g, wt, k, cap, acc, claw, used, cap - used, run_id]
                 for c, g, wt, k, cap, acc, claw, used in usage])
        # The statement uses the same as-of ledger as silver_cycle_status, so row figures reconcile with it
        # (billed = purchases + EMI + fees). No status rows -> no cycles -> nothing is inserted.
        as_of = con.execute("SELECT max(as_of_date) FROM silver_cycle_status WHERE user_id = ?",
                            [user_id]).fetchone()[0] or date.max
        con.execute(_CYCLE_SUMMARY_SQL, {"user_id": user_id, "run_id": run_id, "as_of": as_of})
        n_summaries = con.execute("SELECT count(*) FROM gold_cycle_summary WHERE user_id = ?", [user_id]).fetchone()[0]
        con.commit()
    except Exception:
        con.rollback()
        raise
    return GoldResult(n_accruals, n_clawbacks, len(usage), n_summaries)


def _accrue(t: _Txn, rules: list[Rule], caps: CapBook, num: int, den: int, start_day: int) -> _Accrual:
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
            key = window_key(rule.cap_window_type, t.txn_date, t.billing_cycle, start_day)
            headroom = caps.headroom(t.card_id, rule, key, t.txn_date)
            granted = min(raw, headroom)
            status = cap_status(raw, granted)
            slot = caps.consume(t.card_id, rule, key, t.txn_date, granted)
        else:
            granted, status = raw, "APPLIED"
    return _Accrual(t.txn_id, t.billing_cycle, t.amount, rule, rate, raw, granted, reward_units(granted, num, den),
                    status, key, headroom, slot)


def _unlinked_clawback(user_id: str, run_id: str, t: _Txn, rules: list[Rule], caps: CapBook,
                       num: int, den: int, start_day: int) -> list[object]:
    """Ledger row of an unlinked refund (see the module docstring)."""
    rule = select_rule(rules, t.merchant_key, t.category, t.amount)
    capped_rule = rule is not None and rule.is_capped
    key = None
    if rule is None:
        rate, raw, claw, status = 0, 0, 0, "APPLIED"
    else:
        rate = rule.reward_rate_bps
        raw = raw_reward_paise(t.amount, rate)
        if rule.is_excluded:
            claw, status = 0, "EXCLUDED"
        elif capped_rule:
            key = window_key(rule.cap_window_type, t.txn_date, t.billing_cycle, start_day)
            claw = min(raw, caps.unlinked_room(t.card_id, rule, key, t.txn_date))
            status = cap_status(raw, claw)
            if claw:
                caps.take_unlinked(t.card_id, rule, key, t.txn_date, claw)
        else:
            claw, status = raw, "APPLIED"
    units = reward_units(claw, num, den)
    return [user_id, f"CLAWBACK:{t.txn_id}", t.txn_id, t.card_id, t.billing_cycle, t.txn_date, "CLAWBACK",
            rule.match_type if rule else "NONE", rule.rule_id if rule else None, t.amount, rate, raw, claw, -claw,
            status, rule.cap_group if capped_rule else None, rule.cap_window_type if capped_rule else None, key,
            rule.cap_amount_paise if capped_rule else None, None, units, -units, None, None, False,
            "SETTLED" if t.is_settled else "UNSETTLED", run_id]


_CYCLE_SUMMARY_SQL = """
INSERT INTO gold_cycle_summary (
    user_id, card_id, billing_cycle, cycle_start_date, cycle_end_date, due_date, cycle_status,
    as_of_date, billed_paise, payments_applied_paise, credit_applied_paise, net_due_paise,
    outstanding_paise, payment_status, amount_due_paise, credit_limit_paise, available_credit_paise,
    opening_balance_paise, purchases_paise, emi_installments_paise, refunds_paise, net_spend_paise, fees_paise,
    payments_paise, closing_balance_paise, total_due_paise, emi_outstanding_principal_paise,
    rewards_earned_paise, rewards_clawed_back_paise, net_rewards_paise, cleared_cycle_clawback_paise,
    net_reward_units, reward_units_clawed_back, txn_count, run_id)
WITH cyc AS (
    SELECT c.card_id, c.billing_cycle, c.cycle_start_date, c.cycle_end_date, c.due_date,
           COALESCE(s.status, 'OPEN') AS cycle_status,
           s.as_of_date,  -- NOT NULL in gold: every silver cycle has a status row (same silver build)
           COALESCE(s.billed_paise, 0)           AS billed,
           COALESCE(s.payments_applied_paise, 0) AS payments_applied,
           COALESCE(s.credit_applied_paise, 0)   AS credit_applied,
           COALESCE(s.net_due_paise, 0)          AS net_due,
           k.credit_limit_paise                  AS credit_limit
    FROM silver_billing_cycles c
    JOIN cfg_cards k ON k.user_id = c.user_id AND k.card_id = c.card_id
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
    FROM silver_transactions  -- same as-of ledger as the settlement (silver_cycle_status)
    WHERE user_id = $user_id AND COALESCE(posted_date, txn_date) <= $as_of
    GROUP BY card_id, billing_cycle
),
e AS (  -- posted installments only: a scheduled one is billed when its cycle opens
    SELECT card_id, billing_cycle,
           SUM(principal_component_paise + interest_component_paise) AS emi,
           SUM(fee_component_paise) AS emi_fees
    FROM silver_emi_schedules WHERE user_id = $user_id AND is_posted
    GROUP BY card_id, billing_cycle
),
eo AS (  -- principal still owed after this cycle's posted installments, over every plan started by then
    SELECT card_id, billing_cycle, SUM(rem) AS emi_outstanding
    FROM (SELECT c.card_id, c.billing_cycle, i.emi_id, MIN(i.remaining_principal_paise) AS rem
          FROM cyc c
          JOIN silver_emi_schedules i
            ON i.user_id = $user_id AND i.card_id = c.card_id AND i.billing_cycle <= c.billing_cycle AND i.is_posted
          GROUP BY c.card_id, c.billing_cycle, i.emi_id)
    GROUP BY card_id, billing_cycle
),
r AS (
    SELECT card_id, billing_cycle,
           SUM(CASE WHEN entry_type = 'ACCRUAL'  THEN capped_reward_paise ELSE 0 END) AS earned,
           SUM(CASE WHEN entry_type = 'CLAWBACK' THEN capped_reward_paise ELSE 0 END) AS clawed,
           SUM(CASE WHEN clawback_on_cleared_cycle THEN capped_reward_paise ELSE 0 END) AS cleared_claw,
           SUM(signed_reward_units) AS units,
           SUM(CASE WHEN entry_type = 'CLAWBACK' THEN reward_units ELSE 0 END) AS clawed_units
    FROM gold_reward_ledger WHERE user_id = $user_id
    GROUP BY card_id, billing_cycle
),
m AS (
    SELECT cyc.card_id, cyc.billing_cycle, cyc.cycle_start_date, cyc.cycle_end_date, cyc.due_date, cyc.cycle_status,
           cyc.as_of_date, cyc.billed, cyc.payments_applied, cyc.credit_applied, cyc.net_due,
           cyc.credit_limit,
           COALESCE(t.purchases, 0)                     AS purchases,
           COALESCE(e.emi, 0)                             AS emi,
           COALESCE(t.refunds, 0)                         AS refunds,
           COALESCE(t.fee_txns, 0) + COALESCE(e.emi_fees, 0) AS fees,
           COALESCE(t.payments, 0)                        AS payments,
           COALESCE(eo.emi_outstanding, 0)                AS emi_outstanding,
           COALESCE(r.earned, 0)                          AS earned,
           COALESCE(r.clawed, 0)                          AS clawed,
           COALESCE(r.cleared_claw, 0)                    AS cleared_claw,
           COALESCE(r.units, 0)                           AS units,
           COALESCE(r.clawed_units, 0)                    AS clawed_units,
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
),
f AS (  -- card exposure after the cycle: signed closing balance + EMI principal not billed yet
    SELECT *, opening + movement + emi_outstanding AS total_outstanding,
           -- card amount due after this cycle: a credit (negative closing) as is, else what generated statements
           -- up to this cycle still owe (settlement view; the open cycle is not due yet)
           CASE WHEN opening + movement < 0 THEN opening + movement
                ELSE SUM(CASE WHEN cycle_status <> 'OPEN' THEN GREATEST(net_due, 0) ELSE 0 END)
                         OVER (PARTITION BY card_id ORDER BY billing_cycle ROWS UNBOUNDED PRECEDING) END AS amount_due
    FROM o
)
SELECT $user_id, card_id, billing_cycle, cycle_start_date, cycle_end_date, due_date, cycle_status,
       as_of_date, billed, payments_applied, credit_applied, net_due, GREATEST(net_due, 0),
       {payment_status_sql}, amount_due, credit_limit, {available_credit_sql},
       opening, purchases, emi, refunds, net_spend, fees, payments, opening + movement,
       GREATEST(opening + movement, 0), emi_outstanding, earned, clawed, earned - clawed, cleared_claw, units,
       clawed_units, txn_count, $run_id
FROM f
""".replace("{payment_status_sql}", PAYMENT_STATUS_SQL).replace("{available_credit_sql}", AVAILABLE_CREDIT_SQL)
