"""Budget & Savings Plotter: read-only advice computed from silver. Nothing here writes, and nothing here is stored.

``get_budget_plan`` is the thin reader (SELECTs only); ``plan_budget`` is a pure function of the rows it is given and
of ``as_of``. Priorities, category choices, left-out months and the target belong to the request alone: they never
reach a cfg_* / silver / gold row, so reward rules (which match on category) cannot be affected by them.

What counts as spend, per CALENDAR month (statements use billing cycles, so the two views differ):
  * PURCHASE  its amount on txn_date, in its category.
  * REFUND    minus its amount on its own date, in the category and merchant of the PURCHASE it reverses. An unlinked
              refund has only its own.
  * EMI       never the purchase amount: each instalment (principal + interest) on ``posts_on``, on the untiered EMI
              line. A refund of an EMI purchase cancels that plan's instalments from the refund's date on; what is left
              of it (instalments already counted) is a credit on the EMI line in the refund's month.
  * FEE       card fees and EMI processing fees, on the untiered fees line.
  * PAYMENT   ignored: repaying a card is not spending.

The target is one amount (``target_min``), optionally a range up to ``target_max``. Spend is held against the ceiling:
the upper end of a range, else the amount itself. No upper end is made up for a single amount.

Windows and guards:
  * Only complete months count: from the first month with activity to the month before ``as_of``. Months without any
    activity in between count as zero. The month in progress is reported apart (``current_month``).
  * The window is the latest 3 or 6 complete months the user has not left out; leaving one out pulls in the next older
    one. Nothing is ever left out automatically.
  * The anchor is the median of the WHOLE window, a flagged month included: in a 3-month window the median of the
    other two would be their mean.
  * LOW_OUTLIER: a month at or below 0.4x the median. HIGH_SPIKE: at or above 1.4x the median AND above the target AND,
    once the floor is calibrated, at least the floor above the median.
  * The floor is this user's own ordinary month-to-month change, taken over every complete month (left out of the window
    or not), and exists only from 4 complete months on. There is
    no default amount to fall back to.

``dataset`` is what the web app compares a saved draft with (drafts live in the browser only): the months that have a
transaction, the latest of them, and the category each merchant is recorded under now. It has nothing to do with how many
complete months there are, and no choice in the request changes it. ``recorded_categories`` goes with it, and nothing in
the request changes that either: the categories with stored spending in the latest six complete months (the longest
window) or the month in progress. Were it only the months on screen, a category renamed four months ago would be gone in
the 3-month view and still in use in the 6-month one, and the web app would ask a different question in each.

Money is ``int`` paise throughout: medians and percentiles are taken here, because DuckDB's return DOUBLE.
"""

from __future__ import annotations

import json
import re
from collections import Counter, defaultdict
from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass
from datetime import date
from typing import Any

import duckdb

from .parsing import normalize_text
from .silver import OTHER_CATEGORY, UNKNOWN_MERCHANT, cycle_key, cycle_key_add

TIERS = ("HIGH", "MEDIUM", "LOW")  # locked | review first, never cut by itself | the lever for suggested caps
WINDOWS = (3, 6)
MIN_CALIBRATED_MONTHS = 4   # complete months before the floor, caps and savings exist
MIN_WINDOW_MONTHS = 3       # months in use below which nothing is suggested (the user left too many out)
HIGH_CONFIDENCE_MONTHS = 7  # a full 6-month window plus one month to compare it with
SPIKE_TENTHS, LOW_TENTHS = 14, 4  # 1.4x and 0.4x the median, compared in tenths so no float is involved
# Percentile of the absolute month-to-month changes used as the floor. One odd month makes two of them odd, i.e. two of
# the three that 4 months give, so anything above the lowest third would let a spike raise the bar that must catch it.
FLOOR_PERCENTILE = 30
CULPRITS = 3
MAX_NAME_LEN = 120        # same bound as cfg match keys (models.MatchKey)
MAX_OVERRIDES = 1000
MAX_MERCHANTS = 1000      # merchants named in ``dataset``, the latest used: statements can put a reference in every name
MAX_TARGET_PAISE = 10**13

# Recommended starting priorities: (category, tier, other spellings). Data only: a suggestion the user may apply or not.
RECOMMENDED_TIERS: tuple[tuple[str, str, tuple[str, ...]], ...] = (
    ("RENT", "HIGH", ("HOUSING", "HOME LOAN")),
    ("GROCERIES", "HIGH", ("GROCERY", "SUPERMARKET")),
    ("UTILITIES", "HIGH", ("BILLS", "BILLS & UTILITIES", "ELECTRICITY", "TELECOM")),
    ("HEALTH", "HIGH", ("HEALTHCARE", "MEDICAL", "PHARMACY")),
    ("INSURANCE", "HIGH", ()),
    ("EDUCATION", "HIGH", ()),
    ("FUEL", "MEDIUM", ("PETROL",)),
    ("TRANSPORT", "MEDIUM", ("TRANSPORTATION", "COMMUTE", "CABS")),
    ("DINING", "LOW", ("FOOD", "FOOD & DINING", "RESTAURANTS", "EATING OUT")),
    ("SHOPPING", "LOW", ("FASHION", "ELECTRONICS", "ECOM", "ECOMMERCE")),
    ("ENTERTAINMENT", "LOW", ("SUBSCRIPTIONS", "MOVIES")),
    ("TRAVEL", "LOW", ("HOLIDAY", "HOLIDAYS")),
    (OTHER_CATEGORY, "MEDIUM", ()),
)
_SUGGESTED = {name: tier for category, tier, spellings in RECOMMENDED_TIERS for name in (category, *spellings)}


class BudgetInputError(ValueError):
    """A request that cannot be planned. The message is a plain sentence, shown to the user as it is."""


@dataclass(frozen=True)
class SpendTxn:
    txn_id: str
    txn_date: date
    txn_type: str  # PURCHASE | REFUND | FEE | PAYMENT
    merchant: str
    category: str
    amount_paise: int
    ref_txn_id: str | None = None
    is_emi: bool = False


@dataclass(frozen=True)
class Instalment:
    txn_id: str        # the EMI-converted purchase
    posts_on: date
    amount_paise: int  # principal + interest
    fee_paise: int = 0


# --- integer statistics -------------------------------------------------------------------------------
def median_paise(values: Collection[int]) -> int:
    """Median in whole paise (the mean of the middle two is rounded half up)."""
    s = sorted(values)
    mid = len(s) // 2
    return s[mid] if len(s) % 2 else (s[mid - 1] + s[mid] + 1) // 2


def percentile_paise(values: Collection[int], percent: int) -> int:
    """Nearest-rank percentile: always one of the values, never an interpolation."""
    s = sorted(values)
    return s[max((percent * len(s) + 99) // 100, 1) - 1]


def share_out(total: int, room: Mapping[str, int]) -> dict[str, int]:
    """Split ``total`` over the names in proportion to their room, to the last paisa and never above anyone's room."""
    available = sum(room.values())
    total = min(total, available)
    if total <= 0:
        return dict.fromkeys(room, 0)
    shares = {name: total * r // available for name, r in room.items()}
    left = total - sum(shares.values())  # less than one paisa per name
    for name in sorted(room, key=lambda n: (-(total * room[n] % available), n)):
        if left and shares[name] < room[name]:
            shares[name] += 1
            left -= 1
    return shares


# --- the pure planner -----------------------------------------------------------------------------------
@dataclass(frozen=True)
class _Entry:
    month: str
    line: str  # CATEGORY | EMI | FEES
    category: str
    merchant: str
    paise: int
    recorded: str = ""  # CATEGORY lines only: the stored category, before this request's merchant sorting


def _emi_entries(plan: list[Instalment], refunds: list[SpendTxn], as_of: date) -> Iterable[_Entry]:
    """One plan's instalments and fees, with refunds of its purchase taken off the instalments still to come."""
    plan = sorted(plan, key=lambda i: i.posts_on)
    due = [i.amount_paise for i in plan]
    for r in sorted(refunds, key=lambda r: (r.txn_date, r.txn_id)):
        left = r.amount_paise
        for n, i in enumerate(plan):
            if i.posts_on >= r.txn_date:
                off = min(left, due[n])
                due[n] -= off
                left -= off
        if left:
            yield _Entry(cycle_key(r.txn_date), "EMI", "", "", -left)
    for i, amount in zip(plan, due):
        if i.posts_on <= as_of:
            yield _Entry(cycle_key(i.posts_on), "EMI", "", "", amount)
            if i.fee_paise:
                yield _Entry(cycle_key(i.posts_on), "FEES", "", "", i.fee_paise)


def _entries(txns: Collection[SpendTxn], instalments: Iterable[Instalment], as_of: date,
             category_overrides: Mapping[str, str]) -> list[_Entry]:
    purchases = {t.txn_id: t for t in txns if t.txn_type == "PURCHASE"}
    plans: dict[str, list[Instalment]] = defaultdict(list)
    for i in instalments:
        plans[i.txn_id].append(i)
    emi_refunds: dict[str, list[SpendTxn]] = defaultdict(list)
    out: list[_Entry] = []
    for t in txns:
        if t.txn_date > as_of:
            continue
        month = cycle_key(t.txn_date)
        if t.txn_type == "FEE":
            out.append(_Entry(month, "FEES", "", "", t.amount_paise))
        elif t.txn_type in ("PURCHASE", "REFUND"):
            source = purchases.get(t.ref_txn_id or "", t) if t.txn_type == "REFUND" else t
            if source.is_emi:
                if t.txn_type == "REFUND":
                    emi_refunds[source.txn_id].append(t)
                continue  # the purchase itself is spent instalment by instalment
            out.append(_Entry(month, "CATEGORY", category_overrides.get(source.merchant, source.category), source.merchant,
                              t.amount_paise if t.txn_type == "PURCHASE" else -t.amount_paise, source.category))
    for txn_id, plan in plans.items():
        out.extend(_emi_entries(plan, emi_refunds[txn_id], as_of))
    return out


def _month_span(first: str, last: str) -> list[str]:
    out = []
    while first <= last:
        out.append(first)
        first = cycle_key_add(first, 1)
    return out


def _floor(totals: list[int]) -> dict[str, Any]:
    if len(totals) < MIN_CALIBRATED_MONTHS:
        return {"state": "NOT_ENOUGH_HISTORY", "paise": None, "months_needed": MIN_CALIBRATED_MONTHS}
    changes = [abs(b - a) for a, b in zip(totals, totals[1:])]
    return {"state": "CALIBRATED", "paise": percentile_paise(changes, FLOOR_PERCENTILE), "months_needed": MIN_CALIBRATED_MONTHS}


def _notes(used: list[str], total: Mapping[str, int], median: int, floor: int | None,
           ceiling: int | None) -> list[dict[str, Any]]:
    notes = []
    for m in used:
        spent = total[m]
        if median > 0 and 10 * spent <= LOW_TENTHS * median:
            notes.append({"code": "LOW_OUTLIER", "month": m, "spent_paise": spent})
        elif (ceiling is not None and spent > ceiling and 10 * spent >= SPIKE_TENTHS * median
              and (floor is None or spent - median >= floor)):
            notes.append({"code": "HIGH_SPIKE", "month": m, "spent_paise": spent})
    return notes


def _dataset(txns: Iterable[SpendTxn], as_of: date) -> dict[str, Any]:
    """The state of the data itself (see the module docstring), the same for every request and order of import. A month
    counts for its transactions: an instalment falling due, or a repayment, is not a new statement. A merchant is where
    its latest purchase is: a refund carries the category of the purchase it reverses, which may be an old one. Purchases
    without a merchant share one placeholder, which is nowhere in particular; EMI purchases are in no category here."""
    months: set[str] = set()
    merchants: dict[str, str] = {}
    for t in sorted(txns, key=lambda t: (t.txn_date, t.txn_id)):
        if t.txn_date > as_of or t.txn_type == "PAYMENT":
            continue
        months.add(cycle_key(t.txn_date))
        if t.txn_type == "PURCHASE" and not t.is_emi and t.merchant != UNKNOWN_MERCHANT:
            merchants.pop(t.merchant, None)  # put back at the end: the latest used last
            merchants[t.merchant] = t.category
    periods = sorted(months)
    return {"transaction_months": periods, "latest_period_id": periods[-1] if periods else None,
            "merchant_categories": dict(list(merchants.items())[-MAX_MERCHANTS:])}


def plan_budget(txns: Collection[SpendTxn], instalments: Collection[Instalment], *, as_of: date, months: int = 3,
                target_min: int | None = None, target_max: int | None = None,
                priority_overrides: Mapping[str, str] | None = None,
                category_overrides: Mapping[str, str] | None = None,
                exclude_months: Collection[str] = (), rebuild_failed: bool = False) -> dict[str, Any]:
    """The whole plan for one profile. Same input, same output: no clock, no database, no stored state.

    ``priority_overrides`` {category: tier} is all the planner knows of priorities: without an entry ``tier`` is None and
    only ``suggested_tier`` is filled in, so nothing is locked or cut until the user says so. ``rebuild_failed``: the rows
    cannot be trusted (silver may be empty after a failed run), so no figure is given at all. ``target_min`` is the
    target; ``target_max`` makes it a range and is None for a single amount."""
    ceiling = target_min if target_max is None else target_max
    tiers, moved = dict(priority_overrides or {}), dict(category_overrides or {})
    now = cycle_key(as_of)
    entries = [] if rebuild_failed else _entries(txns, instalments, as_of, moved)

    total: Counter[str] = Counter()
    lines: dict[str, Counter[str]] = {"EMI": Counter(), "FEES": Counter()}
    by_category: dict[str, Counter[str]] = defaultdict(Counter)
    by_merchant: dict[str, Counter[str]] = defaultdict(Counter)
    category_of: dict[str, str] = {}
    for e in entries:
        total[e.month] += e.paise
        if e.line == "CATEGORY":
            by_category[e.category][e.month] += e.paise
            by_merchant[e.merchant][e.month] += e.paise
            category_of[e.merchant] = e.category  # its latest one (the reader sorts by date)
        else:
            lines[e.line][e.month] += e.paise

    past = [m for m in total if m < now]
    complete = _month_span(min(past), cycle_key_add(now, -1)) if past else []
    left_out = [m for m in complete if m in set(exclude_months)]
    used = [m for m in complete if m not in left_out][-months:]
    recent = cycle_key_add(now, -max(WINDOWS))  # for recorded_categories: never ``used``, which differs between views
    ready = len(complete) >= MIN_CALIBRATED_MONTHS and len(used) >= MIN_WINDOW_MONTHS
    state = ("REBUILD_FAILED" if rebuild_failed else "NO_HISTORY" if not complete else "READY" if ready else "PARTIAL_WINDOW")

    floor = _floor([total[m] for m in complete])
    median = median_paise([total[m] for m in used]) if used else None
    top = max(used, key=lambda m: (total[m], m), default=None)

    # --- categories, with the caps that would close the gap (Low only, never below that category's lowest month)
    names = {c for c, spent in by_category.items() if any(m in spent for m in (*used, now))}
    if state == "NO_HISTORY":
        names |= {c for c, _, _ in RECOMMENDED_TIERS}  # something to set priorities on before the first import
    typical = {c: median_paise([by_category[c][m] for m in used]) if used else None for c in names}
    lowest = {c: max(min(by_category[c][m] for m in used), 0) if used else None for c in names}
    room = {c: max(typical[c] - lowest[c], 0) if ready else None for c in names}
    gap = max(median - ceiling, 0) if ready and ceiling is not None else None
    cuts = share_out(gap, {c: room[c] for c in names if tiers.get(c) == "LOW"}) if gap else {}
    categories = [{
        "category": c, "tier": tiers.get(c), "suggested_tier": _SUGGESTED.get(c), "median_paise": typical[c],
        "lowest_paise": lowest[c], "cap_room_paise": room[c],
        "suggested_cap_paise": typical[c] - cuts[c] if cuts.get(c) else None, "current_paise": by_category[c][now],
        "months": [{"month": m, "spent_paise": by_category[c][m]} for m in used],
    } for c in sorted(names, key=lambda c: (-(typical[c] or 0), -by_category[c][now], c))]

    covered = sum(cuts.values()) if gap is not None else None
    uncovered = gap - covered if gap is not None else None
    over_worst = total[top] - ceiling if gap is not None else 0
    savings: dict[str, Any] = {"kind": "PAUSED", "amount_paise": None}
    if gap:
        savings = {"kind": "OVER_BUDGET", "amount_paise": covered or None}
    elif gap == 0:
        savings = ({"kind": "AVOIDED_OVERRUN", "amount_paise": over_worst} if over_worst > 0
                   else {"kind": "WITHIN_TARGET", "amount_paise": None})

    return {
        "data_state": state,
        "as_of": as_of.isoformat(),
        "dataset": None if rebuild_failed else _dataset(txns, as_of),
        "window": {"months_requested": months, "complete_months": len(complete), "used": used, "excluded": left_out},
        "months": [{"month": m, "spent_paise": total[m], "emi_paise": lines["EMI"][m], "fees_paise": lines["FEES"][m],
                    "included": m in used} for m in sorted({*used, *left_out})],
        "current_month": {"month": now, "spent_paise": None if rebuild_failed else total[now],
                          "emi_paise": None if rebuild_failed else lines["EMI"][now],
                          "fees_paise": None if rebuild_failed else lines["FEES"][now]},
        "target": None if ceiling is None else {"min_paise": target_min, "max_paise": target_max},
        "confidence": {"level": "LOW" if not ready else "HIGH" if len(complete) >= HIGH_CONFIDENCE_MONTHS
                       and len(used) == months else "MEDIUM"},
        "floor": floor,
        "totals": {"median_paise": median,
                   "months_over_target": sum(total[m] > ceiling for m in used) if used and ceiling is not None else None,
                   "max_month": {"month": top, "spent_paise": total[top]} if top else None},
        "committed": {"emi_paise": median_paise([lines["EMI"][m] for m in used]) if used else None,
                      "fees_paise": median_paise([lines["FEES"][m] for m in used]) if used else None},
        "categories": categories,
        "recorded_categories": sorted({e.recorded for e in entries if e.line == "CATEGORY" and e.month >= recent}),
        "merchants": [{"merchant": m, "category": category_of[m], "moved": m in moved,
                       "spent_paise": sum(by_merchant[m][k] for k in used), "current_paise": by_merchant[m][now]}
                      for m in sorted(by_merchant, key=lambda m: (-sum(by_merchant[m][k] for k in used), -by_merchant[m][now], m))
                      if any(k in by_merchant[m] for k in (*used, now))],
        "recommended": [{"category": c, "tier": t} for c, t, _ in RECOMMENDED_TIERS],
        "notes": _notes(used, total, median, floor["paise"], ceiling) if used else [],
        "gap": {"total_paise": gap, "covered_paise": covered, "remaining_uncovered_gap_paise": uncovered,
                "target_to_close_paise": ceiling + uncovered if uncovered else None,
                "culprits": [{"category": c["category"], "median_paise": c["median_paise"]} for c in categories
                             if c["tier"] != "HIGH" and c["median_paise"] > 0][:CULPRITS] if gap else []},
        "savings": savings,
    }


# --- the thin reader ------------------------------------------------------------------------------------
def get_budget_plan(con: duckdb.DuckDBPyConnection, user_id: str, *, as_of: date, **request: Any) -> dict[str, Any]:
    """Read one user's silver rows and plan them. ``request``: the keyword arguments of ``plan_budget``."""
    run = con.execute("SELECT status FROM ctl_pipeline_runs WHERE user_id = ? ORDER BY started_at DESC, run_id DESC LIMIT 1",
                      [user_id]).fetchone()
    # RUNNING: the API reads under the same lock its runs hold, so a run still open here was cut off
    failed = run is not None and run[0] in ("FAILED", "RUNNING")
    txns = [SpendTxn(*row) for row in con.execute(
        "SELECT txn_id, txn_date, txn_type, merchant_key, category, amount_paise, ref_txn_id, is_emi_converted"
        " FROM silver_transactions WHERE user_id = ? AND txn_type <> 'PAYMENT' ORDER BY txn_date, txn_id",
        [user_id]).fetchall()]
    instalments = [Instalment(*row) for row in con.execute(
        "SELECT txn_id, posts_on, principal_component_paise + interest_component_paise, fee_component_paise"
        " FROM silver_emi_schedules WHERE user_id = ? ORDER BY txn_id, installment_no", [user_id]).fetchall()]
    return plan_budget(txns, instalments, as_of=as_of, rebuild_failed=failed, **request)


# --- request parsing: every refusal is a plain sentence ------------------------------------------------------
def _target(text: str | None) -> int | None:
    if text is None or not text.strip():
        return None
    digits = text.strip()
    if not re.fullmatch(r"[0-9]{1,30}", digits) or int(digits) == 0:
        raise BudgetInputError("Enter the monthly target as an amount above zero.")
    if int(digits) > MAX_TARGET_PAISE:
        raise BudgetInputError("That monthly target is too large.")
    return int(digits)


def _names(text: str | None, what: str) -> dict[str, str]:
    """A JSON object of text to text, both sides normalized like stored merchant and category names."""
    if text is None or not text.strip():
        return {}
    try:
        data = json.loads(text)
    except (ValueError, RecursionError):
        data = None
    if not isinstance(data, dict) or not all(isinstance(v, str) for v in data.values()):
        raise BudgetInputError(f"The {what} could not be read. Reload the page and set them again.")
    if len(data) > MAX_OVERRIDES:
        raise BudgetInputError(f"Too many {what} were sent at once. Reload the page and set fewer.")
    out = {normalize_text(k): normalize_text(v) for k, v in data.items()}
    if any(not n or len(n) > MAX_NAME_LEN for n in out.values()) or "" in out:
        raise BudgetInputError(f"One of the {what} is empty or too long.")
    return out


def parse_request(*, target_min: str | None = None, target_max: str | None = None, months: str | None = None,
                  priority_overrides: str | None = None, category_overrides: str | None = None,
                  exclude_months: str | None = None) -> dict[str, Any]:
    """The query text as keyword arguments for ``plan_budget``. ``target_max`` is optional and needs ``target_min``."""
    low, high = _target(target_min), _target(target_max)
    if low is None and high is not None:
        raise BudgetInputError("Enter a starting monthly target first.")
    if high is not None and low > high:
        raise BudgetInputError("The lower end of the monthly target is above the upper end.")
    window = (months or "").strip() or str(WINDOWS[0])
    if window not in map(str, WINDOWS):
        raise BudgetInputError("Choose a window of 3 or 6 months.")
    tiers = _names(priority_overrides, "priorities")
    if any(t not in TIERS for t in tiers.values()):
        raise BudgetInputError("A priority can only be High, Medium or Low.")
    skipped = [m.strip() for m in (exclude_months or "").split(",") if m.strip()]
    if not all(re.fullmatch(r"[0-9]{4}-(0[1-9]|1[0-2])", m) for m in skipped):
        raise BudgetInputError("A month to leave out was not recognised. Reload the page and choose it again.")
    return {"target_min": low, "target_max": high, "months": int(window), "priority_overrides": tiers,
            "category_overrides": _names(category_overrides, "category choices"), "exclude_months": tuple(skipped)}
