/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vitest";
import { contrast, css, hex, media, mix, onStrongPage, rule as cssRule, STRONG_LIGHT, THEME_RULES } from "./cssTestUtil";
import { type FakeElement, fakePage } from "./fakeDom";
import { all, type El, h, press, tags, text } from "./fakeEl";
import pageSrc from "./pages/setup.ts?raw";
import type { MerchantEntry } from "./merchantMap";
import {
  activeCount, ALL_SET, byPrecedence, cardList, coveragePanel, deleteCardCopy, deleteRuleCopy, deleteView, isBaseCheckOf, MERCHANT_FACTS, merchantList, MERCHANTS_SHOWN, nameList,
  removeMerchantCopy, ruleList, RULES_OPEN, setupCoverage, type Suggestion,
} from "./setupView";
import type { Ctx } from "./state";
import type { Card, Rule } from "./types";
import uiSrc from "./ui.ts?raw";

const EMI = { processing_fee_bps: 0, processing_fee_min_paise: 0, processing_fee_flat_paise: 19_900, interest_rate_bps_annual: 1500, allowed_tenures_months: [3, 6, 12] }, NO_EMI = { ...EMI, processing_fee_flat_paise: 0, interest_rate_bps_annual: 0, allowed_tenures_months: [] };
const card = (id: string, o: Partial<Card> = {}) => ({ card_id: id, display_name: `Card ${id}`, cycle_start_day: 20, due_days_after_cycle_end: 20, emi: EMI, is_active: true, credit_limit_paise: 10_000_000, ...o }) as Card;
const rule = (id: string, card_id: string, o: Partial<Rule> = {}) => ({ rule_id: id, card_id, rule_name: `Rule ${id}`, match_type: "MERCHANT", match_value: "MYNTRA", priority: 30, reward_rate_bps: 750, is_excluded: false,
  min_txn_paise: 0, is_capped: false, cap_amount_paise: null, cap_window_type: "NONE", cap_group: null, is_active: true, mcc_code: null, ...o }) as Rule;
const base = (id: string, card_id: string, o: Partial<Rule> = {}) => rule(id, card_id, { match_type: "DEFAULT", match_value: null, priority: 100, reward_rate_bps: 100, ...o });
const merchant = (map_id: string, o: Partial<MerchantEntry> = {}): MerchantEntry => ({ map_id, match_kind: "EXACT", merchant_pattern: "SWIGGY", canonical_merchant: "SWIGGY", category: "DINING", mcc_code: null, priority: 0, is_active: true, ...o });
const menu = (x: Card | Rule): El => h("i", { menu: "rule_id" in x ? x.rule_id : x.card_id });
const rows = (list: El): El[] => tags(list, "li"), cls = (n: El, name: string): El[] => all(n, (x) => String(x.attrs.class ?? "").split(" ").includes(name));
const facts = (li: El): string[][] => cls(li, "fact").map((f) => f.kids.map((k) => text(k)));

describe("the two lists", () => {
  it("one card: a row with its facts, each with its name, and its own menu", () => {
    const list = cardList<El>(h, [card("a")], menu), [li] = rows(list);
    expect(facts(li!)).toEqual([["Cycle starts", "Day 20"], ["Payment due", "20 days after cycle end"], ["Credit limit", "₹1,00,000.00"], ["EMI", "3, 6, 12 months₹199.00 fee · 15% p.a."]]);
    expect([li!.attrs.class, (li!.kids[2] as El).attrs.menu]).toEqual(["item setup-row tone-spend", "a"]);
    const head = cls(list, "setup-cols")[0]!;
    expect([head.attrs["aria-hidden"], tags(head, "span").map(text)]).toEqual(["true", facts(li!).map(([name]) => name)]); // the headings are the names of the facts, in their order
  });
  it("says what is not set, and marks what is switched off in words too", () => {
    const li = rows(cardList<El>(h, [card("a", { is_active: false, credit_limit_paise: null, emi: NO_EMI, due_days_after_cycle_end: 1 }), card("b")], menu))[0]!;
    expect(facts(li).map((f) => f[1])).toEqual(["Day 20", "1 day after cycle end", "Not set", "Not offered"]);
    expect([li.attrs.class, text(cls(li, "badge")[0]!)]).toEqual(["item setup-row off", "Inactive"]);
  });
  it("a rule: what it applies to in normal casing, its rate, its cap, and what is out of the ordinary under its name", () => {
    const rules = [rule("m", "a", { is_capped: true, cap_amount_paise: 100_000, cap_window_type: "BILLING_QUARTER", mcc_code: "5311, 5651", min_txn_paise: 50_000 }), rule("c", "a", { match_type: "CATEGORY", match_value: "FUEL", is_excluded: true, reward_rate_bps: 0, priority: 20 }), base("b", "a")];
    const list = ruleList<El>(h, rules, [card("a")], menu);
    expect(rows(list).map((li) => facts(li).map((f) => f[1]))).toEqual([["Category Fuel", "Excluded", "—"], ["Merchant Myntra", "7.5%", "₹1,000.00 per billing quarter"], ["Everything else", "1%", "No cap"]]);
    expect(rows(list).map((li) => li.attrs.class)).toEqual(["item setup-row", "item setup-row tone-reward", "item setup-row tone-reward"]); // violet is what earns
    expect(cls(rows(list)[1]!, "muted").map(text)[0]).toBe("MCC 5311, 5651 · From ₹500.00");
    expect(text(list)).not.toMatch(/MYNTRA|FUEL|BILLING_QUARTER/);
  });
  /** The groups of a list: what each is called, whether it is open, and the names of its rules. */
  const groups = (rules: Rule[], cards: Card[]) => tags(ruleList<El>(h, rules, cards, menu), "details").map((d) => [text(tags(d, "summary")[0]!), d.attrs.open, rows(d).map((li) => (li.kids[2] as El).attrs.menu)]);
  it("one card: its rules in one list, with nothing to fold and its name nowhere", () => {
    const list = ruleList<El>(h, [rule("x", "a"), base("b", "a")], [card("a")], menu);
    expect([tags(list, "details"), text(list).includes("Card a"), tags(list, "ul").map((u) => u.attrs["aria-label"])]).toEqual([[], false, ["Reward rules"]]);
  });
  it("several cards: the rules of each under its name, in the order of the cards above, each in the order they are tried", () => {
    const cards = [card("z", { display_name: "Zen" }), card("a", { display_name: "Axis" }), card("m", { display_name: "Metro" })], off = { is_active: false };
    const rules = [base("a2", "a"), rule("a1", "a"), rule("z1", "z", off), base("z2", "z")];
    expect(groups(rules, cards)).toEqual([["Zen 1 active, 1 inactive", true, ["z1", "z2"]], ["Axis 2 active", true, ["a1", "a2"]]]); // Metro has none: the coverage says so
    const list = ruleList<El>(h, rules, cards, menu);
    expect(tags(list, "ul").map((u) => u.attrs["aria-label"])).toEqual(["Reward rules of Zen", "Reward rules of Axis"]);
    for (const head of cls(list, "setup-cols")) expect(tags(head, "span").map(text)).toEqual(facts(rows(list)[0]!).map(([name]) => name)); // over its rows, so that they are never far
    expect(cls(ruleList<El>(h, [rule("x", "a", off), base("y", "a", off), rule("z", "z")], cards, menu), "badge")).toEqual([]); // “All 2 inactive” is in the name line
  });
  it("two cards of which one has rules: it is still said whose they are", () => {
    expect(groups([rule("x", "b")], [card("a"), card("b")])).toEqual([["Card b 1 active", true, ["x"]]]);
  });
  it("ten cards with three rules each take ten lines; a few rules are all on view", () => {
    const cards = Array.from({ length: 10 }, (_, i) => card(String(i))), three = (id: string) => [rule(`m${id}`, id), rule(`c${id}`, id, { match_type: "CATEGORY", match_value: "DINING", priority: 20 }), base(`b${id}`, id)];
    const all = groups(cards.flatMap((c) => three(c.card_id)), cards);
    expect([all.length, all.every(([name, open], i) => name === `Card ${i} 3 active` && open === false)]).toEqual([10, true]);
    const some = (n: number) => groups(Array.from({ length: n }, (_, i) => rule(String(i), String(i % 2))), cards).map(([, open]) => open);
    expect([some(RULES_OPEN), some(RULES_OPEN + 1)]).toEqual([[true, true], [false, false]]);
  });
  it("“Inactive” is said once: by the heading when it is true of every row, else by the rows it is true of", () => {
    const off = { is_active: false }, said = (rules: Rule[]) => [activeCount(rules), rows(ruleList<El>(h, rules, [card("a")], menu)).map((li) => [li.attrs.class, cls(li, "badge").map(text).join()].join(" "))];
    expect(said([rule("m", "a", off)])).toEqual(["1 inactive", ["item setup-row off "]]);
    expect(said([rule("m", "a", off), base("b", "a", off)])).toEqual(["All 2 inactive", ["item setup-row off ", "item setup-row off "]]);
    expect(said([rule("m", "a", off), base("b", "a")])).toEqual(["1 active, 1 inactive", ["item setup-row off Inactive", "item setup-row tone-reward "]]);
    expect(cls(cardList<El>(h, [card("a", off)], menu), "badge")).toEqual([]);
  });
  it("lists the rules of a card in the order they are tried", () => {
    expect(byPrecedence([base("z", "a"), rule("y", "b", { priority: 10 }), rule("x", "a", { priority: 30 }), rule("w", "a", { priority: 20 })]).map((r) => r.rule_id)).toEqual(["w", "x", "z", "y"]);
    expect([activeCount([]), activeCount([card("a")]), activeCount([card("a"), card("b", { is_active: false })]), activeCount([card("b", { is_active: false })])]).toEqual(["", "1 active", "1 active, 1 inactive", "1 inactive"]);
  });
});

describe("Setup coverage", () => {
  const NONE: Parameters<typeof setupCoverage>[2] = { settled: () => false, recorded: true };
  const steps = (cards: Card[], rules: Rule[], o = NONE) => setupCoverage(cards, rules, o).next.map((s) => s.step);
  const items = (cards: Card[], rules: Rule[], o = NONE) => setupCoverage(cards, rules, o).items.map((i) => `${i.label}: ${i.value}${i.tone ? ` (${i.tone})` : ""}`);

  it("one card and one rule: what is there in words, and the one thing that is missing", () => {
    const c = setupCoverage([card("a")], [rule("m", "a")], NONE);
    expect(items([card("a")], [rule("m", "a")])).toEqual(["Reward rules: 1 active (clear)", "Base rule: Not set (due)", "Credit limit: Set (clear)", "EMI: Offered (clear)"]);
    expect(c.next).toEqual([{ step: "base", text: "No base rule on Card a: purchases that match no rule earn nothing.", label: "Add base rule", card: card("a") }]);
  });
  it("several cards: how many of the active ones, and one line per kind however many lack it", () => {
    const cards = Array.from({ length: 12 }, (_, i) => card(String(i), { credit_limit_paise: null })), rules = [...cards.slice(0, 4).map((c) => rule(`m${c.card_id}`, c.card_id)), base("b", "0"), base("off", "1", { is_active: false })];
    expect(items(cards, rules)).toEqual(["Reward rules: 4 of 12 cards (due)", "Base rule: 1 of 12 cards (due)", "Credit limit: 0 of 12 cards", "EMI: 12 of 12 cards (clear)"]);
    expect(setupCoverage(cards, rules, { ...NONE, recorded: false }).next.map((s) => s.text)).toEqual(["No reward rules on Card 4, Card 5 and 6 more: purchases there earn nothing.", "No active base rule on Card 1, Card 2 and Card 3: purchases that match no rule earn nothing. Reactivate or add one.",
      "No credit limit on Card 0, Card 1 and 10 more: Overview cannot show the credit left.", "No transactions yet: add one, or import a statement."]);
    expect([nameList(["A"]), nameList(["A", "B"]), nameList(["A", "B", "C"]), nameList(["A", "B", "C", "D"])]).toEqual(["A", "A and B", "A, B and C", "A, B and 2 more"]);
  });
  it("a rule that is switched off is not “no rule”: heading, tile and next step agree on it", () => {
    const off = { is_active: false }, one = [card("a")], only = [rule("m", "a", off)];
    expect([activeCount(only), items(one, only)[0], setupCoverage(one, only, NONE).next.map((s) => [s.text, s.label])]).toEqual(["1 inactive", "Reward rules: 1 inactive (due)", [["No active reward rules on Card a: purchases there earn nothing. Reactivate or add one.", "Add rule"]]]);
    const both = [rule("m", "a"), base("b", "a", off)];
    expect([activeCount(both), items(one, both).slice(0, 2), setupCoverage(one, both, NONE).next.map((s) => s.text)]).toEqual(["1 active, 1 inactive", ["Reward rules: 1 active (clear)", "Base rule: Inactive (due)"], ["No active base rule on Card a: purchases that match no rule earn nothing. Reactivate or add one."]]);
    expect([items(one, [])[0], setupCoverage(one, [], NONE).next[0]!.text]).toEqual(["Reward rules: None yet (due)", "No reward rules on Card a: purchases there earn nothing."]); // where there is none, nothing to reactivate
    expect(items(one, [base("b", "a", off)]).slice(0, 2)).toEqual(["Reward rules: 1 inactive (due)", "Base rule: Inactive"]);
    const two = [card("a"), card("b")];
    expect(setupCoverage(two, [rule("m", "a", off), rule("x", "b")], NONE).next.map((s) => s.text)).toEqual(["No active reward rules on Card a: purchases there earn nothing. Reactivate or add one.", "No base rule on Card b: purchases that match no rule earn nothing."]);
    expect(pageSrc).toContain('"No reward rules yet. Without one, purchases earn nothing."');
  });
  it("leaves out inactive cards and rules, and does not ask for a base rule where there is no rule at all", () => {
    expect(steps([card("a"), card("old", { is_active: false, credit_limit_paise: null })], [base("b", "a")])).toEqual([]);
    expect(steps([card("a")], [])).toEqual(["rule"]);
    expect(steps([card("a")], [base("b", "a", { is_active: false })])).toEqual(["rule"]);
    expect(steps([card("a")], [base("b", "a", { is_excluded: true })])).toEqual([]); // "everything else earns nothing" is a decision too
  });
  it("does not bring up a base rule again that was dismissed in System Health", () => {
    const o = { settled: (c: Card) => c.card_id === "a", recorded: true }, cards = [card("a"), card("b")], rules = [rule("x", "a"), rule("y", "b")];
    expect(setupCoverage(cards, rules, o).next.map((s) => s.text)).toEqual(["No base rule on Card b: purchases that match no rule earn nothing."]);
    expect([steps([cards[0]!], [rules[0]!], o), items([cards[0]!], [rules[0]!], o)[1]]).toEqual([[], "Base rule: Not set"]); // no colour: nothing to do
    const check = { code: "NO_DEFAULT_RULE", subject: "Card “Card a”" };
    expect([isBaseCheckOf(check, cards[0]!), isBaseCheckOf(check, cards[1]!), isBaseCheckOf({ ...check, code: "DEAD_RULE" }, cards[0]!)]).toEqual([true, false, false]);
    expect(pageSrc).toContain("settled: (c) => checks.some((x) => isBaseCheckOf(x, c) && setupChecks.isDismissed(uid, x))");
  });
  it("with every card switched off there is one thing to say", () => {
    const c = setupCoverage([card("a", { is_active: false })], [], NONE);
    expect([c.items, c.next.map((s) => [s.step, s.label])]).toEqual([[], [["card", "Add card"]]]);
    expect(setupCoverage([], [], NONE)).toEqual({ items: [], next: [] });
  });
  it("each line has a button that starts the right thing, named with its card for screen readers", () => {
    const on = vi.fn<(s: Suggestion) => void>(), c = setupCoverage([card("a", { credit_limit_paise: null }), card("b")], [rule("m", "a"), base("bb", "b")], NONE), panel = coveragePanel<El>(h, c, on);
    expect(tags(panel, "button").map((x) => [text(x), x.attrs["aria-label"]])).toEqual([["Add base rule", "Add base rule for Card a"], ["Set limit", "Set limit for Card a"]]);
    press(panel, "Set limit");
    expect(on.mock.calls[0]![0]).toMatchObject({ step: "limit", card: { card_id: "a" } });
    expect(pageSrc).toContain('openCard(ctx, cards, s.card, "credit_limit")');
    expect(pageSrc).toContain('{ card_id: s.card!.card_id, kind: "DEFAULT", rule_name: BASE_RULE_NAME }, "rate")');
  });
  it("the pill: amber while something costs rewards, blue for what is only worth having, teal when all is there", () => {
    const pill = (cards: Card[], rules: Rule[], recorded = true) => { const p = coveragePanel<El>(h, setupCoverage(cards, rules, { ...NONE, recorded }), () => {}); return [text(cls(p, "tone-badge")[0]!), String(cls(p, "tone-badge")[0]!.attrs.class).split(" ")[2], text(p).includes(ALL_SET)]; };
    expect([pill([card("a")], [rule("m", "a")]), pill([card("a", { credit_limit_paise: null })], [base("b", "a")], false), pill([card("a")], [base("b", "a")])]).toEqual([["1 next step", "tone-due", false], ["2 next steps", "tone-spend", false], ["All set", "tone-clear", true]]);
  });
});

describe("where the coverage is", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  /** The headings of the page, from the top. */
  async function heads(cards: Card[], rules: Rule[]): Promise<string[]> {
    fakePage(); vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
    const { renderSetup } = await import("./pages/setup"), known: Record<string, unknown> = { cards, rules, mappings: [], merchants: [] };
    const el = await renderSetup({ user: { user_id: "u1", display_name: "U" }, desk: new Map(), read: async (name: string) => known[name], health: async () => ({ env: null, error: null, health: null, checks: [] }), go: () => undefined } as unknown as Ctx);
    return (el as unknown as FakeElement).querySelectorAll("h2").map((x) => x.textContent);
  }
  it("right after the cards, above the rules, however many there are", async () => {
    const cards = Array.from({ length: 10 }, (_, i) => card(String(i)));
    expect(await heads(cards, cards.map((c) => rule(`r${c.card_id}`, c.card_id)))).toEqual(["Cards", "Setup coverage", "System Health", "Reward rules", "Merchants"]);
  });
  it("without a card there is none, and System Health is last, as on every page", async () => {
    expect(await heads([], [])).toEqual(["Cards", "Reward rules", "Merchants", "System Health"]);
  });
});

describe("System Health on this page", () => {
  it("is the card every page has (healthCard.ts), beside the coverage, from the one reading the page shares", () => {
    expect(pageSrc).toContain('h("div", { class: "setup-below" }, cards.length ? coveragePanel<HTMLElement>(h, coverage, follow) : null, healthCard<HTMLElement>(h, health, others, () => ctx.go("health")))');
    expect(pageSrc).toContain('ctx.read("merchants").catch(() => [] as KnownMerchant[]), ctx.health()]);');
    expect(pageSrc).not.toMatch(/api\.(dqResults|configChecks|mccMismatches)/); // nothing is asked for a second time
  });
  it("counts the setup checks the panel beside it does not name", () => {
    expect(pageSrc).toContain("setupChecks.active(uid, checks).filter((c) => c.code !== NO_BASE_CHECK).length");
  });
});

describe("the question before a delete", () => {
  it("names what goes and what that means, and Cancel comes first", () => {
    const no = vi.fn(), yes = vi.fn(), view = deleteView<El>(h, deleteRuleCopy(rule("m", "a"), "Card a"), no, yes);
    expect(text(view)).toBe("Delete this reward rule?Rule mCard a · 7.5%If it has already given rewards, it is only switched off. If not, it is gone for good. Your rewards are worked out again either way.CancelDelete");
    expect(tags(view, "button").map((x) => x.attrs.class)).toEqual(["btn", "btn del-btn"]);
    press(view, "Cancel"); press(view, "Delete");
    expect([no.mock.calls.length, yes.mock.calls.length]).toEqual([1, 1]);
  });
  it("a card with rules cannot go without them, unless it has a history: then it is only switched off", () => {
    expect(deleteCardCopy(card("a"), [rule("m", "a"), base("b", "a"), rule("x", "b")])).toMatchObject({ about: "2 reward rules", lines: ["If it has transactions, it is only switched off and its history stays. If not, delete its 2 reward rules first."] });
    expect(deleteCardCopy(card("a"), [])).toMatchObject({ about: "No reward rules", lines: ["If it has transactions, it is only switched off and its history stays. If not, it is gone for good."] });
    expect(deleteCardCopy(card("a"), [rule("m", "a", { is_active: false })])).toMatchObject({ about: "1 reward rule", lines: ["If it has transactions, it is only switched off and its history stays. If not, delete its reward rule first."] });
    expect(deleteRuleCopy(rule("m", "a", { is_excluded: true }), "Card a").about).toBe("Card a · Excluded");
  });
  it("only a press on Delete deletes (page source)", () => {
    expect(pageSrc).toContain("(close) => deleteView<HTMLElement>(h, copy, close, () => { agreed = true; close(); }), () => resolve(agreed));");
    for (const [name, call] of [["deleteCard", "api.deleteCard("], ["deleteRule", "api.deleteRule("], ["removeMerchant", "api.deleteMapping("]] as const) {
      const start = pageSrc.indexOf(`async function ${name}(`), fn = pageSrc.slice(start, pageSrc.indexOf("\n}\n", start));
      expect(fn.split("\n")[1], name).toMatch(/^  if \(!\(await askDelete\(.+\)\)\) return;$/); // first of all, and nothing goes on without a yes
      expect([fn.split(call).length, pageSrc.split(call).length], name).toEqual([2, 2]);
    }
  });
  it("of a merchant's category says that the purchases stay, what they fall back to, and what is worked out again", () => {
    const view = deleteView<El>(h, removeMerchantCopy(merchant("a", { canonical_merchant: "SWIGGY", merchant_pattern: "SWIG", match_kind: "CONTAINS" })), () => {}, () => {});
    expect(text(view)).toBe("Remove this category?SwiggyDining · Contains “Swig”No purchase is deleted. Its purchases then go by another entry that covers them, by the category of their statement, or are “Other”."
      + "Past rewards and caps are recalculated. A saved Budget Plotter draft may ask for its priorities again.CancelRemove");
  });
});

describe("the merchants with a category", () => {
  const list = (n: number): El => merchantList<El>(h, Array.from({ length: n }, (_, i) => merchant(`m${i}`, { canonical_merchant: `SHOP ${String(n - i).padStart(2, "0")}` })), (e) => h("i", { menu: e.map_id }));
  it("one a row: its name, what it covers in words, its category, and its own menu; A to Z", () => {
    const some = merchantList<El>(h, [merchant("b", { canonical_merchant: "ZOMATO", merchant_pattern: "ZOMATO", match_kind: "PREFIX", mcc_code: "5814" }), merchant("a", { is_active: false })], (e) => h("i", { menu: e.map_id }));
    expect(rows(some).map((li) => [text(li.kids[0] as El), facts(li), (li.kids[2] as El).attrs.menu, li.attrs.class])).toEqual([
      ["SwiggyInactive", [["Covers", "Exactly “Swiggy”"], ["Category", "Dining"]], "a", "item setup-row off"], ["ZomatoMCC 5814", [["Covers", "Starts with “Zomato”"], ["Category", "Dining"]], "b", "item setup-row tone-spend"]]);
    const head = cls(some, "setup-cols")[0]!;
    expect(tags(head, "span").map(text)).toEqual(facts(rows(some)[0]!).map(([name]) => name));
    expect(text(some)).not.toMatch(/PREFIX|EXACT|SWIGGY|ZOMATO/);
  });
  it("a long list is folded after ten; nothing is folded for the sake of two", () => {
    const shown = (n: number) => { const l = list(n), fold = tags(l, "details")[0]; return [rows(l).length, fold ? tags(fold, "li").length : 0, fold ? text(tags(fold, "summary")[0]!) : ""]; };
    expect([shown(1), shown(MERCHANTS_SHOWN), shown(MERCHANTS_SHOWN + 2), shown(MERCHANTS_SHOWN + 3)]).toEqual([[1, 0, ""], [10, 0, ""], [12, 0, ""], [13, 3, "Show 3 more merchants"]]);
    expect(rows(list(13)).map((li) => text(cls(li, "setup-name")[0]!)).slice(8, 11)).toEqual(["Shop 09", "Shop 10", "Shop 11"]); // and goes on from there
  });
  it("its columns are as wide as the headings over them", () => {
    expect([list(1).attrs.style, pageSrc.match(/style: MERCHANT_FACTS/g)!.length, css.includes("grid-template-columns: var(--facts)")]).toEqual([MERCHANT_FACTS, 1, true]); // on the page, and in its frame
  });
});

describe("the dialogs (source text)", () => {
  it("a click next to a form keeps what was typed; next to the question it means no", () => {
    expect(uiSrc).toContain("closed: () => void, beside = true): void {");
    expect(uiSrc).toContain("if (beside) closeBeside(dlg, close);"); // uiPopups.test.ts
    expect(pageSrc).toContain("return form;\n  }, () => { attempt.end(); closed(); }, false);");
    expect(pageSrc.match(/openSlip\(/g)).toHaveLength(2);
    expect(pageSrc).not.toMatch(/openModal|confirmDialog/);
  });
  it("the notice of a save goes up over the page, after its dialog has closed", () => {
    const fn = pageSrc.slice(pageSrc.indexOf('form.addEventListener("submit"')), at = (s: string) => fn.indexOf(s);
    expect([at("await f.send()"), at("close();"), at("await gone;"), at("await rest();")].every((n, i, a) => n > 0 && (i === 0 || n > a[i - 1]!))).toBe(true);
  });
  it("their dropdowns are the shared ones, with the arrow keys", () => {
    expect(pageSrc).toContain("`slip setup-page setup-sheet layered tone-${f.tone}`");
    expect(pageSrc).toContain('class: "slip setup-page layered tone-late", role: "alertdialog"');
    expect(pageSrc).toContain("keepArrowStep(form);");
    expect([...pageSrc.matchAll(/select\("(\w+)"/g)].map((m) => m[1]).sort()).toEqual(["cap_window", "card_id", "excl_by", "fee_kind", "kind"]);
  });
  it("what a choice asks for slides in and out", () => {
    expect(pageSrc).toContain("const feeRoom = slideRoom(), minRoom = slideRoom();");
    expect(pageSrc).toContain('const r = slideRoom({ class: "setup-grid" });');
    expect(pageSrc).toContain("fill(capBoxes, cappedIn.checked, capAmount.el, capWindow.el);");
  });
});

describe("Setup styling (style.css)", () => {
  const LIGHT = cssRule(":root");
  const start = css.indexOf("/* Setup: the cards, their reward rules"), block = css.slice(start, css.indexOf("/* Safe areas (viewport-fit=cover)")), plain = block.replace(/\/\*[\s\S]*?\*\//g, "");

  it("has the look every page has; no theme has values of its own here", () => {
    expect(pageSrc).toContain('return h("div", { class: "stack setup-page layered" },');
    expect(css).not.toMatch(/:root\[data-theme="\w+"\][^{}]*\.setup-page/);
  });
  it.each(THEME_RULES)("%s: words reach 4.5:1 on what they stand on, edges and rails 3:1", (theme, tokens) => {
    const scoped = onStrongPage(theme, tokens), panel = scoped("panel"), quiet = mix(scoped("off-bg"), 55, panel);
    for (const [words, on] of [["muted", "panel"], ["muted", "off-bg"], ["late-text", "late-bg"], ["late-text", "panel"], ["due-text", "due-bg"], ["due-text", "panel"], ["clear-text", "clear-bg"], ["clear-text", "panel"], ["spend-text", "spend-bg"], ["spend-text", "panel"], ["reward-text", "reward-bg"], ["reward-text", "panel"],
      ["text", "late-bg"], ["text", "due-bg"], ["text", "clear-bg"], ["accent-text", "accent"], ["danger-cta-text", "danger-cta"]] as const) expect(contrast(scoped(words), scoped(on)), `${words} on ${on}`).toBeGreaterThanOrEqual(4.5);
    for (const words of ["muted", "late-text", "due-text", "clear-text"]) expect(contrast(scoped(words), quiet), `${words} beside the buttons`).toBeGreaterThanOrEqual(4.5);
    for (const rail of ["accent", "reward", "due", "clear", "late"]) expect(contrast(scoped(rail), panel), `${rail} rail`).toBeGreaterThanOrEqual(3);
    for (const edge of [scoped("danger-cta"), scoped("muted"), mix(scoped("muted"), 65, panel)]) expect(contrast(edge, quiet), "a button").toBeGreaterThanOrEqual(3);
  });
  it("light mode is stronger than the page was: darker hairlines and small print, a deeper shadow", () => {
    for (const [name, on] of [["border", "panel"], ["muted", "panel"], ["field-border", "bg"]] as const) expect(contrast(hex(STRONG_LIGHT, name), hex(LIGHT, on)), name).toBeGreaterThan(contrast(hex(LIGHT, name), hex(LIGHT, on)) * 1.2);
    expect(contrast(hex(STRONG_LIGHT, "muted"), hex(LIGHT, "panel"))).toBeGreaterThanOrEqual(7);
  });
  it("Save is filled only while it can be pressed, Delete is filled coral, Cancel only outlined", () => {
    expect(cssRule(".setup-page .btn.primary:disabled:not(.loading)")).toMatch(/border: 1px dashed .*background: none; color: var\(--muted\); box-shadow: none;/);
    expect(cssRule(".setup-page .setup-buttons .del-btn")).toContain("background: var(--danger-cta); color: var(--danger-cta-text);");
    expect(css).toMatch(/\.setup-page \.setup-buttons \.btn \{ min-width: [\d.]+rem; border-color: var\(--muted\); font-weight: 600; \}/);
  });
  it("the dialogs are opaque over a page dimmed and blurred to its edges, as on Budget Plotter", () => {
    const backdrop = (page: string) => cssRule(`.${page}.slip::backdrop`).trim();
    expect(backdrop("setup-page")).toBe(backdrop("budget-page").replace(/ transition:.*/, ""));
    expect(cssRule("dialog.slip")).toContain("background: var(--panel)");
    expect(css).toContain("dialog.layered::before { content: none; }"); // the washes of a layered page are not for a dialog
  });
  it("a form keeps its head and buttons in view, and the line under a box its place", () => {
    expect(cssRule(".setup-page .setup-form")).toContain("max-height: calc(100dvh - var(--top) - var(--edge) - 2px);");
    expect(cssRule(".setup-page .setup-fields")).toMatch(/min-height: 0; overflow-y: auto;.* scroll-padding-block: 2\.\d+rem 3\.\d+rem;/); // room for the label and the line under a box
    expect(cssRule(".setup-page .setup-foot")).toContain("flex: none;");
    expect(css).toMatch(/\.setup-page \.setup-slot \{ min-height: 2\.\d+rem; \}/);
  });
  it("the buttons have room around them, also under a message", () => {
    const rem = (s: string) => [...s.matchAll(/([\d.]+)rem/g)].map((m) => Number(m[1])), pad = (sel: string) => rem(/padding: ([^;]+);/.exec(cssRule(sel))![1]!);
    const [top, side, bottom] = pad(".setup-page .setup-foot");
    expect([top! >= 0.9, side! >= 1.25, bottom! >= 1]).toEqual([true, true, true]);
    expect(pad(".setup-page .setup-fields")[2]).toBeGreaterThanOrEqual(0.8); // between the last message and the line above the buttons
    const slot = rem(/\.setup-page \.setup-slot \{ min-height: ([^;]+);/.exec(css)![1]!)[0]!, message = 0.85 * 1.35 + 2 * 0.2 + 0.1 + 2 / 15; // its line, padding, margin and edge
    expect(slot - message).toBeGreaterThanOrEqual(0.5); // and between a message and the next label
    expect(css).toMatch(/\.setup-page \.slip-card \{ gap: \.95rem; padding: 1\.15rem 1\.25rem 1\.25rem 1\.4rem; \} \.setup-page \.slip-card \.setup-buttons \{ margin-top: \.35rem; \}/);
    expect(cssRule(".setup-page.setup-sheet")).toContain("--edge: 1.25rem;");
  });
  it("a suggestion list is not cut off where the form scrolls, and the lists open under their box when they fit", () => {
    expect(plain).toMatch(/@supports \(anchor-scope: --setup-box\) \{\s*\.setup-page \.combo \{ anchor-name: --setup-box; anchor-scope: --setup-box; \}\s*\.setup-page \.combo-list \{ position: fixed;/);
    expect(plain).toContain(".setup-page select::picker(select) { position-try-order: normal; }");
    expect(plain).not.toMatch(/appearance/); // no look of its own: the shared one
  });
  it("in the form for a merchant a list lies over nothing: it is short and has a place of its own, on every width", () => {
    const rules = [...plain.matchAll(/\.setup-page \.setup-merchant \.combo-list \{([^}]*)\}/g)].map((m) => m[1]!);
    expect(rules).toHaveLength(2); // the one for all, then the height on a phone
    expect(rules[0]).toMatch(/position: static; width: auto; /);
    expect(rules[1]!.trim()).toBe("max-height: 8rem;"); // it stays in its place there too
    const rem = rules.map((r) => Number(/max-height: ([\d.]+)rem;/.exec(r)![1])), row = [37 / 15, 44 / 15]; // a line of it with a mouse, and to be touched
    rem.forEach((high, i) => { expect(high / row[i]!, `list ${i}`).toBeGreaterThan(2.3); expect(high / row[i]!, `list ${i}`).toBeLessThan(2.9); }); // two lines and part of the third: there is more
    expect(plain.indexOf(".setup-page .setup-merchant .combo-list {")).toBeGreaterThan(plain.indexOf(".setup-page .combo-list { position: fixed;")); // after the one it changes
  });
  it("the box that asks for a new category stays in view with the buttons, outside of the part that scrolls and has the lists", () => {
    expect(pageSrc).toContain('h("div", { class: "setup-fields" }, f.fields), f.last ?? null,');
    expect(pageSrc).toContain("last: makeRoom.el,");
    expect(plain).toContain(".setup-page .setup-form > .slide { flex: none; }");
  });
  it("on a phone the button of a list stays at the end of its heading; how many there are goes under the name where both do not fit", () => {
    expect(plain).toMatch(/@media \(max-width: 640px\) \{[\s\S]*?\.setup-page \.setup-heading \{ flex: 1 1 0; \}/);
  });
  it("the names of the facts are hidden only where the headings stand in for them", () => {
    expect(media("(min-width: 901px)")).toMatch(/cycle/); // Overview's comes first
    expect(plain).toMatch(/@media \(min-width: 901px\) \{ \.setup-page \.setup-facts dt \{ position: absolute; [^}]*clip-path: inset\(50%\);/);
    expect(plain).toMatch(/@media \(max-width: 900px\) \{\s*\.setup-page \.setup-cols \{ display: none; \}/);
  });
  it("moves by the shared tokens only, ease-out, and not at all with reduced motion", () => {
    const moves = [...plain.matchAll(/(?:transition|animation): ([^;}]+)/g)].map((m) => m[1]!.trim()).filter((m) => m !== "none");
    expect(moves.length).toBeGreaterThan(3);
    for (const move of moves) for (const part of move.split(", ")) expect(part).toMatch(/^[a-z-]+ var\(--motion-(fast|base|slow)\)( backwards)?$/);
    expect(plain).toContain("@media (prefers-reduced-motion: reduce) { .setup-page.slip::backdrop { transition: none; } }"); // `*` does not reach it
    expect(plain).not.toMatch(/gradient|url\(|@keyframes|cursor: (?!pointer|not-allowed)/);
  });
  it("keeps its rules to itself", () => {
    const parts = [...plain.matchAll(/[^{};]+(?=\{)/g)].map((m) => m[0].trim()).filter((s) => !s.startsWith("@")).flatMap((s) => s.split(/,(?![^(]*\))/)).map((s) => s.trim());
    expect(parts.length).toBeGreaterThan(80);
    for (const part of parts) expect(part).toMatch(/^(?:dialog)?\.setup-page\b/);
  });
});
