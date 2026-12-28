/// <reference types="vite/client" />
import { describe, expect, it, vi } from "vitest";
import { contrast, css, hex, media, mix, rule as cssRule } from "./cssTestUtil";
import { all, type El, h, press, tags, text } from "./fakeEl";
import pageSrc from "./pages/setup.ts?raw";
import {
  activeCount, ALL_SET, byPrecedence, cardList, coveragePanel, deleteCardCopy, deleteRuleCopy, deleteView, FOUND_SHOWN, type Health, healthPanel, isBaseCheckOf, nameList,
  ruleList, setupCoverage, type Suggestion,
} from "./setupView";
import type { Card, DqResult, Rule } from "./types";
import uiSrc from "./ui.ts?raw";

const EMI = { processing_fee_bps: 0, processing_fee_min_paise: 0, processing_fee_flat_paise: 19_900, interest_rate_bps_annual: 1500, allowed_tenures_months: [3, 6, 12] }, NO_EMI = { ...EMI, processing_fee_flat_paise: 0, interest_rate_bps_annual: 0, allowed_tenures_months: [] };
const card = (id: string, o: Partial<Card> = {}) => ({ card_id: id, display_name: `Card ${id}`, cycle_start_day: 20, due_days_after_cycle_end: 20, emi: EMI, is_active: true, credit_limit_paise: 10_000_000, ...o }) as Card;
const rule = (id: string, card_id: string, o: Partial<Rule> = {}) => ({ rule_id: id, card_id, rule_name: `Rule ${id}`, match_type: "MERCHANT", match_value: "MYNTRA", priority: 30, reward_rate_bps: 750, is_excluded: false,
  min_txn_paise: 0, is_capped: false, cap_amount_paise: null, cap_window_type: "NONE", cap_group: null, is_active: true, mcc_code: null, ...o }) as Rule;
const base = (id: string, card_id: string, o: Partial<Rule> = {}) => rule(id, card_id, { match_type: "DEFAULT", match_value: null, priority: 100, reward_rate_bps: 100, ...o });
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
  it("names the card of a rule only when there is more than one card", () => {
    const heads = (cards: Card[]) => tags(cls(ruleList<El>(h, [rule("x", "a")], cards, menu), "setup-cols")[0]!, "span").map(text);
    expect([heads([card("a")]), heads([card("a"), card("b")])]).toEqual([["Applies to", "Reward", "Cap"], ["Applies to", "Card", "Reward", "Cap"]]);
    expect(facts(rows(ruleList<El>(h, [rule("x", "b")], [card("a"), card("b")], menu))[0]!)[1]).toEqual(["Card", "Card b"]);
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

describe("System Health on this page", () => {
  const run = (status: string): Health["run"] => ({ run_id: "r", status, started_at: "2026-12-27T08:00:00", finished_at: "2026-12-27T08:00:05", error_message: null });
  const check = (check_name: string, detail: string, severity: DqResult["severity"] = "WARN") => ({ check_name, detail, severity, passed: false, failed_rows: 1 }) as DqResult;
  const mcc = check("UNMAPPED_MERCHANT_RATE", "txn_mcc_contradicts_rule=1; mcc_mismatch=5999|5311|MYNTRA"), rejects = check("SILVER_REJECTS", "PARSE_ERROR=2"), dupes = check("DUPLICATE_TXN", "duplicate_row_hash=1", "ERROR");
  const health = (o: Partial<Health>): Health => ({ run: run("SUCCESS"), failing: [], warnings: [], ...o }), warn = (...checks: DqResult[]) => checks.map((c) => ({ check: c, mismatches: [] }));
  const show = (x: Health | null, others = 0) => healthPanel<El>(h, x, others, () => {});
  const look = (x: Health | null, others = 0) => { const p = show(x, others); return [String(p.attrs.class).replace("panel setup-health", "").trim(), cls(p, "tone-badge").map(text).join(), tags(p, "p").filter((q) => q.attrs.class !== "muted").map(text).join(" | ")]; };

  it("says how the last update went, in the colour of it", () => {
    expect(look(health({}))).toEqual(["tone-clear", "All good", "Every check on your data passed."]);
    expect(look(health({ run: run("WARN") }))).toEqual(["tone-clear", "All good", "No active warnings."]); // all dismissed
    expect(look(health({ run: run("FAILED") }))).toEqual(["tone-late", "Update failed", "Your figures could not be updated. They are from the last update that worked."]);
    expect(look(health({ run: null }))).toEqual(["", "", "Nothing to check yet. Add a transaction and the checks run by themselves."]);
    expect(look(null)).toEqual(["", "", "The latest checks could not be read. Open System Health to try again."]);
    expect(text(show(health({})))).toMatch(/Updated 27 Dec 2026, \d\d:\d\d/);
  });
  it("names what was found, two at most, in plain words", () => {
    const found = (x: Health) => cls(show(x), "setup-found").flatMap((ul) => tags(ul, "li").map(text));
    expect(look(health({ run: run("WARN"), warnings: warn(mcc) }))).toEqual(["tone-due", "1 Warning", ""]);
    expect(found(health({ run: run("WARN"), warnings: warn(mcc) }))).toEqual(["Merchant category codes (MCC)1 purchase has an MCC that is not on the merchant's reward rule."]);
    const bad = health({ run: run("DQ_FAILED"), failing: [dupes], warnings: warn(mcc, rejects) });
    expect(look(bad)).toEqual(["tone-late", "Needs attention", "And 1 more."]);
    expect([found(bad).length, found(bad)[0]!.startsWith("Duplicate entries")]).toEqual([FOUND_SHOWN, true]); // errors first
  });
  it("waits for no more than it needs, and shows the page when the checks cannot be read (page source)", () => {
    expect(pageSrc).toContain("w.check_name === MCC_CHECK) && latestUpdate.log(uid).length > 0;");
    expect(pageSrc).toContain("  } catch { return null; }\n}");
    expect(pageSrc).toContain("api.configChecks(uid).catch(() => [] as ConfigCheck[]), readHealth(uid)]);");
  });
  it("counts the setup checks the panel beside it does not name, and has one way on", () => {
    expect([look(health({}), 1)[2], look(health({}), 3)[2]]).toEqual(["Every check on your data passed. | 1 setup check to review.", "Every check on your data passed. | 3 setup checks to review."]);
    const open = vi.fn(); press(healthPanel<El>(h, null, 0, open), "Open System Health");
    expect(open).toHaveBeenCalledOnce();
    expect(pageSrc).toContain("setupChecks.active(uid, checks).filter((c) => c.code !== NO_BASE_CHECK).length");
    expect(css).toContain(".content:has(> .setup-page) ~ .foot { display: none; }"); // the same link at the foot of the page would say it twice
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
    for (const kind of ["Card", "Rule"]) {
      const start = pageSrc.indexOf(`async function delete${kind}(`), fn = pageSrc.slice(start, pageSrc.indexOf("\n}\n", start));
      expect(fn.split("\n")[1], kind).toMatch(/^  if \(!\(await askDelete\(.+\)\)\) return;$/); // first of all, and nothing goes on without a yes
      expect(fn.split(`api.delete${kind}(`)).toHaveLength(2);
    }
  });
});

describe("the dialogs (source text)", () => {
  it("a click next to a form keeps what was typed; next to the question it means no", () => {
    expect(uiSrc).toContain("closed: () => void, beside = true): void {");
    expect(uiSrc).toContain('if (beside) dlg.addEventListener("click", (e) => { if (e.target === dlg) close(); });');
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
  const LIGHT = cssRule(":root"), DARK = cssRule(':root[data-theme="dark"]'), own = cssRule(':root:not([data-theme="dark"]) .setup-page');
  const start = css.indexOf("/* Setup: the cards, their reward rules"), block = css.slice(start, css.indexOf("/* Safe areas (viewport-fit=cover)")), plain = block.replace(/\/\*[\s\S]*?\*\//g, "");

  it("light mode has the very values Rewards has; dark mode none of its own", () => {
    const rewards = cssRule(':root:not([data-theme="dark"]) .rewards-page'), values = (s: string) => new Map([...s.matchAll(/--([\w-]+): ([^;]+);/g)].map((m) => [m[1]!, m[2]!]));
    expect(values(own).size).toBeGreaterThan(14);
    for (const [name, value] of values(own)) expect(values(rewards).get(name), name).toBe(value);
    expect(css).not.toMatch(/:root\[data-theme="dark"\] [^{]*\.setup-page/);
  });
  it.each([["light", LIGHT], ["dark", DARK]])("%s: words reach 4.5:1 on what they stand on, edges and rails 3:1", (theme, tokens) => {
    const scoped = (name: string) => (theme === "light" && own.includes(`--${name}:`) ? hex(own, name) : hex(tokens, name)), panel = scoped("panel"), quiet = mix(scoped("off-bg"), 55, panel);
    for (const [words, on] of [["muted", "panel"], ["muted", "off-bg"], ["late-text", "late-bg"], ["late-text", "panel"], ["due-text", "due-bg"], ["due-text", "panel"], ["clear-text", "clear-bg"], ["clear-text", "panel"], ["spend-text", "spend-bg"], ["spend-text", "panel"], ["reward-text", "reward-bg"], ["reward-text", "panel"],
      ["text", "late-bg"], ["text", "due-bg"], ["text", "clear-bg"], ["accent-text", "accent"], ["danger-cta-text", "danger-cta"]] as const) expect(contrast(scoped(words), scoped(on)), `${words} on ${on}`).toBeGreaterThanOrEqual(4.5);
    for (const words of ["muted", "late-text", "due-text", "clear-text"]) expect(contrast(scoped(words), quiet), `${words} beside the buttons`).toBeGreaterThanOrEqual(4.5);
    for (const rail of ["accent", "reward", "due", "clear", "late"]) expect(contrast(scoped(rail), panel), `${rail} rail`).toBeGreaterThanOrEqual(3);
    for (const edge of [scoped("danger-cta"), scoped("muted"), mix(scoped("muted"), 65, panel)]) expect(contrast(edge, quiet), "a button").toBeGreaterThanOrEqual(3);
  });
  it("light mode is stronger than the page was: darker hairlines and small print, a deeper shadow", () => {
    for (const [name, on] of [["border", "panel"], ["muted", "panel"], ["field-border", "bg"]] as const) expect(contrast(hex(own, name), hex(LIGHT, on)), name).toBeGreaterThan(contrast(hex(LIGHT, name), hex(LIGHT, on)) * 1.2);
    expect(contrast(hex(own, "muted"), hex(LIGHT, "panel"))).toBeGreaterThanOrEqual(7);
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
    expect(plain).toContain("dialog.setup-page::before { content: none; }"); // the washes of a layered page are not for a dialog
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
    for (const part of parts) expect(part).toMatch(/^(?:(?::root:not\(\[data-theme="dark"\]\) |dialog)?\.setup-page\b|\.content:has\(> \.setup-page\) ~ \.foot$)/);
  });
});
