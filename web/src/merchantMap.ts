// The category of a merchant. A purchase entered by hand has none of its own: it gets the one of the entry (a merchant mapping) that covers
// its merchant, else OTHER. This file says which entry that is, what the form for one shows and sends, and which purchases it would change.
// The server decides for good, for every purchase and on every rebuild (silver.py, `_resolve_merchants`): tests/test_match_key.py runs the
// samples of merchantMap.test.ts there, so that what is promised here is what comes. Pure (no DOM).
import { type ComboOption, displayCase, ruleTargetOptions } from "./combo";
import { ParseError } from "./money";
import { NAME_MAX, type Note, type Problem, type Problems, slugId } from "./setupForm";
import type { KnownMerchant, Mapping, MatchKind, Rule, SilverTxn } from "./types";

/** One line of Merchants in Setup: which names it covers, what their purchases are called, and their category. */
export type MerchantEntry = Mapping;

// --- names ---------------------------------------------------------------------------------------------------------------
/** What the server takes for a space (Python's \s); that of JavaScript differs in a few characters. */
const SPACES = /[\t-\r\x1c- \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g;
/** A name as the server stores it (parsing.normalize_text): no spaces around it, single ones inside, in capitals. */
export const storedName = (text: string): string => text.replace(SPACES, " ").replace(/^ | $/g, "").toUpperCase();

/** `key` is what two names are matched by, however an accent was typed (parsing.match_key). */
interface Name { stored: string; key: string }
const nameOf = (text: string): Name => { const stored = storedName(text), key = stored.normalize("NFC"); return { stored, key: key === stored ? stored : key }; };
/** One name, whatever its letter case, spaces and accents were typed like. */
export const sameName = (a: string, b: string): boolean => nameOf(a).key === nameOf(b).key;

// --- which entry decides ---------------------------------------------------------------------------------------------------
const HAS: Record<MatchKind, (name: string, pattern: string) => boolean> = { EXACT: (n, p) => n === p, PREFIX: (n, p) => n.startsWith(p), CONTAINS: (n, p) => n.includes(p) };
/** Nothing typed yet covers nothing, though every name contains it. */
const has = (kind: MatchKind, name: Name, pattern: Name): boolean => pattern.stored !== ""
  && (HAS[kind](name.stored, pattern.stored) || ((name.key !== name.stored || pattern.key !== pattern.stored) && HAS[kind](name.key, pattern.key)));

/** Finds the entry that decides about a name: of those that cover it the one with the lowest priority; on a tie one written just as the name
 *  is, then the first ID. */
function finder(entries: readonly MerchantEntry[]): (name: Name) => MerchantEntry | null {
  const on = entries.filter((e) => e.is_active).map((entry) => ({ entry, pattern: nameOf(entry.merchant_pattern) }))
    .sort((a, b) => a.entry.priority - b.entry.priority || (a.entry.map_id < b.entry.map_id ? -1 : 1));
  return (name) => {
    let found: MerchantEntry | null = null;
    for (const { entry, pattern } of on) {
      if (found && entry.priority > found.priority) break;
      if (!has(entry.match_kind, name, pattern)) continue;
      if (HAS[entry.match_kind](name.stored, pattern.stored)) return entry;
      found ??= entry; // it only matches by its accents: one with the same priority may be written as the name is
    }
    return found;
  };
}
export type MerchantLookup = (name: string) => MerchantEntry | null;
export function merchantLookup(entries: readonly MerchantEntry[]): MerchantLookup {
  const find = finder(entries);
  return (name) => find(nameOf(name));
}

/** What a purchase gets that no entry covers and whose statement names no category (silver.OTHER_CATEGORY). */
export const OTHER = "OTHER";

/** What stands under the Merchant box while a purchase is entered: whether that name is known, and the category it will really get.
 *  `entries`: null when they could not be loaded, and then no category is claimed. */
export function categoryPreview(merchants: readonly KnownMerchant[], entries: readonly MerchantEntry[] | null): (text: string) => string {
  const known = new Map<string, KnownMerchant["source"]>(), find = entries && finder(entries);
  for (const m of merchants) for (const name of [m.name, m.entry_text]) known.set(nameOf(name).key, m.source);
  return (text) => {
    const name = nameOf(text), source = known.get(name.key);
    if (!name.stored) return "";
    const who = source === "RULE" ? "In your reward rules" : source ? "Known merchant" : "New merchant";
    if (!find) return `${who} · its category could not be loaded`;
    const entry = find(name);
    if (!entry) return `${who} · category ${displayCase(OTHER)}`;
    return `${sameName(entry.canonical_merchant, text) ? who : `Counts as ${displayCase(entry.canonical_merchant)}`} · category ${displayCase(entry.category)}`;
  };
}

// --- the purchases there are -----------------------------------------------------------------------------------------------
/** A merchant as statements have it, and how many purchases do. */
export interface NamedPurchases extends Name { purchases: number }

/** The one with the most purchases first. Refunds, fees and repayments are not counted. */
export function purchasesByName(rows: readonly Pick<SilverTxn, "txn_type" | "merchant_raw">[]): NamedPurchases[] {
  const out = new Map<string, NamedPurchases>();
  for (const { txn_type, merchant_raw } of rows) {
    if (txn_type !== "PURCHASE" || !merchant_raw) continue;
    const name = nameOf(merchant_raw), known = out.get(name.stored);
    if (known) known.purchases++; else if (name.stored) out.set(name.stored, { ...name, purchases: 1 });
  }
  return [...out.values()].sort((a, b) => b.purchases - a.purchases || (a.stored < b.stored ? -1 : 1));
}

const withEntry = (entries: readonly MerchantEntry[], e: MerchantEntry): MerchantEntry[] => [...entries.filter((x) => x.map_id !== e.map_id), e];

/** The names `e` would decide about once it is saved. */
export function reachOf(e: MerchantEntry, entries: readonly MerchantEntry[], names: readonly NamedPurchases[]): NamedPurchases[] {
  const find = finder(withEntry(entries, e)), pattern = nameOf(e.merchant_pattern);
  return names.filter((n) => has(e.match_kind, n, pattern) && find(n)?.map_id === e.map_id);
}

// --- the form ----------------------------------------------------------------------------------------------------------------
export const MATCH_KINDS: [MatchKind, string][] = [["EXACT", "Exactly this name"], ["PREFIX", "Names that start with"], ["CONTAINS", "Names that contain"]];
/** What the box for the text is called. */
export const TEXT_LABEL: Record<MatchKind, string> = { EXACT: "Name", PREFIX: "Starts with", CONTAINS: "Contains" };
/** What an entry covers, in words. */
export const entryWords = (e: Pick<MerchantEntry, "match_kind" | "merchant_pattern">): string =>
  `${{ EXACT: "Exactly", PREFIX: "Starts with", CONTAINS: "Contains" }[e.match_kind]} “${displayCase(e.merchant_pattern)}”`;

/** The boxes as typed. `make`: the new category that was ticked to be made, "" when none was. It stands for that name only. */
export interface MerchantValues { match_kind: MatchKind; match_text: string; category: string; merchant: string; is_active: boolean; make: string }
export type MerchantBox = Exclude<keyof MerchantValues, "is_active" | "make">;

/** What the form is about. */
export interface MerchantSubject {
  /** The merchant of a purchase, as it is written there; null for an entry opened from the list in Setup. */
  name: string | null;
  /** That entry, or the one that decides about `name` now. */
  entry: MerchantEntry | null;
  /** The category the purchase has now. */
  category: string;
  /** Every entry there is, every reward rule, and every merchant that is known. */
  entries: readonly MerchantEntry[];
  rules: readonly Rule[];
  merchants: readonly KnownMerchant[];
  /** The categories there are, to choose from. */
  categories: readonly ComboOption[];
}

/** A category and the name of a merchant with nothing between them ("DiningBookmyshow"): what comes of typing on in the wrong box. Short names
 *  are left out, since a word may well end in one. Null when `text` is no such thing. */
function runTogether(text: string, categories: readonly string[], names: Iterable<string>): { category: string; merchant: string } | null {
  const typed = storedName(text), all = new Set([...names].map(storedName).filter((n) => size(n) > 3));
  for (const c of categories) {
    const category = storedName(c), rest = typed.slice(category.length);
    if (category && typed.startsWith(category) && all.has(rest)) return { category: c, merchant: rest };
  }
  return null;
}
const namesOf = (merchants: readonly KnownMerchant[]): string[] => merchants.flatMap((m) => [m.name, m.entry_text]);

/** The categories in use, to choose from: of purchases, of entries, those the reward rules name, and `now`, the one it has. One that was once
 *  saved run together with a merchant's name is none. */
export function categoryOptions(merchants: readonly KnownMerchant[], { entries, rules }: Pick<MerchantSubject, "entries" | "rules">, now = ""): ComboOption[] {
  const more = [...entries.map((e) => e.category), now].map((category) => ({ name: "", category }) as KnownMerchant);
  const all = ruleTargetOptions("CATEGORY", [...merchants, ...more], [...rules]), values = all.map((o) => o.value), names = namesOf(merchants);
  return all.filter((o) => !runTogether(o.value, values, names));
}

export const ofEntry = (entry: MerchantEntry, entries: readonly MerchantEntry[], rules: readonly Rule[], merchants: readonly KnownMerchant[]): MerchantSubject =>
  ({ name: null, entry, category: entry.category, entries, rules, merchants, categories: categoryOptions(merchants, { entries, rules }) });
export const ofPurchase = (name: string, category: string, entries: readonly MerchantEntry[], rules: readonly Rule[], merchants: readonly KnownMerchant[]): MerchantSubject => {
  const entry = merchantLookup(entries)(name);
  return { name, entry, category: entry?.category ?? category, entries, rules, merchants, categories: categoryOptions(merchants, { entries, rules }, category) };
};

/** It starts with the entry there is. A new one starts with this name only, the choice that changes least. */
export const merchantValues = ({ name, entry, category }: MerchantSubject): MerchantValues => (entry
  ? { category: displayCase(entry.category), merchant: displayCase(entry.canonical_merchant), match_kind: entry.match_kind, match_text: displayCase(entry.merchant_pattern), is_active: entry.is_active, make: "" }
  : { category: sameName(category, OTHER) ? "" : displayCase(category), merchant: "", match_kind: "EXACT", match_text: displayCase(name ?? ""), is_active: true, make: "" });

/** From a purchase, "exactly this name" is the name it has: nothing is asked for then. */
export const asksText = (v: Pick<MerchantValues, "match_kind">, s: Pick<MerchantSubject, "name">): boolean => s.name === null || v.match_kind !== "EXACT";
const textOf = (v: MerchantValues, s: MerchantSubject): string => (asksText(v, s) ? v.match_text : s.name!);
/** Whether it has to do with the purchase it was opened from. It need not: a text for another merchant is as good, and is only pointed out. */
const coversIt = (v: MerchantValues, s: MerchantSubject): boolean => s.name === null || has(v.match_kind, nameOf(s.name), nameOf(textOf(v, s)));
const covering = (e: MerchantEntry, kind: MatchKind, text: string): boolean => e.match_kind === kind && storedName(e.merchant_pattern) === storedName(text);

/** The entry that a save changes; null: it makes a new one. From a purchase, another text or kind is one more entry, and the one that covers
 *  the purchase now stays for the others. */
export const changedEntry = (v: MerchantValues, s: MerchantSubject): MerchantEntry | null =>
  (s.entry && (s.name === null || covering(s.entry, v.match_kind, textOf(v, s))) ? s.entry : null);

const size = (text: string): number => [...storedName(text)].length;
const wrong = (text: string): Problem => ({ text, now: true, empty: false });
const later = (text: string): Problem => ({ text, now: false, empty: false });
const missing = (text: string): Problem => ({ text, now: false, empty: true });
const tooLong = (text: string): Problem | null => (size(text) > NAME_MAX ? wrong(`At most ${NAME_MAX} characters (now ${size(text)})`) : null);
/** A long name is cut in a remark, never in its box. */
const clip = (name: string, most = 14): string => { const shown = [...displayCase(name)]; return shown.length > most ? `${shown.slice(0, most - 1).join("").trimEnd()}…` : shown.join(""); };

const isCategory = (text: string, s: MerchantSubject): boolean => sameName(text, OTHER) || s.categories.some((o) => sameName(o.value, text));
/** What is wrong with a category that is none of those there are. A new one is fine once it was ticked: a slip is not to become one unseen. */
function unknownCategory(v: MerchantValues, s: MerchantSubject): Problem | null {
  if (isCategory(v.category, s)) return null;
  const two = runTogether(v.category, s.categories.map((o) => o.value), [...namesOf(s.merchants), s.name ?? "", v.merchant]);
  if (two) return wrong(`“${clip(two.category)}” and “${clip(two.merchant)}” ran together: keep one.`);
  return sameName(v.make, v.category) ? null : missing("There is no such category yet. Pick one, or tick the box below.");
}
/** The category that would have to be made for a save, as typed: that is asked for in a box of its own. "" when there is no question of it. */
export const categoryToMake = (v: MerchantValues, s: MerchantSubject): string =>
  (storedName(v.category) && !tooLong(v.category) && !isCategory(v.category, s) && !merchantProblems({ ...v, make: v.category }, s).category ? v.category.trim() : "");

/** What is wrong, in the order of the boxes. */
export function merchantProblems(v: MerchantValues, s: MerchantSubject): Problems<MerchantBox> {
  const kind = v.match_kind, text = textOf(v, s), own = changedEntry(v, s), asked = asksText(v, s);
  const twin = v.is_active && s.entries.some((e) => e.is_active && e.map_id !== own?.map_id && covering(e, kind, text));
  const all: Record<MerchantBox, Problem | null> = {
    match_kind: !asked && tooLong(text) ? wrong("This name is too long for that: use a part of it") : null,
    match_text: !asked ? null : !storedName(text) ? missing(kind === "EXACT" ? "Type the name" : "Type the part to look for") : tooLong(text)
      ?? (twin ? later(s.name === null ? "Another entry covers this already" : "There is an entry for that: change it in Setup") : null),
    category: storedName(v.category) ? tooLong(v.category) ?? unknownCategory(v, s) : missing("Choose or type a category"),
    merchant: tooLong(v.merchant),
  };
  return Object.fromEntries(Object.entries(all).filter(([, p]) => p)) as Problems<MerchantBox>;
}

/** The server tries the entries by a number, the lowest first, and nobody is asked for it here: one that says more of a name goes before one
 *  that says less. So an exception ("Swiggy Instamart") holds whatever is set for the rest ("Swiggy"), and in whatever order they are made. */
const rank = (kind: MatchKind, pattern: string): number => (kind === "EXACT" ? 0 : 100 + 2 * (NAME_MAX - size(pattern)) + (kind === "CONTAINS" ? 1 : 0));

/** Entries from a file or the API have numbers of their own. Where one of them says less about `name` and would still go first, `e` takes the
 *  number before it. */
function inFront(e: MerchantEntry, name: Name, entries: readonly MerchantEntry[]): number {
  const mine = rank(e.match_kind, e.merchant_pattern);
  const ahead = entries.filter((x) => x.is_active && x.map_id !== e.map_id && has(x.match_kind, name, nameOf(x.merchant_pattern)) && rank(x.match_kind, x.merchant_pattern) >= mine
    && (x.priority < e.priority || (x.priority === e.priority && x.map_id < e.map_id)));
  return ahead.length ? Math.max(0, Math.min(...ahead.map((x) => x.priority)) - 1) : e.priority;
}

/** What is sent: the names as the server stores them, so that it can be held against what is stored. */
export function merchantBody(v: MerchantValues, s: MerchantSubject): MerchantEntry {
  const [first] = Object.values(merchantProblems(v, s));
  if (first) throw new ParseError(first.text); // a form is only sent when nothing is wrong with it
  const kind = v.match_kind, text = textOf(v, s), own = changedEntry(v, s), same = !!own && covering(own, kind, text);
  const body: MerchantEntry = {
    map_id: own?.map_id ?? slugId(text, s.entries.map((e) => e.map_id), "merchant"),
    match_kind: kind, merchant_pattern: storedName(text), canonical_merchant: storedName(v.merchant) || storedName(text), category: storedName(v.category),
    mcc_code: own?.mcc_code ?? null, priority: same ? own.priority : rank(kind, text), is_active: s.name === null ? v.is_active : true,
  };
  return same || !body.is_active ? body : { ...body, priority: inFront(body, nameOf(s.name !== null && coversIt(v, s) ? s.name : text), s.entries) };
}

/** The same before a category is chosen, for what can be said without one; null while something else is wrong. */
function draftOf(v: MerchantValues, s: MerchantSubject): MerchantEntry | null {
  const { category, ...rest } = merchantProblems(v, s);
  return Object.keys(rest).length ? null : merchantBody(category ? { ...v, category: OTHER } : v, s);
}

// --- what is said ------------------------------------------------------------------------------------------------------------
/** Which reward rules are for a merchant or a category that changes from `was` to `now`; null when none has to do with it. Whether one applies
 *  to a purchase also depends on its card, its amount and the other rules, so that is not said. */
function ruleNote(target: "MERCHANT" | "CATEGORY", was: string, now: string, rules: readonly Rule[]): Note | null {
  const on = (name: string): Rule[] => rules.filter((r) => r.is_active && r.match_type === target && sameName(r.match_value ?? "", name));
  const are = (found: Rule[]): string => `“${clip(found[0]!.rule_name)}”${found.length > 1 ? ` and ${found.length - 1} more are` : " is"} for`;
  const gets = on(now), had = on(was), out = gets.length > 0 && gets.every((r) => r.is_excluded);
  if (gets.length) return { text: `${are(gets)} this ${target.toLowerCase()}${out ? ": it earns nothing" : ""}.`, tone: out ? "due" : "" };
  return had.length ? { text: `${are(had)} ${clip(was)}, not for this.`, tone: "due" } : null;
}

const KIND_NOTE: Record<MatchKind, string> = { EXACT: "Only this name, in any letter case.", PREFIX: "Also with a city or a number after it.", CONTAINS: "Wherever it stands in the name." };

/** "A, B and 3 more". */
const listed = (names: readonly NamedPurchases[], most?: number): string => {
  const [a, b, ...more] = names.map((n) => clip(n.stored, most));
  return more.length ? `${a}, ${b} and ${more.length} more` : b ? `${a} and ${b}` : a ?? "";
};

/** `named`: the box for the category was left, so what is in it is no longer on its way to a longer
 *  name. `names`: the purchases there are; null while, or where, that is not known. */
export function merchantNotes(v: MerchantValues, s: MerchantSubject, o: { named: boolean; names: readonly NamedPurchases[] | null }): Record<MerchantBox, Note> {
  const kind = v.match_kind, text = textOf(v, s), own = changedEntry(v, s), called = v.merchant.trim() || text, typed = storedName(v.category);
  const covers = coversIt(v, s), body = draftOf(v, s), first = body?.is_active && s.name !== null && covers ? merchantLookup(withEntry(s.entries, body))(s.name) : null;
  const isNew = typed !== "" && !isCategory(typed, s) && (o.named || !s.categories.some((k) => storedName(k.value).includes(typed)));
  const others = body?.is_active && o.names ? reachOf(body, s.entries, o.names).filter((n) => s.name === null || n.stored !== storedName(s.name)) : null;
  const hint = (words: string): Note => ({ text: words, tone: "" });
  return {
    category: (typed && ruleNote("CATEGORY", covers ? s.category : "", typed, s.rules)) || (isNew ? { text: "New category: no rule or purchase has it yet.", tone: "now" } : hint("Reward rules and the Budget Plotter go by it.")),
    merchant: (text.trim() && ruleNote("MERCHANT", covers ? s.entry?.canonical_merchant ?? s.name ?? "" : "", called, s.rules))
      || hint(text.trim() && v.merchant.trim() && !sameName(v.merchant, text) ? `Its purchases then count as “${clip(storedName(v.merchant))}”.` : v.merchant.trim() || !text.trim() ? "Reward rules for one merchant go by it." : kind === "EXACT" ? `Empty: it stays “${clip(storedName(text))}”.` : `Empty: all of them are called “${clip(storedName(text))}”.`),
    match_kind: first && first.map_id !== body!.map_id ? { text: `This one stays ${clip(first.category)}: “${clip(first.merchant_pattern)}” goes first.`, tone: "due" }
      : s.name !== null && s.entry && !own && covers ? { text: `An exception: “${clip(s.entry.merchant_pattern)}” stays as it is.`, tone: "now" }
        : hint(s.name !== null && own && kind !== "EXACT" ? "Only for this one? Pick “Exactly this name”." : KIND_NOTE[kind]),
    match_text: kind === "EXACT" ? hint("As on the statement, in any letter case.")
      : !covers && text.trim() ? { text: `“${clip(s.name!)}” does not ${kind === "PREFIX" ? "start with" : "contain"} that, so it stays ${clip(s.category)}.`, tone: "due" }
      : size(text) > 0 && size(text) < 3 ? { text: "Very short: it may cover other merchants too.", tone: "due" }
        : hint(!others ? "The part its names have in common." : others.length ? `Also covers ${listed(others)}.` : "Covers no other name so far."),
  };
}

/** A saved plan keeps its own priorities until its owner has looked at them again. */
export const DRAFT_NOTE = "A saved Budget Plotter draft may ask for its priorities again.";
/** What becomes of the purchases of an entry that is switched off or removed. */
export const FALLS_BACK = "Its purchases then go by another entry that covers them, by the category of their statement, or are “Other”.";
/** What a save does, said in the form itself, always: what it is for, which purchases there are of those, and what is worked out anew.
 *  `names` as for the notes. */
export function saveNotice(v: MerchantValues, s: MerchantSubject, names: readonly NamedPurchases[] | null): [string, string, string] {
  const after = `Rewards and caps are recalculated. ${DRAFT_NOTE}`;
  if (s.name === null && !v.is_active) return ["Switched off, it covers no purchases.", FALLS_BACK, after];
  const body = names && draftOf(v, s), reach = body && reachOf(body, s.entries, names), n = reach ? reach.reduce((sum, x) => sum + x.purchases, 0) : 0;
  return ["This category applies to past and future purchases, on all your cards.",
    !reach ? "Covers every purchase with such a name." : n ? `Covers ${n.toLocaleString("en-IN")} past purchase${n === 1 ? "" : "s"}: ${listed(reach, 28)}.` : "Covers no past purchase yet.", after];
}
