// Presentation of gold_cycle_summary rows for the Overview page. Pure (no DOM) so it is unit-tested.
// No billing/payment math happens here: every status and amount comes from the server; this module only
// labels, groups and picks rows.
import { formatPaise } from "./money";
import type { CycleSummary, PaymentStatus } from "./types";

export interface StatusLabel { text: string; kind: "ok" | "warn" | "error" | "open" }

const LABELS: Record<PaymentStatus, StatusLabel> = {
  PAID: { text: "Paid", kind: "ok" },
  PARTIALLY_PAID: { text: "Partially Paid", kind: "warn" },
  UNPAID: { text: "Unpaid", kind: "error" },
};

/** Human-friendly label + badge colour for the server's payment status. */
export function paymentStatusLabel(s: PaymentStatus): StatusLabel {
  return LABELS[s];
}

export const NOT_BILLED: StatusLabel = { text: "Not billed yet", kind: "open" };

/** Badge for a cycle row. An open cycle (statement not generated) is not due, so it never reads as Unpaid: it is
 *  outside Amount due. Generated statements show the server's payment status. */
export function cycleStatusLabel(r: CycleSummary): StatusLabel {
  return r.cycle_status === "OPEN" ? NOT_BILLED : paymentStatusLabel(r.payment_status);
}

/** "Mark cleared" is offered only on a generated statement that still has a balance to pay
 *  (never on the open cycle, a paid statement, or one covered by a credit surplus). */
export function canMarkCleared(r: CycleSummary): boolean {
  return r.cycle_status !== "OPEN" && r.cycle_start_date <= r.as_of_date && r.outstanding_paise > 0;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-03" -> "Mar 2026" (falls back to the key itself). */
export function cycleLabel(key: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(key);
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  return m && month ? `${month} ${m[1]}` : key;
}

/** "2026-03-05" -> "5 Mar 2026"; with `withYear=false` -> "5 Mar". */
export function shortDate(iso: string, withYear = true): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  if (!m || !month) return iso;
  return `${Number(m[3])} ${month}${withYear ? ` ${m[1]}` : ""}`;
}

export interface CardCycles {
  /** The cycle in progress as of the build (statement not generated yet), if any. */
  current: CycleSummary | null;
  /** Generated statements, newest first. */
  statements: CycleSummary[];
  /** Cycles that start after the as-of date (not begun: never shown as active, totals withheld). */
  upcoming: CycleSummary[];
  /** Card amount due (server: latest started cycle's amount_due). Negative = credit that lowers the next bill. */
  amountDuePaise: number;
  /** Oldest generated statement that still has a balance (its due date is the next one to meet). */
  oldestUnpaid: CycleSummary | null;
  /** Latest started cycle's server-computed available credit and limit (null when no limit is set). */
  availableCreditPaise: number | null;
  creditLimitPaise: number | null;
}

/** Shown right under a negative Amount due. */
export const CREDIT_NOTE = "Lowers your next bill; credit limit stays unchanged";

/** Split one card's cycle rows (any order) into current / statements / upcoming. */
export function groupCycles(rows: CycleSummary[]): CardCycles {
  const sorted = [...rows].sort((a, b) => a.billing_cycle.localeCompare(b.billing_cycle));
  const upcoming = sorted.filter((r) => r.cycle_start_date > r.as_of_date);
  const started = sorted.filter((r) => r.cycle_start_date <= r.as_of_date);
  const open = started.filter((r) => r.cycle_status === "OPEN");
  const statements = started.filter((r) => r.cycle_status !== "OPEN");
  const unpaid = statements.filter((r) => r.payment_status !== "PAID");
  const latest = started[started.length - 1];
  return {
    current: open[open.length - 1] ?? null,
    statements: statements.reverse(),
    upcoming,
    amountDuePaise: latest?.amount_due_paise ?? 0,
    oldestUnpaid: unpaid[0] ?? null,
    availableCreditPaise: latest?.available_credit_paise ?? null,
    creditLimitPaise: latest?.credit_limit_paise ?? null,
  };
}

/** A signed statement balance for display. A negative one is money in the cardholder's favour: it is shown as a
 *  positive amount named "credit surplus", never as a bare minus figure. */
export function balanceView(paise: number): { amount: string; surplus: boolean } {
  return { amount: formatPaise(Math.abs(paise)), surplus: paise < 0 };
}

export interface Fact { label: string; value: string; cls: string }

/** The figures of one cycle row, signed as in Statement details (refunds and payments are positive amounts).
 *  A negative closing is left off the row: Amount due and Statement details carry the credit surplus. */
export function cycleFacts(r: CycleSummary, isCurrent: boolean): Fact[] {
  const facts: Fact[] = [];
  const add = (label: string, value: string, cls = "") => facts.push({ label, value, cls });
  if (r.opening_balance_paise !== 0) add("Opening", formatPaise(r.opening_balance_paise));
  add(isCurrent ? "Spent so far" : "Billed", formatPaise(r.billed_paise));
  if (r.refunds_paise > 0) add("Refunds", formatPaise(r.refunds_paise));
  if (r.payments_paise > 0) add("Payments", formatPaise(r.payments_paise));
  if (r.closing_balance_paise >= 0) add("Closing", formatPaise(r.closing_balance_paise), "strong");
  if (!isCurrent && r.outstanding_paise > 0) add("Left to pay", formatPaise(r.outstanding_paise));
  if (isCurrent) add("Statement date", shortDate(r.cycle_end_date)); // billing date, not the payment deadline
  if (r.outstanding_paise > 0) add("Due date", shortDate(r.due_date));
  return facts;
}

/** Which generated statements (newest first) are listed at once: the `most` newest, and older ones that are not fully paid until `most`
 *  unpaid ones are there. The rest are `older`, to be folded away. Both keep their order. */
export function splitStatements(statements: CycleSummary[], most: number): { listed: CycleSummary[]; older: CycleSummary[] } {
  const listed: CycleSummary[] = [], older: CycleSummary[] = [];
  let unpaid = 0;
  statements.forEach((r, i) => {
    const owes = r.payment_status !== "PAID", here = i < most || (owes && unpaid < most);
    (here ? listed : older).push(r);
    if (here && owes) unpaid++;
  });
  return { listed, older };
}

/** What the fold over `older` statements says. One that hides something unpaid says so, and how much of that is overdue, in the colour of the
 *  most urgent in it. */
export function olderWords(older: readonly CycleSummary[]): { show: string; hide: string; tone: Tone } {
  const n = older.length, owing = older.filter((r) => r.payment_status !== "PAID"), late = owing.filter(pastDue).length;
  const kind = !owing.length ? "paid " : owing.length === n ? "unpaid " : "";
  const overdue = !late ? "" : late < n ? `, ${late} overdue` : n === 1 ? ", overdue" : ", all overdue";
  return {
    show: `Show ${n} older ${kind}statement${n === 1 ? "" : "s"}${kind ? "" : `, ${owing.length} of them unpaid`}${overdue}`, hide: `Hide older ${kind}statements`,
    tone: !owing.length ? "" : late ? "late" : "due",
  };
}

/** The figure a row leads with: the first of these it has. */
const LEAD = ["Left to pay", "Spent so far", "Closing", "Billed"];
const DATES = ["Statement date", "Due date"];

export interface RowFacts { lead: Fact; dates: Fact[]; rest: Fact[] }

/** `cycleFacts` in reading order: the figure that matters, its dates, then what is behind it. Billed or Closing is left
 *  out where it only repeats the leading figure (Statement details has every column). */
export function rowFacts(facts: Fact[]): RowFacts {
  const label = LEAD.find((l) => facts.some((f) => f.label === l));
  const lead = facts.find((f) => f.label === label)!; // every row has Spent so far or Billed
  return {
    lead,
    dates: facts.filter((f) => DATES.includes(f.label)),
    rest: facts.filter((f) => f !== lead && !DATES.includes(f.label)
      && !(f.value === lead.value && (f.label === "Billed" || f.label === "Closing"))),
  };
}

/** Its due date has gone by, as of the build. */
export const pastDue = (r: CycleSummary): boolean => !!r.due_date && r.due_date < r.as_of_date;

/** The colour family of a row or figure (`.tone-*` in style.css); "" is neutral. Never the only sign: the words say it too. */
export type Tone = "late" | "due" | "clear" | "reward" | "now" | "spend" | "";

export function cycleTone(r: CycleSummary): Tone {
  if (r.cycle_status === "OPEN") return "now";
  if (r.payment_status === "PAID") return "clear";
  return pastDue(r) ? "late" : "due";
}

export function amountDueTone(g: CardCycles): Tone {
  if (g.amountDuePaise < 0) return "clear";
  if (g.amountDuePaise > 0) return g.oldestUnpaid && pastDue(g.oldestUnpaid) ? "late" : "due";
  return g.statements.length && !g.oldestUnpaid ? "clear" : "";
}

/** Cards in the order they want paying: the ones that are overdue, then by the next due date, then those with nothing to pay. Within
 *  that the longest overdue comes first, and equals stay as they were. */
export function byUrgency<T extends { cycles: CardCycles }>(cards: readonly T[]): T[] {
  const rank = ({ cycles: { oldestUnpaid: r } }: T): number => (!r ? 2 : pastDue(r) ? 0 : 1);
  const due = ({ cycles }: T): string => cycles.oldestUnpaid?.due_date || "9999"; // without a date it comes last of its kind
  return [...cards].sort((a, b) => rank(a) - rank(b) || due(a).localeCompare(due(b)));
}

export interface DueSummary {
  tone: Tone;
  /** The statement to pay next; null when nothing is due. */
  next: { name: string; amount: string; about: string } | null;
  count: string;
}

/** The line over several cards: what to pay next, and on how many of the `total` something is due. The amount is that one statement's, as
 *  the server has it. Nothing is added up over cards: a credit on one does not pay another. */
export function dueSummary(cards: readonly { name: string; cycles: CardCycles }[], total: number): DueSummary {
  const owing = byUrgency(cards).filter((c) => c.cycles.oldestUnpaid), first = owing[0];
  if (!first) return { tone: "clear", next: null, count: `Nothing is due on your ${total} cards` };
  const r = first.cycles.oldestUnpaid!, late = pastDue(r);
  return {
    tone: late ? "late" : "due",
    next: { name: first.name, amount: formatPaise(r.outstanding_paise), about: `${cycleLabel(r.billing_cycle)} statement, ${late ? "overdue since" : "due"} ${shortDate(r.due_date)}` },
    count: `${owing.length} of ${total} cards ${owing.length === 1 ? "has" : "have"} something due`,
  };
}

/** What "Mark cleared" does elsewhere, and so how it is undone. Said where it is asked, and in the tour of the page (tour.ts). */
export const CLEARED_NOTE = "Marks this statement paid and **adds a repayment in Transactions → Transaction history**. Delete that entry there to undo it.";

/** What "Mark cleared" on `cycle` settles: everything outstanding up to and including it (the API pays oldest first). */
export function payOffAmount(rows: CycleSummary[], cycle: CycleSummary): number {
  return rows.filter((r) => r.card_id === cycle.card_id && r.cycle_status !== "OPEN" && r.billing_cycle <= cycle.billing_cycle)
    .reduce((a, r) => a + r.outstanding_paise, 0);
}