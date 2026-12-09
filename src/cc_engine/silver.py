"""Silver layer: typed, deduplicated, conformed transactions for one user, rebuilt deterministically.

What ``build_silver`` does, in order:
  1. Dedup bronze by ``row_hash`` (earliest landing wins) and type every column (shared parsers, int paise).
  2. Conform against the user's cfg_* rows only:
       * card must exist in cfg_cards                         -> else silver_rejects UNKNOWN_CARD
       * merchant_key / category / mcc_code from cfg_merchant_map (lowest priority, then map_id, wins);
         unmapped -> merchant_key = normalized raw text (or 'UNKNOWN' when blank), category 'OTHER', mcc NULL
       * billing cycle from cfg_cards.cycle_start_day / due_days_after_cycle_end (see ``map_cycle``)
       * REFUND.ref_txn_id resolved to the purchase's txn_id via its source txn_ref on the same card
       * EMI tenure must be one of the card's allowed tenures
  3. Amortize every EMI-converted purchase into silver_emi_schedules (``amortize``). The purchase principal
     is NOT billed in its own cycle; installment k is billed in the purchase cycle + (k - 1) months, and the
     whole processing fee is billed with installment 1.
  4. Emit contiguous silver_billing_cycles per card covering every transaction and every installment.
  5. Compute silver_cycle_status as of ``as_of`` and sync item-level silver_transactions.is_settled
     (``refresh_cycle_status``; also callable alone when only the as-of date moves).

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
from .control import require_run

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
    # cfg_cards guarantees 1..28 so every month has the start day; re-checked because this is a pure API.
    if not 1 <= start_day <= 28:
        raise ValueError(f"cycle_start_day must be 1..28, got {start_day}")


def add_months(year: int, month: int, n: int) -> tuple[int, int]:
    idx = year * 12 + (month - 1) + n
    return idx // 12, idx % 12 + 1


def cycle_key(d: date) -> str:
    return f"{d.year:04d}-{d.month:02d}"


def cycle_key_add(key: str, n: int) -> str:
    y, m = add_months(int(key[:4]), int(key[5:7]), n)
    return f"{y:04d}-{m:02d}"


def cycle_window(key: str, start_day: int, due_days: int) -> CycleWindow:
    """The cycle that starts on ``start_day`` of month ``key`` ('YYYY-MM')."""
    _check_start_day(start_day)
    y, m = int(key[:4]), int(key[5:7])
    start = date(y, m, start_day)
    ny, nm = add_months(y, m, 1)
    end = date(ny, nm, start_day) - timedelta(days=1)  # day before next start: handles 28/29/30/31 and leap years
    return CycleWindow(f"{y:04d}-{m:02d}", start, end, end + timedelta(days=due_days))


def map_cycle(d: date, start_day: int, due_days: int) -> CycleWindow:
    """The billing cycle containing date ``d``."""
    _check_start_day(start_day)
    y, m = (d.year, d.month) if d.day >= start_day else add_months(d.year, d.month, -1)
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


def processing_fee_paise(principal_paise: int, fee_bps: int, fee_min_paise: int) -> int:
    """max(principal * fee_bps / 10000 rounded half-up, fee_min). Zero when both terms are zero."""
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
        " emi_processing_fee_min_paise, emi_interest_rate_bps_annual, emi_allowed_tenures_months"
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
        start_day, due_days, _fee_bps, _fee_min, _rate, tenures = card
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
    by_ref: dict[tuple[str, str], list[str]] = defaultdict(list)
    for r in rows:
        if r.parsed.txn_type == "PURCHASE" and r.parsed.txn_ref:
            by_ref[(r.parsed.card_id, r.parsed.txn_ref)].append(r.txn_id)
    kept: list[_Row] = []
    for r in rows:
        if r.parsed.txn_type == "REFUND":
            targets = by_ref.get((r.parsed.card_id, r.parsed.ref_txn_id), [])
            if len(targets) != 1:
                code = "REFUND_REF_UNRESOLVED" if not targets else "REFUND_REF_AMBIGUOUS"
                reject(r.row_hash, r.file_hash, r.source_row_number, code,
                       f"ref_txn_id {r.parsed.ref_txn_id!r} matches {len(targets)} purchases on card {r.parsed.card_id!r}")
                continue
            r.ref_txn_id = targets[0]
        kept.append(r)
    rows = kept

    # 3. merchant resolution (SQL over cfg_merchant_map) --------------------------------------------
    merchants = _resolve_merchants(con, user_id, sorted({r.parsed.merchant_norm for r in rows}))

    # 4. EMI schedules ----------------------------------------------------------------------------
    emi_rows: list[list[object]] = []
    emi_plans = 0
    for r in rows:
        if not r.parsed.is_emi_converted:
            continue
        _sd, _dd, fee_bps, fee_min, rate_bps, _t = cards[r.parsed.card_id]
        principal, tenure = r.parsed.amount_paise, r.parsed.emi_tenure_months
        fee = processing_fee_paise(principal, fee_bps, fee_min)
        emi_plans += 1
        for inst in amortize(principal, tenure, rate_bps, fee):
            emi_rows.append([user_id, emi_id_for(r.txn_id), r.txn_id, r.parsed.card_id, inst.installment_no, tenure,
                             cycle_key_add(r.window.billing_cycle, inst.installment_no - 1), principal, fee,
                             inst.monthly_installment_paise, inst.principal_component_paise,
                             inst.interest_component_paise, inst.fee_component_paise,
                             inst.remaining_principal_paise, run_id])

    # 5. contiguous billing cycles per card -------------------------------------------------------
    span: dict[str, list[str]] = defaultdict(list)
    for r in rows:
        span[r.parsed.card_id].append(r.window.billing_cycle)
    for e in emi_rows:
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
        txn_rows.append([user_id, r.txn_id, r.row_hash, p.card_id, p.txn_date, p.posted_date, r.window.billing_cycle,
                         r.merchant_raw, mkey, category, mcc, map_id, p.txn_type, p.amount_paise, p.txn_ref,
                         r.ref_txn_id, p.is_emi_converted, p.emi_tenure_months, False, r.source_file, run_id])

    # 6. write. DuckDB does not see same-transaction deletes of child rows when checking a parent
    #    delete (see HANDOFF_STATE.md), so dependants are cleared tier by tier first. Every tier is
    #    derived data: a failure between tiers leaves the user's silver empty, never inconsistent,
    #    and the next run rebuilds it.
    _clear_tier(con, user_id, ["gold_reward_ledger", "gold_cycle_summary", "gold_cap_usage", "gold_reward_summary",
                               "silver_emi_schedules", "silver_cycle_status"])
    _clear_tier(con, user_id, ["silver_transactions", "silver_rejects"])
    con.begin()
    try:
        con.execute("DELETE FROM silver_billing_cycles WHERE user_id = ?", [user_id])
        if cycle_rows:
            con.executemany("INSERT INTO silver_billing_cycles VALUES (?, ?, ?, ?, ?, ?)", cycle_rows)
        if txn_rows:
            con.executemany(
                "INSERT INTO silver_transactions (user_id, txn_id, row_hash, card_id, txn_date, posted_date,"
                " billing_cycle, merchant_raw, merchant_key, category, mcc_code, merchant_map_id, txn_type,"
                " amount_paise, source_txn_ref, ref_txn_id, is_emi_converted, emi_tenure_months, is_settled,"
                " source_file, run_id) VALUES (" + ", ".join("?" * 21) + ")", txn_rows)
        if emi_rows:
            con.executemany(
                "INSERT INTO silver_emi_schedules (user_id, emi_id, txn_id, card_id, installment_no, tenure_months,"
                " billing_cycle, principal_paise, processing_fee_paise, monthly_installment_paise,"
                " principal_component_paise, interest_component_paise, fee_component_paise,"
                " remaining_principal_paise, run_id) VALUES (" + ", ".join("?" * 15) + ")", emi_rows)
        if rejects:
            con.executemany("INSERT INTO silver_rejects VALUES (?, ?, ?, ?, ?, ?, ?)", rejects)
        _write_cycle_status(con, user_id, run_id, as_of)
        con.commit()
    except Exception:
        con.rollback()
        raise
    return SilverResult(bronze_rows, len(unique), len(txn_rows), len(rejects), emi_plans, len(emi_rows),
                        len(cycle_rows))


def _clear_tier(con: duckdb.DuckDBPyConnection, user_id: str, tables: list[str]) -> None:
    con.begin()
    try:
        for t in tables:
            con.execute(f"DELETE FROM {t} WHERE user_id = ?", [user_id])
        con.commit()
    except Exception:
        con.rollback()
        raise


def _resolve_merchants(con: duckdb.DuckDBPyConnection, user_id: str,
                       names: list[str]) -> dict[str, tuple[str, str, str | None, str | None]]:
    """normalized merchant text -> (merchant_key, category, mcc_code, map_id). Lowest priority, then map_id."""
    if not names:
        return {}
    resolved = {
        name: (mkey, cat, mcc, map_id)
        for name, mkey, cat, mcc, map_id in con.execute(
            """WITH src AS (SELECT unnest(?::VARCHAR[]) AS merchant_norm),
                    hits AS (
                      SELECT s.merchant_norm, m.canonical_merchant, m.category, m.mcc_code, m.map_id,
                             row_number() OVER (PARTITION BY s.merchant_norm ORDER BY m.priority, m.map_id) AS rn
                      FROM src s JOIN cfg_merchant_map m
                        ON m.user_id = ? AND m.is_active AND (
                             (m.match_kind = 'EXACT'    AND s.merchant_norm = m.merchant_pattern) OR
                             (m.match_kind = 'PREFIX'   AND starts_with(s.merchant_norm, m.merchant_pattern)) OR
                             (m.match_kind = 'CONTAINS' AND contains(s.merchant_norm, m.merchant_pattern))))
               SELECT merchant_norm, canonical_merchant, category, mcc_code, map_id FROM hits WHERE rn = 1""",
            [names, user_id]).fetchall()
    }
    return {n: resolved.get(n, (n or UNKNOWN_MERCHANT, OTHER_CATEGORY, None, None)) for n in names}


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


_STATUS_SQL = """
WITH txn AS (
    SELECT card_id, billing_cycle,
           SUM(CASE WHEN txn_type = 'PURCHASE' AND NOT is_emi_converted THEN amount_paise
                    WHEN txn_type = 'FEE'    THEN amount_paise
                    WHEN txn_type = 'REFUND' THEN -amount_paise
                    ELSE 0 END)                                                   AS net_txn_paise,
           SUM(CASE WHEN txn_type = 'PAYMENT' THEN amount_paise ELSE 0 END)       AS paid_paise
    FROM silver_transactions
    WHERE user_id = $user_id AND COALESCE(posted_date, txn_date) <= $as_of
    GROUP BY card_id, billing_cycle
),
emi AS (
    SELECT e.card_id, e.billing_cycle, SUM(e.monthly_installment_paise) AS emi_paise
    FROM silver_emi_schedules e
    JOIN silver_billing_cycles c
      ON c.user_id = e.user_id AND c.card_id = e.card_id AND c.billing_cycle = e.billing_cycle
    WHERE e.user_id = $user_id AND c.cycle_start_date <= $as_of
    GROUP BY e.card_id, e.billing_cycle
),
cyc AS (
    SELECT c.card_id, c.billing_cycle, c.cycle_end_date,
           COALESCE(t.net_txn_paise, 0) + COALESCE(e.emi_paise, 0) AS net_paise,
           COALESCE(t.paid_paise, 0)                                AS paid_paise
    FROM silver_billing_cycles c
    LEFT JOIN txn t ON t.card_id = c.card_id AND t.billing_cycle = c.billing_cycle
    LEFT JOIN emi e ON e.card_id = c.card_id AND e.billing_cycle = c.billing_cycle
    WHERE c.user_id = $user_id
),
alloc AS (
    -- FIFO: the card's whole credit pool (payments + credit from refund-heavy cycles) settles the oldest
    -- cycle first. applied = clamp(pool - dues of all earlier cycles, 0, own due).
    SELECT *,
           GREATEST(net_paise, 0) AS due_paise,
           SUM(paid_paise + GREATEST(-net_paise, 0)) OVER (PARTITION BY card_id) AS pool_paise,
           COALESCE(SUM(GREATEST(net_paise, 0)) OVER (
               PARTITION BY card_id ORDER BY billing_cycle
               ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS due_before_paise
    FROM cyc
),
applied AS (
    SELECT *, LEAST(due_paise, GREATEST(0, pool_paise - due_before_paise)) AS applied_paise FROM alloc
)
SELECT $user_id, card_id, billing_cycle, $as_of,
       CASE WHEN $as_of <= cycle_end_date   THEN 'OPEN'
            WHEN applied_paise = due_paise  THEN 'CLEARED'
            WHEN applied_paise = 0          THEN 'BILLED'
            ELSE 'PARTIAL' END,
       due_paise, applied_paise, due_paise - applied_paise, $run_id
FROM applied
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
    """Caller owns the transaction."""
    params = {"user_id": user_id, "as_of": as_of, "run_id": run_id}
    con.execute("DELETE FROM silver_cycle_status WHERE user_id = ?", [user_id])
    con.execute("INSERT INTO silver_cycle_status (user_id, card_id, billing_cycle, as_of_date, status,"
                " statement_due_paise, paid_applied_paise, outstanding_paise, run_id) " + _STATUS_SQL, params)
    con.execute(_SETTLED_SQL, {"user_id": user_id, "as_of": as_of})
