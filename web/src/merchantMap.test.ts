// The category of a merchant: that what is promised is what the server will give, what the form for it says and sends, and that an exception
// holds whatever is set for the rest.
import { describe, expect, it } from "vitest";
import { mapping as contract, compare } from "./contracts";
import names from "./contracts/names.json";
import {
  asksText, categoryOptions, categoryPreview, changedEntry, entryWords, MATCH_KINDS, type MerchantEntry, merchantBody, merchantLookup, merchantNotes, merchantProblems, type MerchantSubject,
  type MerchantValues, merchantValues, ofEntry, ofPurchase, purchasesByName, reachOf, reachText, sameName, storedName,
} from "./merchantMap";
import { ParseError } from "./money";
import type { KnownMerchant, Rule, SilverTxn } from "./types";

const entry = (map_id: string, match_kind: MerchantEntry["match_kind"], merchant_pattern: string, o: Partial<MerchantEntry> = {}): MerchantEntry =>
  ({ map_id, match_kind, merchant_pattern, canonical_merchant: merchant_pattern, category: "DINING", mcc_code: null, priority: 10, is_active: true, user_id: "u1", ...o });
const rule = (rule_name: string, match_type: Rule["match_type"], match_value: string, o: Partial<Rule> = {}): Rule => ({ rule_id: rule_name, rule_name, match_type, match_value, is_active: true, is_excluded: false, ...o }) as Rule;
const merchant = (name: string, source: KnownMerchant["source"] = "HISTORY", category = "OTHER"): KnownMerchant => ({ name: storedName(name), entry_text: name, source, category, uses: 1, last_used: null, mcc_codes: [] });
const bought = (...merchants: string[]): SilverTxn[] => merchants.map((merchant_raw) => ({ txn_type: "PURCHASE", merchant_raw }) as SilverTxn);

// tests/test_match_key.py runs these rows in silver.py: what it shows, the entries as [ID, kind, text, priority], a merchant as a statement has
// it, and the ID of the entry that decides about it.
type Sample = [shows: string, entries: [string, MerchantEntry["match_kind"], string, number][], merchant: string, decides: string | null];
const SAMPLES = JSON.parse(String.raw`[
  ["this name in any letter case", [["a", "EXACT", "SWIGGY", 10]], "Swiggy", "a"],
  ["but no longer one", [["a", "EXACT", "SWIGGY", 10]], "Swiggy Instamart", null],
  ["how it starts", [["a", "PREFIX", "SWIGGY", 10]], "Swiggy Instamart", "a"],
  ["not further on", [["a", "PREFIX", "SWIGGY", 10]], "My Swiggy", null],
  ["anywhere in it", [["a", "CONTAINS", "SWIGGY", 10]], "MYSWIGGY 24", "a"],
  ["nowhere in it", [["a", "CONTAINS", "SWIGGY", 10]], "Swig gy", null],
  ["whatever the spaces", [["a", "EXACT", "CORNER CAFE", 10]], "  corner\t\u00a0Cafe ", "a"],
  ["one letter that is two in capitals", [["a", "PREFIX", "STRASSE", 10]], "stra\u00dfe 7", "a"],
  ["an accent typed after its letter", [["a", "CONTAINS", "CAF\u00c9", 10]], "Big cafe\u0301", "a"],
  ["an accent typed with it", [["a", "CONTAINS", "CAFE\u0301", 10]], "Big caf\u00e9", "a"],
  ["the bare letter, where the accent follows", [["a", "PREFIX", "CAFE", 10]], "Cafe\u0301 1", "a"],
  ["the bare letter, where it is one with it", [["a", "PREFIX", "CAFE", 10]], "Caf\u00e9 1", null],
  ["the lowest number goes first", [["a", "EXACT", "SWIGGY", 11], ["b", "CONTAINS", "SWIG", 10]], "Swiggy", "b"],
  ["on a tie the first ID", [["b", "EXACT", "SWIGGY", 10], ["a", "CONTAINS", "SWIG", 10]], "Swiggy", "a"],
  ["where capitals come first", [["a", "EXACT", "SWIGGY", 10], ["B", "CONTAINS", "SWIG", 10]], "Swiggy", "B"],
  ["on a tie, before that, the one written as the name is", [["a", "EXACT", "CAF\u00c9", 10], ["b", "EXACT", "CAFE\u0301", 10]], "cafe\u0301", "b"],
  ["no name", [["a", "CONTAINS", "A", 10]], "  ", null]
]`) as Sample[];

describe("which entry decides", () => {
  it.each(SAMPLES)("%s", (_, entries, name, decides) => {
    expect(merchantLookup(entries.map(([id, kind, text, priority]) => entry(id, kind, text, { priority })))(name)?.map_id ?? null).toBe(decides);
  });
  it("one that is switched off decides nothing", () => {
    expect(merchantLookup([entry("a", "EXACT", "SWIGGY", { is_active: false }), entry("b", "CONTAINS", "SWIG", { priority: 99 })])("Swiggy")!.map_id).toBe("b");
  });
  it("a name is stored as the server stores it (contracts/names.json, which it runs too)", () => {
    for (const [typed, stored, shows] of names.stored) expect(storedName(typed!), shows).toBe(stored);
    for (const [a, b, shows] of [...names.alike, ...names.different]) expect(sameName(a!, b!), shows).toBe(/nukta with|accent with its letter, or after it/.test(shows!));
  });
});

describe("the category a purchase will get, while it is entered", () => {
  const merchants = [merchant("Swiggy", "HISTORY", "DINING"), merchant("SWIGGY BLR", "HISTORY", "DINING"), merchant("Corner Shop"), merchant("AMAZON", "RULE", "")];
  const entries = [entry("a", "PREFIX", "ZOMATO"), entry("b", "CONTAINS", "BLR", { canonical_merchant: "SWIGGY", category: "FOOD & DINING" })];
  it("is the one of the entry that covers it, else Other, whatever earlier ones came with", () => {
    const said = categoryPreview(merchants, entries);
    expect(["Swiggy", " corner  SHOP ", "Amazon", "Somewhere New", "Zomato", "Zomato Gold", "Swiggy Blr"].map(said)).toEqual([
      "Known merchant · category Other", "Known merchant · category Other", "In your reward rules · category Other", "New merchant · category Other",
      "New merchant · category Dining", "Counts as Zomato · category Dining", "Counts as Swiggy · category Food & Dining"]);
    expect([said(""), said("  ")]).toEqual(["", ""]);
  });
  it("is not claimed when the entries could not be loaded", () => {
    expect(categoryPreview(merchants, null)("Swiggy")).toBe("Known merchant · its category could not be loaded");
    expect(categoryPreview(merchants, null)(" ")).toBe("");
  });
});

/** The form as opened from a purchase, with some boxes filled in. */
const from = (name: string, entries: MerchantEntry[] = [], o: Partial<MerchantValues> = {}, category = "OTHER", rules: Rule[] = []): { s: MerchantSubject; v: MerchantValues } => {
  const s = ofPurchase(name, category, entries, rules);
  return { s, v: { ...merchantValues(s), ...o } };
};
const saved = (name: string, entries: MerchantEntry[], o: Partial<MerchantValues>): MerchantEntry[] => { const { s, v } = from(name, entries, o), body = merchantBody(v, s); return [...entries.filter((e) => e.map_id !== body.map_id), body]; };

describe("what the form starts with", () => {
  it("a merchant without an entry: this name only, and the category of its statement when that has one", () => {
    expect(from("SWIGGY BLR").v).toEqual({ category: "", merchant: "", match_kind: "EXACT", match_text: "Swiggy Blr", is_active: true });
    expect(from("Swiggy", [], {}, "FOOD & DINING").v.category).toBe("Food & Dining");
  });
  it("one that an entry covers: that entry, also in Setup", () => {
    const e = entry("a", "CONTAINS", "SWIGGY", { canonical_merchant: "SWIGGY FOODS", category: "FOOD" });
    const as = { category: "Food", merchant: "Swiggy Foods", match_kind: "CONTAINS", match_text: "Swiggy", is_active: true };
    expect([from("Swiggy Blr", [e], {}, "FOOD").v, merchantValues(ofEntry(e, [e], []))]).toEqual([as, as]);
  });
  it("asks for a text only where that is not the name of the purchase itself", () => {
    const { s } = from("Swiggy"), e = entry("a", "EXACT", "SWIGGY");
    expect(MATCH_KINDS.map(([match_kind]) => [asksText({ match_kind }, s), asksText({ match_kind }, ofEntry(e, [e], []))])).toEqual([[false, true], [true, true], [true, true]]);
  });
});

describe("what is sent", () => {
  it("is what the API takes: names as it stores them, no profile, and an ID made from the text", () => {
    const { s, v } = from("  Swiggy  blr ", [entry("swiggy-blr", "EXACT", "OTHER THING")], { category: " food & dining" }), body = merchantBody(v, s);
    expect(body).toEqual({ map_id: "swiggy-blr-2", match_kind: "EXACT", merchant_pattern: "SWIGGY BLR", canonical_merchant: "SWIGGY BLR", category: "FOOD & DINING", mcc_code: null, priority: 0, is_active: true });
    expect([compare(contract, body).problems, merchantBody(from("चाय नाश्ता", [], { category: "Food" }).v, from("चाय नाश्ता").s).map_id]).toEqual([[], "merchant"]);
  });
  it("the name is the text, unless another is given", () => {
    const names_ = (o: Partial<MerchantValues>) => { const { s, v } = from("AMZN MKTP IN 12", [], { category: "Shopping", ...o }), b = merchantBody(v, s); return [b.match_kind, b.merchant_pattern, b.canonical_merchant]; };
    expect([names_({}), names_({ match_kind: "PREFIX", match_text: "amzn" }), names_({ match_kind: "PREFIX", match_text: "amzn", merchant: "Amazon" }), names_({ merchant: "Amazon" })])
      .toEqual([["EXACT", "AMZN MKTP IN 12", "AMZN MKTP IN 12"], ["PREFIX", "AMZN", "AMZN"], ["PREFIX", "AMZN", "AMAZON"], ["EXACT", "AMZN MKTP IN 12", "AMAZON"]]);
  });
  it("another category changes the entry that covers the purchase; another text or kind is one more, and that one stays", () => {
    const wide = entry("w", "CONTAINS", "SWIGGY", { mcc_code: "5814" }), change = (o: Partial<MerchantValues>) => { const { s, v } = from("Swiggy Instamart", [wide], o), b = merchantBody(v, s); return [changedEntry(v, s)?.map_id ?? null, b.map_id, b.canonical_merchant, b.category, b.mcc_code]; };
    expect(change({ category: "Food" })).toEqual(["w", "w", "SWIGGY", "FOOD", "5814"]);
    expect(change({ category: "Groceries", match_kind: "EXACT" })).toEqual([null, "swiggy-instamart", "SWIGGY", "GROCERIES", null]); // still called Swiggy, so rules for that merchant go on
    expect(change({ category: "Groceries", match_text: "instamart" })).toEqual([null, "instamart", "SWIGGY", "GROCERIES", null]);
  });
  it("an entry edited in Setup is that entry whatever is changed; what the form does not ask for stays", () => {
    const e = entry("w", "CONTAINS", "SWIGGY", { mcc_code: "5814", priority: 7 }), s = ofEntry(e, [e], []), v = merchantValues(s), { user_id: _, ...stored } = e;
    expect(merchantBody(v, s)).toEqual(stored);
    expect(merchantBody({ ...v, category: "Food", is_active: false }, s)).toEqual({ ...stored, category: "FOOD", is_active: false });
    expect(merchantBody({ ...v, match_kind: "EXACT", match_text: "Swiggy Money" }, s)).toMatchObject({ map_id: "w", match_kind: "EXACT", merchant_pattern: "SWIGGY MONEY", canonical_merchant: "SWIGGY", mcc_code: "5814", priority: 0 });
  });
  it("refuses to be called with something wrong", () => {
    const { s, v } = from("Swiggy");
    expect(() => merchantBody(v, s)).toThrow(ParseError);
  });
});

describe("an exception holds", () => {
  const PARTS: [string, Partial<MerchantValues>][] = [
    ["Swiggy Instamart", { category: "Groceries" }], ["Swiggy Blr", { category: "Dining", match_kind: "CONTAINS", match_text: "Swiggy" }],
    ["Swiggy Instamart Pro", { category: "Wholesale", match_kind: "PREFIX", match_text: "Swiggy Insta" }], ["Pay Swiggy", { category: "Wallet", match_kind: "PREFIX", match_text: "Pay" }]];
  const orders = <T>(all: T[]): T[][] => (all.length < 2 ? [all] : all.flatMap((x, i) => orders([...all.slice(0, i), ...all.slice(i + 1)]).map((rest) => [x, ...rest])));
  it("in whatever order they are set: the entry that says more of a name decides", () => {
    for (const order of orders(PARTS)) {
      let entries: MerchantEntry[] = [];
      for (const [name, o] of order) {
        const { s } = from(name, entries), v: MerchantValues = { ...merchantValues({ ...s, entry: null }), ...o };
        entries = [...entries, merchantBody(v, { ...s, entry: null })];
      }
      const find = merchantLookup(entries);
      expect(["Swiggy Instamart", "Swiggy Instamart Pro", "Swiggy", "Swiggy Blr 2", "My Swiggy", "Pay Swiggy", "Payal"].map((n) => find(n)?.category), order.map(([n]) => n).join(", "))
        .toEqual(["GROCERIES", "WHOLESALE", "DINING", "DINING", "DINING", "DINING", "WALLET"]);
    }
  });
  it("also beside entries with numbers of their own, from a file or the API", () => {
    const wide = entry("M005", "CONTAINS", "SWIGGY", { priority: 10 });
    for (const [match_kind, match_text] of [["EXACT", ""], ["PREFIX", "swiggy insta"], ["CONTAINS", "instamart"]] as const) {
      const all = saved("Swiggy Instamart", [wide], { category: "Groceries", match_kind, match_text }), find = merchantLookup(all);
      expect([find("Swiggy Instamart")!.category, find("Swiggy")!.category], match_kind).toEqual(["GROCERIES", "DINING"]);
    }
  });
  it("one that says as much as another decides about the purchase it was set for", () => {
    const all = saved("Google Amazon", [entry("a", "CONTAINS", "GOOGLE", { priority: 329 })], { category: "Shopping", match_kind: "CONTAINS", match_text: "Amazon" });
    expect(merchantLookup(all)("Google Amazon")!.category).toBe("SHOPPING");
  });
  it("a save that changes nothing leaves the number as it is", () => {
    const e = entry("z", "CONTAINS", "SWIGGY", { priority: 10 }), other = entry("a", "CONTAINS", "GGY", { priority: 11 }), { s, v } = from("Swiggy", [e, other]);
    expect(merchantBody(v, s).priority).toBe(10);
  });
});

describe("what is refused", () => {
  const says = (o: Partial<MerchantValues>, name = "Swiggy Blr", entries: MerchantEntry[] = []) => { const { s, v } = from(name, entries, { category: "Dining", ...o }); return Object.fromEntries(Object.entries(merchantProblems(v, s)).map(([box, p]) => [box, p!.text])); };
  it("no category, a name that is too long once it is stored, a text the purchase does not have", () => {
    expect([says({}), says({ category: " " }), says({ category: "x".repeat(121) }), says({ merchant: "ß".repeat(61) }), says({ category: "x".repeat(120) })])
      .toEqual([{}, { category: "Choose or type a category" }, { category: "At most 120 characters (now 121)" }, { merchant: "At most 120 characters (now 122)" }, {}]);
    expect([says({ match_kind: "PREFIX", match_text: "blr" }), says({ match_kind: "CONTAINS", match_text: "blx" }), says({ match_kind: "CONTAINS", match_text: " " }), says({ match_kind: "CONTAINS", match_text: "GY  b" })])
      .toEqual([{ match_text: "This purchase’s name does not start with that" }, { match_text: "This purchase’s name does not contain that" }, { match_text: "Type the part to look for" }, {}]);
  });
  it("a name the server cannot take whole can still be covered by a part of it", () => {
    const long = `UPI/DR/${"4".repeat(130)}/AMAZON PAY`;
    expect([says({}, long), says({ match_kind: "CONTAINS", match_text: "amazon pay" }, long)]).toEqual([{ match_kind: "This name is too long for that: use a part of it" }, {}]);
  });
  it("a second entry for the same names; one that is switched off does not count", () => {
    const [a, b] = [entry("a", "EXACT", "SWIGGY BLR"), entry("b", "CONTAINS", "SWIGGY")], same = { match_kind: "CONTAINS", match_text: " swiggy" } as const;
    expect([says(same, "Swiggy Blr", [a, b]), says(same, "Swiggy Blr", [a, { ...b, is_active: false }])]).toEqual([{ match_text: "There is an entry for that: change it in Setup" }, {}]);
    const s = ofEntry(a, [a, b], []), v = { ...merchantValues(s), ...same };
    expect([merchantProblems(v, s).match_text!.text, merchantProblems({ ...v, is_active: false }, s), merchantProblems(merchantValues(s), s)]).toEqual(["Another entry covers this already", {}, {}]);
  });
});

describe("the purchases it is about", () => {
  const rows = [...bought("Swiggy", "SWIGGY", "swiggy ", "Swiggy Blr", "Cola Shop", "Ola", "Ola", ""), { txn_type: "REFUND", merchant_raw: "Swiggy" }, { txn_type: "FEE", merchant_raw: "Late fee" }] as SilverTxn[], counted = purchasesByName(rows);
  it("are counted by merchant, however it was written; refunds and fees are not purchases", () => {
    expect(counted.map((n) => [n.stored, n.purchases])).toEqual([["SWIGGY", 3], ["OLA", 2], ["COLA SHOP", 1], ["SWIGGY BLR", 1]]);
  });
  it("are those it will decide about, not those another entry decides about first", () => {
    const wide = entry("w", "CONTAINS", "SWIGGY", { priority: 300 }), own = entry("o", "EXACT", "SWIGGY BLR", { priority: 0 });
    expect([reachOf(wide, [], counted), reachOf(wide, [own], counted), reachOf({ ...wide, is_active: false }, [], counted)].map((r) => r.map((n) => n.stored))).toEqual([["SWIGGY", "SWIGGY BLR"], ["SWIGGY"], []]);
  });
  it("are said with their number and names, so that a part that says too little is seen", () => {
    const say = (name: string, o: Partial<MerchantValues> = {}, names_ = counted) => { const { s, v } = from(name, [], o); return reachText(v, s, names_); };
    expect(say("Ola", { match_kind: "CONTAINS" })).toBe("3 past purchases get this category, whatever the card: OLA and Cola Shop.");
    expect([say("Swiggy Blr"), say("Somewhere New"), say("Ola", {}, null as never)]).toEqual(["1 past purchase gets this category, whatever the card: Swiggy Blr.", "No past purchase has such a name yet.", "Every purchase it covers gets this category, on every card."]);
    expect(say("Ola", { match_kind: "PREFIX", match_text: "x" })).toBe("Every purchase it covers gets this category, on every card."); // nothing can be said of a text that is refused
  });
  it("go back when it is switched off", () => {
    const e = entry("a", "EXACT", "SWIGGY"), s = ofEntry(e, [e], []);
    expect(reachText({ ...merchantValues(s), is_active: false }, s, null)).toBe("Switched off, it covers nothing. Its purchases then go by another entry that covers them, by the category of their statement, or are “Other”.");
  });
});

describe("what stands under the boxes", () => {
  const rules = [rule("Dining 5%", "CATEGORY", "DINING"), rule("Dining 10% weekend", "CATEGORY", "DINING"), rule("Food 5%", "CATEGORY", "FOOD"), rule("No fuel", "CATEGORY", "FUEL", { is_excluded: true }), rule("Old", "CATEGORY", "RENT", { is_active: false }),
    rule("Amazon 5%", "MERCHANT", "AMAZON"), rule("Instamart 10%", "MERCHANT", "SWIGGY INSTAMART")];
  const note = (name: string, o: Partial<MerchantValues>, more: { category?: string; entries?: MerchantEntry[]; named?: boolean; rows?: string[] } = {}) => {
    const { s, v } = from(name, more.entries, o, more.category, rules);
    return merchantNotes(v, s, { known: categoryOptions([merchant("X", "HISTORY", "TRAVEL")], s), named: more.named ?? true, names: more.rows ? purchasesByName(bought(...more.rows)) : null });
  };
  it("which reward rules are for the category, and which one would be lost", () => {
    const say = (category: string, was?: string) => { const n = note("Swiggy", { category }, { category: was }).category; return [n.text, n.tone]; };
    expect([say("Dining"), say("food"), say("Fuel"), say("Travel", "FOOD"), say("Travel"), say("Rent"), say("Snacks"), say("")]).toEqual([
      ["“Dining 5%” and 1 more are for this category.", ""], ["“Food 5%” is for this category.", ""], ["“No fuel” is for this category: it earns nothing.", "due"], ["“Food 5%” is for Food, not for this.", "due"],
      ["Reward rules and the Budget Plotter go by it.", ""], ["Reward rules and the Budget Plotter go by it.", ""], ["New category: no rule or purchase has it yet.", "now"], ["Reward rules and the Budget Plotter go by it.", ""]]);
    expect([note("X", { category: "Trav" }, { named: false }).category.tone, note("X", { category: "Trav" }).category.tone]).toEqual(["", "now"]); // it may still become Travel
  });
  it("what its purchases are called, and which merchant's rules that brings or takes", () => {
    const say = (name: string, o: Partial<MerchantValues>) => { const n = note(name, { category: "Food", ...o }).merchant; return [n.text, n.tone]; };
    expect([say("Amazon Pay India", { match_kind: "CONTAINS", match_text: "amazon" }), say("Swiggy Instamart", { match_kind: "PREFIX", match_text: "swiggy" }), say("Zomato", {}), say("Zomato 2", { match_kind: "PREFIX", match_text: "zomato" }), say("Zomato", { merchant: "Zom" })]).toEqual([
      ["“Amazon 5%” is for this merchant.", ""], ["“Instamart 10%” is for Swiggy Instam…, not for this.", "due"], ["Empty: it stays “Zomato”.", ""], ["Empty: all of them are called “Zomato”.", ""], ["Reward rules for one merchant go by it.", ""]]);
  });
  it("that it is an exception, or that the purchase keeps the category of a more exact entry", () => {
    const wide = entry("w", "CONTAINS", "SWIGGY"), own = entry("o", "EXACT", "SWIGGY BLR", { category: "GROCERIES", priority: 0 });
    expect(note("Swiggy Blr", { category: "Food", match_kind: "EXACT" }, { entries: [wide] }).match_kind).toEqual({ text: "An exception: “Swiggy” stays as it is.", tone: "now" });
    expect(note("Swiggy Blr", {}, { entries: [wide] }).match_kind.text).toBe("Only for this one? Pick “Exactly this name”.");
    expect(note("Swiggy Blr", { category: "Food", match_kind: "PREFIX", match_text: "swig" }, { entries: [own] }).match_kind).toEqual({ text: "This one stays Groceries: “Swiggy Blr” goes first.", tone: "due" });
  });
  it("which other names it covers", () => {
    const say = (match_text: string, rows?: string[]) => note("Swiggy Blr", { category: "Food", match_kind: "CONTAINS", match_text }, { rows }).match_text.text;
    expect([say("swiggy"), say("swiggy", ["Swiggy Blr"]), say("swiggy", ["Swiggy Blr", "Swiggy", "Swiggy Money", "A Swiggy", "B Swiggy"]), say("gy", ["Swiggy Blr"])])
      .toEqual(["The part its names have in common.", "Covers no other name so far.", "Also covers A Swiggy, B Swiggy and 2 more.", "Very short: it may cover other merchants too."]);
    expect(note("Swiggy Blr", { match_kind: "CONTAINS", match_text: "swiggy" }, { rows: ["My Swiggy"] }).match_text.text).toBe("Also covers My Swiggy."); // also before a category is chosen
  });
  it("fits under its box, two lines at most, whatever the names", () => {
    const long = "Amazon Seller Services Private Limited Bangalore", wide = entry("w", "CONTAINS", "AMAZON SELLER SERVICES", { category: "SHOPPING AND EVERYTHING ELSE" }), texts: string[] = [];
    for (const [match_kind] of MATCH_KINDS) for (const entries of [[], [wide], [wide, entry("o", "EXACT", long.toUpperCase())]]) for (const match_text of ["", "a", "amazon", "pri", "zzz", long]) for (const category of ["", "Dining", long, "x".repeat(121)]) {
      const { s, v } = from(long, entries, { category, match_kind, match_text }, "FOOD", [...rules, rule("Amazon Seller Services 5% cashback", "MERCHANT", long.toUpperCase()), rule("A very long name", "MERCHANT", long.toUpperCase())]);
      texts.push(...Object.values(merchantProblems(v, s)).map((p) => p!.text), ...Object.values(merchantNotes(v, s, { known: [], named: true, names: purchasesByName(bought(long, `${long} 1`, "Pri", "Amazon")) })).map((n) => n.text));
    }
    expect(texts.length).toBeGreaterThan(300);
    expect(Math.max(...texts.map((t) => t.length))).toBeLessThanOrEqual(72);
    expect(texts.join(" ")).not.toMatch(/undefined|null|EXACT|PREFIX|CONTAINS|OTHER/);
  });
});

describe("in the list of Setup", () => {
  it("an entry says in words what it covers", () => {
    expect([entry("a", "EXACT", "SWIGGY"), entry("a", "PREFIX", "SWIGGY BLR"), entry("a", "CONTAINS", "KFC")].map(entryWords)).toEqual(["Exactly “Swiggy”", "Starts with “Swiggy Blr”", "Contains “KFC”"]);
  });
  it("the categories to choose from are those of purchases, entries and rules, each once", () => {
    const s = { entries: [entry("a", "EXACT", "X", { category: "TRAVEL" }), entry("b", "EXACT", "Y", { category: "DINING" })], rules: [rule("r", "CATEGORY", "FUEL"), rule("m", "MERCHANT", "AMAZON")] };
    expect(categoryOptions([merchant("Swiggy", "HISTORY", "DINING"), merchant("Amazon", "RULE", "")], s).map((o) => [o.value, o.label])).toEqual([["DINING", "Dining"], ["FUEL", "Fuel"], ["TRAVEL", "Travel"]]);
  });
});
