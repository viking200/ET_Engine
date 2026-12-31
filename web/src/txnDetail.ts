// Transaction history only: the MCC badge of a row, the read-only "View Details" slip and the question before a
// delete. Pure and display-only: it reads what the API already returns and writes nothing. Only things a person can read are shown:
// no internal IDs, hashes, source files or raw paise. The elements are made through the `h` passed in, so they
// render in tests without a DOM.
import { bold } from "./bold";
import { cycleLabel, type Tone } from "./cycleView";
import { txnTone, TYPE_NAMES } from "./historyView";
import { formatPaise } from "./money";
import type { MakeEl } from "./mccFix";
import { NO_RULE, unmatched } from "./rewardsView";
import type { LedgerRow, SilverTxn } from "./types";

/** What the history list adds to a transaction row (optional: the API returns them for every row, tests may not). */
export type TxnRow = SilverTxn & Partial<{ txn_mcc_code: string | null; mcc_code: string | null }>;
/** The reward-ledger columns used here. */
export type LedgerEntry = Pick<LedgerRow, "txn_id" | "entry_type" | "match_type" | "rule_name" | "cap_status" | "signed_reward_paise" | "settlement_status">;

// --- MCC badge ------------------------------------------------------------------------------------------------
/** The code the purchase was entered with, else its merchant mapping's (the same order the reward ledger uses). */
export const mccOf = (t: TxnRow): string | null => t.txn_mcc_code || t.mcc_code || null;
export const mccBadgeText = (t: TxnRow): string => { const m = mccOf(t); return m ? `MCC ${m}` : "No MCC"; };

/** On a history row, for a code there is. None needs no badge there: the code is optional and changes no reward. View Details has a cell for
 *  it, which says so. */
export const mccBadge = <N>(h: MakeEl<N>, t: TxnRow): N | null => (mccOf(t) ? h("span", { class: "badge mcc-badge" }, mccBadgeText(t)) : null);

export function ledgerByTxn<T extends Pick<LedgerEntry, "txn_id">>(rows: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) out.set(r.txn_id, [...(out.get(r.txn_id) ?? []), r]);
  return out;
}

// --- View Details: a receipt slip ------------------------------------------------------------------------------
export interface Line { label: string; value: string }
export interface Slip {
  title: string; date: string; type: string; tone: Tone;
  amount: string; category: string; mcc: string;
  /** One entry: how it was capped and whether it is settled. Several: how many (each is then in `rewards`). None: why. */
  rewardStatus: string;
  /** What each ledger entry earned or reversed, and by which rule. */
  rewards: Line[];
  /** Why there is no reward when no rule matched, and what would change that. "" when one did. */
  why: string;
  /** Only what is active: an EMI plan, refunds recorded, or what a refund is of. Empty for an ordinary purchase. */
  extras: Line[];
  card: string; cycle: string; description: string;
}

const ENTRY: Record<LedgerEntry["entry_type"], string> = { ACCRUAL: "Reward earned", CLAWBACK: "Reward reversed" };
const CAP: Record<LedgerEntry["cap_status"], string> = { APPLIED: "Applied in full", PARTIAL_CAP: "Partly capped", CAPPED: "Capped", EXCLUDED: "Excluded" };
const SETTLEMENT: Record<LedgerEntry["settlement_status"], string> = { UNSETTLED: "Not settled yet", SETTLED: "Settled" };
/** Why there is nothing when no rule matched. */
export const NO_RULE_WHY: Record<LedgerEntry["entry_type"], string> = {
  ACCRUAL: "No active rule of this card covers it, so it earns nothing. A “Base / Default (everything else)” rule would: **Setup → Reward rules**.",
  CLAWBACK: "No rule gave a reward for it, so there is nothing to take back.",
};

/** A dialog is about one row, so plain spend gets the accent with its tints there, not the bare rail of the list. */
export function dialogTone(t: Pick<SilverTxn, "txn_type">): Tone {
  const tone = txnTone(t);
  return tone === "now" ? "spend" : tone;
}

/** `title` and `date` are shown as the caller words them (merchant name, formatted date). */
export function slipFor(t: TxnRow, o: { title: string; date: string; cardName: string }, entries: readonly LedgerEntry[] | undefined, ledgerLoaded = true): Slip {
  const list = entries ?? [], [only] = list;
  const cap = (e: LedgerEntry) => CAP[e.cap_status] ?? e.cap_status, settlement = (e: LedgerEntry) => SETTLEMENT[e.settlement_status] ?? e.settlement_status;
  const rewards: Line[] = list.flatMap((e, i) => {
    const n = list.length > 1 ? ` ${i + 1}` : "";
    return [
      { label: `Matched rule${n}`, value: unmatched(e) ? "None" : e.rule_name || "—" },
      { label: `${ENTRY[e.entry_type] ?? "Reward"}${n}`, value: formatPaise(e.signed_reward_paise) },
      // of a single entry these two are the reward status
      ...(list.length > 1 ? [{ label: `Cap status${n}`, value: cap(e) }, { label: `Settlement${n}`, value: settlement(e) }] : []),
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
    title: o.title, date: o.date, type: t.is_unlinked_refund ? `${TYPE_NAMES.REFUND} · unlinked` : TYPE_NAMES[t.txn_type], tone: dialogTone(t), amount: formatPaise(t.amount_paise),
    category: t.txn_type === "PURCHASE" || t.txn_type === "REFUND" ? t.category : "", mcc: mccBadgeText(t),
    rewards, rewardStatus: list.length > 1 ? `${list.length} entries, listed below` : only ? (unmatched(only) ? NO_RULE : `${cap(only)} · ${settlement(only)}`)
      : ledgerLoaded ? "No reward for this transaction" : "The rewards could not be loaded",
    why: list.length === 1 && unmatched(only!) ? NO_RULE_WHY[only!.entry_type] : "",
    extras, card: o.cardName, cycle: cycleLabel(t.billing_cycle), description: t.description ?? "",
  };
}

const lines = <N>(h: MakeEl<N>, rows: readonly Line[]): N =>
  h("dl", { class: "slip-lines" }, rows.flatMap((r) => [h("dt", null, r.label), h("dd", null, r.value)]));

export const READ_MORE = "Read more";
export const SHOW_LESS = "Show less";

/** The slip: header (type, title, the one close control), the description (only when there is one), the amount, a grid of
 *  what every transaction has, then the reward and whatever else is there. The description is clamped to two lines;
 *  `wireReadMore` unhides its Read more button only when the text really overflows. */
export function slipView<N>(h: MakeEl<N>, s: Slip, onClose: () => void): N {
  const cell = (label: string, value: N | string) => h("div", { class: "slip-cell" }, h("dt", null, label), h("dd", null, value));
  return h("div", { class: "slip-card" },
    h("div", { class: "slip-head" },
      h("div", { class: "slip-title" }, h("span", { class: "badge tone-badge" }, s.type), h("h3", { id: "slip-title" }, s.title)),
      h("button", { type: "button", class: "btn ghost slip-close", "aria-label": "Close", onclick: onClose }, "×")),
    s.description ? h("div", { class: "slip-note" },
      h("p", { class: "slip-desc", id: "slip-desc" }, s.description),
      h("button", { type: "button", class: "btn ghost sm slip-more", hidden: true, "aria-expanded": "false", "aria-controls": "slip-desc" }, READ_MORE)) : null,
    h("div", { class: "slip-top" }, h("div", { class: "slip-amount num" }, s.amount)),
    h("dl", { class: "slip-grid" },
      cell("Date", s.date), cell("Card", s.card),
      cell("Category", s.category ? h("span", { class: "badge category" }, s.category) : "—"),
      cell("MCC", h("span", { class: `badge mcc-badge${s.mcc === "No MCC" ? " none" : ""}` }, s.mcc)),
      cell("Reward status", s.rewardStatus), cell("Cycle", s.cycle || "—")),
    s.rewards.length || s.extras.length ? h("div", { class: "slip-band" },
      s.rewards.length ? lines(h, s.rewards) : null,
      s.why ? h("p", { class: "slip-why muted" }, bold(h, s.why)) : null,
      s.extras.length ? lines(h, s.extras) : null) : null);
}

// --- the question before a delete ------------------------------------------------------------------------------
/** What the server puts in front of the reference it makes for an entry that came without one (api.py): a purchase, refund or fee typed in here, a
 *  payment, and what “Mark cleared” records. A row of a file has the reference of the file, or one made of the row (`exportRefs`, csvImport.ts). */
export const TYPED_REF = "api-";
export const isFromFile = (t: Pick<SilverTxn, "source_txn_ref">): boolean => !t.source_txn_ref?.startsWith(TYPED_REF);

const DELETE_CHANGES = "Changes the balances in **Overview** and the rewards in **Rewards**.";
/** What a delete means. A row of a file is not gone for good: importing the file again brings it back (`uploadCsv`, api.ts). */
export const deleteLine = (fromFile: boolean): string => (fromFile ? `${DELETE_CHANGES} Importing its file again brings it back.` : `Cannot be undone. ${DELETE_CHANGES}`);

/** What goes, in one line, and what that means, in another. An EMI plan goes with its purchase, so the line names it. */
export function deleteView<N>(h: MakeEl<N>, t: { type: string; name: string; amount: string; date: string; emiMonths: number | null; fromFile: boolean }, onCancel: () => void, onDelete: () => void): N {
  return h("div", { class: "slip-card" },
    h("h3", { id: "delete-title" }, `Delete this ${t.type.toLowerCase()}?`),
    h("p", { class: "del-target" },
      h("strong", null, t.name), h("span", { class: "del-amount" }, t.amount), h("span", null, t.date),
      t.emiMonths ? h("span", { class: "badge category" }, `EMI plan · ${t.emiMonths} months`) : null),
    h("p", { class: "del-line", id: "delete-line" }, bold(h, deleteLine(t.fromFile))),
    h("div", { class: "row end" },
      h("button", { type: "button", class: "btn", onclick: onCancel }, "Cancel"),
      h("button", { type: "button", class: "btn del-btn", onclick: onDelete }, "Delete")));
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
