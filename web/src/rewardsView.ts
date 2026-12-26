// Presentation of gold reward rows for the Rewards page. Pure (no DOM) so it is unit-tested. All amounts come from
// the server; this module only labels, filters, counts and adds up what the rows already say. No internal id is ever
// turned into display text.
import { displayCase } from "./combo";
import { cycleLabel, shortDate, type Tone } from "./cycleView";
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

/** A cap window in money: what is used of it, and what is left. */
export const capReadout = (c: CapUsage): { used: string; left: string } =>
  ({ used: `${formatPaise(c.used_paise)} of ${formatPaise(c.cap_amount_paise)}`, left: `${formatPaise(c.remaining_paise)} left` });

/** The three zones of the meter, by the share of a cap that is used: plenty left, near the cap, almost or fully used. The
 *  same two numbers are drawn on the bar (`.cap-track` in style.css). */
export const NEAR_CAP_PERCENT = 75, SPENT_CAP_PERCENT = 90;

export interface CapMeter { percent: number; label: string; tone: Tone; /** The colour in words; "" while there is plenty left. */ note: string }

/** How full one cap window is. The percentage is for display only (whole, rounded down): it reaches 100 only when nothing is left. */
export function capMeter(c: Pick<CapUsage, "used_paise" | "cap_amount_paise">): CapMeter {
  const percent = c.cap_amount_paise > 0 ? Math.min(100, Math.trunc((c.used_paise * 100) / c.cap_amount_paise)) : 0;
  const label = percent === 0 && c.used_paise > 0 && c.cap_amount_paise > 0 ? "<1%" : `${percent}%`;
  if (percent >= SPENT_CAP_PERCENT) return { percent, label, tone: "late", note: percent >= 100 ? "Cap reached" : "Almost used up" };
  return percent >= NEAR_CAP_PERCENT ? { percent, label, tone: "due", note: "Near cap" } : { percent, label, tone: "clear", note: "" };
}

/** The latest period of each cap, and the ones before it (each cap's together, newest first). Nothing is merged or left
 *  out. A cap is a rule or a shared group on one card. Its windows all have one type, and the keys of any type sort by
 *  time ("2026-12", "2026-Q4", "2026", "2026-10-03..2026-12-31"), so this holds for every type there is. */
export function splitPeriods(rows: CapUsage[]): { latest: CapUsage[]; older: CapUsage[] } {
  const caps = new Map<string, CapUsage[]>();
  for (const c of rows) {
    const key = JSON.stringify([c.card_id, c.cap_group, c.cap_window_type]);
    caps.set(key, [...(caps.get(key) ?? []), c]);
  }
  const newestFirst = [...caps.values()].map((own) => own.sort((a, b) => (a.cap_window_key < b.cap_window_key ? 1 : a.cap_window_key > b.cap_window_key ? -1 : 0)));
  return { latest: newestFirst.map((own) => own[0]!), older: newestFirst.flatMap((own) => own.slice(1)) };
}

/** Of the latest periods, the fullest. Null without caps. */
export function fullestCap(rows: CapUsage[]): { cap: CapUsage; of: number } | null {
  const { latest } = splitPeriods(rows), [cap] = [...latest].sort((a, b) => capMeter(b).percent - capMeter(a).percent);
  return cap ? { cap, of: latest.length } : null;
}

const isPoints = (cards: Card[], cardId: string): boolean => cards.find((c) => c.card_id === cardId)?.reward_unit === "POINTS";

/** What one entry gave or took back, in the card's own unit. */
export const rewardText = (cards: Card[], r: LedgerRow): string =>
  (isPoints(cards, r.card_id) ? `${r.signed_reward_units} pts` : formatPaise(r.signed_reward_units));

export interface LedgerTotals {
  /** Net of reversals, as the rows below show them. Null when no card (with entries) earns in that unit. */
  cashback_paise: number | null; points: number | null;
  /** By what an entry gave: a refund of a purchase that earned nothing reverses nothing, so it counts as zero. */
  earning: number; zero: number; reversals: number; unsettled: number;
  /** The month of the first entry ("Jul 2026"): how far back "all time" goes. "" without entries. */
  since: string;
}
export function ledgerTotals(cards: Card[], rows: LedgerRow[]): LedgerTotals {
  const net = (points: boolean): number | null => {
    const mine = rows.filter((r) => isPoints(cards, r.card_id) === points);
    return mine.length ? mine.reduce((sum, r) => sum + r.signed_reward_units, 0) : null;
  };
  const given = (is: (units: number) => boolean): number => rows.filter((r) => is(r.signed_reward_units)).length, first = rows.map((r) => r.txn_date).sort()[0];
  return {
    cashback_paise: net(false), points: net(true),
    earning: given((u) => u > 0), zero: given((u) => u === 0), reversals: given((u) => u < 0),
    unsettled: rows.filter((r) => r.settlement_status === "UNSETTLED" && r.signed_reward_units !== 0).length, // as they are tagged
    since: first ? cycleLabel(first.slice(0, 7)) : "",
  };
}

/** Earned, taken back, or nothing: the last is kept quiet in the list. */
export const entryTone = (r: LedgerRow): Tone => (r.signed_reward_units > 0 ? "reward" : r.signed_reward_units < 0 ? "late" : "");

/** "Swiggy", or "Refund from Swiggy". */
export function entryName(r: LedgerRow): string {
  const who = r.merchant ? displayCase(r.merchant) : "Unknown merchant";
  return r.entry_type === "CLAWBACK" ? `Refund from ${who}` : who;
}

/** The entries that gave or took something back, and those that came to nothing (a 0% rate, an exclusion, a used-up cap).
 *  Both keep their order and nothing is dropped. `capped`: how many came to nothing because of a cap. */
export function splitEntries(rows: LedgerRow[]): { moving: LedgerRow[]; zero: LedgerRow[]; capped: number } {
  const zero = rows.filter((r) => r.signed_reward_units === 0);
  return { moving: rows.filter((r) => r.signed_reward_units !== 0), zero, capped: zero.filter((r) => r.cap_status === "CAPPED").length };
}

/** The muted line under a ledger entry: card, rule, and the purchase's MCC when it has one. `withCard`: not worth saying
 *  where every entry is the same card's. */
export function ledgerMeta(cards: Card[], r: LedgerRow, withCard = true): string {
  return [withCard ? cardName(cards, r.card_id) : "", r.rule_name, r.mcc_code ? `MCC ${r.mcc_code}` : ""].filter(Boolean).join(" · ");
}

const CAP_STATUS: Record<LedgerRow["cap_status"], string> = { APPLIED: "Applied", PARTIAL_CAP: "Partial cap", CAPPED: "Capped", EXCLUDED: "Excluded" };
export const capStatusLabel = (s: LedgerRow["cap_status"]): string => CAP_STATUS[s];

export const TYPE_LABEL: Record<LedgerRow["entry_type"], string> = { ACCRUAL: "Accrual", CLAWBACK: "Reversal" };

export interface EntryMarks {
  /** What it is: a dot and a word in the quiet line. */
  kind: { text: string; tone: Tone };
  /** Why it gave nothing, where a rule says so: a word in the same line. */
  aside: string;
  /** Only what is out of the ordinary. Applied in full and settled have none. */
  flags: { text: string; tone: Tone }[];
}
export function entryMarks(r: LedgerRow): EntryMarks {
  const flags: EntryMarks["flags"] = [];
  if (r.cap_status === "CAPPED" || r.cap_status === "PARTIAL_CAP") flags.push({ text: capStatusLabel(r.cap_status), tone: r.cap_status === "CAPPED" ? "late" : "due" });
  if (r.settlement_status === "UNSETTLED" && r.signed_reward_units !== 0) flags.push({ text: "Unsettled", tone: "" }); // nothing given, nothing to settle
  return { kind: { text: TYPE_LABEL[r.entry_type], tone: entryTone(r) }, aside: r.cap_status === "EXCLUDED" ? capStatusLabel("EXCLUDED") : "", flags };
}

export const LEDGER_NOTE = "Accrual: earned on a purchase. Reversal: taken back when it is refunded. Tags mark exceptions only.";
