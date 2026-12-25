import { afterEach, describe, expect, it, vi } from "vitest";
import { api, READ_TIMEOUT_MS, TimeoutError } from "./api";
import {
  categoryLabel, confidenceText, FUTURE_ROWS_NOTE, headline, merchantLabel, noteText, savingsText, stateBanner, TARGET_NEEDS_FROM,
  TARGET_UPSIDE_DOWN, TARGET_ZERO, targetText,
} from "./budgetText";
import {
  type BudgetActions, BUDGET_LIST, budgetQuery, budgetView, categoryDetail, createLatest, DETAIL_MERCHANTS, DETAIL_MONTHS, type Draft,
  MAX_TARGET_PAISE, newDraft, parseTarget, TargetHint, withCategory, withMonth, withRaisedTarget, withSuggested, withTier,
} from "./budgetView";
import { all, type El, h, press, tags, text } from "./fakeEl";
import { ParseError } from "./money";
import type { BudgetCategory, BudgetMerchant, BudgetPlan, BudgetState } from "./types";
import mainSrc from "./main.ts?raw";
import pageSrc from "./pages/budget.ts?raw";
import css from "./style.css?raw";

const MONTHS = ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];
const RANGE = { min_paise: 4_000_000, max_paise: 4_500_000 };

const cat = (category: string, o: Partial<BudgetCategory> = {}): BudgetCategory => ({
  category, tier: null, suggested_tier: "LOW", median_paise: 900_000, lowest_paise: 700_000, cap_room_paise: 200_000,
  suggested_cap_paise: null, current_paise: 0, months: [{ month: "2026-11", spent_paise: 900_000 }], ...o,
});
const shop = (merchant: string, o: Partial<BudgetMerchant> = {}): BudgetMerchant => ({ merchant, category: "DINING", moved: false, spent_paise: 500_000, current_paise: 0, ...o });

/** An answer in the given state with `complete` months, as the server would shape it. */
function plan(state: BudgetState, complete: number, o: Partial<BudgetPlan> = {}): BudgetPlan {
  const used = MONTHS.slice(-Math.min(complete, 3)).slice(complete ? 0 : MONTHS.length);
  const ready = state === "READY";
  return {
    run: { status: "SUCCESS", finished_at: null }, dq_failed: false, data_state: state, as_of: "2026-12-15",
    window: { months_requested: 3, complete_months: complete, used, excluded: [] },
    months: used.map((month) => ({ month, spent_paise: 5_000_000, emi_paise: 0, fees_paise: 0, included: true })),
    current_month: { month: "2026-12", spent_paise: 7_370_500, emi_paise: 0, fees_paise: 0 },
    target: null, confidence: { level: ready ? "MEDIUM" : "LOW" },
    floor: { state: ready ? "CALIBRATED" : "NOT_ENOUGH_HISTORY", paise: ready ? 100_000 : null, months_needed: 4 },
    totals: { median_paise: used.length ? 5_000_000 : null, months_over_target: null, max_month: used.length ? { month: used.at(-1)!, spent_paise: 5_000_000 } : null },
    committed: { emi_paise: used.length ? 0 : null, fees_paise: used.length ? 0 : null },
    categories: [cat("DINING"), cat("OTHER", { suggested_tier: "MEDIUM" })], merchants: [shop("CORNER CAFE"), shop("UNKNOWN", { category: "OTHER" })],
    recommended: [{ category: "RENT", tier: "HIGH" }, { category: "DINING", tier: "LOW" }], notes: [],
    gap: { total_paise: null, covered_paise: null, remaining_uncovered_gap_paise: null, target_to_close_paise: null, culprits: [] },
    savings: { kind: "PAUSED", amount_paise: null }, ...o,
  };
}
const noHistory = () => plan("NO_HISTORY", 0, { merchants: [], current_month: { month: "2026-12", spent_paise: 0, emi_paise: 0, fees_paise: 0 },
  categories: [cat("RENT", { suggested_tier: "HIGH" }), cat("FOOD & DINING")].map((c) => ({ ...c, median_paise: null, lowest_paise: null, cap_room_paise: null, months: [] })) });
const failed = () => plan("REBUILD_FAILED", 0, { categories: [], merchants: [], current_month: { month: "2026-12", spent_paise: null, emi_paise: null, fees_paise: null } });
const over = () => plan("READY", 5, {
  target: RANGE, notes: [{ code: "HIGH_SPIKE", month: "2026-10", spent_paise: 9_000_000 }, { code: "LOW_OUTLIER", month: "2026-09", spent_paise: 120_050 }],
  categories: [cat("SHOPPING", { tier: "LOW", suggested_cap_paise: 700_000 }), cat("FUEL", { tier: "MEDIUM", suggested_tier: "MEDIUM", cap_room_paise: 50_000 }), cat("RENT", { tier: "HIGH", suggested_tier: "HIGH" })],
  gap: { total_paise: 500_000, covered_paise: 200_000, remaining_uncovered_gap_paise: 300_000, target_to_close_paise: 4_800_000,
    culprits: [{ category: "SHOPPING", median_paise: 900_000 }, { category: "FOOD & DINING", median_paise: 850_000 }] },
  savings: { kind: "OVER_BUDGET", amount_paise: 200_000 },
});

const actions = () => ({ tier: vi.fn(), applySuggested: vi.fn(), move: vi.fn(), month: vi.fn(), raise: vi.fn(), toggle: vi.fn(), details: vi.fn(), health: vi.fn() }) satisfies BudgetActions;
const view = (p: BudgetPlan, d: Draft = newDraft(), on: BudgetActions = actions()): El => budgetView<El>(h, p, d, on);
const buttons = (n: El) => tags(n, "button").map(text);
/** Everything a person can read or hear: text and spoken labels. */
const readable = (n: El) => [text(n), ...all(n, (x) => typeof x.attrs["aria-label"] === "string").map((x) => String(x.attrs["aria-label"]))].join("\n");
const pick = (n: El, label: string, value: string) =>
  (tags(n, "select").find((s) => s.attrs["aria-label"] === label)!.attrs.onchange as (e: unknown) => void)({ currentTarget: { value } });

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("exact wording", () => {
  it("no history: the banner and the confidence line", () => {
    const shown = text(view(noHistory()));
    expect(shown).toContain("No spending history yet — start with our recommended priority mapping, then adjust any category before plotting.");
    expect(shown).toContain("Confidence: Low (no complete months yet) — savings estimates stay paused until you have import history.");
  });

  it.each([[1, "1 complete month"], [2, "2 complete months"], [3, "3 complete months"]])("%i complete month(s): says how many, and never that there are none", (n, words) => {
    const p = plan("PARTIAL_WINDOW", n), shown = text(view(p));
    expect(stateBanner(p)).toBe(`Only ${words} of spending so far — savings estimates and spike calibration stay paused until you have 4. Importing older statements gets you there sooner.`);
    expect(confidenceText(p)).toBe(`Confidence: Low (${words} so far) — savings estimates stay paused until enough history is imported.`);
    expect(shown).toContain(stateBanner(p));
    expect(shown).not.toMatch(/no complete months yet|No spending history yet/);
  });

  it("enough history but too many months left out: asks to include more, not to import", () => {
    const p = plan("PARTIAL_WINDOW", 5, { window: { months_requested: 3, complete_months: 5, used: ["2026-10", "2026-11"], excluded: ["2026-07", "2026-08", "2026-09"] } });
    expect(stateBanner(p)).toBe("Only 2 complete months left in the plan after the ones you left out — savings estimates stay paused until you include more.");
    expect(confidenceText(p)).toBe("Confidence: Low (2 of 5 complete months in use) — savings estimates stay paused until you include more.");
    expect(stateBanner({ ...p, window: { ...p.window, used: [] } })).toMatch(/^No complete month is left in the plan/);
  });

  it("the low and high month notes", () => {
    expect(noteText({ code: "LOW_OUTLIER", month: "2026-09", spent_paise: 120_050 }, null)).toBe("Sep 2026 (₹1,200.50) looks unusually low — check if imports are complete.");
    expect(noteText({ code: "HIGH_SPIKE", month: "2026-10", spent_paise: 9_000_000 }, RANGE)).toBe("Oct 2026 (₹90,000.00) is noticeably above your monthly target of ₹40,000.00–₹45,000.00.");
    expect(targetText({ min_paise: 4_500_000, max_paise: 4_500_000 })).toBe("monthly target of ₹45,000.00");
    const shown = text(view(over()));
    expect(shown).toContain("is noticeably above your monthly target of");
    expect(shown).toContain("looks unusually low — check if imports are complete.");
  });

  it("names read as names, and a stored placeholder never does", () => {
    expect(["OTHER", "FOOD & DINING", "HOME_LOAN", "PET CARE (VET)", "ÉPICERIE"].map(categoryLabel)).toEqual(["Other", "Food & Dining", "Home Loan", "Pet Care (Vet)", "Épicerie"]);
    expect([merchantLabel("UNKNOWN"), merchantLabel("CORNER CAFE")]).toEqual(["No merchant name", "CORNER CAFE"]);
  });
});

describe("over budget, and what could be avoided", () => {
  it("leads with the gap, then the buckets behind it, then a conditional saving", () => {
    const shown = text(view(over()));
    const order = ["A typical month is ₹5,000.00 over your monthly target of ₹40,000.00–₹45,000.00.",
      "Biggest buckets in a typical month: Shopping (₹9,000.00), Food & Dining (₹8,500.00).",
      "Conditional: keeping to the suggested caps would avoid ₹2,000.00 of that overrun in a typical month.",
      "₹3,000.00 a month is still not covered by the suggested caps."].map((s) => shown.indexOf(s));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(shown).not.toMatch(/you (saved|will save)|savings of/i);
  });

  it("within the target, a saving is an overrun avoided, or there is none", () => {
    const base = plan("READY", 5, { target: RANGE, gap: { ...over().gap, total_paise: 0, covered_paise: 0, remaining_uncovered_gap_paise: 0, target_to_close_paise: null, culprits: [] } });
    expect(headline(base)).toBe("A typical month (₹50,000.00) fits your monthly target of ₹40,000.00–₹45,000.00.");
    expect(savingsText({ ...base, savings: { kind: "AVOIDED_OVERRUN", amount_paise: 200_000 } }))
      .toBe("Conditional: staying at a typical month would avoid an overrun like the one in Nov 2026 (₹2,000.00 over).");
    expect(savingsText({ ...base, savings: { kind: "WITHIN_TARGET", amount_paise: null } })).toBe("No month in the window went over, so there is no overrun to avoid.");
  });

  it("paused savings read Paused, never ₹0", () => {
    for (const p of [noHistory(), plan("PARTIAL_WINDOW", 2), failed()]) {
      expect(savingsText(p)).toBeNull();
      expect(text(view(p))).not.toContain("₹0.00");
    }
    expect(text(view(plan("PARTIAL_WINDOW", 2)))).toContain("Savings estimatePaused");
    const none = { ...over(), savings: { kind: "OVER_BUDGET" as const, amount_paise: null } };
    expect(savingsText(none)).toBe("No cap is suggested: your Low categories are already at their lowest month.");
    expect(savingsText({ ...none, categories: [cat("FUEL")] })).toMatch(/^No cap is suggested yet\. Set a category to Low/);
  });
});

describe("what each state shows", () => {
  const states: [string, () => BudgetPlan][] = [["NO_HISTORY", noHistory], ["PARTIAL_WINDOW", () => plan("PARTIAL_WINDOW", 2)], ["READY", over], ["REBUILD_FAILED", failed]];

  it.each(states)("%s: no ids, codes, field names or raw category names", (_, make) => {
    const p = make();
    const seen = [readable(view(p)), ...p.categories.map((c) => readable(categoryDetail<El>(h, c, p.merchants)))].join("\n");
    expect(seen).not.toMatch(/[a-z0-9]_[a-z0-9]/i);
    expect(seen).not.toMatch(/\b(OTHER|UNKNOWN|READY|HIGH|MEDIUM|LOW|PAUSED|null|undefined|NaN|paise)\b/);
    expect(seen).not.toMatch(/\b2026-\d\d\b/);
  });

  it("NO_HISTORY: priorities can be set; there is nothing to leave out, cap, raise or look into", () => {
    expect(buttons(view(noHistory()))).toEqual(["Apply suggested tiers"]);
    expect(tags(view(noHistory()), "select")).toHaveLength(2);
  });

  it("PARTIAL_WINDOW: months and details, but no caps and no raised target", () => {
    expect(buttons(view(plan("PARTIAL_WINDOW", 2)))).toEqual(["Leave out", "Leave out", "Apply suggested tiers", "Details", "Details"]);
  });

  it("READY and over: the ways to close the gap; the suggestions button is gone once every tier is set", () => {
    expect(buttons(view(over()))).toEqual(["Cap Fuel (up to ₹500.00)", "Raise target to ₹48,000.00", "Leave out", "Leave out", "Leave out", "Details", "Details", "Details"]);
    const closed = over();
    closed.gap = { ...closed.gap, remaining_uncovered_gap_paise: 0, target_to_close_paise: null };
    expect(buttons(view(closed)).filter((b) => /Cap|Raise/.test(b))).toEqual([]);
  });

  it("REBUILD_FAILED: only what happened and where to look, and not that there is no history", () => {
    const shown = view(failed());
    expect(buttons(shown)).toEqual(["Open System Health"]);
    expect(shown.attrs.role).toBe("alert");
    expect(text(shown)).toBe("Your last update did not finish, so there are no reliable figures to plan from.How to fix: Try your last change again. If it keeps failing, open System Health.Open System Health");
  });

  it("EMIs and fees are listed without a priority", () => {
    const shown = view(plan("READY", 5, { categories: [], merchants: [], committed: { emi_paise: 400_000, fees_paise: 0 } }));
    expect(text(shown)).toContain("EMI instalments (already committed)₹4,000.00 in a typical month");
    expect(text(shown)).not.toContain("Card fees (");
    expect(tags(shown, "select")).toEqual([]);
  });

  it("shows the unfinished month apart, and leaves out only when told", () => {
    const p = plan("READY", 5), on = actions();
    p.months[0]!.included = false;
    const shown = view(p, newDraft(), on);
    expect(text(shown)).toContain("Dec 2026 so far: ₹73,705.00. It is not over yet, so the plan does not use it.");
    expect(on.month).not.toHaveBeenCalled();
    press(shown, "Include");
    press(shown, "Leave out");
    expect(on.month.mock.calls).toEqual([["2026-09", true], ["2026-10", false]]);
  });
});

describe("controls", () => {
  it("each one asks for exactly its own change", () => {
    const on = actions(), shown = view(over(), newDraft(), on);
    pick(shown, "Priority of Shopping", "HIGH");
    pick(shown, "Category of CORNER CAFE", "RENT");
    press(shown, "Cap Fuel (up to ₹500.00)");
    press(shown, "Raise target to ₹48,000.00");
    press(shown, "Details");
    expect(on.tier.mock.calls).toEqual([["SHOPPING", "HIGH"], ["FUEL", "LOW"]]);
    expect(on.move.mock.calls).toEqual([["CORNER CAFE", "RENT"]]);
    expect(on.raise.mock.calls).toEqual([[4_800_000]]);
    expect(on.details.mock.calls[0]![0]).toMatchObject({ category: "SHOPPING" });
  });

  it("exactly three priorities, and none chosen to begin with", () => {
    const first = tags(view(plan("READY", 5)), "select")[0]!;
    expect(tags(first, "option").map(text)).toEqual(["No priority", "High", "Medium", "Low"]);
    expect(tags(first, "option").filter((o) => o.attrs.selected).map(text)).toEqual(["No priority"]);
  });

  it("says what the priorities mean under the heading, not in the options", () => {
    expect(text(view(plan("READY", 5)))).toContain(
      "Categories and prioritiesApply suggested tiersPriority order: High – Protected from reductions · Medium – Requires user review · Low – Trim first");
  });

  it("how it is worked out starts collapsed", () => {
    const [how, ...others] = tags(view(over()), "details");
    expect(others).toEqual([]);
    expect(text(tags(how!, "summary")[0]!)).toBe("How this is worked out");
    expect(how!.attrs.open).toBeUndefined();
  });

  it("a merchant shows its recorded category, and the plan's own once moved", () => {
    const chosen = (p: BudgetPlan) => tags(tags(view(p), "select").at(-1)!, "option").filter((o) => o.attrs.selected).map(text);
    expect(chosen(plan("READY", 5, { merchants: [shop("CAFE", { category: "OTHER" })] }))).toEqual(["As recorded: Other"]);
    expect(chosen(plan("READY", 5, { merchants: [shop("CAFE", { category: "RENT", moved: true })] }))).toEqual(["Rent"]);
  });

  it("Show more and Show less, only when there is more", () => {
    const many = plan("READY", 5, { categories: Array.from({ length: BUDGET_LIST + 2 }, (_, i) => cat(`GROUP ${i}`)), merchants: [] });
    const rows = (d: Draft) => tags(view(many, d), "li").filter((li) => String(li.attrs.class).includes("budget-row")).length;
    const on = actions(), open = { ...newDraft(), open: { categories: true, merchants: false } };
    expect([rows(newDraft()), rows(open)]).toEqual([BUDGET_LIST, BUDGET_LIST + 2]);
    press(view(many, newDraft(), on), "Show more");
    press(view(many, open, on), "Show less");
    expect(on.toggle.mock.calls).toEqual([["categories"], ["categories"]]);
    expect(buttons(view(plan("READY", 5))).filter((b) => b.startsWith("Show"))).toEqual([]);
  });
});

describe("details dialog", () => {
  it("stays short whatever the category holds: 6 months, 5 merchants, nothing to expand", () => {
    const c = cat("DINING", { suggested_cap_paise: 700_000, months: Array.from({ length: 12 }, (_, i) => ({ month: `2026-${String(i + 1).padStart(2, "0")}`, spent_paise: 100 })) });
    const body = categoryDetail<El>(h, c, [shop("ELSEWHERE", { category: "RENT" }), ...Array.from({ length: 9 }, (_, i) => shop(`CAFE ${i}`))]);
    expect(tags(body, "ul").map((u) => tags(u, "li").length)).toEqual([DETAIL_MONTHS, DETAIL_MERCHANTS]);
    expect(text(body)).toContain("and 4 more");
    expect(text(body)).not.toContain("ELSEWHERE");
    expect([DETAIL_MONTHS, DETAIL_MERCHANTS]).toEqual([6, 5]);
    expect([...tags(body, "details"), ...tags(body, "button")]).toEqual([]);
  });

  it("does not scroll, and gives the focus back to its button", () => {
    const rules = css.split("\n").filter((l) => /budget-(detail|columns|name)/.test(l)).join("\n");
    expect(rules).toContain("text-overflow: ellipsis");
    expect(rules).not.toMatch(/overflow(-y)?:\s*(auto|scroll)|max-height/);
    expect(pageSrc).toMatch(/addEventListener\("close", \(\) => focusOn\(`details:\$\{c\.category\}`\)\)/);
  });
});

describe("the draft", () => {
  it("suggestions fill the gaps and never replace the user's own pick", () => {
    const d = withSuggested(withTier(newDraft(), "DINING", "HIGH"), [cat("DINING"), cat("FUEL", { suggested_tier: "MEDIUM" }), cat("MYSTERY", { suggested_tier: null })]);
    expect(d.tiers).toEqual({ DINING: "HIGH", FUEL: "MEDIUM" });
    expect(withTier(d, "DINING", "").tiers).toEqual({ FUEL: "MEDIUM" });
  });

  it("merchants and months go in and out again", () => {
    const d = withCategory(withMonth(withMonth(newDraft(), "2026-10", false), "2026-08", false), "CAFE", "DINING");
    expect([d.excluded, d.moved]).toEqual([["2026-08", "2026-10"], { CAFE: "DINING" }]);
    const back = withCategory(withMonth(d, "2026-10", true), "CAFE", "");
    expect([back.excluded, back.moved]).toEqual([["2026-08"], {}]);
  });

  it("reads the target boxes", () => {
    expect(parseTarget(" ", "")).toBeNull();
    expect(parseTarget("40,000", "₹45,000.50")).toEqual({ min_paise: 4_000_000, max_paise: 4_500_050 });
    for (const [a, b] of [["50000", "40000"], ["0", "40000"], ["40000", "0"], ["abc", ""], ["", "abc"]] as const) expect(() => parseTarget(a, b)).toThrow(ParseError);
  });
});

describe("a single target, or a range", () => {
  const ONE = { min_paise: 4_000_000, max_paise: null };
  const refusal = (from: string, to: string): unknown => {
    try { parseTarget(from, to); } catch (e) { return e; }
    return null;
  };

  it("“from” alone is one amount: no upper end is made up or sent", async () => {
    expect(parseTarget("40000", "  ")).toEqual(ONE);
    expect(parseTarget("40000", "40,000.00")).toEqual(ONE);
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => { urls.push(url); return Response.json(plan("READY", 5)); }));
    await api.budgetPlan("u1", budgetQuery({ ...newDraft(), target: ONE }));
    expect(urls[0]).toMatch(/\/budget-plan\?target_min=4000000&months=3$/);
  });

  it("“to” below “from” is an error, with no swapping", () => {
    const why = refusal("45000", "40000");
    expect(why).toBeInstanceOf(ParseError);
    expect(why).not.toBeInstanceOf(TargetHint);
    expect((why as Error).message).toBe(TARGET_UPSIDE_DOWN);
    expect((refusal("0", "") as Error).message).toBe(TARGET_ZERO);
  });

  it("“to” on its own is a hint asking for the starting target", () => {
    for (const to of ["45000", "0"]) {
      const why = refusal("  ", to);
      expect(why).toBeInstanceOf(TargetHint);
      expect((why as Error).message).toBe(TARGET_NEEDS_FROM);
    }
    expect(TARGET_NEEDS_FROM).toBe("Enter a starting target in “Monthly target from ₹” first.");
  });

  it("reads as one amount wherever it is shown, never as a range", () => {
    expect(targetText(ONE)).toBe("monthly target of ₹40,000.00");
    expect(noteText({ code: "HIGH_SPIKE", month: "2026-10", spent_paise: 9_000_000 }, ONE)).toBe("Oct 2026 (₹90,000.00) is noticeably above your monthly target of ₹40,000.00.");
    const p = { ...over(), target: ONE };
    expect(headline(p)).toBe("A typical month is ₹5,000.00 over your monthly target of ₹40,000.00.");
    expect(text(view(p))).not.toContain(".00–");
  });

  it("raising a single target replaces it and leaves “to” blank; raising a range moves its upper end", () => {
    expect(withRaisedTarget({ ...newDraft(), target: ONE, min: "40000" }, 4_800_050))
      .toMatchObject({ min: "48000.50", max: "", target: { min_paise: 4_800_050, max_paise: null } });
    expect(withRaisedTarget({ ...newDraft(), target: RANGE }, 4_800_050))
      .toMatchObject({ min: "40000", max: "48000.50", target: { min_paise: 4_000_000, max_paise: 4_800_050 } });
  });

  // the server's limit and its words: tests/test_budget_advisor.py holds the two sides together
  it("can be 10^13 paise at either end", () => {
    expect(MAX_TARGET_PAISE).toBe(10_000_000_000_000);
    expect(parseTarget("100000000000", "")).toEqual({ min_paise: MAX_TARGET_PAISE, max_paise: null });
    expect(parseTarget("40000", "₹1,00,00,00,00,000.00")).toEqual({ min_paise: 4_000_000, max_paise: MAX_TARGET_PAISE });
    expect(parseTarget("100000000000", "100000000000")).toEqual({ min_paise: MAX_TARGET_PAISE, max_paise: null });
  });

  it.each([
    ["100000000000.01", ""], ["40000", "100000000000.01"], ["100000000000", "100000000000.01"], ["100000000000.01", "100000000000.02"],
    ["100000000000.01", "40000"], // raising “to”, as for a range upside down, would not help
    ["", "100000000000.01"], // no “from” would make this one right
    ["90071992547409.91", ""], // the most that could be typed before
  ])("one paisa more is an error, not a hint: %j to %j", (from, to) => {
    const why = refusal(from, to);
    expect(why).toBeInstanceOf(ParseError);
    expect(why).not.toBeInstanceOf(TargetHint);
    expect((why as Error).message).toBe("That monthly target is too large.");
  });

  it("is never offered to be raised above that", () => {
    const raise = (target_to_close_paise: number) =>
      buttons(view({ ...over(), gap: { ...over().gap, target_to_close_paise } })).filter((b) => b.startsWith("Raise"));
    expect(raise(MAX_TARGET_PAISE)).toEqual(["Raise target to ₹1,00,00,00,00,000.00"]);
    expect(raise(MAX_TARGET_PAISE + 1)).toEqual([]);
  });

  it("the page marks “to” optional, and a hint does not mark the boxes as wrong (source text)", () => {
    expect(pageSrc).toContain('field("to ₹ (optional)", max)');
    expect(pageSrc).toContain("showProblem(e.message, e instanceof TargetHint)");
    expect(pageSrc).toContain('problem.className = hint ? "muted" : "field-error";');
    expect(pageSrc).toContain('if (wrong && !hint) el.setAttribute("aria-invalid", "true")');
  });
});

describe("asking for a plan", () => {
  it("sends the choices as one read, and leaves out what is not set", async () => {
    const urls: string[] = [], methods: (string | undefined)[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { urls.push(url); methods.push(init?.method); return Response.json(plan("READY", 5)); }));
    await api.budgetPlan("my user", budgetQuery(newDraft()));
    await api.budgetPlan("u1", budgetQuery({ ...newDraft(), target: RANGE, months: 6, tiers: { "FOOD & DINING": "LOW" }, moved: { "A=B?": "RENT" }, excluded: ["2026-08", "2026-10"] }));
    expect(urls[0]).toMatch(/\/users\/my%20user\/budget-plan\?months=3$/);
    const sent = new URL(urls[1]!).searchParams;
    expect(Object.fromEntries(sent)).toEqual({ target_min: "4000000", target_max: "4500000", months: "6", exclude_months: "2026-08,2026-10",
      priority_overrides: '{"FOOD & DINING":"LOW"}', category_overrides: '{"A=B?":"RENT"}' });
    expect(methods).toEqual(["GET", "GET"]);
  });

  it("gives up after the usual 30 s of a read", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    })));
    const pending = api.budgetPlan("u1", budgetQuery(newDraft())).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
    expect(await pending).toBeInstanceOf(TimeoutError);
    expect(READ_TIMEOUT_MS).toBe(30_000);
  });

  it("an answer, or a failure, that was overtaken is dropped", async () => {
    const latest = createLatest(), done = vi.fn(), fail = vi.fn();
    const waiting: { ok: (v: string) => void; no: (e: unknown) => void }[] = [];
    const ask = () => latest(() => new Promise<string>((ok, no) => { waiting.push({ ok, no }); }), done, fail);
    const runs = [ask(), ask(), ask()];
    waiting[2]!.ok("third");
    waiting[0]!.ok("first");
    waiting[1]!.no(new Error("second"));
    await Promise.all(runs);
    expect(done.mock.calls).toEqual([["third"]]);
    expect(fail).not.toHaveBeenCalled();
    const last = ask();
    waiting[3]!.no(new Error("down"));
    await last;
    expect(fail).toHaveBeenCalledTimes(1);
  });
});

describe("the page and its tab (source text: there is no DOM here)", () => {
  it("is a tab of its own", () => {
    expect(mainSrc).toContain('["budget", "Budget Plotter", renderBudget]');
  });

  it("says under the title that future-dated rows wait for their date", () => {
    expect(FUTURE_ROWS_NOTE).toBe("Future-dated transactions are excluded until their date.");
    expect(pageSrc).toContain('h("p", { class: "muted" }, CALENDAR_NOTE),\n      h("p", { class: "muted" }, FUTURE_ROWS_NOTE)),');
  });

  it("only ever reads the plan, retries in place, and is not a form", () => {
    expect([...pageSrc.matchAll(/\bapi\.(\w+)/g)].map((m) => m[1])).toEqual(["budgetPlan"]);
    expect(pageSrc).toContain('loadError<HTMLElement>(h, "The budget plan", e, load)');
    expect(pageSrc).not.toMatch(/h\("form"|localStorage|sessionStorage|afterWrite/);
    expect(pageSrc).toContain("CALENDAR_NOTE");
  });
});
