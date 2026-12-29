// Transactions page presentation: paid-cycle notice (Fix 2B) and history sort/filter (Fix 3A).
// Pure (no DOM). No billing math: net_due comes from gold_cycle_summary; this only picks and orders rows.
import type { Tone } from "./cycleView";
import type { CycleSummary, SilverTxn } from "./types";

// --- Fix 2B: the selected card's cycle for a date is already paid -------------------------------------------
export const PAID_CYCLE_TEXT = "selected billing cycle is already paid";

type CycleRow = Pick<CycleSummary, "card_id" | "cycle_start_date" | "cycle_end_date" | "net_due_paise" | "billed_paise"
  | "payments_applied_paise" | "credit_applied_paise">;

/** The card's billing cycle that contains `date` (ISO), or null when no such cycle has been built yet. */
export function cycleForDate<T extends CycleRow>(cycles: T[], cardId: string, date: string): T | null {
  if (!date) return null;
  return cycles.find((c) => c.card_id === cardId && c.cycle_start_date <= date && date <= c.cycle_end_date) ?? null;
}

/** Non-blocking notice: shown when that cycle's net_due <= 0. A cycle with no activity at all (nothing billed,
 *  paid or credited) is not "paid", just empty, so it gets no notice. */
export function paidCycleText(cycle: CycleRow | null): string | null {
  if (!cycle) return null;
  const active = cycle.billed_paise > 0 || cycle.payments_applied_paise > 0 || cycle.credit_applied_paise > 0;
  return active && cycle.net_due_paise <= 0 ? PAID_CYCLE_TEXT : null;
}

// --- Fix 3A: history sort & filter --------------------------------------------------------------------------
export type HistoryRow = Pick<SilverTxn, "txn_id" | "txn_date" | "txn_type" | "merchant_raw" | "merchant_key" | "category"> & Partial<Pick<SilverTxn, "landed_at" | "landed_row">>;
export type SortKey = "date_desc" | "date_asc" | "merchant_asc" | "merchant_desc" | "category_asc" | "type_asc";
export const SORT_OPTIONS: [SortKey, string][] = [
  ["date_desc", "Newest first"], ["date_asc", "Oldest first"], ["merchant_asc", "Merchant A–Z"],
  ["merchant_desc", "Merchant Z–A"], ["category_asc", "Category A–Z"], ["type_asc", "By type"],
];
export const TYPE_NAMES: Record<SilverTxn["txn_type"], string> = { PURCHASE: "Purchase", REFUND: "Refund", FEE: "Card fee", PAYMENT: "Repayment" };

export interface HistoryFilter { type: SilverTxn["txn_type"] | ""; category: string; merchant: string; from: string; to: string }
export const NO_FILTER: HistoryFilter = { type: "", category: "", merchant: "", from: "", to: "" };

/** Shown name: repayments read "Card payment"; otherwise the merchant as entered, else its key. */
export const merchantName = (t: HistoryRow): string => (t.txn_type === "PAYMENT" ? "Card payment" : t.merchant_raw || t.merchant_key);
/** Category is meaningful for purchases and refunds only (fees/payments have none to show or filter by). */
export const categoryOf = (t: HistoryRow): string => (t.txn_type === "PURCHASE" || t.txn_type === "REFUND" ? t.category : "");

/** The colour family of a row (`.tone-*` in style.css): money back to the card, a charge by the bank, or plain spend. The
 *  badge says the same in words. */
export const txnTone = (t: Pick<HistoryRow, "txn_type">): Tone =>
  (t.txn_type === "PAYMENT" || t.txn_type === "REFUND" ? "clear" : t.txn_type === "FEE" ? "due" : "now");

/** Distinct categories present, for the filter select. */
export function categoriesIn(rows: HistoryRow[]): string[] {
  return [...new Set(rows.map(categoryOf).filter(Boolean))].sort();
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

export function filterHistory<T extends HistoryRow>(rows: T[], f: HistoryFilter): T[] {
  const q = norm(f.merchant);
  return rows.filter((t) =>
    (!f.type || t.txn_type === f.type)
    && (!f.category || categoryOf(t) === f.category)
    && (!q || norm(merchantName(t)).includes(q))
    && (!f.from || t.txn_date >= f.from)
    && (!f.to || t.txn_date <= f.to));
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const text = (a: string, b: string) => {  // case-insensitive, blanks last
  if (!a !== !b) return a ? -1 : 1;
  return cmp(norm(a), norm(b));
};

/** Within one date: the one that landed last is the newest (LIFO). `landed_at` is when the row first landed, then
 *  `landed_row` its row in that file (in an import the last row is the newest). A row with neither (an older payload)
 *  sorts after the ones that have them. Positive = `a` is newer than `b`. */
const landedOrder = (a: HistoryRow, b: HistoryRow): number =>
  (!a.landed_at !== !b.landed_at ? (a.landed_at ? 1 : -1) : 0) || cmp(a.landed_at ?? "", b.landed_at ?? "") || ((a.landed_row ?? 0) - (b.landed_row ?? 0));

/** Sorted copy. Ties always fall back to newest date, then the last-landed first, then a stable per-row key, so equal
 *  rows keep one order across re-renders and pages. "Oldest first" is its exact mirror on date and landing order. */
export function sortHistory<T extends HistoryRow>(rows: T[], key: SortKey): T[] {
  const primary: Record<SortKey, (a: T, b: T) => number> = {
    date_desc: (a, b) => cmp(b.txn_date, a.txn_date) || landedOrder(b, a),
    date_asc: (a, b) => cmp(a.txn_date, b.txn_date) || landedOrder(a, b),
    merchant_asc: (a, b) => text(merchantName(a), merchantName(b)),
    merchant_desc: (a, b) => -text(merchantName(a), merchantName(b)),
    category_asc: (a, b) => text(categoryOf(a), categoryOf(b)),
    type_asc: (a, b) => cmp(TYPE_NAMES[a.txn_type], TYPE_NAMES[b.txn_type]),
  };
  return [...rows].sort((a, b) => primary[key](a, b) || cmp(b.txn_date, a.txn_date) || landedOrder(b, a) || cmp(a.txn_id, b.txn_id));
}

export const filterCount = (f: HistoryFilter): number => Object.values(f).filter(Boolean).length;
