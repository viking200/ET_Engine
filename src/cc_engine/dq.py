"""Data-quality gates, run per user and pipeline run; results are written to gold_dq_results.

ERROR checks are gates: any failure marks the run DQ_FAILED (data stays written, but flagged). WARN checks only
downgrade a clean run to WARN. Every check recomputes from a lower layer (or from first principles) rather than
trusting the table it validates.

  STATEMENT_RECONCILIATION  GOLD    ERROR  gold_cycle_summary vs silver, opening+net_spend+fees-payments == closing,
                                           opening == previous closing
  ORPHAN_REFUND             SILVER  ERROR  refunds whose purchase is missing/foreign, rejected refunds (incl. a
                                           refund dated before its purchase), refunds with no CLAWBACK entry.
                                           Refunds the user booked as unlinked (is_unlinked_refund) are not orphans.
  REWARD_BOUNDS             GOLD    ERROR  negative / over-granted rewards, clawbacks above the accrual, any cap
                                           window whose net usage exceeds its cap (incl. rolling windows)
  DUPLICATE_TXN             SILVER  ERROR  duplicate txn_id / row_hash, the same source txn_ref twice on a card,
                                           more than one ledger entry of a type per txn
  UNMAPPED_MERCHANT_RATE    SILVER  WARN   purchases without a merchant mapping or MCC, in bps vs a threshold
  REFUND_EXCEEDS_PURCHASE   SILVER  WARN   purchases refunded for more than their amount
  BRONZE_QUARANTINE         BRONZE  WARN   rows quarantined by this run's ingestion (except user-deleted rows)
  SILVER_REJECTS            SILVER  WARN   non-refund silver rejects (unknown card, EMI tenure, ...)
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass

import duckdb

from .bronze import DELETED_BY_USER
from .control import require_run, utc_now

DEFAULT_UNMAPPED_WARN_BPS = 2_000  # warn when more than 20% of purchases lack a merchant mapping or MCC


@dataclass(frozen=True)
class DqResult:
    check_name: str
    layer: str
    severity: str  # ERROR | WARN
    passed: bool
    checked_rows: int
    failed_rows: int
    detail: str
    metric_bps: int | None = None
    threshold_bps: int | None = None


def run_dq(con: duckdb.DuckDBPyConnection, user_id: str, run_id: str, *,
           unmapped_warn_bps: int = DEFAULT_UNMAPPED_WARN_BPS) -> list[DqResult]:
    """Run every check for ``user_id`` and (re)write this run's rows in gold_dq_results."""
    require_run(con, user_id, run_id)
    results = [
        check_statement_reconciliation(con, user_id),
        check_orphan_refunds(con, user_id),
        check_reward_bounds(con, user_id),
        check_duplicate_txns(con, user_id),
        check_unmapped_rate(con, user_id, unmapped_warn_bps),
        check_refund_exceeds_purchase(con, user_id),
        check_bronze_quarantine(con, user_id, run_id),
        check_silver_rejects(con, user_id),
    ]
    now = utc_now()
    con.begin()
    try:
        con.execute("DELETE FROM gold_dq_results WHERE run_id = ?", [run_id])
        con.executemany(
            "INSERT INTO gold_dq_results (user_id, run_id, check_name, layer, severity, passed, checked_rows,"
            " failed_rows, metric_bps, threshold_bps, detail, checked_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            [[user_id, run_id, r.check_name, r.layer, r.severity, r.passed, r.checked_rows, r.failed_rows,
              r.metric_bps, r.threshold_bps, r.detail, now] for r in results])
        con.commit()
    except Exception:
        con.rollback()
        raise
    return results


def gate_status(results: list[DqResult]) -> str:
    """SUCCESS | WARN | DQ_FAILED for a set of results."""
    if any(not r.passed and r.severity == "ERROR" for r in results):
        return "DQ_FAILED"
    if any(not r.passed for r in results):
        return "WARN"
    return "SUCCESS"


def _scalar(con: duckdb.DuckDBPyConnection, sql: str, params) -> int:
    return int(con.execute(sql, params).fetchone()[0] or 0)


def _result(name: str, layer: str, severity: str, checked: int, failures: dict[str, int], **kw) -> DqResult:
    failed = sum(failures.values())
    detail = "ok" if failed == 0 else "; ".join(f"{k}={v}" for k, v in failures.items() if v)
    return DqResult(name, layer, severity, failed == 0, checked, failed, detail, **kw)


# --- checks ------------------------------------------------------------------------------------
_SUMMARY_COLS = ("purchases_paise", "emi_installments_paise", "refunds_paise", "fees_paise", "payments_paise")


def check_statement_reconciliation(con: duckdb.DuckDBPyConnection, user_id: str) -> DqResult:
    """Recompute every cycle's statement from silver (in Python) and compare with gold_cycle_summary."""
    expected: dict[tuple[str, str], dict[str, int]] = defaultdict(lambda: dict.fromkeys(_SUMMARY_COLS, 0))
    # gold counts what is posted by the build's as-of date (the settlement ledger); recompute the same way
    as_of = con.execute("SELECT max(as_of_date) FROM gold_cycle_summary WHERE user_id = ?", [user_id]).fetchone()[0]
    for card_id, cycle, txn_type, is_emi, amount in con.execute(
            "SELECT card_id, billing_cycle, txn_type, is_emi_converted, amount_paise FROM silver_transactions"
            " WHERE user_id = ? AND (? IS NULL OR COALESCE(posted_date, txn_date) <= ?)",
            [user_id, as_of, as_of]).fetchall():
        e = expected[(card_id, cycle)]
        if txn_type == "PURCHASE" and not is_emi:
            e["purchases_paise"] += amount
        elif txn_type == "REFUND":
            e["refunds_paise"] += amount
        elif txn_type == "FEE":
            e["fees_paise"] += amount
        elif txn_type == "PAYMENT":
            e["payments_paise"] += amount
    for card_id, cycle, principal, interest, fee in con.execute(  # only installments whose cycle has opened
            "SELECT card_id, billing_cycle, principal_component_paise, interest_component_paise, fee_component_paise"
            " FROM silver_emi_schedules WHERE user_id = ? AND is_posted", [user_id]).fetchall():
        e = expected[(card_id, cycle)]
        e["emi_installments_paise"] += principal + interest
        e["fees_paise"] += fee

    cycles = {(c, k) for c, k in con.execute(
        "SELECT card_id, billing_cycle FROM silver_billing_cycles WHERE user_id = ?", [user_id]).fetchall()}
    cols = ("card_id", "billing_cycle", "opening_balance_paise", "net_spend_paise", "closing_balance_paise",
            *_SUMMARY_COLS)
    rows = [dict(zip(cols, r)) for r in con.execute(
        f"SELECT {', '.join(cols)} FROM gold_cycle_summary WHERE user_id = ? ORDER BY card_id, billing_cycle",
        [user_id]).fetchall()]
    failures = {"totals_vs_silver": 0, "balance_formula": 0, "opening_chain": 0, "missing_cycle": 0}
    prev_closing: dict[str, int] = {}
    seen = set()
    for r in rows:
        key = (r["card_id"], r["billing_cycle"])
        seen.add(key)
        exp = expected.get(key, dict.fromkeys(_SUMMARY_COLS, 0))
        if any(r[c] != exp[c] for c in _SUMMARY_COLS):
            failures["totals_vs_silver"] += 1
        net_spend = r["purchases_paise"] + r["emi_installments_paise"] - r["refunds_paise"]
        if (r["net_spend_paise"] != net_spend or r["closing_balance_paise"] != r["opening_balance_paise"]
                + net_spend + r["fees_paise"] - r["payments_paise"]):
            failures["balance_formula"] += 1
        if r["opening_balance_paise"] != prev_closing.get(r["card_id"], 0):
            failures["opening_chain"] += 1
        prev_closing[r["card_id"]] = r["closing_balance_paise"]
    # summary rows without a silver cycle, silver cycles without a summary row, silver activity with neither
    failures["missing_cycle"] = len(cycles ^ seen) + len(set(expected) - seen - cycles)
    return _result("STATEMENT_RECONCILIATION", "GOLD", "ERROR", len(rows), failures)


def check_orphan_refunds(con: duckdb.DuckDBPyConnection, user_id: str) -> DqResult:
    p = [user_id]
    checked = _scalar(con, "SELECT count(*) FROM silver_transactions WHERE user_id = ? AND txn_type = 'REFUND'", p)
    rejected = _scalar(con, "SELECT count(*) FROM silver_rejects WHERE user_id = ? AND reason_code LIKE 'REFUND_REF_%'", p)
    unlinked = _scalar(con, """
        SELECT count(*) FROM silver_transactions r
        LEFT JOIN silver_transactions o
          ON o.user_id = r.user_id AND o.txn_id = r.ref_txn_id AND o.card_id = r.card_id AND o.txn_type = 'PURCHASE'
        WHERE r.user_id = ? AND r.txn_type = 'REFUND' AND NOT r.is_unlinked_refund AND o.txn_id IS NULL""", p)
    no_clawback = _scalar(con, """
        SELECT count(*) FROM silver_transactions r
        LEFT JOIN gold_reward_ledger l ON l.user_id = r.user_id AND l.txn_id = r.txn_id AND l.entry_type = 'CLAWBACK'
        WHERE r.user_id = ? AND r.txn_type = 'REFUND' AND l.txn_id IS NULL""", p)
    return _result("ORPHAN_REFUND", "SILVER", "ERROR", checked + rejected,
                   {"rejected_unlinked_refunds": rejected, "refund_without_purchase": unlinked,
                    "refund_without_clawback_entry": no_clawback})


_ACCRUAL_NET_SQL = """
    WITH claw AS (
        SELECT ref_txn_id, SUM(capped_reward_paise) AS clawed, SUM(reward_units) AS clawed_units
        FROM gold_reward_ledger WHERE user_id = $user_id AND entry_type = 'CLAWBACK' GROUP BY ref_txn_id
    )
    SELECT a.card_id, a.txn_id, a.txn_date, a.cap_group, a.cap_window_type, a.cap_window_key, a.cap_amount_paise,
           a.raw_reward_paise AS raw, a.capped_reward_paise AS granted, a.reward_units AS units,
           COALESCE(c.clawed, 0) AS clawed, COALESCE(c.clawed_units, 0) AS clawed_units
    FROM gold_reward_ledger a LEFT JOIN claw c ON c.ref_txn_id = a.txn_id
    WHERE a.user_id = $user_id AND a.entry_type = 'ACCRUAL'
"""


def check_reward_bounds(con: duckdb.DuckDBPyConnection, user_id: str) -> DqResult:
    p = {"user_id": user_id}
    checked = _scalar(con, f"SELECT count(*) FROM ({_ACCRUAL_NET_SQL})", p)
    negative = _scalar(con, f"""
        SELECT count(*) FROM ({_ACCRUAL_NET_SQL})
        WHERE granted < 0 OR raw < 0 OR units < 0 OR granted > raw
           OR granted - clawed < 0 OR units - clawed_units < 0""", p)
    negative += _scalar(con, """
        SELECT count(*) FROM gold_reward_ledger
        WHERE user_id = $user_id AND (capped_reward_paise < 0 OR raw_reward_paise < 0 OR reward_units < 0)""", p)
    over_calendar = _scalar(con, f"""
        SELECT count(*) FROM (
            SELECT card_id, cap_group, cap_window_key
            FROM ({_ACCRUAL_NET_SQL})
            WHERE cap_group IS NOT NULL AND cap_window_type <> 'ROLLING_90D'
            GROUP BY card_id, cap_group, cap_window_key
            HAVING SUM(granted - clawed) > MAX(cap_amount_paise))""", p)
    over_rolling = _scalar(con, f"""
        WITH acc AS ({_ACCRUAL_NET_SQL})
        SELECT count(*) FROM (
            SELECT x.card_id, x.cap_group, x.txn_date
            FROM (SELECT DISTINCT card_id, cap_group, txn_date, cap_amount_paise FROM acc
                  WHERE cap_window_type = 'ROLLING_90D') x
            JOIN acc y ON y.card_id = x.card_id AND y.cap_group = x.cap_group
                      AND y.txn_date BETWEEN x.txn_date - 89 AND x.txn_date
            GROUP BY x.card_id, x.cap_group, x.txn_date
            HAVING SUM(y.granted - y.clawed) > MAX(x.cap_amount_paise))""", p)
    return _result("REWARD_BOUNDS", "GOLD", "ERROR", checked,
                   {"negative_or_overgranted": negative, "over_cap_windows": over_calendar,
                    "over_cap_rolling_windows": over_rolling})


def check_duplicate_txns(con: duckdb.DuckDBPyConnection, user_id: str) -> DqResult:
    p = [user_id]
    checked = _scalar(con, "SELECT count(*) FROM silver_transactions WHERE user_id = ?", p)
    failures = {
        "duplicate_txn_id": _scalar(con, "SELECT count(*) - count(DISTINCT txn_id) FROM silver_transactions"
                                         " WHERE user_id = ?", p),
        "duplicate_row_hash": _scalar(con, "SELECT count(*) - count(DISTINCT row_hash) FROM silver_transactions"
                                           " WHERE user_id = ?", p),
        "duplicate_source_txn_ref": _scalar(con, """
            SELECT COALESCE(SUM(n - 1), 0) FROM (
                SELECT count(*) AS n FROM silver_transactions
                WHERE user_id = ? AND source_txn_ref IS NOT NULL
                GROUP BY card_id, txn_type, source_txn_ref HAVING count(*) > 1)""", p),
        "duplicate_ledger_entry": _scalar(con, """
            SELECT COALESCE(SUM(n - 1), 0) FROM (
                SELECT count(*) AS n FROM gold_reward_ledger WHERE user_id = ?
                GROUP BY txn_id, entry_type HAVING count(*) > 1)""", p),
    }
    return _result("DUPLICATE_TXN", "SILVER", "ERROR", checked, failures)


def check_unmapped_rate(con: duckdb.DuckDBPyConnection, user_id: str, threshold_bps: int) -> DqResult:
    total, unmapped, no_mcc, either = con.execute("""
        SELECT count(*),
               count(*) FILTER (WHERE merchant_map_id IS NULL),
               count(*) FILTER (WHERE mcc_code IS NULL),
               count(*) FILTER (WHERE merchant_map_id IS NULL OR mcc_code IS NULL)
        FROM silver_transactions WHERE user_id = ? AND txn_type = 'PURCHASE'""", [user_id]).fetchone()
    rate = either * 10_000 // total if total else 0
    passed = rate <= threshold_bps
    detail = (f"{either}/{total} purchases lack a merchant mapping or MCC ({rate} bps, threshold {threshold_bps} bps;"
              f" unmapped={unmapped}, no_mcc={no_mcc})")
    return DqResult("UNMAPPED_MERCHANT_RATE", "SILVER", "WARN", passed, total, either, detail, rate, threshold_bps)


def check_refund_exceeds_purchase(con: duckdb.DuckDBPyConnection, user_id: str) -> DqResult:
    checked, failed = con.execute("""
        SELECT count(*), count(*) FILTER (WHERE refunded > p.amount_paise)
        FROM silver_transactions p
        JOIN (SELECT ref_txn_id, SUM(amount_paise) AS refunded FROM silver_transactions
              WHERE user_id = $user_id AND txn_type = 'REFUND' GROUP BY ref_txn_id) r ON r.ref_txn_id = p.txn_id
        WHERE p.user_id = $user_id""", {"user_id": user_id}).fetchone()
    return _result("REFUND_EXCEEDS_PURCHASE", "SILVER", "WARN", checked, {"over_refunded_purchases": failed})


def check_bronze_quarantine(con: duckdb.DuckDBPyConnection, user_id: str, run_id: str) -> DqResult:
    """Rows this run's ingestion quarantined. Rows the user had deleted (DELETED_BY_USER) are expected, not flagged."""
    read = _scalar(con, "SELECT COALESCE(SUM(rows_read), 0) FROM bronze_ingestion_runs WHERE user_id = ? AND run_id = ?",
                   [user_id, run_id])
    quarantined = _scalar(con, "SELECT count(*) FROM bronze_quarantine WHERE user_id = ? AND run_id = ?"
                               " AND reason_code <> ?", [user_id, run_id, DELETED_BY_USER])
    return _result("BRONZE_QUARANTINE", "BRONZE", "WARN", read, {"quarantined_rows": quarantined})


def check_silver_rejects(con: duckdb.DuckDBPyConnection, user_id: str) -> DqResult:
    by_reason = dict(con.execute(
        "SELECT reason_code, count(*) FROM silver_rejects WHERE user_id = ? AND reason_code NOT LIKE 'REFUND_REF_%'"
        " GROUP BY reason_code ORDER BY reason_code", [user_id]).fetchall())
    checked = _scalar(con, "SELECT count(*) FROM silver_transactions WHERE user_id = ?", [user_id]) + sum(by_reason.values())
    return _result("SILVER_REJECTS", "SILVER", "WARN", checked, by_reason)
