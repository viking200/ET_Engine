import { afterEach, describe, expect, it, vi } from "vitest";
import { api, READ_TIMEOUT_MS, TimeoutError } from "./api";
import {
  APPLY_NOTE, categoryLabel, confidenceText, FUTURE_ROWS_NOTE, headline, HOW_IT_WORKS, merchantLabel, merchantSpend, monthsUsed, noteText, savingsText,
  stateBanner, TARGET_NEEDS_FROM, TARGET_TOO_LARGE, TARGET_UPSIDE_DOWN, TARGET_ZERO, targetText, toHint, typicalNote, uncoveredText,
} from "./budgetText";
import {
  type BudgetActions, BUDGET_LIST, budgetQuery, budgetView, categoryDetail, createLatest, DETAIL_MERCHANTS, DETAIL_MONTHS, DETAIL_TITLE, detailTone, type Draft,
  fromAmount, MAX_TARGET_PAISE, newDraft, parseTarget, TargetHint, targetProblem, toExample, withCategory, withMonth, withRaisedTarget, withSuggested, withTier,
} from "./budgetView";
import { all, type El, h, press, tags, text } from "./fakeEl";
import { ParseError } from "./money";
import { AMOUNT_NUMBERS_ONLY } from "./numericInput";
import { contrast, hex, media, mix, onStrongPage, rule, ruleIn, STRONG_LIGHT, THEME_RULES } from "./cssTestUtil";
import type { BudgetCategory, BudgetMerchant, BudgetPlan, BudgetState } from "./types";
import { missingRoom } from "./selectKeys";
import mainSrc from "./main.ts?raw";
import uiSrc from "./ui.ts?raw";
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
    expect([merchantLabel("UNKNOWN"), merchantLabel("CORNER CAFE")]).toEqual(["No merchant name", "Corner Cafe"]);
    expect(["BIGBASKET", "Swiggy", "KFC", "7-ELEVEN"].map(merchantLabel)).toEqual(["Bigbasket", "Swiggy", "KFC", "7-Eleven"]); // as on the other pages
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

  it("priorities that are only suggested do not read as caps, and nothing speaks of caps there are none of", () => {
    const p = { ...over(), categories: [cat("DINING"), cat("RENT", { suggested_tier: "HIGH" })], savings: { kind: "OVER_BUDGET" as const, amount_paise: null } }, shown = text(view(p));
    expect(shown).toContain("Priorities are suggested below, but no spending cap is calculated yet: only a category set to Low gets one. Apply the suggested tiers, or set a category to Low, to see how much of the overrun a cap could avoid.");
    expect(shown).toContain("₹3,000.00 a month is not covered by any cap yet. You decide how to close it: set a category to Low, or raise your target.");
    expect(shown).not.toMatch(/Suggested priority|Suggested:|suggested cap/i);
    // applying them would not give a cap: not offered as a way to one
    expect(savingsText(p, ["HIGH", "MEDIUM"])).toBe("Priorities are suggested below, but no spending cap is calculated yet: only a category set to Low gets one. Set a category to Low to see how much of the overrun a cap could avoid.");
    // every priority set by the user, none of them Low
    const set = text(view({ ...p, categories: [cat("DINING", { tier: "MEDIUM" }), cat("RENT", { tier: "HIGH" })] }));
    expect(set).toContain("No spending cap is calculated yet: only a category set to Low gets one.");
    expect(set).not.toContain("Priorities are suggested below");
    expect(uncoveredText(300_000, true)).toBe("₹3,000.00 a month is still not covered by the suggested caps. You decide how to close it: cap a Medium category, or raise your target.");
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
    expect(savingsText({ ...none, categories: [cat("FUEL")] })).toBe("No spending cap is calculated yet: only a category set to Low gets one. Set a category to Low to see how much of the overrun a cap could avoid.");
  });
});

describe("what each state shows", () => {
  const states: [string, () => BudgetPlan][] = [["NO_HISTORY", noHistory], ["PARTIAL_WINDOW", () => plan("PARTIAL_WINDOW", 2)], ["READY", over], ["REBUILD_FAILED", failed]];

  it.each(states)("%s: no ids, codes, field names or raw category names", (_, make) => {
    const p = make();
    const seen = [readable(view(p)), ...p.categories.map((c) => readable(categoryDetail<El>(h, c, p.merchants, () => {})))].join("\n");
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
    press(shown, "Include again");
    press(shown, "Leave out");
    expect(on.month.mock.calls).toEqual([["2026-09", true], ["2026-10", false]]);
  });
});

describe("controls", () => {
  it("each one asks for exactly its own change", () => {
    const on = actions(), shown = view(over(), newDraft(), on);
    pick(shown, "Priority of Shopping", "HIGH");
    pick(shown, "Category of Corner Cafe", "RENT");
    press(shown, "Cap Fuel (up to ₹500.00)");
    press(shown, "Raise target to ₹48,000.00");
    press(shown, "Details");
    expect(on.tier.mock.calls).toEqual([["SHOPPING", "HIGH"], ["FUEL", "LOW"]]);
    expect(on.move.mock.calls).toEqual([["CORNER CAFE", "RENT"]]); // sent under its stored name
    expect(on.raise.mock.calls).toEqual([[4_800_000]]);
    expect(on.details.mock.calls[0]![0]).toMatchObject({ category: "SHOPPING" });
  });

  it("exactly three priorities, and none chosen to begin with", () => {
    const first = tags(view(plan("READY", 5)), "select")[0]!;
    expect(tags(first, "option").map(text)).toEqual(["No priority", "High", "Medium", "Low (Suggested)"]);
    expect(tags(first, "option").filter((o) => o.attrs.selected).map(text)).toEqual(["No priority"]);
  });

  it("the suggested priority is marked in the list alone, and stays marked while it is the one picked", () => {
    const options = (o: Partial<BudgetCategory>) => tags(tags(view(plan("READY", 5, { categories: [cat("RENT", o)], merchants: [] })), "select")[0]!, "option");
    expect(options({ suggested_tier: "HIGH" }).map(text)).toEqual(["No priority", "High (Suggested)", "Medium", "Low"]);
    expect(options({ suggested_tier: "HIGH" }).map((o) => o.attrs.value)).toEqual(["", "HIGH", "MEDIUM", "LOW"]); // what is sent is as before
    for (const [suggested_tier, words] of [["HIGH", "High (Suggested)"], ["MEDIUM", "Medium (Suggested)"], ["LOW", "Low (Suggested)"]] as const) for (const tier of [null, "HIGH", "MEDIUM", "LOW"] as const) {
      const list = options({ suggested_tier, tier });
      expect(list.map(text).filter((t) => t.includes("(Suggested)")), `suggested ${suggested_tier}, picked ${tier}`).toEqual([words]); // that one, and no other
      expect(list.filter((o) => o.attrs.selected).map((o) => o.attrs.value)).toEqual([tier ?? ""]);
      if (tier === suggested_tier) expect(list.filter((o) => o.attrs.selected).map(text)).toEqual([words]); // so the closed box says it too
    }
    const applied = withSuggested(newDraft(), [cat("RENT", { suggested_tier: "HIGH" })]).tiers.RENT; // picked by “Apply suggested tiers”
    expect(options({ suggested_tier: "HIGH", tier: applied! }).filter((o) => o.attrs.selected).map(text)).toEqual(["High (Suggested)"]);
    expect(options({ suggested_tier: "HIGH", tier: "LOW" }).map(text)).toEqual(["No priority", "High (Suggested)", "Medium", "Low"]);
    expect(options({ suggested_tier: null }).map(text).join()).not.toContain("(Suggested)");
    const rows = all(view(plan("READY", 5)), (x) => String(x.attrs.class ?? "").startsWith("item budget-row"));
    for (const main of rows.map((r) => all(r, (x) => x.attrs.class === "item-main")[0]!)) expect(text(main)).not.toMatch(/suggested/i); // no line for it on the card
  });

  it("says what the priorities mean under the heading, not in the options", () => {
    expect(text(view(plan("READY", 5)))).toContain(
      "Categories and prioritiesApply suggested tiersPriority orderHigh Protected from reductionsMedium Requires user reviewLow Trim first");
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

  it("the two lists can have a “Show more” each: they are told apart by the heading over them", () => {
    const shown = view(plan("READY", 5, { categories: Array.from({ length: BUDGET_LIST + 1 }, (_, i) => cat(`GROUP ${i}`)), merchants: Array.from({ length: BUDGET_LIST + 1 }, (_, i) => shop(`SHOP ${i}`)) }));
    const more = tags(shown, "button").filter((b) => text(b) === "Show more");
    expect(more.map((b) => text(all(shown, (x) => x.attrs.id === b.attrs["aria-describedby"])[0]!))).toEqual(["Categories and priorities", "Sort merchants into categories"]);
  });
});

describe("details dialog", () => {
  it("stays short whatever the category holds: 6 months, 5 merchants, nothing to expand", () => {
    const c = cat("DINING", { suggested_cap_paise: 700_000, months: Array.from({ length: 12 }, (_, i) => ({ month: `2026-${String(i + 1).padStart(2, "0")}`, spent_paise: 100 })) });
    const body = categoryDetail<El>(h, c, [shop("ELSEWHERE", { category: "RENT" }), ...Array.from({ length: 9 }, (_, i) => shop(`CAFE ${i}`))], () => {});
    expect(tags(body, "ul").map((u) => tags(u, "li").length)).toEqual([DETAIL_MONTHS, DETAIL_MERCHANTS]);
    expect(text(body)).toContain("and 4 more");
    expect(text(body)).not.toContain("ELSEWHERE");
    expect([DETAIL_MONTHS, DETAIL_MERCHANTS]).toEqual([6, 5]);
    expect([tags(body, "details"), tags(body, "button").map((x) => x.attrs["aria-label"])]).toEqual([[], ["Close"]]);
  });

  it("is laid out like the one of a transaction, and does not repeat the typical month of the row that opened it", () => {
    const close = vi.fn(), low = cat("DINING", { tier: "LOW", suggested_cap_paise: 700_000 }), body = categoryDetail<El>(h, low, [shop("CORNER CAFE")], close);
    expect(body.kids.map((k) => (k as El).attrs.class)).toEqual(["slip-head", "slip-grid", "slip-band budget-columns"]);
    expect(text(body)).not.toContain("Typical month");
    expect(text(view(plan("READY", 5, { categories: [low] })))).toContain("Typical month₹9,000.00Lowest month"); // it is there, on the row
    expect(body.kids.map((k) => text(k))).toEqual(["Low priorityDining×", "Lowest month₹7,000.00Suggested cap₹7,000.00", "By monthNov 2026₹9,000.00Top merchantsCorner Cafe₹5,000.00"]);
    press(body, "×");
    expect(close).toHaveBeenCalledOnce();
    expect(tags(body, "h3")[0]!.attrs.id).toBe(DETAIL_TITLE);
    expect(text(categoryDetail<El>(h, cat("DINING"), [], close))).toMatch(/^No priorityDining×.*Suggested capNone/); // never an empty amount
    expect((["HIGH", "MEDIUM", "LOW", null] as const).map((tier) => detailTone({ tier }))).toEqual([" tone-clear", " tone-due", " tone-late", ""]);
    expect(pageSrc).toContain('openSlip({ class: `slip budget-page${detailTone(c)}`, "aria-labelledby": DETAIL_TITLE },');
  });

  it("no list in it scrolls, a window too low for it can still reach the end, and the focus goes back to its button", () => {
    const rules = css.split("\n").filter((l) => /budget-(detail|columns|name)/.test(l)).join("\n");
    expect(rules).toContain("text-overflow: ellipsis");
    expect(rules).not.toMatch(/overflow(-y)?:\s*(auto|scroll)|max-height/);
    expect(rule(".budget-page.slip")).toMatch(/max-height: calc\(100dvh - 1\.5rem\); overflow-y: auto;/);
    expect(pageSrc).toContain("close), () => focusOn(`details:${c.category}`)),");
  });

  it("stands apart from the page: a dimmed and blurred backdrop, an opaque surface, an edge and a shadow on every side", () => {
    const box = rule(".budget-page.slip"), behind = rule(".budget-page.slip::backdrop"), outer = box.slice(box.indexOf("box-shadow:")).split(/,(?![^(]*\))/).filter((s) => !s.includes("inset"));
    expect(box).toContain("background: var(--panel);");
    expect(box).toContain("border-color: color-mix(in srgb, var(--text) 26%, var(--panel));");
    expect(Number(/rgba\(2, 6, 23, (\.\d+)\)/.exec(behind)![1])).toBeGreaterThan(Number(/rgba\(2, 6, 23, (\.\d+)\)/.exec(rule("dialog.slip::backdrop"))![1]));
    expect(behind).toMatch(/ backdrop-filter: blur\([2-6]px\);/);
    const all_round = outer.map((s) => /0 (\d+)(?:px)? (\d+)(?:px)? ?(-?\d+)?(?:px)? rgba/.exec(s)!.slice(1).map((n) => Number(n ?? 0))).filter(([y, blur, spread]) => blur! + spread! > y!);
    expect(all_round.length).toBeGreaterThan(0); // reaches above the dialog, not only below
    for (const [name, theme] of THEME_RULES) expect(contrast(mix(hex(theme, "text"), 26, hex(theme, "panel")), "#05070d"), name).toBeGreaterThanOrEqual(2); // the edge against the dimmed page
  });

  it("closes by Escape, the backdrop or its button in one way, and is taken out of the page however it closed (source text)", () => {
    const fn = uiSrc.slice(uiSrc.indexOf("export function openSlip"), uiSrc.indexOf("// --- form helpers"));
    expect(fn).toContain('dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(); });');
    expect(fn).toContain("if (beside) closeBeside(dlg, close);"); // uiPopups.test.ts
    expect(fn).toContain('dlg.addEventListener("close", () => { dlg.remove(); closed(); }, { once: true });');
    expect(uiSrc).toContain("const SLIP_MS = 180;");
    expect(css).toMatch(/--slip-ms:\s*180ms/);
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
    expect(pageSrc).toContain('targetBox("to ₹ (optional)", max, "budget-to", toHint(null))');
    expect(pageSrc).toContain('fromBox.say(wrong?.hint ?? FROM_HINT, wrong?.from ?? null, !!wrong?.hint);');
    expect(pageSrc).toContain('if (error) control.setAttribute("aria-invalid", "true"); else control.removeAttribute("aria-invalid");');
    expect(pageSrc).toContain('control.setAttribute("aria-describedby", `${id}-hint ${id}-error`);');
  });
});

describe("what is said under the two boxes", () => {
  it("text that is no number is named at once, at its own box only", () => {
    for (const typed of ["abc", "40k", "4o000", "-5", "1e5"]) {
      expect(targetProblem(typed, "")).toEqual({ from: AMOUNT_NUMBERS_ONLY, to: null, hint: null, now: true });
      expect(targetProblem(typed, "45000")).toMatchObject({ from: AMOUNT_NUMBERS_ONLY, to: null });
      expect(targetProblem("40000", typed)).toEqual({ from: null, to: AMOUNT_NUMBERS_ONLY, hint: null, now: true });
    }
    expect(targetProblem("abc", "x")).toMatchObject({ from: AMOUNT_NUMBERS_ONLY, to: AMOUNT_NUMBERS_ONLY });
    expect(targetProblem("12.345", "")).toMatchObject({ from: expect.stringContaining("2 decimal places"), now: true });
    expect(targetProblem("", "100000000000.01")).toEqual({ from: null, to: TARGET_TOO_LARGE, hint: null, now: true });
  });
  it("what the next digit could still put right waits until the box is left", () => {
    expect(targetProblem("40000", "4")).toEqual({ from: null, to: TARGET_UPSIDE_DOWN, hint: null, now: false });
    expect(targetProblem("0", "")).toEqual({ from: TARGET_ZERO, to: null, hint: null, now: false });
    for (const begun of ["₹", "."]) expect(targetProblem(begun, "")).toEqual({ from: AMOUNT_NUMBERS_ONLY, to: null, hint: null, now: false });
    expect(targetProblem("", "45000")).toEqual({ from: null, to: null, hint: TARGET_NEEDS_FROM, now: false });
    expect(pageSrc).toContain("showProblem(found && (found.now || problem) ? found : null);");
  });
  it("never says anything about a target that can be used, nor keeps quiet about one that cannot", () => {
    const typed = ["", " ", "40000", "₹40,000.50", "45000", "0", "0.00", "abc", "₹", ".", "4.", "12.345", "100000000000", "100000000000.01", "90071992547409.92", "Rs 500"];
    for (const from of typed) for (const to of typed) {
      let fine = true;
      try { parseTarget(from, to); } catch { fine = false; }
      expect(targetProblem(from, to) === null, `${from} | ${to}`).toBe(fine);
    }
  });
  it("the hint and the example for “to” go by what “from” holds", () => {
    expect([null, 4_000_000, 4_500_000, 6_000_000, 12_345_00, 500, 10_000_000].map(toExample))
      .toEqual(["e.g. 45000", "e.g. 45000", "e.g. 50000", "e.g. 65000", "e.g. 15000", "e.g. 6", "e.g. 150000"]);
    expect(toExample(MAX_TARGET_PAISE)).toBe("");
    for (const from of [100, 99_99, 4_000_000, 7_777_777, 99_999_999]) expect(parseTarget(String(from / 100), toExample(from).slice(5))!.max_paise).toBeGreaterThan(from);
    expect(["40000", "₹40,000", "", "abc", "0"].map(fromAmount)).toEqual([4_000_000, 4_000_000, null, null, null]);
    expect([toHint(null), toHint(4_000_000)]).toEqual(["Optional. Fill it in to plan with a range.", "Optional. ₹40,000.00 or more makes it a range."]);
  });
});

describe("the layout of an answer", () => {
  const cls = (n: El, name: string) => all(n, (x) => String(x.attrs.class ?? "").split(" ").includes(name)), one = (n: El, name: string) => cls(n, name)[0]!;
  const fits = () => plan("READY", 5, { target: RANGE, totals: { ...over().totals, months_over_target: 0 }, gap: { ...over().gap, total_paise: 0, remaining_uncovered_gap_paise: 0, target_to_close_paise: null, culprits: [] }, savings: { kind: "WITHIN_TARGET", amount_paise: null } });

  it("leads with one callout: coral over the target, teal within it, plain without one", () => {
    expect([over(), fits(), plan("READY", 5)].map((p) => one(view(p), "budget-callout").attrs.class)).toEqual(["budget-callout tone-late", "budget-callout tone-clear", "budget-callout tone-now"]);
    expect(cls(view(plan("PARTIAL_WINDOW", 2)), "budget-callout")).toEqual([]); // nothing to conclude yet: the banner says why
  });
  it("then a tile per figure, with the target first", () => {
    expect(cls(view(fits()), "budget-tile").map(text)).toEqual(["Your target₹40,000.00–₹45,000.00Per month", "Typical month₹50,000.00Within your target", "Months over target0 of 3On track", "Largest month₹50,000.00Nov 2026"]);
    expect(cls(view(plan("READY", 5)), "budget-tile").map(text)).toEqual(["Typical month₹50,000.00Middle of 3 months", "Largest month₹50,000.00Nov 2026"]);
    expect([over(), plan("PARTIAL_WINDOW", 1), plan("PARTIAL_WINDOW", 2, { target: RANGE })].map(typicalNote)).toEqual(["Over your target", "The only month in use", "Middle of 2 months"]);
    for (const p of [fits(), over(), plan("READY", 5), plan("PARTIAL_WINDOW", 2)]) for (const t of cls(view(p), "budget-tile")) expect(t.kids.map((k) => (k as El).tag), text(t)).toEqual(["dt", "dd", "dd"]); // so the lines stand level
    const wide = (target: BudgetPlan["target"]) => cls(view({ ...fits(), target }), "wide").map((t) => text(t).slice(0, 11));
    expect([wide(RANGE), wide({ ...RANGE, max_paise: null })]).toEqual([["Your target"], []]); // a range needs a whole row on a phone
  });
  it("the months over the target: one of four colours by the count itself, from three on the last, each with its word", () => {
    const tile = (months: number, used = MONTHS.slice(-3)) => { const p = fits(), shown = view({ ...p, window: { ...p.window, used }, totals: { ...p.totals, months_over_target: months } }), [t] = cls(shown, "budget-band"); return [text(t!).replace("Months over target", ""), /tone-\w+/.exec(String(t!.attrs.class))![0]]; };
    expect([0, 1, 2, 3].map((n) => tile(n))).toEqual([["0 of 3On track", "tone-clear"], ["1 of 3Watch", "tone-due"], ["2 of 3Overrun", "tone-late"], ["3 of 3Severe", "tone-severe"]]);
    const six = ["2026-06", ...MONTHS]; // the count decides, not the share of the window
    expect([2, 3, 4, 5, 6].map((n) => tile(n, six))).toEqual([["2 of 6Overrun", "tone-late"], ...[3, 4, 5, 6].map((n) => [`${n} of 6Severe`, "tone-severe"])]);
    for (const p of [plan("READY", 5), noHistory()]) expect(cls(view(p), "budget-band")).toEqual([]); // nothing to count against
    const summary = one(view(fits()), "budget-summary"); // the tile says it once: no list of the other bands, and the confidence comes next
    expect(text(summary).match(/Months over target/g)).toHaveLength(1);
    expect(text(summary)).not.toMatch(/Watch|Overrun|Severe/);
    expect(summary.kids.slice(-2).map((k) => [(k as El).tag, text(k)])).toEqual([["dl", expect.any(String)], ["p", "Confidence: Medium (based on 3 complete months)."]]);
  });
  it("tells the months the plan uses from the ones left out and the one not over yet", () => {
    const p = plan("READY", 5), shown = view({ ...p, months: p.months.map((m, i) => ({ ...m, included: i !== 1 })) }), months = one(shown, "budget-months"), rows = tags(months, "li");
    expect(rows.map((li) => li.attrs.class)).toEqual(["item counted tone-clear", "item left-out", "item counted tone-clear", "item partial"]);
    expect(rows.map((li) => cls(li, "tone-badge").map(text).join())).toEqual(["", "Left out", "", "Not over yet"]); // nothing to say of one that is in the plan
    expect(rows.map((li) => tags(li, "button").map((x) => [text(x), x.attrs["aria-label"]].join(": ")).join())).toEqual(["Leave out: Leave out Sep 2026", "Include again: Include again Oct 2026", "Leave out: Leave out Nov 2026", ""]);
    expect(text(rows[3]!)).toContain("Dec 2026 so far: ₹73,705.00. It is not over yet, so the plan does not use it.");
    expect(monthsUsed({ ...p, months: p.months.map((m, i) => ({ ...m, included: i !== 1 })) })).toBe("2 months in the plan · 1 left out");
    expect(monthsUsed(p)).toBe("3 months in the plan");
    const count = (q: BudgetPlan) => { const x = all(view(q), (n) => n.attrs.class === "row between wrap" && text(n).startsWith("Complete months"))[0]!.kids[1] as El; return [text(x), x.attrs.class]; };
    expect(count(p)).toEqual(["3 months in the plan", "badge tone-badge tone-clear"]);
    expect(count({ ...p, months: p.months.map((m) => ({ ...m, included: false })) })).toEqual(["0 months in the plan · 3 left out", "badge tone-badge"]);
  });
  it("a category shows what it usually takes as figures with a name each, and a merchant what was spent and when", () => {
    const shown = view(over()), figures = cls(shown, "budget-figures");
    expect(figures.map((f) => f.kids.map((k) => text(k)))).toEqual([["Typical month₹9,000.00", "Lowest month₹7,000.00", "Suggested cap₹7,000.00"], ["Typical month₹9,000.00", "Lowest month₹7,000.00"], ["Typical month₹9,000.00", "Lowest month₹7,000.00"]]);
    expect(cls(view(noHistory()), "budget-figures")).toEqual([]); // there is no figure to name yet
    expect(text(view(noHistory()))).toContain("No spending yet");
    expect(cls(shown, "budget-spend").map((s) => [text(s), text(cls(s, "num")[0]!)])).toEqual([["₹5,000.00 in the window", "₹5,000.00"], ["₹5,000.00 in the window", "₹5,000.00"]]);
    expect(merchantSpend(shop("CAFE", { current_paise: 12_300 }), 0)).toEqual(["₹123.00", "so far this month"]);
  });
  it("what a row or a list offers has an edge of its own, and an open list says so", () => {
    const many = plan("READY", 5, { categories: Array.from({ length: BUDGET_LIST + 1 }, (_, i) => cat(`GROUP ${i}`)), merchants: Array.from({ length: BUDGET_LIST + 1 }, (_, i) => shop(`SHOP ${i}`)) });
    const edged = (open: boolean) => tags(view(many, { ...newDraft(), open: { categories: open, merchants: open } }), "button").filter((x) => String(x.attrs.class).includes("budget-outlined")).map((x) => [text(x), x.attrs["aria-expanded"]].join(" "));
    expect(edged(false)).toEqual(["Leave out ", "Leave out ", "Leave out ", "Show more false", "Show more false"]);
    expect(edged(true).slice(3)).toEqual(["Show less true", "Show less true"]);
    expect(css).not.toMatch(/\.budget-outlined[^{}]*\{[^}]*border(-color)?: (none|transparent)/);
  });
  it("a category's rail has the colour of its priority, as in the line above the list", () => {
    const rows = cls(view(over()), "budget-row").slice(0, 3);
    expect(rows.map((li) => li.attrs.class)).toEqual(["item budget-row tone-late", "item budget-row tone-due", "item budget-row tone-clear"]); // Low, Medium, High
    expect(tags(one(view(over()), "budget-order"), "li").map((x) => [text(x).split(" ")[0], x.attrs.class])).toEqual([["High", "tone-clear"], ["Medium", "tone-due"], ["Low", "tone-late"]]);
    expect(cls(view(plan("READY", 5)), "budget-row")[0]!.attrs.class).toBe("item budget-row");
  });
  it("says what “Apply suggested tiers” does, for as long as it is there", () => {
    expect(APPLY_NOTE).toBe("“Apply suggested tiers” sets each category without a priority to the one marked (Suggested) in its list, and updates this plan at once. Nothing is saved until you press Save draft.");
    expect(text(view(plan("READY", 5)))).toContain(APPLY_NOTE);
    expect(buttons(view(over()))).not.toContain("Apply suggested tiers");
    expect(text(view(over()))).not.toContain(APPLY_NOTE);
  });
  it("“How this is worked out” comes last, in three groups", () => {
    const shown = view(over()), how = tags(shown, "details")[0]!;
    expect(tags(how, "h3").map(text)).toEqual(["A typical month", "What counts as spending", "What your priorities do"]);
    expect(tags(how, "li").map(text)).toHaveLength(HOW_IT_WORKS.flatMap((g) => g.lines).length + 1); // and the usual change from month to month
    expect(text(shown).endsWith(text(how))).toBe(true);
    expect(pageSrc).toContain("if (open) how()!.open = true;"); // a new plan does not close it
  });
});

describe("Budget Plotter styling (style.css)", () => {
  const start = css.indexOf("/* Budget Plotter: the target"), block = css.slice(start, css.indexOf("/* Notify me (Budget Plotter, Overview)")), plain = block.replace(/\/\*[\s\S]*?\*\//g, "");

  it("uses the shared look: washes, themed dropdowns with arrow keys, slides", () => {
    expect(pageSrc).toContain('h("div", { class: "stack budget-page layered" })');
    expect(pageSrc).toContain("keepArrowStep(root);");
    expect(pageSrc.match(/slideRoom\(\{ role: "status" \}\)/g)).toHaveLength(2);
    expect(plain).not.toMatch(/gradient|url\(|@keyframes|cursor: (?!pointer|not-allowed)/);
  });
  it("every dropdown of the page is one the themed list reaches: inside the page's root, with no look of its own", () => {
    const [root, made] = [pageSrc.indexOf('h("div", { class: "stack budget-page layered" })'), pageSrc.indexOf('select("budget_months"')];
    expect(root).toBeGreaterThan(0);
    expect(made).toBeGreaterThan(root);
    expect(pageSrc).toMatch(/root\.append\([\s\S]+\n    panel,[\s\S]+\n    results\);\n  return root;/);
    const selects = tags(view(over()), "select");
    expect(selects.length).toBeGreaterThan(4);
    expect(pageSrc).toContain('keepListWhole(root, ".budget-categories select");');
    for (const s of selects) expect([s.attrs.class, s.attrs.style, s.attrs.size, s.attrs.multiple]).toEqual(["filter-select", undefined, undefined, undefined]);
    expect(css.match(/appearance: (?!none|auto)[^;})]+/g)).toEqual(["appearance: base-select", "appearance: base-select"]); // the condition and the one rule
    expect(plain).not.toMatch(/select[^{}]*\{[^}]*appearance/);
  });
  it("the list of a priority has a height of its own, and opens under its box or among the rows, never over the priority order", () => {
    const list = rule(".budget-page .budget-categories .filter-select::picker(select)");
    expect(list).toContain("max-height: min(16rem, 60vh);");
    expect(list).toContain("position-try-order: normal; position-try-fallbacks: --budget-above, --budget-below;"); // not the side with more room
    expect(rule(".budget-page .budget-categories > .items")).toBe(" anchor-name: --budget-rows; ");
    expect(rule("@position-try --budget-above")).toBe(" position-area: block-start span-inline-end; top: max(0px, anchor(--budget-rows top)); align-self: end; ");
    expect(rule("@position-try --budget-below")).toBe(" max-height: calc(100% - 8px); ");
    const panel = all(view(over()), (x) => x.attrs.class === "panel budget-categories")[0]!, place = (cls: string) => panel.kids.findIndex((k) => (k as El).attrs.class === cls);
    expect(place("budget-order")).toBeGreaterThan(0);
    expect(place("items")).toBeGreaterThan(place("budget-order")); // the header is above the rows, so what stays among the rows is clear of it
    const longest = tags(view(over()), "select").map((s) => tags(s, "option").length); // five at most, 44px each on a phone, fit without scrolling
    expect(Math.max(...longest.slice(0, 3)) * 44 + 11).toBeLessThanOrEqual(16 * 15);
  });
  it("with too little room on either side the page scrolls by what is missing, and not at all otherwise", () => {
    const box = (top: number) => ({ top, bottom: top + 38 }), below = (top: number) => ({ top: top + 46, height: 135 });
    expect(missingRoom(box(300), below(300), 850)).toBe(0);
    expect(missingRoom(box(657), below(657), 850)).toBe(0); // the last place where it just fits
    expect(missingRoom(box(658), below(658), 850)).toBe(1);
    expect(missingRoom(box(800), below(800), 850)).toBe(143);
    expect(missingRoom(box(800), { top: 650, height: 135 }, 850)).toBe(0); // it opened above
  });
  it("has the look every page has, from one block for all of them; no theme has values of its own here", () => {
    expect([...STRONG_LIGHT.matchAll(/--([\w-]+): /g)].length).toBeGreaterThan(14);
    expect(css).not.toMatch(/:root\[data-theme="\w+"\][^{}]*\.budget-page/);
  });
  it.each(THEME_RULES)("%s: words reach 4.5:1 on what they stand on, rails and box edges stand out", (theme, tokens) => {
    const scoped = onStrongPage(theme, tokens), panel = scoped("panel");
    for (const [words, on] of [["muted", "panel"], ["muted", "off-bg"], ["late-text", "late-bg"], ["late-text", "panel"], ["due-text", "due-bg"], ["due-text", "panel"], ["clear-text", "clear-bg"], ["spend-text", "spend-bg"], ["spend-text", "panel"], ["severe-text", "severe-bg"],
      ["text", "late-bg"], ["text", "due-bg"], ["accent", "panel"], ["accent-text", "accent"], ["off", "off-bg"]] as const)
      expect(contrast(scoped(words), scoped(on)), `${words} on ${on}`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(scoped("text"), mix(scoped("off-bg"), 55, panel)), "the month not over yet").toBeGreaterThanOrEqual(7);
    for (const tone of ["late", "due", "clear", "accent", "severe"]) expect(contrast(scoped(tone), panel), `${tone} rail`).toBeGreaterThanOrEqual(3);
    for (const edge of ["danger-cta", "clear-cta"]) expect(contrast(scoped(edge), panel), `${edge} button`).toBeGreaterThanOrEqual(3);
    expect(contrast(mix(scoped("muted"), 65, panel), panel), "the edge of Leave out and Show more").toBeGreaterThanOrEqual(3);
    expect(contrast(scoped("late-text"), mix(scoped("late"), 18, panel)), "Delete draft").toBeGreaterThanOrEqual(4.5);
    expect(contrast(scoped("danger-cta-text"), scoped("danger-cta")), "Delete draft, pointed at").toBeGreaterThanOrEqual(4.5);
    expect(new Set(["clear", "due", "late", "severe"].map(scoped)).size, "four different bands").toBe(4);
    expect(contrast(scoped("clear-cta-text"), scoped("clear-cta")), "Save draft").toBeGreaterThanOrEqual(4.5);
  });
  it("Save is filled teal and Delete coral, and only while they can be used; off, a button has no fill", () => {
    expect(rule(".budget-page .budget-save:not(:disabled)")).toContain("background: var(--clear-cta); color: var(--clear-cta-text);");
    expect(rule(".budget-page .budget-plot .btn:disabled")).toMatch(/border: 1px dashed .*background: none; color: var\(--muted\)/);
    expect(rule(".budget-page .budget-delete:not(:disabled)")).toMatch(/border-color: var\(--danger-cta\); background: color-mix\(in srgb, var\(--late\) 18%, var\(--panel\)\); color: var\(--late-text\);/);
    expect(css).toContain(".budget-page .budget-delete { margin-right: auto; }");
    expect(css).toMatch(/\.toast\.warn, \.toast\.removed \{ border-color: var\(--due-line\); border-left: 4px solid var\(--due\); \}/);
    expect(css).toMatch(/\.toast\.ok \{ border-color: var\(--clear-line\); border-left: 4px solid var\(--clear\); \}/);
  });
  it("the tiles are equally high in every row, two to a row on a phone, and the last band is filled", () => {
    expect(rule(".budget-page .budget-tiles")).toContain("grid-auto-rows: 1fr;");
    expect(media("(max-width: 900px)")).toMatch(/cycle/); // Overview's comes first; the one of the tiles is further down
    expect(block).toMatch(/@media \(max-width: 900px\) \{\s*\.budget-page \.budget-tiles \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/);
    expect(rule(".budget-page .budget-tile.budget-band")).toBe(" background: var(--tone-bg); ");
    expect(rule(".budget-page .tone-severe")).toContain("--tone-bg: var(--severe-bg);");
  });
  it("keeps a place of two lines under each target box, three on the narrowest phones, so a warning moves nothing", () => {
    const slot = (body: string) => Number(/min-height: ([\d.]+)rem/.exec(body)![1]);
    expect(slot(rule(".budget-page .budget-slot"))).toBe(3.5);
    expect(slot(media("(max-width: 359px)", start))).toBeGreaterThan(slot(rule(".budget-page .budget-slot")));
  });
  it("on the narrowest phones a month and its year stay on one line beside its button", () => {
    expect(ruleIn(media("(max-width: 359px)", start), ".budget-page .budget-months .btn")).toContain("min-width: 5.4rem;");
  });
  it("moves by the shared tokens only, and not at all with reduced motion", () => {
    const moves = [...plain.matchAll(/transition: ([^;}]+)/g)].map((m) => m[1]!);
    expect(moves.length).toBeGreaterThan(3);
    for (const move of moves.filter((m) => m.trim() !== "none")) for (const part of move.split(", ")) expect(part.trim()).toMatch(/^[a-z-]+ var\(--motion-(fast|base|slow)\)$/);
    expect(media("(prefers-reduced-motion: reduce)")).toContain("*, *::before, *::after { animation: none !important; transition: none !important;");
    expect(plain).toContain("@media (prefers-reduced-motion: reduce) { .budget-page.slip::backdrop { transition: none; } }"); // `*` does not reach it
  });
  it("keeps its rules to itself", () => {
    const parts = [...plain.matchAll(/[^{};]+(?=\{)/g)].map((m) => m[0].trim()).filter((s) => !s.startsWith("@")).flatMap((s) => s.split(/,(?![^(]*\))/)).map((s) => s.trim());
    expect(parts.length).toBeGreaterThan(50);
    for (const part of parts) expect(part).toMatch(/^\.budget-/);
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
    expect(pageSrc).toContain('h("p", { class: "muted" }, CALENDAR_NOTE),\n      h("p", { class: "muted" }, FUTURE_ROWS_NOTE));');
    expect(pageSrc.match(/\bhead\(\),/g)).toHaveLength(2); // on the page and on its frame
  });

  it("only ever reads the plan, retries in place, and is not a form", () => {
    expect([...pageSrc.matchAll(/ctx\.read\("(\w+)"/g)].map((m) => m[1])).toEqual(["plan"]);
    expect(pageSrc).not.toMatch(/\bapi\b/);
    expect(pageSrc).toContain("const syncNotify = async (): Promise<void> => { await ctx.confirmed(); drawNotify(await checkBudgetAlerts(uid, held)); };"); // nothing is sent about a plan the server has not confirmed
    expect(pageSrc.match(/checkBudgetAlerts\(/g)).toHaveLength(1); // also after Save, Delete and the switch
    expect(pageSrc).toContain('loadError<HTMLElement>(h, "The budget plan", e, load)');
    expect(pageSrc).not.toMatch(/h\("form"|localStorage|sessionStorage|afterWrite/);
    expect(pageSrc).toContain("CALENDAR_NOTE");
  });
});
