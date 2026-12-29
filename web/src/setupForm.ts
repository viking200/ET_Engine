// The card form and the rule form of Setup: what is wrong with a box and when that is said, what stands under it otherwise,
// whether the form can be saved, and what it sends. Pure (no DOM). A box is wrong only when its value could not be sent: that is
// still for the parsers of money.ts and mcc.ts to decide, and the server checks everything again.
import { type ComboOption, displayCase, targetText } from "./combo";
import { ruleMcc, splitMccs } from "./mcc";
import {
  bpsToInput, formatBps, formatPaise, paiseToInput, ParseError, parsePercentToBps, parseRupeesToPaise, parseWholeNumber,
} from "./money";
import type { CapWindowType, Card, EmiTerms, MatchType, Rule } from "./types";

// The server's limits (models.py). tests/test_setup_limits.py fails when only one side changes.
export const NAME_MAX = 120;
export const DAY_MAX = 31;
export const DUE_MAX = 60;
export const TENURE_MAX = 120;

/** What is wrong with a box. `now`: no further typing can make it right, so it is said at once. Otherwise it waits until the
 *  box is left: "0" may be on its way to "0.5", and an `empty` one has only not been filled in yet. */
export interface Problem { text: string; now: boolean; empty: boolean }
/** What stands under a box that is fine: how to fill it in, something worth a look ("due"), or something to know ("now"). */
export interface Note { text: string; tone: "" | "due" | "now"; undo?: boolean }
export type Problems<K extends string> = Partial<Record<K, Problem>>;

const wrong = (text: string): Problem => ({ text, now: true, empty: false });
const later = (text: string): Problem => ({ text, now: false, empty: false });
const missing = (text: string): Problem => ({ text, now: false, empty: true });
const hint = (text: string): Note => ({ text, tone: "" });

/** What is wrong, in the order the boxes stand in the form. */
const found = <K extends string>(all: Record<K, Problem | null>): Problems<K> =>
  Object.fromEntries(Object.entries(all).filter(([, p]) => p)) as Problems<K>;

/** Whether a problem is said: what can still become right only once its box was left. */
export const isSaid = (p: Problem | undefined, left: boolean): boolean => !!p && (p.now || left);

/** The example in a box, or none while the box says that it is empty: beside "Give the rule a name" it would pass for a name. */
export const exampleFor = (example: string, said: Problem | null): string => (said?.empty ? "" : example);

/** How long after the last letter a box counts as settled, when it is not left before. */
export const SETTLE_MS = 700;
export interface Timers { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void }

/** Whether someone is in the middle of typing. `settled` runs when they pause, and whenever `settle` is called: a box is left, or
 *  something is picked or pressed. */
export function createTyping(settled: () => void, timers: Timers): { on(): boolean; typed(): void; settle(): void } {
  let waiting: unknown = null;
  const stop = (): void => { if (waiting !== null) timers.clear(waiting); waiting = null; };
  const settle = (): void => { stop(); settled(); };
  return { on: () => waiting !== null, typed() { stop(); waiting = timers.set(settle, SETTLE_MS); }, settle };
}

/** One go at a form, from opening it to Cancel, Escape or a save: whether someone has begun, and which boxes they have left, so
 *  what is unfinished in those is said. Nothing is asked for before they begin. `end` drops all of it and takes nothing in any
 *  more: a box also loses the focus because its dialog closes. The next opening makes a new one. */
export function createAttempt<K extends string>(): { begun(): boolean; hasLeft(key: K): boolean; begin(): void; leave(...keys: K[]): void; end(): void } {
  const boxes = new Set<K>();
  let begun = false, over = false;
  const begin = (): void => { begun = !over; };
  return {
    begun: () => begun, hasLeft: (key) => boxes.has(key), begin,
    leave(...keys) { begin(); if (!over) for (const key of keys) boxes.add(key); },
    end() { over = true; begun = false; boxes.clear(); },
  };
}

// --- one box -----------------------------------------------------------------------------------------------------------
/** Characters as the server counts them (an emoji is one), without the spaces around. */
const size = (text: string): number => [...text.trim()].length;
/** Said, not cut: a long name that is pasted stays whole until the user shortens it. */
const tooLong = (text: string): Problem | null => (size(text) > NAME_MAX ? wrong(`At most ${NAME_MAX} characters (now ${size(text)})`) : null);
const nameProblem = (text: string, what: "card" | "rule"): Problem | null => (text.trim() ? tooLong(text) : missing(`Give the ${what} a name`));

function wholeProblem(text: string, min: number, max: number, ask: string): Problem | null {
  const t = text.trim();
  if (!t) return missing(ask);
  if (!/^\d+$/.test(t)) return wrong("Digits only, e.g. 20");
  return BigInt(t) > BigInt(max) ? wrong(ask) : BigInt(t) < BigInt(min) ? later(ask) : null;
}

interface NumberRules { example: string; /** Said of an empty box; left out where it may stay empty. */ needed?: string; /** Said of 0; left out where 0 is fine. */ zero?: string }

/** `symbol`: what may stand beside the digits. The parser decides; this only finds the few words that fit under a box. */
function numberProblem(text: string, parse: (text: string) => number, symbol: RegExp, most: string, o: NumberRules): Problem | null {
  if (!text.trim()) return o.needed ? missing(o.needed) : null;
  try {
    return parse(text) === 0 && o.zero ? later(o.zero) : null;
  } catch (e) {
    if (!(e instanceof ParseError)) throw e;
    const digits = text.trim().replace(symbol, "").replace(/[,\s_]/g, "");
    if (/^\d*\.\d{3,}$/.test(digits)) return wrong("At most 2 decimal places");
    if (/^\d+\.?\d*$/.test(digits)) return wrong(most);
    const words = `Numbers only, e.g. ${o.example}`;
    return digits === "" || digits === "." ? later(words) : wrong(words); // "₹" alone: the number may still come
  }
}
const amountProblem = (text: string, o: NumberRules): Problem | null => numberProblem(text, parseRupeesToPaise, /^(₹|rs\.?|inr)\s*/i, "This amount is too large", o);
const rateProblem = (text: string, o: NumberRules): Problem | null => numberProblem(text, parsePercentToBps, /%$/, "A rate cannot be over 100%", o);

/** A long entry is cut in the message about it, never in the box. */
const clip = (text: string): string => ([...text].length > 12 ? `${[...text].slice(0, 11).join("")}…` : text);

const tenureParts = (text: string): string[] => text.split(/[,\s]+/).filter(Boolean);
export function tenuresProblem(text: string): Problem | null {
  for (const part of tenureParts(text)) {
    if (!/^\d+$/.test(part)) return wrong(`“${clip(part)}” is not a number of months`);
    if (BigInt(part) > BigInt(TENURE_MAX)) return wrong(`“${clip(part)}”: use 1 to ${TENURE_MAX} months`);
    if (BigInt(part) === 0n) return later(`Use 1 to ${TENURE_MAX} months`);
  }
  return null;
}

/** A code still being typed is only unfinished; one that is too long, has letters or stands in a list by mistake is wrong. */
export function mccProblem(text: string, multiple: boolean): Problem | null {
  if (!multiple) {
    const t = text.trim();
    if (!t) return null;
    if (t.includes(",")) return wrong("Tick “Multiple MCC” for several codes");
    if (!/^\d+$/.test(t)) return wrong("Digits only, e.g. 5411");
    return t.length > 4 ? wrong("An MCC has 4 digits") : t.length < 4 ? later("An MCC has 4 digits") : null;
  }
  const codes = splitMccs(text), bad = codes.findIndex((c) => !/^\d{4}$/.test(c));
  if (bad < 0) return null;
  const code = codes[bad]!;
  if (/^\d{4}([\s;/|]+\d{4})+$/.test(code)) return wrong("Put commas between the codes");
  const words = `“${clip(code)}” is not a 4-digit code`;
  return bad === codes.length - 1 && /^\d{1,3}$/.test(code) ? later(words) : wrong(words);
}

/** The value in a box, or null while it holds none that can be read. */
function valueIn(text: string, parse: (text: string) => number): number | null {
  if (!text.trim()) return null;
  try { return parse(text); } catch (e) { if (e instanceof ParseError) return null; throw e; }
}
/** An amount as the rest of the app shows it, so that a zero too many is seen here. */
const amountShown = (text: string): string | null => { const paise = valueIn(text, parseRupeesToPaise); return paise === null ? null : formatPaise(paise); };
/** What stands under a rate. The parser takes a comma for a separator of thousands, so "1,5" is 15%: that is said. */
function rateNote(text: string, usual: string): Note {
  const bps = text.includes(",") ? valueIn(text, parsePercentToBps) : null;
  return bps === null ? hint(usual) : { text: `Read as ${formatBps(bps)}. Use a point for decimals.`, tone: "due" };
}

/** A form is only sent when nothing is wrong with it, so this is not reached from the page. */
function refuse(problems: Problems<string>): void {
  const first = Object.values(problems)[0];
  if (first) throw new ParseError(first.text);
}

/** Internal ids are generated, never typed: lower-case slug of a name, made unique among `taken`. Server pattern: [A-Za-z0-9_.-]{1,64}. */
export function slugId(name: string, taken: Iterable<string>, fallback: string, prefix = ""): string {
  const used = new Set(taken);
  const slug = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const base = `${prefix}${slug || fallback}`.slice(0, 56).replace(/-+$/, "") || fallback;
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) { const id = `${base}-${n}`; if (!used.has(id)) return id; }
}

// --- a card ------------------------------------------------------------------------------------------------------------
// Fields the form no longer asks for. New cards get these defaults; edits keep whatever is stored.
const CARD_DEFAULTS = { issuer: "Unspecified", network: null, currency: "INR", reward_unit: "CASHBACK", unit_value_paise_num: 1, unit_value_paise_den: 1 } as const;

export type FeeKind = "NONE" | "FLAT" | "PERCENT";
export const FEE_KINDS: [FeeKind, string][] = [["NONE", "No fee"], ["FLAT", "Flat ₹"], ["PERCENT", "% of purchase"]];

/** The boxes as typed. */
export interface CardValues {
  display_name: string; cycle_start_day: string; due_days: string; credit_limit: string;
  fee_kind: FeeKind; fee_flat: string; fee_pct: string; fee_min: string; interest_pct: string; tenures: string; is_active: boolean;
}
export type CardBox = Exclude<keyof CardValues, "fee_kind" | "is_active">;

export function cardValues(c: Card | null): CardValues {
  const e = c?.emi, amount = (paise?: number | null) => (paise ? paiseToInput(paise) : ""), rate = (bps?: number) => (bps ? bpsToInput(bps) : "");
  return {
    display_name: c?.display_name ?? "", cycle_start_day: String(c?.cycle_start_day ?? 1), due_days: String(c?.due_days_after_cycle_end ?? 20), credit_limit: amount(c?.credit_limit_paise),
    fee_kind: e?.processing_fee_flat_paise ? "FLAT" : e?.processing_fee_bps || e?.processing_fee_min_paise ? "PERCENT" : "NONE",
    fee_flat: amount(e?.processing_fee_flat_paise), fee_pct: rate(e?.processing_fee_bps), fee_min: amount(e?.processing_fee_min_paise),
    interest_pct: rate(e?.interest_rate_bps_annual), tenures: (e?.allowed_tenures_months ?? []).join(", "), is_active: c?.is_active ?? true,
  };
}

export function cardProblems(v: CardValues): Problems<CardBox> {
  const fee = "Enter the fee, or choose “No fee”", percent = v.fee_kind === "PERCENT";
  return found<CardBox>({
    display_name: nameProblem(v.display_name, "card"),
    cycle_start_day: wholeProblem(v.cycle_start_day, 1, DAY_MAX, `Enter a day from 1 to ${DAY_MAX}`),
    due_days: wholeProblem(v.due_days, 0, DUE_MAX, `Enter 0 to ${DUE_MAX} days`),
    credit_limit: amountProblem(v.credit_limit, { example: "200000", zero: "More than ₹0, or leave it empty" }),
    fee_flat: v.fee_kind === "FLAT" ? amountProblem(v.fee_flat, { example: "499", needed: fee, zero: fee }) : null,
    fee_pct: percent ? rateProblem(v.fee_pct, { example: "1", needed: fee, zero: fee }) : null,
    fee_min: percent ? amountProblem(v.fee_min, { example: "99" }) : null,
    interest_pct: rateProblem(v.interest_pct, { example: "15" }),
    tenures: tenuresProblem(v.tenures),
  });
}

const plainName = (name: string): string => name.toLowerCase().replace(/\s+/g, " ").trim();

/** `others`: the names of the other cards. Two cards may share a name; it is only worth a look. */
export function cardNotes(v: CardValues, others: readonly string[]): Record<CardBox | "fee_kind", Note> {
  const limit = amountShown(v.credit_limit), flat = amountShown(v.fee_flat), name = plainName(v.display_name);
  const noEmi = !tenureParts(v.tenures).length && (v.fee_kind !== "NONE" || v.interest_pct.trim() !== "");
  return {
    display_name: name && others.some((o) => plainName(o) === name) ? { text: "Another card has this name. You can still save.", tone: "due" } : hint("How this card is named on every page."),
    // 29 to 31 do not come in every month; the server then starts the cycle on the last day (silver.cycle_start_date)
    cycle_start_day: /^0*(29|30|31)$/.test(v.cycle_start_day.trim()) ? { text: "In shorter months it starts on the last day.", tone: "now" } : hint(`First day of the statement period, 1 to ${DAY_MAX}.`),
    due_days: hint(`From the end of the cycle, 0 to ${DUE_MAX}.`),
    credit_limit: hint(limit ? `${limit}, for available credit on Overview.` : "Shows your available credit on Overview."),
    fee_kind: hint(v.fee_kind === "NONE" ? "Nothing extra when a purchase becomes an EMI." : "Charged once per plan, with the first instalment."),
    fee_flat: hint(flat ? `${flat} for every plan.` : "The same whatever the purchase costs."),
    fee_pct: rateNote(v.fee_pct, "Of the purchase amount: 1 means 1%."),
    fee_min: hint("If this is more than the percentage, you pay this."),
    interest_pct: rateNote(v.interest_pct, "Per year, not per month: 15 means 15% a year."),
    tenures: noEmi ? { text: "No EMI is offered until you add a tenure.", tone: "due" } : hint("Commas between them. Empty means no EMI."),
  };
}

const given = (text: string): boolean => text.trim() !== "";

function emiTerms(v: CardValues): EmiTerms {
  const percent = v.fee_kind === "PERCENT";
  return {
    processing_fee_flat_paise: v.fee_kind === "FLAT" ? parseRupeesToPaise(v.fee_flat) : 0,
    processing_fee_bps: percent ? parsePercentToBps(v.fee_pct) : 0,
    processing_fee_min_paise: percent && given(v.fee_min) ? parseRupeesToPaise(v.fee_min) : 0,
    interest_rate_bps_annual: given(v.interest_pct) ? parsePercentToBps(v.interest_pct) : 0,
    allowed_tenures_months: [...new Set(tenureParts(v.tenures).map((t) => parseWholeNumber(t, "Tenure")))].sort((a, b) => a - b),
  };
}

export function cardBody(v: CardValues, existing: Card | null, cards: readonly Card[]): Card {
  refuse(cardProblems(v));
  const name = v.display_name.trim();
  return {
    ...(existing ?? CARD_DEFAULTS),
    card_id: existing ? existing.card_id : slugId(name, cards.map((c) => c.card_id), "card"),
    display_name: name,
    cycle_start_day: parseWholeNumber(v.cycle_start_day, "Billing cycle start day"),
    due_days_after_cycle_end: parseWholeNumber(v.due_days, "Due days"),
    emi: emiTerms(v),
    is_active: existing ? v.is_active : true,
    credit_limit_paise: given(v.credit_limit) ? parseRupeesToPaise(v.credit_limit) : null,
  };
}

/** The EMI terms in words: the months, then fee and interest. Null when the card offers none. */
export function emiWords(e: EmiTerms): { months: string; terms: string } | null {
  const t = e.allowed_tenures_months;
  if (!t.length) return null;
  const fee = e.processing_fee_flat_paise ? `${formatPaise(e.processing_fee_flat_paise)} fee`
    : e.processing_fee_bps ? `${formatBps(e.processing_fee_bps)} fee${e.processing_fee_min_paise ? `, min ${formatPaise(e.processing_fee_min_paise)}` : ""}` : "No fee";
  return { months: `${t.join(", ")} ${t.length === 1 && t[0] === 1 ? "month" : "months"}`, terms: `${fee} · ${formatBps(e.interest_rate_bps_annual)} p.a.` };
}

const EMI_BOXES = ["fee_flat", "fee_pct", "fee_min", "interest_pct", "tenures"] as const;
/** The EMI section in one line, for while it is closed. Null: something in it is wrong. */
export function emiLine(v: CardValues): string | null {
  const problems = cardProblems(v);
  if (EMI_BOXES.some((k) => problems[k])) return null;
  const words = emiWords(emiTerms(v));
  return words ? `${words.months} · ${words.terms}` : "Not offered";
}

// --- a reward rule -------------------------------------------------------------------------------------------------------
/** What a rule does, as one user-facing choice. Precedence (automatic): Excluded > Merchant > Category > Base/Default. */
export type RuleKind = "EXCLUDED" | MatchType;
export const RULE_KINDS: [RuleKind, string][] = [["EXCLUDED", "Excluded (earns nothing)"], ["MERCHANT", "Merchant"], ["CATEGORY", "Category"], ["DEFAULT", "Base / Default (everything else)"]];
export const EXCLUDE_BY: [MatchType, string][] = [["MERCHANT", "A merchant"], ["CATEGORY", "A category"], ["DEFAULT", "Everything else"]];
export const RULE_ORDER = "When several rules match, the first of these wins: Excluded › Merchant › Category › Base.";
export const NO_RATE = "Excluded purchases earn nothing, so there is no rate or cap to set.";
/** The name a base rule starts with when it is added from the suggestion (one of ruleNames.ts). */
export const BASE_RULE_NAME = "Base / Default Spend";

export const WINDOWS: [CapWindowType, string][] = [
  ["CYCLE", "Per billing cycle"], ["BILLING_QUARTER", "Per billing quarter"], ["MONTH", "Per calendar month"], ["QUARTER", "Per calendar quarter"], ["YEAR", "Per calendar year"], ["ROLLING_90D", "Per rolling 90 days"],
];
export const windowLabel = (w: CapWindowType): string => (WINDOWS.find(([k]) => k === w)?.[1] ?? w).toLowerCase();
const WINDOW_NOTE: Partial<Record<CapWindowType, string>> = {
  CYCLE: "Starts over with each statement cycle.", BILLING_QUARTER: "3 statement cycles, from Mar, Jun, Sep or Dec.", MONTH: "Starts over on the 1st of each month.",
  QUARTER: "Starts over in Jan, Apr, Jul and Oct.", YEAR: "Starts over on 1 January.", ROLLING_90D: "Always looks at the last 90 days.",
};
const KIND_NOTE: Record<RuleKind, string> = {
  EXCLUDED: "These purchases earn nothing.", MERCHANT: "Purchases at one merchant.", CATEGORY: "Purchases in one category.", DEFAULT: "Purchases that no other rule matches.",
};

export interface RuleValues {
  rule_name: string; card_id: string; kind: RuleKind; excl_by: MatchType; match_value: string; mcc: string; mcc_multiple: boolean;
  rate: string; min_txn: string; is_capped: boolean; cap_amount: string; cap_window: CapWindowType; is_active: boolean;
}
export type RuleBox = Exclude<keyof RuleValues, "mcc_multiple" | "is_capped" | "is_active">;

/** What the rule names: a merchant, a category, or everything else. */
export const targetOf = (v: Pick<RuleValues, "kind" | "excl_by">): MatchType => (v.kind === "EXCLUDED" ? v.excl_by : v.kind);

/** A new rule starts without a rate, so that none is saved at 0% by oversight. */
export const ruleValues = (r: Rule | null, cards: readonly Card[]): RuleValues => ({
  rule_name: r?.rule_name ?? "", card_id: r?.card_id ?? cards[0]?.card_id ?? "", kind: r?.is_excluded ? "EXCLUDED" : r?.match_type ?? "MERCHANT", excl_by: r?.is_excluded ? r.match_type : "MERCHANT",
  match_value: displayCase(r?.match_value ?? ""), mcc: r?.mcc_code ?? "", mcc_multiple: splitMccs(r?.mcc_code).length > 1,
  rate: r && !r.is_excluded ? bpsToInput(r.reward_rate_bps) : "", min_txn: r?.min_txn_paise ? paiseToInput(r.min_txn_paise) : "",
  is_capped: r?.is_capped ?? false, cap_amount: r?.cap_amount_paise ? paiseToInput(r.cap_amount_paise) : "", cap_window: r && r.cap_window_type !== "NONE" ? r.cap_window_type : "CYCLE", is_active: r?.is_active ?? true,
});

/** The server takes one active rule per card and merchant, category or everything else. It compares names in capitals, the spaces
 *  inside them as typed (models.RuleTarget). */
function hasTwin(v: RuleValues, rules: readonly Rule[], ruleId: string | undefined): boolean {
  const target = targetOf(v), name = v.match_value.trim().toUpperCase();
  return v.is_active && rules.some((r) => r.is_active && r.rule_id !== ruleId && r.card_id === v.card_id && r.match_type === target && (target === "DEFAULT" || r.match_value === name));
}

export function ruleProblems(v: RuleValues, rules: readonly Rule[], ruleId?: string): Problems<RuleBox> {
  const target = targetOf(v), excluded = v.kind === "EXCLUDED", twin = hasTwin(v, rules, ruleId), cap = "Enter a cap above ₹0", second = "This card already has a base rule";
  return found<RuleBox>({
    rule_name: nameProblem(v.rule_name, "rule"),
    card_id: v.card_id ? null : missing("Choose a card"),
    kind: target === "DEFAULT" && twin && !excluded ? wrong(second) : null,
    excl_by: target === "DEFAULT" && twin && excluded ? wrong(second) : null,
    match_value: target === "DEFAULT" ? null : !v.match_value.trim() ? missing(`Choose or type a ${target === "MERCHANT" ? "merchant" : "category"}`)
      : tooLong(v.match_value) ?? (twin ? later("This card already has an active rule for it") : null),
    mcc: target === "DEFAULT" ? null : mccProblem(v.mcc, v.mcc_multiple),
    rate: excluded ? null : rateProblem(v.rate, { example: "1.5", needed: "Enter a rate, e.g. 1.5" }),
    min_txn: amountProblem(v.min_txn, { example: "500" }),
    cap_amount: !excluded && v.is_capped ? amountProblem(v.cap_amount, { example: "1000", needed: cap, zero: cap }) : null,
    cap_window: null,
  });
}

/** What the notes under a rule's boxes go by, besides the boxes. */
export interface RuleContext {
  cards: readonly Card[];
  /** The merchants or categories in use, as the box lists them. */
  known: readonly ComboOption[];
  /** The box for the name was left: what is in it is no longer on its way to a longer one. */
  named: boolean;
  /** Codes a click on the MCC box would list. */
  picks: readonly string[];
  /** Other merchants whose rules have one of these codes, as shown. */
  sharing: readonly string[];
  /** What unticking "Multiple MCC" took out of the box. */
  cleared: string | null;
}

export function ruleNotes(v: RuleValues, c: RuleContext): Record<RuleBox, Note> {
  const name = plainName(v.match_value), min = amountShown(v.min_txn), cap = amountShown(v.cap_amount), [first, ...more] = c.sharing, lost = splitMccs(c.cleared).length;
  return {
    rule_name: hint("Any name, or pick one from the list."),
    card_id: c.cards.find((x) => x.card_id === v.card_id)?.is_active === false ? { text: "This card is inactive: it takes no new purchases.", tone: "due" } : hint("The card this rule is for."),
    kind: hint(KIND_NOTE[v.kind]),
    excl_by: hint("What earns nothing on this card."),
    match_value: name && !c.known.some((o) => (c.named ? plainName(o.label) === name : plainName(o.label).includes(name))) ? { text: "New name: no transaction or rule uses it yet.", tone: "now" } : hint("As on your transactions, in any letter case."),
    mcc: c.cleared !== null ? { text: lost > 2 ? `Cleared ${lost} codes.` : `Cleared “${clip(c.cleared)}”.`, tone: "now", undo: true }
      : first ? { text: `“${clip(first)}” ${more.length ? `and ${more.length} more use` : "uses"} it too. That is fine.`, tone: "now" }
        : c.picks.length ? hint("4 digits. Click the box to pick a known code.")
          : hint(v.mcc_multiple ? "4 digits each. It does not change what matches." : "4 digits. It does not change what matches."),
    rate: valueIn(v.rate, parsePercentToBps) === 0 ? { text: "At 0% these purchases earn nothing.", tone: "due" } : rateNote(v.rate, "1.5 means 1.5%, with up to 2 decimals."),
    min_txn: hint(min ? `Below ${min}, the next rule applies.` : "Smaller purchases go on to the next rule."),
    cap_amount: hint(cap ? `At most ${cap} ${windowLabel(v.cap_window)}.` : "The most this rule can earn before it starts over."),
    cap_window: hint(WINDOW_NOTE[v.cap_window] ?? ""),
  };
}

export function ruleBody(v: RuleValues, existing: Rule | null, rules: readonly Rule[], known: readonly ComboOption[]): Rule {
  refuse(ruleProblems(v, rules, existing?.rule_id));
  const name = v.rule_name.trim(), target = targetOf(v), excluded = v.kind === "EXCLUDED", capped = !excluded && v.is_capped;
  const ruleId = existing ? existing.rule_id : slugId(name, rules.map((r) => r.rule_id), "rule", `${v.card_id}-`);
  const untouched = existing?.match_value && v.match_value === displayCase(existing.match_value); // sent back as it is kept
  return {
    rule_id: ruleId,
    card_id: v.card_id,
    rule_name: name,
    match_type: target,
    match_value: target === "DEFAULT" ? null : untouched ? existing.match_value : targetText(known, v.match_value.trim()),
    reward_rate_bps: excluded ? 0 : parsePercentToBps(v.rate),
    is_excluded: excluded,
    min_txn_paise: v.min_txn.trim() ? parseRupeesToPaise(v.min_txn) : 0,
    is_capped: capped,
    cap_amount_paise: capped ? parseRupeesToPaise(v.cap_amount) : null,
    cap_window_type: capped ? v.cap_window : "NONE",
    // each capped rule gets its own bucket; a pooled group set earlier (API/YAML) is preserved on edit
    cap_group: capped ? (existing?.cap_group ?? ruleId) : null,
    is_active: existing ? v.is_active : true,
    mcc_code: ruleMcc(target, v.mcc, v.mcc_multiple),
  };
}

// --- the line beside Save ------------------------------------------------------------------------------------------------
const inOrder = (v: unknown): unknown => (v && typeof v === "object" && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, inOrder(x)])) : v ?? null);
/** Whether what would be sent differs from what is stored. */
export const isChanged = (body: object, stored: object): boolean =>
  Object.entries(body).some(([k, v]) => JSON.stringify(inOrder(v)) !== JSON.stringify(inOrder((stored as Record<string, unknown>)[k])));

/** The box to go to: what is wrong comes before what is only missing, as in the line itself. */
export const firstToFix = <B>(boxes: readonly B[], problem: (b: B) => Problem | undefined): B | undefined =>
  boxes.find((b) => problem(b)?.empty === false) ?? boxes.find((b) => problem(b));

/** Beside the buttons of a new form that nobody has begun. */
export const START_NOTE = "Boxes marked optional can stay empty.";

export interface SaveState { ready: boolean; text: string; tone: "" | "late" | "clear" | "due" }

/** Whether the form can be saved, and why not. `changed` is null for something new. An edit without changes can be saved as well:
 *  System Health tells people to do just that, since every save works the figures out again. `typing`: a box is being typed in, so
 *  what is in it may be the first letter of a name: it can be saved, but is not called ready yet. `begun`: without it a form just
 *  opened would ask for what is missing, which after a Cancel reads like the warning of the time before. */
export function saveState(boxes: readonly { label: string; problem: Problem }[], changed: boolean | null, typing = false, begun = true): SaveState {
  const list = (names: string[]): string => (names.length > 2 ? `${names[0]} and ${names.length - 1} more` : names.join(" and "));
  const bad = boxes.filter((b) => !b.problem.empty).map((b) => b.label), needed = boxes.filter((b) => b.problem.empty).map((b) => b.label);
  if (bad.length) return { ready: false, text: `To fix: ${list(bad)}`, tone: "late" };
  if (needed.length && !begun) return { ready: false, text: START_NOTE, tone: "" };
  if (needed.length) return { ready: false, text: `Still needed: ${list(needed)}`, tone: "" };
  return changed === null ? (typing ? { ready: true, text: "Typing…", tone: "" } : { ready: true, text: "Ready to create", tone: "clear" })
    : changed ? { ready: true, text: "Unsaved changes", tone: "due" } : { ready: true, text: "No changes yet. Saving recalculates.", tone: "" };
}
