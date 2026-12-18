// Presentation of gold reward rows for the Rewards page. Pure (no DOM) so it is unit-tested. All amounts come from
// the server; this module only labels and filters. No internal id is ever turned into display text.
import { cycleLabel, shortDate } from "./cycleView";
import { formatPaise } from "./money";
import type { CapUsage, Card, LedgerRow } from "./types";

const WINDOW_LABEL: Record<string, string> = { CYCLE: "billing cycle", BILLING_QUARTER: "billing quarter", MONTH: "month", QUARTER: "quarter", YEAR: "year", ROLLING_90D: "rolling 90 days" };

export const cardName = (cards: Card[], cardId: string): string => cards.find((c) => c.card_id === cardId)?.display_name ?? "Unknown card";

/** "2026-03" -> "Mar 2026", "2026-Q1" -> "Q1 2026", "a..b" -> "1 Jan 2026 – 31 Mar 2026". */
export function windowPeriod(key: string): string {
  const q = /^(\d{4})-(Q[1-4])$/.exec(key);
  if (q) return `${q[2]} ${q[1]}`;
  const [from, to] = key.split("..");
  if (from && to) return `${shortDate(from)} – ${shortDate(to)}`;
  return cycleLabel(key);
}

export const windowType = (t: string): string => WINDOW_LABEL[t] ?? t.toLowerCase().replace(/_/g, " ");

/** Filter value of one cap window: the type keeps a billing cycle apart from a calendar month with the same key. */
export const windowValue = (c: CapUsage): string => `${c.cap_window_type}|${c.cap_window_key}`;

export interface CapFilter { card_id: string; merchant: string; category: string; window: string }

export function filterCaps(rows: CapUsage[], f: CapFilter): CapUsage[] {
  return rows.filter((c) => (!f.card_id || c.card_id === f.card_id)
    && (!f.merchant || c.merchants.includes(f.merchant))
    && (!f.category || c.categories.includes(f.category))
    && (!f.window || windowValue(c) === f.window));
}

export const remainingText = (c: CapUsage): string => `${formatPaise(c.remaining_paise)} of ${formatPaise(c.cap_amount_paise)} cap`;

/** "STYLE HUB · 5 Jan 2026 · ₹800.00" (refunds are marked as such). */
export function attribution(r: LedgerRow): string {
  const amount = r.txn_amount_paise === null ? "" : formatPaise(r.txn_amount_paise);
  const who = r.merchant ?? "Unknown merchant";
  return [r.entry_type === "CLAWBACK" ? `Refund from ${who}` : who, shortDate(r.txn_date), amount].filter(Boolean).join(" · ");
}

/** The muted line under a ledger entry: card, rule, and the purchase's MCC when it has one. */
export function ledgerMeta(cards: Card[], r: LedgerRow): string {
  return [cardName(cards, r.card_id), r.rule_name, r.mcc_code ? `MCC ${r.mcc_code}` : ""].filter(Boolean).join(" · ");
}

const CAP_STATUS: Record<LedgerRow["cap_status"], string> = { APPLIED: "Applied", PARTIAL_CAP: "Partial cap", CAPPED: "Capped", EXCLUDED: "Excluded" };
export const capStatusLabel = (s: LedgerRow["cap_status"]): string => CAP_STATUS[s];

export const LEDGER_NOTE = "Accrual: reward earned on a purchase. Clawback: reward taken back when that purchase is refunded.";
