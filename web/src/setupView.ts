// What Setup shows: a row per card and per reward rule, what is still missing (one line per kind, however many cards), how the
// checks stand, and the question before a delete. Pure: elements are made through the `h` passed in, so all of this renders in
// tests without a DOM. It counts settings that are there or not; no reward, cycle or money is worked out here.
import { safeText } from "./api";
import { displayCase } from "./combo";
import type { Tone } from "./cycleView";
import { localDateTime, plainCheck } from "./healthText";
import { type DqWarning, runBadge } from "./healthWarnings";
import type { MakeEl } from "./mccFix";
import { formatBps, formatPaise } from "./money";
import { emiWords, windowLabel } from "./setupForm";
import type { Card, ConfigCheck, DqResult, Envelope, Rule } from "./types";

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const toned = (base: string, tone: Tone): string => (tone ? `${base} tone-${tone}` : base);
const pill = <N>(h: MakeEl<N>, text: string, tone: Tone): N => h("span", { class: toned("badge tone-badge", tone) }, text);
/** Two names, then a count: "A, B and 3 more". Three are all named. */
export const nameList = (names: readonly string[]): string => (names.length > 3 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`
  : names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0] ?? "");

/** "3 active, 1 inactive" beside a heading. With "1 inactive" or "All 3 inactive" it speaks for every row, and they need not. */
export const activeCount = (items: readonly { is_active: boolean }[]): string => {
  const on = items.filter((i) => i.is_active).length, off = items.length - on;
  return items.length ? [on ? `${on} active` : "", off ? `${!on && off > 1 ? "All " : ""}${off} inactive` : ""].filter(Boolean).join(", ") : "";
};

// --- the two lists -------------------------------------------------------------------------------------------------------
/** The names of the columns, once, where the rows are wide enough to be columns. Each row repeats its own for narrower ones
 *  and for screen readers, so this line is left out for those. */
const columns = <N>(h: MakeEl<N>, first: string, rest: readonly string[]): N =>
  h("div", { class: "setup-cols", "aria-hidden": "true" }, h("div", null, first), h("div", null, rest.map((c) => h("span", null, c))));

const fact = <N>(h: MakeEl<N>, label: string, ...value: (N | string | null)[]): N => h("div", { class: "fact" }, h("dt", null, label), h("dd", null, value));
const none = <N>(h: MakeEl<N>, text: string): N => h("span", { class: "muted" }, text);

/** `marked`: an inactive row says so itself, because the heading counts active ones too. */
function row<N>(h: MakeEl<N>, name: string, active: boolean, marked: boolean, tone: Tone, under: string, facts: N[], menu: N): N {
  return h("li", { class: `item ${active ? toned("setup-row", tone) : "setup-row off"}` },
    h("div", { class: "setup-name" }, h("strong", null, name), active || !marked ? null : h("span", { class: "badge" }, "Inactive"), under ? h("div", { class: "muted" }, under) : null),
    h("dl", { class: "setup-facts" }, facts), menu);
}

/** Every card, with `menu` making the ⋮ of one. */
export function cardList<N>(h: MakeEl<N>, cards: readonly Card[], menu: (c: Card) => N): N {
  const marked = cards.some((c) => c.is_active);
  return h("div", { class: "setup-list setup-cards" }, columns(h, "Card", ["Cycle starts", "Payment due", "Credit limit", "EMI"]),
    h("ul", { class: "items", "aria-label": "Cards" }, cards.map((c) => {
      const emi = emiWords(c.emi);
      return row(h, c.display_name, c.is_active, marked, "spend", "", [
        fact(h, "Cycle starts", `Day ${c.cycle_start_day}`),
        fact(h, "Payment due", `${plural(c.due_days_after_cycle_end, "day")} after cycle end`),
        fact(h, "Credit limit", c.credit_limit_paise ? formatPaise(c.credit_limit_paise) : none(h, "Not set")),
        fact(h, "EMI", ...(emi ? [emi.months, h("div", { class: "muted" }, emi.terms)] : [none(h, "Not offered")])),
      ], menu(c));
    })));
}

// Display order only: the server assigns each rule's rank (priority) from its type.
export const byPrecedence = (rules: readonly Rule[]): Rule[] => [...rules].sort((a, b) =>
  a.card_id.localeCompare(b.card_id) || (a.priority ?? 0) - (b.priority ?? 0) || a.rule_id.localeCompare(b.rule_id));

/** Every rule, in the order the rules of a card are tried. With one card, its name is not repeated on every row. */
export function ruleList<N>(h: MakeEl<N>, rules: readonly Rule[], cards: readonly Card[], menu: (r: Rule) => N): N {
  const many = cards.length > 1, marked = rules.some((r) => r.is_active), nameOf = (id: string): string => cards.find((c) => c.card_id === id)?.display_name ?? id;
  const kinds = { MERCHANT: "Merchant", CATEGORY: "Category" } as const;
  return h("div", { class: `setup-list ${many ? "setup-rules" : "setup-rules one-card"}` }, columns(h, "Rule", ["Applies to", ...(many ? ["Card"] : []), "Reward", "Cap"]),
    h("ul", { class: "items", "aria-label": "Reward rules" }, byPrecedence(rules).map((r) => row(h, r.rule_name, r.is_active, marked, r.is_excluded ? "" : "reward",
      [r.mcc_code ? `MCC ${r.mcc_code}` : "", r.min_txn_paise ? `From ${formatPaise(r.min_txn_paise)}` : ""].filter(Boolean).join(" · "), [
        fact(h, "Applies to", ...(r.match_type === "DEFAULT" ? ["Everything else"] : [h("span", { class: "muted" }, `${kinds[r.match_type]} `), displayCase(r.match_value ?? "")])),
        ...(many ? [fact(h, "Card", nameOf(r.card_id))] : []),
        fact(h, "Reward", r.is_excluded ? pill(h, "Excluded", "") : h("strong", { class: "setup-rate" }, formatBps(r.reward_rate_bps))),
        fact(h, "Cap", r.is_capped ? `${formatPaise(r.cap_amount_paise)} ${windowLabel(r.cap_window_type)}` : none(h, r.is_excluded ? "—" : "No cap")),
      ], menu(r)))));
}

// --- what is still missing -----------------------------------------------------------------------------------------------
export type NextStep = "rule" | "base" | "limit" | "transaction" | "card";
export interface Suggestion { step: NextStep; text: string; label: string; /** The card its button starts with. */ card: Card | null }
export interface Coverage { items: { label: string; value: string; tone: Tone }[]; next: Suggestion[] }

/** The setup check behind the base-rule suggestion. Dismissed in System Health, it is not brought up here either. */
export const NO_BASE_CHECK = "NO_DEFAULT_RULE";
export const isBaseCheckOf = (c: Pick<ConfigCheck, "code" | "subject">, card: Card): boolean => c.code === NO_BASE_CHECK && c.subject === `Card “${card.display_name}”`;

/** What the active cards have and what they lack. `settled`: the user has decided that this card needs no base rule.
 *  `recorded`: there are transactions. One suggestion per kind at most, so it stays as short with ten cards as with one. */
export function setupCoverage(cards: readonly Card[], rules: readonly Rule[], o: { settled: (c: Card) => boolean; recorded: boolean }): Coverage {
  const active = cards.filter((c) => c.is_active), one = active.length === 1;
  if (!active.length) return { items: [], next: cards.length ? [{ step: "card", text: "Every card is inactive, so no new purchase can be added. Reactivate one above, or add another.", label: "Add card", card: null }] : [] };
  const live = rules.filter((r) => r.is_active), of = (c: Card): Rule[] => live.filter((r) => r.card_id === c.card_id);
  // a rule that is switched off is on the page, so "no rules" would contradict it: it can also be switched on again
  const asleep = (c: Card, base = false): number => rules.filter((r) => !r.is_active && r.card_id === c.card_id && (!base || r.match_type === "DEFAULT")).length;
  const ruled = active.filter((c) => of(c).length), based = active.filter((c) => of(c).some((r) => r.match_type === "DEFAULT")), limited = active.filter((c) => c.credit_limit_paise), emi = active.filter((c) => c.emi.allowed_tenures_months.length);
  const lack = (have: Card[], from = active): Card[] => from.filter((c) => !have.includes(c)), noBase = lack(based, ruled).filter((c) => !o.settled(c));
  const item = (label: string, have: Card[], missing: Tone, yes: string, no: string) =>
    ({ label, value: one ? (have.length ? yes : no) : `${have.length} of ${active.length} cards`, tone: have.length === active.length ? "clear" as const : missing });
  const step = (kind: NextStep, on: Card[], text: (names: string) => string, label: string): Suggestion[] =>
    (on.length ? [{ step: kind, text: text(nameList(on.map((c) => c.display_name))), label, card: on[0]! }] : []);
  const only = active[0]!, unruled = lack(ruled);
  const missing = (on: Card[], base: boolean, one: string, names: string, so: string): string => (on.some((c) => asleep(c, base))
    ? `No active ${one} on ${names}: ${so}. Reactivate or add one.` : `No ${one} on ${names}: ${so}.`);
  return {
    items: [
      item("Reward rules", ruled, "due", `${of(only).length} active`, asleep(only) ? `${asleep(only)} inactive` : "None yet"),
      item("Base rule", based, noBase.length ? "due" : "", "Set", asleep(only, true) ? "Inactive" : "Not set"),
      item("Credit limit", limited, "", "Set", "Not set"),
      item("EMI", emi, "", "Offered", "Not offered"),
    ],
    next: [
      ...step("rule", unruled, (names) => missing(unruled, false, "reward rules", names, "purchases there earn nothing"), "Add rule"),
      ...step("base", noBase, (names) => missing(noBase, true, "base rule", names, "purchases that match no rule earn nothing"), "Add base rule"),
      ...step("limit", lack(limited), (names) => `No credit limit on ${names}: Overview cannot show the credit left.`, "Set limit"),
      ...(o.recorded ? [] : [{ step: "transaction" as const, text: "No transactions yet: add one, or import a statement.", label: "Go to Transactions", card: null }]),
    ],
  };
}

export const ALL_SET = "Every card has what it needs. Change cards and rules here at any time.";

/** Without these a purchase earns nothing or cannot be added at all; the others are only worth having. */
const NEEDED: readonly NextStep[] = ["rule", "base", "card"];

export function coveragePanel<N>(h: MakeEl<N>, c: Coverage, on: (s: Suggestion) => void): N {
  const aria = (s: Suggestion): string | undefined => (s.card ? `${s.label} for ${s.card.display_name}` : undefined);
  return h("section", { class: "panel setup-coverage" },
    h("div", { class: "setup-head" }, h("h2", null, "Setup coverage"), c.next.length ? pill(h, plural(c.next.length, "next step"), c.next.some((s) => NEEDED.includes(s.step)) ? "due" : "spend") : pill(h, "All set", "clear")),
    c.items.length ? h("dl", { class: "setup-tiles" }, c.items.map((i) => h("div", { class: toned("setup-tile", i.tone) }, h("dt", null, i.label), h("dd", null, i.value)))) : null,
    c.next.length ? h("ul", { class: "setup-next", "aria-label": "Next steps" }, c.next.map((s) => h("li", null, h("span", null, s.text),
      h("button", { type: "button", class: "btn sm setup-outlined", "aria-label": aria(s), onclick: () => on(s) }, s.label)))) : h("p", { class: "muted" }, ALL_SET));
}

// --- how the checks stand ------------------------------------------------------------------------------------------------
/** The latest update and its warnings not dismissed, counted as System Health counts them. */
export interface Health { run: Envelope<DqResult>["run"]; failing: readonly DqResult[]; warnings: readonly DqWarning[] }

const HEALTH_TONE: Record<string, Tone> = { success: "clear", warn: "due", running: "now" };
/** Findings named here; the page behind the button has all of them, with how to fix each. */
export const FOUND_SHOWN = 2;

/** `health` is null when it could not be read. `others`: setup checks still open that the coverage panel does not name. */
export function healthPanel<N>(h: MakeEl<N>, health: Health | null, others: number, open: () => void): N {
  const run = health?.run ?? null, status = run ? runBadge(run.status, health!.warnings.length) : null;
  const tone: Tone = status ? HEALTH_TONE[status.kind] ?? "late" : "", found = [...(health?.failing ?? []), ...(health?.warnings ?? []).map((w) => w.check)].map(plainCheck);
  const line = !health ? "The latest checks could not be read. Open System Health to try again."
    : !run ? "Nothing to check yet. Add a transaction and the checks run by themselves."
      : run.status === "FAILED" ? "Your figures could not be updated. They are from the last update that worked."
        : found.length ? null : run.status === "SUCCESS" ? "Every check on your data passed." : "No active warnings.";
  return h("section", { class: toned("panel setup-health", tone) },
    h("div", { class: "setup-head" }, h("h2", null, "System Health"), status ? pill(h, status.label, tone) : null),
    line ? h("p", null, line) : h("ul", { class: "setup-found" }, found.slice(0, FOUND_SHOWN).map((f) => h("li", null, h("strong", null, f.title), safeText(f.problems[0] ?? "")))),
    !line && found.length > FOUND_SHOWN ? h("p", null, `And ${found.length - FOUND_SHOWN} more.`) : null,
    others ? h("p", null, `${plural(others, "setup check")} to review.`) : null,
    run ? h("p", { class: "muted" }, `Updated ${localDateTime(run.finished_at ?? run.started_at)}`) : null,
    h("button", { type: "button", class: "btn sm setup-outlined", onclick: open }, "Open System Health"));
}

// --- the question before a delete ----------------------------------------------------------------------------------------
export interface DeleteCopy { title: string; name: string; about: string; lines: string[] }

export const deleteCardCopy = (c: Card, rules: readonly Rule[]): DeleteCopy => {
  const n = rules.filter((r) => r.card_id === c.card_id).length;
  return {
    title: "Delete this card?", name: c.display_name, about: n ? plural(n, "reward rule") : "No reward rules",
    lines: [`If it has transactions, it is only switched off and its history stays. If not, ${n ? `delete its ${n === 1 ? "reward rule" : `${n} reward rules`} first` : "it is gone for good"}.`],
  };
};
export const deleteRuleCopy = (r: Rule, cardName: string): DeleteCopy => ({
  title: "Delete this reward rule?", name: r.rule_name, about: [cardName, r.is_excluded ? "Excluded" : formatBps(r.reward_rate_bps)].join(" · "),
  lines: ["If it has already given rewards, it is only switched off. If not, it is gone for good. Your rewards are worked out again either way."],
});

/** What goes, what that means, and two buttons. Cancel comes first, so it has the focus. */
export function deleteView<N>(h: MakeEl<N>, c: DeleteCopy, onCancel: () => void, onDelete: () => void): N {
  return h("div", { class: "slip-card" },
    h("h3", { id: "setup-delete-title" }, c.title),
    h("p", { class: "del-target" }, h("strong", null, c.name), h("span", null, c.about)),
    h("div", { id: "setup-delete-lines" }, c.lines.map((line) => h("p", { class: "del-line" }, line))),
    h("div", { class: "setup-buttons" },
      h("button", { type: "button", class: "btn", onclick: onCancel }, "Cancel"),
      h("button", { type: "button", class: "btn del-btn", onclick: onDelete }, "Delete")));
}
