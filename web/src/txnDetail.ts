// Transaction history only: the MCC badge on each row and the read-only "View Details" receipt slip. Pure and
// display-only: it reads what the API already returns and writes nothing. Only things a person can read are shown:
// no internal IDs, hashes, source files or raw paise. The elements are made through the `h` passed in, so they
// render in tests without a DOM.
import { formatPaise } from "./money";
import type { MakeEl } from "./mccFix";
import type { LedgerRow, SilverTxn } from "./types";

/** What the history list adds to a transaction row (optional: the API returns them for every row, tests may not). */
export type TxnRow = SilverTxn & Partial<{ txn_mcc_code: string | null; mcc_code: string | null }>;
/** The reward-ledger columns used here. */
export type LedgerEntry = Pick<LedgerRow, "txn_id" | "entry_type" | "rule_name" | "cap_status" | "signed_reward_paise" | "settlement_status">;

// --- MCC badge ------------------------------------------------------------------------------------------------
/** The code the purchase was entered with, else its merchant mapping's (the same order the reward ledger uses). */
export const mccOf = (t: TxnRow): string | null => t.txn_mcc_code || t.mcc_code || null;
export const mccBadgeText = (t: TxnRow): string => { const m = mccOf(t); return m ? `MCC ${m}` : "No MCC"; };

/** The one tag a history row carries. */
export function mccBadge<N>(h: MakeEl<N>, t: TxnRow): N {
  const code = mccOf(t);
  return h("span", { class: `badge mcc-badge${code ? "" : " none"}` }, mccBadgeText(t));
}

export function ledgerByTxn<T extends Pick<LedgerEntry, "txn_id">>(rows: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) out.set(r.txn_id, [...(out.get(r.txn_id) ?? []), r]);
  return out;
}

// --- View Details: a receipt slip ------------------------------------------------------------------------------
export interface Line { label: string; value: string }
export interface Slip {
  title: string; date: string;
  amount: string; category: string; mcc: string;
  /** Reward band: one set of lines per ledger entry, or one note when there is none. */
  rewards: Line[]; rewardNote: string | null;
  /** Only what is active: an EMI plan, refunds recorded, or what a refund is of. Empty for an ordinary purchase. */
  extras: Line[];
  card: string; cycle: string; description: string;
}

const ENTRY: Record<LedgerEntry["entry_type"], string> = { ACCRUAL: "Reward earned", CLAWBACK: "Reward reversed" };
const CAP: Record<LedgerEntry["cap_status"], string> = { APPLIED: "Applied in full", PARTIAL_CAP: "Partly capped", CAPPED: "Capped", EXCLUDED: "Excluded" };
const SETTLEMENT: Record<LedgerEntry["settlement_status"], string> = { UNSETTLED: "Not settled yet", SETTLED: "Settled" };

/** `title` and `date` are shown as the caller words them (merchant name, formatted date). */
export function slipFor(t: TxnRow, o: { title: string; date: string; cardName: string }, entries: readonly LedgerEntry[] | undefined, ledgerLoaded = true): Slip {
  const list = entries ?? [];
  const rewards: Line[] = list.flatMap((e, i) => {
    const n = list.length > 1 ? ` ${i + 1}` : "";
    return [
      { label: `Matched rule${n}`, value: e.rule_name || "—" },
      { label: `${ENTRY[e.entry_type] ?? "Reward"}${n}`, value: formatPaise(e.signed_reward_paise) },
      { label: `Cap status${n}`, value: CAP[e.cap_status] ?? e.cap_status },
      { label: `Settlement${n}`, value: SETTLEMENT[e.settlement_status] ?? e.settlement_status },
    ];
  });
  const extras: Line[] = [];
  if (t.is_emi_converted) {
    const posted = t.emi_installments_posted === null ? "" : ` · ${t.emi_installments_posted} of ${t.emi_tenure_months} posted`;
    extras.push({ label: "EMI", value: `${t.emi_tenure_months} months${t.emi_status ? ` · ${t.emi_status === "CLOSED" ? "Closed" : "Open"}` : ""}${posted}` });
  }
  if (t.txn_type === "REFUND") extras.push({ label: "Refund of", value: t.is_unlinked_refund ? "No original purchase (unlinked)" : "An earlier purchase" });
  if (t.refund_count > 0) {
    extras.push({ label: "Refunds recorded", value: String(t.refund_count) });
    if (t.refunded_paise) extras.push({ label: "Refunded", value: formatPaise(t.refunded_paise) });
    if (t.refundable_paise) extras.push({ label: "Still refundable", value: formatPaise(t.refundable_paise) });
  }
  return {
    title: o.title, date: o.date, amount: formatPaise(t.amount_paise),
    category: t.txn_type === "PURCHASE" || t.txn_type === "REFUND" ? t.category : "", mcc: mccBadgeText(t),
    rewards, rewardNote: list.length ? null : ledgerLoaded ? "No reward for this transaction" : "The rewards could not be loaded",
    extras, card: o.cardName, cycle: t.billing_cycle, description: t.description ?? "",
  };
}

const lines = <N>(h: MakeEl<N>, rows: readonly Line[]): N =>
  h("dl", { class: "slip-lines" }, rows.flatMap((r) => [h("dt", null, r.label), h("dd", null, r.value)]));

export const READ_MORE = "Read more";
export const SHOW_LESS = "Show less";

/** The slip: header (title, date, the one close control), the description (only when there is one), the amount strip
 *  (category left, MCC right), the reward band, and a footer line of card and billing cycle. The description is
 *  clamped to two lines; `wireReadMore` unhides its Read more button only when the text really overflows. */
export function slipView<N>(h: MakeEl<N>, s: Slip, onClose: () => void): N {
  return h("div", { class: "slip-card" },
    h("div", { class: "slip-head" },
      h("div", { class: "slip-title" }, h("h3", { id: "slip-title" }, s.title), h("span", { class: "muted" }, s.date)),
      h("button", { type: "button", class: "btn ghost slip-close", "aria-label": "Close", onclick: onClose }, "×")),
    s.description ? h("div", { class: "slip-note" },
      h("p", { class: "slip-desc", id: "slip-desc" }, s.description),
      h("button", { type: "button", class: "btn ghost sm slip-more", hidden: true, "aria-expanded": "false", "aria-controls": "slip-desc" }, READ_MORE)) : null,
    h("div", { class: "slip-top" },
      h("div", { class: "slip-amount num" }, s.amount),
      h("div", { class: "slip-sub" },
        h("span", { class: "slip-cat" }, s.category),
        h("span", { class: `badge mcc-badge slip-mcc${s.mcc === "No MCC" ? " none" : ""}` }, s.mcc))),
    h("div", { class: "slip-band" },
      s.rewards.length ? lines(h, s.rewards) : h("p", { class: "muted" }, s.rewardNote ?? ""),
      s.extras.length ? lines(h, s.extras) : null),
    h("div", { class: "slip-foot muted" }, [s.card, s.cycle].filter(Boolean).join(" · ")));
}

/** The parts of a DOM element that `wireReadMore` uses, so it can be tested without a DOM. */
export interface ClampText { scrollHeight: number; clientHeight: number; classList: { toggle(name: string, force?: boolean): boolean } }
export interface MoreButton { hidden: boolean | string; textContent: string | null; setAttribute(name: string, value: string): void; addEventListener(type: string, fn: () => void): void }

/** Shows the button only when the clamped text is cut off (call once the slip is on screen), and makes it toggle
 *  between the full text and two lines. Returns whether the text overflows. */
export function wireReadMore(text: ClampText, button: MoreButton): boolean {
  const overflows = text.scrollHeight > text.clientHeight + 1;
  button.hidden = !overflows;
  if (!overflows) return false;
  let expanded = false;
  button.addEventListener("click", () => {
    expanded = !expanded;
    text.classList.toggle("expanded", expanded);
    button.textContent = expanded ? SHOW_LESS : READ_MORE;
    button.setAttribute("aria-expanded", String(expanded));
  });
  return true;
}
