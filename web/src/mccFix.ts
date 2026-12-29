// System Health's consent-based fix for a purchase MCC that its merchant rule does not list: the offers, the receipt
// of what changed, and Undo. A rule changes only when a button is clicked. Elements are made through the `h` passed
// in, so all of this renders in tests without a DOM.
import { failureToast, type ToastSpec } from "./actionToast";
import { shortDate } from "./cycleView";
import { splitMccs } from "./mcc";
import { formatPaise } from "./money";
import type { MccChange, MccMismatch, MccPurchase, RunPayload } from "./types";

export type MakeEl<N> = (tag: keyof HTMLElementTagNameMap, attrs: Record<string, unknown> | null,
  ...kids: (N | string | null | (N | string | null)[])[]) => N;

/** Items listed before "Show more". */
export const LIST_LIMIT = 8;

/** The updated list code by code, marking those the previous one did not have. */
export function mccDiff(previous: string | null, updated: string | null): { code: string; added: boolean }[] {
  const before = new Set(splitMccs(previous));
  return splitMccs(updated).map((code) => ({ code, added: !before.has(code) }));
}

/** The warning's detail without its spelled-out examples: the offers say the same, each with a button. */
export const withoutExamples = (detail: string): string =>
  detail.split(";").filter((part) => !/^\s*mcc_mismatch=/.test(part)).join(";");

/** A list of at most `limit` items, the rest behind "Show N more <noun>" / "Show less" (a native disclosure). */
export function cappedList<N>(h: MakeEl<N>, cls: string, items: N[], noun: string, limit = LIST_LIMIT): N[] {
  const list = (part: N[]) => h("ul", { class: cls }, part);
  if (items.length <= limit) return [list(items)];
  return [list(items.slice(0, limit)), h("details", { class: "disclosure show-all" },
    h("summary", null, h("span", { class: "when-closed" }, `Show ${items.length - limit} more ${noun}`),
      h("span", { class: "when-open" }, "Show less")),
    list(items.slice(limit)))];
}

/** Under the warning: one offer per rule and code, each with its own button, described by its line: two rules can lack the same code. */
export function fixOffers<N>(h: MakeEl<N>, offers: MccMismatch[], onFix: (m: MccMismatch, button: HTMLButtonElement) => void): N {
  const rows = offers.map((m, i) => h("li", { class: "mcc-offer" },
    h("p", { id: `mcc-offer-${i}` }, `${m.merchant} on ${m.card_name}: ${m.purchases.length} ${m.purchases.length === 1 ? "purchase" : "purchases"} `
      + `with MCC ${m.mcc_code}. Rule “${m.rule_name}” allows ${m.rule_mcc_code}.`),
    h("button", { type: "button", class: "btn sm", "aria-describedby": `mcc-offer-${i}`, onclick: (e: Event) => onFix(m, e.currentTarget as HTMLButtonElement) },
      `Add MCC ${m.mcc_code} to rule`)));
  return h("div", null, cappedList(h, "mcc-offers", rows, "mismatches"));
}

export interface MccReceipt {
  rule_id: string; rule_name: string; card_name: string; merchant: string;
  added: string[]; previous: string | null; updated: string | null; purchases: MccPurchase[];
}

export function receiptView<N>(h: MakeEl<N>, r: MccReceipt, on: {
  undo: (r: MccReceipt, button: HTMLButtonElement) => void; dismiss: (r: MccReceipt, button: HTMLButtonElement) => void;
}): N {
  const fact = (label: string, value: (N | string | null)[]) => h("div", { class: "fact" }, h("dt", null, label), h("dd", null, value));
  const updated = mccDiff(r.previous, r.updated).flatMap((c, i) =>
    [i ? ", " : null, c.added ? h("strong", { class: "mcc-added" }, c.code) : c.code]);
  const action = (label: string, cls: string, run: (r: MccReceipt, button: HTMLButtonElement) => void) =>
    h("button", { type: "button", class: cls, onclick: (e: Event) => run(r, e.currentTarget as HTMLButtonElement) }, label);
  return h("section", { class: "panel compact mcc-receipt" },
    h("div", { class: "row between wrap" }, h("h2", null, `MCC ${r.added.join(", ")} added to a rule`),
      // for this visit only: not the remembered "Dismiss" of a warning, so it is not called that
      action("Hide receipt", "btn sm ghost", on.dismiss)),
    h("dl", { class: "facts" }, fact("Card", [r.card_name]), fact("Rule", [r.rule_name]), fact("Merchant", [r.merchant]),
      fact("Purchases affected", [String(r.purchases.length)])),
    h("dl", { class: "facts" }, fact("Previous MCCs", [r.previous ?? "None"]), fact("Updated MCCs", updated)),
    cappedList(h, "plain-list", r.purchases.map((p) =>
      h("li", null, `${shortDate(p.txn_date)} · ${p.merchant} · ${formatPaise(p.amount_paise)}`)), "purchases"),
    h("div", { class: "row end" }, action("Undo", "btn sm", on.undo)));
}

// --- the two writes ----------------------------------------------------------------------------------------
export interface MccApi {
  changeRuleMccs(userId: string, ruleId: string, change: { add?: string[]; remove?: string[] }): Promise<MccChange>;
}

// Receipts of this visit, per profile, newest first. They outlive the re-render that follows a fix.
const kept = new Map<string, MccReceipt[]>();
export const receiptsFor = (userId: string): MccReceipt[] => kept.get(userId) ?? [];
export const dismissReceipt = (userId: string, r: MccReceipt): void => {
  kept.set(userId, receiptsFor(userId).filter((x) => x !== r));
};

/** The one-click fix. `changed` is false when the rule already had the code (no receipt then). */
export async function applyMccFix(api: MccApi, userId: string, m: MccMismatch): Promise<{ changed: boolean; run: RunPayload | null }> {
  const res = await api.changeRuleMccs(userId, m.rule_id, { add: [m.mcc_code] });
  if (res.added.length) {
    kept.set(userId, [{
      rule_id: m.rule_id, rule_name: res.rule.rule_name, card_name: m.card_name, merchant: m.merchant, added: res.added,
      previous: res.previous_mcc_code, updated: res.rule.mcc_code ?? null, purchases: res.purchases,
    }, ...receiptsFor(userId)]);
  }
  return { changed: res.added.length > 0, run: res.pipeline };
}

export interface FixUi { toast(t: ToastSpec): void; refresh(): Promise<void> }

/** Applies the fix and reports it. The receipt on the refreshed page is the acknowledgement, so there is no toast for
 *  it; a failed run, and a code the rule already had (so no receipt), still get one. */
export async function applyFix(api: MccApi, userId: string, m: MccMismatch, ui: FixUi): Promise<void> {
  const { changed, run } = await applyMccFix(api, userId, m);
  const failure = failureToast(run);
  if (failure) ui.toast(failure);
  else if (!changed) ui.toast({ kind: "info", title: `MCC ${m.mcc_code} was already on the rule.`, lines: [] });
  await ui.refresh();
}

/** Takes back only the codes that fix added: anything added to the rule since then stays. */
export async function undoMccFix(api: MccApi, userId: string, r: MccReceipt): Promise<{ run: RunPayload | null }> {
  const res = await api.changeRuleMccs(userId, r.rule_id, { remove: r.added });
  dismissReceipt(userId, r);
  return { run: res.pipeline };
}
