"""Silver layer: typed, deduplicated, conformed transactions for one user, rebuilt deterministically.

What ``build_silver`` does, in order:
  1. Dedup bronze by ``row_hash`` (earliest landing wins) and type every column (shared parsers, int paise).
  2. Conform against the user's cfg_* rows only:
       * card must exist in cfg_cards                         -> else silver_rejects UNKNOWN_CARD
       * merchant_key / category / mcc_code from cfg_merchant_map (lowest priority wins, see ``_resolve_merchants``);
         unmapped -> merchant_key = normalized raw text (or 'UNKNOWN' when blank), category = the file's own
         category when it has one, else 'OTHER', mcc NULL (a mapping always beats the file's category)
       * txn_mcc_code is the MCC given with the row itself (optional), kept apart from the mapping's mcc_code
       * billing cycle from cfg_cards.cycle_start_day / due_days_after_cycle_end (see ``map_cycle``)
       * REFUND.ref_txn_id resolved to the purchase's txn_id via its source txn_ref on the same card; a refund
         dated before that purchase is rejected (REFUND_REF_BEFORE_PURCHASE). An explicitly unlinked refund
         (bronze is_unlinked_refund) is kept with ref_txn_id NULL: it is linked to, and changes, no purchase
       * EMI tenure must be one of the card's allowed tenures
  3. Amortize every EMI-converted purchase into silver_emi_schedules (``amortize``): the FULL schedule. The
     purchase principal is NOT billed in its own cycle; installment k belongs to the purchase cycle + (k - 1)
     months, and the whole processing fee is billed with installment 1. An installment is POSTED only once its
     cycle has started (``posts_on`` = cycle start date, installment 1 = the purchase's posting date;
     ``is_posted`` = posts_on <= as_of); later ones stay scheduled. silver_emi_plans tracks each plan:
     OPEN while installments remain, CLOSED once all ``tenure`` installments have posted.
  4. Emit contiguous silver_billing_cycles per card covering every transaction and every POSTED installment
     (a future cycle appears when its first installment posts, not before).
  5. Compute silver_cycle_status as of ``as_of`` (settlement.py: payments and surplus refund credit walked in
     (effective_date, event_rank, id) order, oldest cycle first, credit rolling forward) and sync item-level silver_transactions.is_settled
     (``refresh_cycle_status``; also callable alone when only the as-of date moves within the built cycles:
     EMI posting is fixed by the last ``build_silver``).

Cycle anchor: a transaction belongs to the cycle containing its posted_date (falling back to txn_date),
because statements are cut on posting. Nothing here is card-, merchant- or category-specific.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from fractions import Fraction

import duckdb

from .bronze import ALL_COLUMNS, RAW_COLUMNS, ParsedRow, parse_record
from .control import insert_rows, require_run
from .parsing import match_key, normalize_text
from .settlement import CycleTotals, PaymentEvent, cycle_status, settle

OTHER_CATEGORY = "OTHER"
UNKNOWN_MERCHANT = "UNKNOWN"


# =============================================================================================
# Cycle mapper (pure functions)
# =============================================================================================
@dataclass(frozen=True)
class CycleWindow:
    billing_cycle: str  # 'YYYY-MM' of the month the cycle starts in
    cycle_start_date: date
    cycle_end_date: date
    due_date: date


def _check_start_day(start_day: int) -> None:
    # cfg_cards guarantees 1..31; re-checked because this is a pure API.
    if not 1 <= start_day <= 31:
        raise ValueError(f"cycle_start_day must be 1..31, got {start_day}")


def add_months(year: int, month: int, n: int) -> tuple[int, int]:
    idx = year * 12 + (month - 1) + n
    return idx // 12, idx % 12 + 1


def days_in_month(year: int, month: int) -> int:
    ny, nm = add_months(year, month, 1)
    return (date(ny, nm, 1) - timedelta(days=1)).day


def cycle_start_date(year: int, month: int, start_day: int) -> date:
    """Start of the cycle that begins in ``year-month``: ``start_day`` clamped to the month's last day.

    E.g. start_day 31 -> 2025-02-28, 2024-02-29, 2026-04-30, 2026-05-31; start_day 30 -> 2026-02-28.
    The clamp is applied per month, so a 31st-day card returns to the 31st in 31-day months.
    """
    _check_start_day(start_day)
    return date(year, month, min(start_day, days_in_month(year, month)))


def cycle_key(d: date) -> str:
    return f"{d.year:04d}-{d.month:02d}"


def cycle_key_add(key: str, n: int) -> str:
    y, m = add_months(int(key[:4]), int(key[5:7]), n)
    return f"{y:04d}-{m:02d}"


def cycle_window(key: str, start_day: int, due_days: int) -> CycleWindow:
    """The cycle that starts on ``start_day`` of month ``key`` ('YYYY-MM')."""
    y, m = int(key[:4]), int(key[5:7])
    start = cycle_start_date(y, m, start_day)
    ny, nm = add_months(y, m, 1)
    end = cycle_start_date(ny, nm, start_day) - timedelta(days=1)  # day before the next (clamped) start
    return CycleWindow(f"{y:04d}-{m:02d}", start, end, end + timedelta(days=due_days))


def statement_quarter(billing_cycle: str, start_day: int) -> tuple[date, date]:
    """(first day, last day) of the statement quarter holding ``billing_cycle``: the 3 consecutive billing cycles
    that start in Mar-May, Jun-Aug, Sep-Nov or Dec-Feb. E.g. start_day 6 (statement on the 5th): 6 Mar - 5 Jun,
    6 Jun - 5 Sep, 6 Sep - 5 Dec, 6 Dec - 5 Mar. Fixed by the card's cycle, never by the first purchase."""
    first = cycle_key_add(billing_cycle, -(int(billing_cycle[5:7]) % 3))
    return (cycle_window(first, start_day, 0).cycle_start_date,
            cycle_window(cycle_key_add(first, 2), start_day, 0).cycle_end_date)


def map_cycle(d: date, start_day: int, due_days: int) -> CycleWindow:
    """The billing cycle containing date ``d``."""
    y, m = (d.year, d.month) if d >= cycle_start_date(d.year, d.month, start_day) else add_months(d.year, d.month, -1)
    return cycle_window(f"{y:04d}-{m:02d}", start_day, due_days)


def cycle_range(first_key: str, last_key: str, start_day: int, due_days: int) -> list[CycleWindow]:
    """Contiguous cycles from ``first_key`` to ``last_key`` inclusive."""
    out, key = [], first_key
    while key <= last_key:  # 'YYYY-MM' sorts lexically == chronologically
        out.append(cycle_window(key, start_day, due_days))
        key = cycle_key_add(key, 1)
    return out



# =============================================================================================
# EMI amortization (pure functions, exact rational arithmetic -> integer paise; no floats)
# =============================================================================================
@dataclass(frozen=True)
class EmiInstallment:
    installment_no: int
    principal_component_paise: int
    interest_component_paise: int
    fee_component_paise: int
    monthly_installment_paise: int
    remaining_principal_paise: int


def _round_half_up(x: Fraction) -> int:
    if x < 0:
        raise ValueError("negative amount")
    return (2 * x.numerator + x.denominator) // (2 * x.denominator)


def processing_fee_paise(principal_paise: int, fee_bps: int, fee_min_paise: int, fee_flat_paise: int = 0) -> int:
    """Flat fee if configured, else max(principal * fee_bps / 10000 rounded half-up, fee_min). Zero when unset."""
    if fee_flat_paise:
        return fee_flat_paise
    return max(_round_half_up(Fraction(principal_paise * fee_bps, 10_000)), fee_min_paise)


def amortize(principal_paise: int, tenure_months: int, annual_rate_bps: int,
             fee_paise: int = 0) -> list[EmiInstallment]:
    """Reducing-balance EMI schedule.

    * monthly rate r = annual_bps / 10000 / 12 (exact Fraction)
    * EMI = round_half_up(P * r * (1+r)^n / ((1+r)^n - 1)); with r = 0, EMI = P // n
    * interest_k = round_half_up(remaining * r); principal_k = EMI - interest_k
    * the LAST installment takes whatever principal remains, so principals sum exactly to P
    * the processing fee is billed in full on installment 1
    """
    if principal_paise <= 0 or tenure_months <= 0:
        raise ValueError("principal and tenure must be positive")
    if principal_paise < tenure_months:
        raise ValueError("principal_paise must be at least tenure_months (1 paise principal per installment)")
    r = Fraction(annual_rate_bps, 120_000)
    n = tenure_months
    if r == 0:
        emi = principal_paise // n
    else:
        growth = (1 + r) ** n
        emi = _round_half_up(principal_paise * r * growth / (growth - 1))
    out: list[EmiInstallment] = []
    remaining = principal_paise
    for k in range(1, n + 1):
        interest = _round_half_up(remaining * r)
        principal = remaining if k == n else min(max(emi - interest, 0), remaining)
        remaining -= principal
        fee = fee_paise if k == 1 else 0
        out.append(EmiInstallment(k, principal, interest, fee, principal + interest + fee, remaining))
    return out


# =============================================================================================
# Silver build
# =============================================================================================
@dataclass(frozen=True)
class SilverResult:
    bronze_rows: int
    unique_rows: int
    loaded: int
    rejected: int
    emi_plans: int
    emi_installments: int
    cycles: int


@dataclass
class _Row:
    row_hash: str
    file_hash: str
    source_row_number: int
    source_file: str
    merchant_raw: str | None
    parsed: ParsedRow
    txn_id: str = ""
    window: CycleWindow | None = None
    ref_txn_id: str | None = None


def txn_id_for(row_hash: str) -> str:
    return "txn_" + row_hash[:24]


def emi_id_for(txn_id: str) -> str:
    return "emi_" + txn_id[4:]


def build_silver(con: duckdb.DuckDBPyConnection, user_id: str, run_id: str,
                 as_of: date | None = None) -> SilverResult:
    """Rebuild every silver table for ``user_id`` from bronze + cfg_*. Re-running yields identical rows."""
    require_run(con, user_id, run_id)
    as_of = as_of or date.today()
    cards = {r[0]: r[1:] for r in con.execute(
        "SELECT card_id, cycle_start_day, due_days_after_cycle_end, emi_processing_fee_bps,"
        " emi_processing_fee_min_paise, emi_interest_rate_bps_annual, emi_allowed_tenures_months,"
        " COALESCE(emi_processing_fee_flat_paise, 0)"
        " FROM cfg_cards WHERE user_id = ?", [user_id]).fetchall()}

    # 1. dedup + type ---------------------------------------------------------------------------
    raw_cols = ", ".join(RAW_COLUMNS[c] for c in ALL_COLUMNS)
    bronze_rows = con.execute("SELECT count(*) FROM bronze_transactions WHERE user_id = ?", [user_id]).fetchone()[0]
    unique = con.execute(
        f"""SELECT row_hash, file_hash, source_row_number, source_file, {raw_cols}
            FROM (SELECT *, row_number() OVER (PARTITION BY row_hash
                                               ORDER BY ingested_at, file_hash, source_row_number) AS rn
                  FROM bronze_transactions WHERE user_id = ?)
            WHERE rn = 1 ORDER BY row_hash""", [user_id]).fetchall()

    rows: list[_Row] = []
    rejects: list[list[object]] = []

    def reject(r_hash: str, f_hash: str, row_no: int, code: str, detail: str) -> None:
        rejects.append([user_id, r_hash, f_hash, row_no, code, detail, run_id])

    for rec in unique:
        r_hash, f_hash, row_no, source_file, *raw = rec
        raw_map = dict(zip(ALL_COLUMNS, raw))
        parsed, issues = parse_record(raw_map)
        if parsed is None:  # cannot happen for rows landed by this bronze version; kept as a guard
            reject(r_hash, f_hash, row_no, "PARSE_ERROR", "; ".join(i.message for i in issues))
            continue
        card = cards.get(parsed.card_id)
        if card is None:
            reject(r_hash, f_hash, row_no, "UNKNOWN_CARD", f"card_id {parsed.card_id!r} is not configured for this user")
            continue
        start_day, due_days, _fee_bps, _fee_min, _rate, tenures, _flat = card
        if parsed.is_emi_converted:
            if parsed.emi_tenure_months not in (tenures or []):
                reject(r_hash, f_hash, row_no, "EMI_TENURE_NOT_ALLOWED",
                       f"tenure {parsed.emi_tenure_months} not in allowed tenures {sorted(tenures or [])}")
                continue
            if parsed.amount_paise < parsed.emi_tenure_months:
                reject(r_hash, f_hash, row_no, "EMI_PRINCIPAL_TOO_SMALL",
                       f"{parsed.amount_paise} paise cannot be split into {parsed.emi_tenure_months} installments")
                continue
        anchor = parsed.posted_date or parsed.txn_date
        rows.append(_Row(r_hash, f_hash, row_no, source_file, raw_map["merchant"], parsed,
                         txn_id=txn_id_for(r_hash), window=map_cycle(anchor, start_day, due_days)))

    # 2. refunds -> original purchase txn_id (same card, by source txn_ref) ------------------------
    by_ref: dict[tuple[str, str], list[_Row]] = defaultdict(list)
    for r in rows:
        if r.parsed.txn_type == "PURCHASE" and r.parsed.txn_ref:
            by_ref[(r.parsed.card_id, r.parsed.txn_ref)].append(r)
    kept: list[_Row] = []
    for r in rows:
        if r.parsed.txn_type == "REFUND" and not r.parsed.is_unlinked_refund:
            targets = by_ref.get((r.parsed.card_id, r.parsed.ref_txn_id), [])
            if len(targets) != 1:
                code = "REFUND_REF_UNRESOLVED" if not targets else "REFUND_REF_AMBIGUOUS"
                reject(r.row_hash, r.file_hash, r.source_row_number, code,
                       f"ref_txn_id {r.parsed.ref_txn_id!r} matches {len(targets)} purchases on card {r.parsed.card_id!r}")
                continue
            if r.parsed.txn_date < targets[0].parsed.txn_date:
                reject(r.row_hash, r.file_hash, r.source_row_number, "REFUND_REF_BEFORE_PURCHASE",
                       f"refund dated {r.parsed.txn_date} is before its purchase {r.parsed.ref_txn_id!r}"
                       f" ({targets[0].parsed.txn_date})")
                continue
            r.ref_txn_id = targets[0].txn_id
        kept.append(r)
    rows = kept

    # 3. merchant resolution (cfg_merchant_map) ------------------------------------------------------
    merchants = _resolve_merchants(con, user_id, sorted({r.parsed.merchant_norm for r in rows}))

    # 4. EMI schedules (full plan; an installment posts once its cycle has started) ----------------
    emi_rows: list[list[object]] = []
    emi_plans = 0
    for r in rows:
        if not r.parsed.is_emi_converted:
            continue
        start_day, due_days, fee_bps, fee_min, rate_bps, _t, fee_flat = cards[r.parsed.card_id]
        principal, tenure = r.parsed.amount_paise, r.parsed.emi_tenure_months
        fee = processing_fee_paise(principal, fee_bps, fee_min, fee_flat)
        anchor = r.parsed.posted_date or r.parsed.txn_date
        emi_plans += 1
        for inst in amortize(principal, tenure, rate_bps, fee):
            key = cycle_key_add(r.window.billing_cycle, inst.installment_no - 1)
            # installment 1 posts with the purchase itself; later ones when their cycle opens
            posts_on = max(cycle_window(key, start_day, due_days).cycle_start_date, anchor)
            emi_rows.append([user_id, emi_id_for(r.txn_id), r.txn_id, r.parsed.card_id, inst.installment_no, tenure,
                             key, principal, fee, inst.monthly_installment_paise, inst.principal_component_paise,
                             inst.interest_component_paise, inst.fee_component_paise,
                             inst.remaining_principal_paise, posts_on, posts_on <= as_of, run_id])

    # 5. contiguous billing cycles per card (transactions + posted installments only) ----------------
    span: dict[str, list[str]] = defaultdict(list)
    for r in rows:
        span[r.parsed.card_id].append(r.window.billing_cycle)
    for e in emi_rows:
        if e[15]:  # is_posted
            span[e[3]].append(e[6])
    cycle_rows: list[list[object]] = []
    for card_id in sorted(span):
        start_day, due_days = cards[card_id][0], cards[card_id][1]
        for w in cycle_range(min(span[card_id]), max(span[card_id]), start_day, due_days):
            cycle_rows.append([user_id, card_id, w.billing_cycle, w.cycle_start_date, w.cycle_end_date, w.due_date])

    txn_rows = []
    for r in rows:
        mkey, category, mcc, map_id = merchants[r.parsed.merchant_norm]
        p = r.parsed
        if map_id is None and p.category:  # unmapped: the statement's own category instead of OTHER
            category = p.category
        txn_rows.append([user_id, r.txn_id, r.row_hash, p.card_id, p.txn_date, p.posted_date, r.window.billing_cycle,
                         r.merchant_raw, mkey, category, mcc, map_id, p.txn_type, p.amount_paise, p.txn_ref,
                         r.ref_txn_id, p.is_unlinked_refund, p.is_emi_converted, p.emi_tenure_months, False,
                         r.source_file, run_id, p.mcc_code])

    # 6. write. DuckDB does not see same-transaction deletes of child rows when checking a parent
    #    delete (see HANDOFF_STATE.md), so dependants are cleared tier by tier first. Every tier is
    #    derived data: a failure between tiers leaves the user's silver empty, never inconsistent,
    #    and the next run rebuilds it.
    _clear_tier(con, user_id, DERIVED_TIERS[0])
    _clear_tier(con, user_id, DERIVED_TIERS[1])
    con.begin()
    try:
        con.execute("DELETE FROM silver_billing_cycles WHERE user_id = ?", [user_id])
        if cycle_rows:
            insert_rows(con, "silver_billing_cycles", cycle_rows)
        if txn_rows:
            insert_rows(
                con, "silver_transactions (user_id, txn_id, row_hash, card_id, txn_date, posted_date,"
                " billing_cycle, merchant_raw, merchant_key, category, mcc_code, merchant_map_id, txn_type,"
                " amount_paise, source_txn_ref, ref_txn_id, is_unlinked_refund, is_emi_converted, emi_tenure_months,"
                " is_settled, source_file, run_id, txn_mcc_code)", txn_rows)
        if emi_rows:
            insert_rows(
                con, "silver_emi_schedules (user_id, emi_id, txn_id, card_id, installment_no, tenure_months,"
                " billing_cycle, principal_paise, processing_fee_paise, monthly_installment_paise,"
                " principal_component_paise, interest_component_paise, fee_component_paise,"
                " remaining_principal_paise, posts_on, is_posted, run_id)", emi_rows)
            write_emi_plans(con, user_id, run_id, as_of)
        if rejects:
            insert_rows(con, "silver_rejects", rejects)
        _write_cycle_status(con, user_id, run_id, as_of)
        con.commit()
    except Exception:
        con.rollback()
        raise
    return SilverResult(bronze_rows, len(unique), len(txn_rows), len(rejects), emi_plans, len(emi_rows),
                        len(cycle_rows))


# Derived (silver/gold) tables child-first: every tier only references tables of later tiers or cfg_*.
DERIVED_TIERS: tuple[list[str], ...] = (
    ["gold_reward_ledger", "gold_cycle_summary", "gold_cap_usage", "silver_emi_schedules", "silver_emi_plans",
     "silver_cycle_status"],
    ["silver_transactions", "silver_rejects"],
    ["silver_billing_cycles"],
)


def _clear_tier(con: duckdb.DuckDBPyConnection, user_id: str | None, tables: list[str]) -> None:
    """Empty ``tables`` for one user (or for everyone when ``user_id`` is None), in one transaction."""
    con.begin()
    try:
        for t in tables:
            if user_id is None:
                con.execute(f"DELETE FROM {t}")
            else:
                con.execute(f"DELETE FROM {t} WHERE user_id = ?", [user_id])
        con.commit()
    except Exception:
        con.rollback()
        raise


def clear_derived(con: duckdb.DuckDBPyConnection, user_id: str | None) -> None:
    """Empty silver/gold tier by tier (DuckDB checks FKs against committed state). The next run rebuilds them."""
    for tier in DERIVED_TIERS:
        _clear_tier(con, user_id, tier)


_EMI_PLANS_SQL = """
INSERT INTO silver_emi_plans (user_id, emi_id, txn_id, card_id, tenure_months, principal_paise, processing_fee_paise,
    installments_posted, posted_paise, remaining_principal_paise, first_cycle, last_cycle, next_cycle, next_posts_on,
    plan_status, as_of_date, run_id)
SELECT $user_id, emi_id, any_value(txn_id), any_value(card_id), any_value(tenure_months), any_value(principal_paise),
       any_value(processing_fee_paise),
       count(*) FILTER (WHERE is_posted),
       COALESCE(SUM(monthly_installment_paise) FILTER (WHERE is_posted), 0),
       COALESCE(MIN(remaining_principal_paise) FILTER (WHERE is_posted), any_value(principal_paise)),
       MIN(billing_cycle), MAX(billing_cycle),
       MIN(billing_cycle) FILTER (WHERE NOT is_posted),
       MIN(posts_on) FILTER (WHERE NOT is_posted),
       CASE WHEN count(*) FILTER (WHERE is_posted) = any_value(tenure_months) THEN 'CLOSED' ELSE 'OPEN' END,
       $as_of, $run_id
FROM silver_emi_schedules
WHERE user_id = $user_id
GROUP BY emi_id
"""


def write_emi_plans(con: duckdb.DuckDBPyConnection, user_id: str, run_id: str, as_of: date) -> None:
    """(Re)derive silver_emi_plans from silver_emi_schedules. Caller owns the transaction."""
    con.execute("DELETE FROM silver_emi_plans WHERE user_id = ?", [user_id])
    con.execute(_EMI_PLANS_SQL, {"user_id": user_id, "run_id": run_id, "as_of": as_of})


# match_kind -> whether a merchant's text (first) has the pattern (second)
_HAS_PATTERN = {"EXACT": str.__eq__, "PREFIX": str.startswith, "CONTAINS": str.__contains__}


def _resolve_merchants(con: duckdb.DuckDBPyConnection, user_id: str,
                       names: list[str]) -> dict[str, tuple[str, str, str | None, str | None]]:
    """normalized merchant text -> (merchant_key, category, mcc_code, map_id). Lowest priority; on a tie the mapping whose
    pattern is stored just as the text has it, then map_id.

    Mappings are read as ``models.MatchKey`` writes them now, so one stored before that needs no migration. A pattern
    matches the text as it stands or, so that it does not matter how an accent was typed, by ``match_key``. Not by the
    latter alone: a "CAFÉ" whose accent comes after its letter does begin with "CAFE"."""
    mappings = [(_HAS_PATTERN[kind], stored, normalize_text(stored), match_key(stored), priority, map_id,
                 (normalize_text(merchant), normalize_text(category), mcc, map_id))
                for kind, stored, merchant, category, mcc, priority, map_id in con.execute(
                    "SELECT match_kind, merchant_pattern, canonical_merchant, category, mcc_code, priority, map_id"
                    " FROM cfg_merchant_map WHERE user_id = ? AND is_active", [user_id]).fetchall()]

    def resolve(name: str) -> tuple[str, str, str | None, str | None]:
        key = match_key(name)
        hits = [(priority, not has(name, stored), map_id, found)  # map_id is unique: ``found`` is never compared
                for has, stored, pattern, pattern_key, priority, map_id, found in mappings
                if has(name, pattern) or has(key, pattern_key)]
        return min(hits)[-1] if hits else (name or UNKNOWN_MERCHANT, OTHER_CATEGORY, None, None)

    return {name: resolve(name) for name in names}


# =============================================================================================
# Cycle status + item-level settlement
# =============================================================================================
def refresh_cycle_status(con: duckdb.DuckDBPyConnection, user_id: str, run_id: str, as_of: date) -> None:
    """Recompute silver_cycle_status and silver_transactions.is_settled as of ``as_of`` (no other change)."""
    require_run(con, user_id, run_id)
    con.begin()
    try:
        _write_cycle_status(con, user_id, run_id, as_of)
        con.commit()
    except Exception:
        con.rollback()
        raise


_TOTALS_SQL = """
WITH txn AS (
    SELECT card_id, billing_cycle,
           SUM(CASE WHEN txn_type = 'PURCHASE' AND NOT is_emi_converted THEN amount_paise
                    WHEN txn_type = 'FEE'    THEN amount_paise
                    ELSE 0 END)                                                       AS billed_paise,
           SUM(CASE WHEN txn_type = 'REFUND' THEN amount_paise ELSE 0 END)            AS refunds_paise,
           MAX(CASE WHEN txn_type = 'REFUND' THEN COALESCE(posted_date, txn_date) END) AS last_refund_date
    FROM silver_transactions
    WHERE user_id = $user_id AND COALESCE(posted_date, txn_date) <= $as_of
    GROUP BY card_id, billing_cycle
),
emi AS (  -- posted installments only (scheduled ones have no cycle yet)
    SELECT card_id, billing_cycle, SUM(monthly_installment_paise) AS emi_paise
    FROM silver_emi_schedules
    WHERE user_id = $user_id AND is_posted
    GROUP BY card_id, billing_cycle
)
SELECT c.card_id, c.billing_cycle, c.cycle_end_date,
       COALESCE(t.billed_paise, 0) + COALESCE(e.emi_paise, 0), COALESCE(t.refunds_paise, 0), t.last_refund_date
FROM silver_billing_cycles c
LEFT JOIN txn t ON t.card_id = c.card_id AND t.billing_cycle = c.billing_cycle
LEFT JOIN emi e ON e.card_id = c.card_id AND e.billing_cycle = c.billing_cycle
WHERE c.user_id = $user_id
ORDER BY c.card_id, c.billing_cycle
"""

_PAYMENTS_SQL = """
SELECT card_id, txn_id, COALESCE(posted_date, txn_date), amount_paise
FROM silver_transactions
WHERE user_id = $user_id AND txn_type = 'PAYMENT' AND COALESCE(posted_date, txn_date) <= $as_of
"""

_SETTLED_SQL = """
UPDATE silver_transactions t SET is_settled = CASE
    WHEN t.txn_type = 'PAYMENT' THEN COALESCE(t.posted_date, t.txn_date) <= $as_of
    WHEN t.is_emi_converted THEN COALESCE((
        SELECT s.status = 'CLEARED'
        FROM silver_emi_schedules e
        JOIN silver_cycle_status s
          ON s.user_id = e.user_id AND s.card_id = e.card_id AND s.billing_cycle = e.billing_cycle
        WHERE e.user_id = t.user_id AND e.txn_id = t.txn_id AND e.installment_no = e.tenure_months), FALSE)
    ELSE COALESCE((
        SELECT s.status = 'CLEARED' FROM silver_cycle_status s
        WHERE s.user_id = t.user_id AND s.card_id = t.card_id AND s.billing_cycle = t.billing_cycle), FALSE)
    END
WHERE t.user_id = $user_id
"""


def _write_cycle_status(con: duckdb.DuckDBPyConnection, user_id: str, run_id: str, as_of: date) -> None:
    """Caller owns the transaction. Settlement is the ordered walk in ``settlement.settle``."""
    params = {"user_id": user_id, "as_of": as_of}
    totals = con.execute(_TOTALS_SQL, params).fetchall()
    payments = [PaymentEvent(card, txn_id, d, amount)
                for card, txn_id, d, amount in con.execute(_PAYMENTS_SQL, params).fetchall()]
    settled, _ = settle([CycleTotals(card, cycle, billed, refunds, last_refund)
                         for card, cycle, _end, billed, refunds, last_refund in totals], payments)
    rows = []
    for card, cycle, end, *_ in totals:
        s = settled[(card, cycle)]
        rows.append([user_id, card, cycle, as_of, cycle_status(s, as_of, end), s.statement_due_paise,
                     s.applied_paise, s.outstanding_paise, s.billed_paise, s.refunds_paise,
                     s.payments_applied_paise, s.credit_applied_paise, s.net_due_paise, run_id])
    con.execute("DELETE FROM silver_cycle_status WHERE user_id = ?", [user_id])
    if rows:
        insert_rows(
            con, "silver_cycle_status (user_id, card_id, billing_cycle, as_of_date, status,"
            " statement_due_paise, paid_applied_paise, outstanding_paise, billed_paise, refunds_paise,"
            " payments_applied_paise, credit_applied_paise, net_due_paise, run_id)", rows)
    con.execute(_SETTLED_SQL, {"user_id": user_id, "as_of": as_of})
