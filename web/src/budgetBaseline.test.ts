import { describe, expect, it, vi } from "vitest";
import { type Baseline, draftReview, questions, rebased } from "./budgetBaseline";
import { budgetDraftKey, buttonStates, draftSession, keepDraft, parseSavedDraft, saveDraft } from "./budgetDraft";
import { DRAFT_NOT_SAVED, questionText, reviewText, waitingText } from "./budgetText";
import {
  type BudgetActions, BUDGET_LIST, budgetQuery, budgetView, type Draft, newDraft, reviewNote, withAnswer, withRaisedTarget, withSuggested,
  withTier,
} from "./budgetView";
import names from "./contracts/names.json";
import type { KeyValueStore } from "./dismissals";
import { all, type El, h, press, tags, text } from "./fakeEl";
import type { BudgetCategory, BudgetPlan, BudgetState, BudgetTier } from "./types";
import pageSrc from "./pages/budget.ts?raw";

const NOW = new Date("2026-12-24T10:30:00Z");

const cat = (category: string, o: Partial<BudgetCategory> = {}): BudgetCategory => ({
  category, tier: null, suggested_tier: null, median_paise: 900_000, lowest_paise: 700_000, cap_room_paise: 200_000,
  suggested_cap_paise: null, current_paise: 0, months: [], ...o,
});

/** The server's answer over data with a transaction in each of `months` and every merchant recorded as given.
 *  `categories` are the rows on screen. With nothing sorted, those with spending are also the recorded ones. */
function plan(merchants: Record<string, string>, months: string[] = ["2026-10", "2026-11", "2026-12"], o: Partial<BudgetPlan> = {}): BudgetPlan {
  const categories = o.categories ?? [...new Set(Object.values(merchants))].map((c) => cat(c));
  return {
    run: { status: "SUCCESS", finished_at: null }, dq_failed: false, data_state: "READY", as_of: "2026-12-24",
    recorded_categories: categories.filter((c) => c.median_paise !== null || c.current_paise !== 0).map((c) => c.category),
    dataset: { transaction_months: months, latest_period_id: months.at(-1) ?? null, merchant_categories: merchants },
    window: { months_requested: 3, complete_months: 5, used: ["2026-10", "2026-11"], excluded: [] }, months: [],
    current_month: { month: "2026-12", spent_paise: 0, emi_paise: 0, fees_paise: 0 }, target: null, confidence: { level: "MEDIUM" },
    floor: { state: "CALIBRATED", paise: 1, months_needed: 4 }, totals: { median_paise: 1, months_over_target: null, max_month: null },
    committed: { emi_paise: 0, fees_paise: 0 }, categories, merchants: [],
    recommended: [], notes: [], savings: { kind: "PAUSED", amount_paise: null },
    gap: { total_paise: null, covered_paise: null, remaining_uncovered_gap_paise: null, target_to_close_paise: null, culprits: [] }, ...o,
  };
}
const months = (...m: string[]): BudgetPlan => plan({ CAFE: "DINING" }, m);

function memoryStore(o: Partial<KeyValueStore> = {}) {
  const data = new Map<string, string>();
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); },
    removeItem: (k: string) => { data.delete(k); }, ...o };
}
type Store = ReturnType<typeof memoryStore>;
/** Save draft pressed with `p` on screen, then a reload: what the plotter opens with. */
const saved = (d: Draft, p: BudgetPlan, store: Store = memoryStore()): Draft => {
  expect(draftSession("u1", new Map(), store).save(rebased(d, p), p.current_month.month, NOW)).toBe(true);
  return draftSession("u1", new Map(), store).open();
};
const stored = (store: Store) => {
  const read = draftSession("u1", new Map(), store).stored();
  if (read.status !== "saved") throw new Error(read.status);
  return read.saved;
};

const with_ = (tiers: Record<string, BudgetTier>): Draft => ({ ...newDraft(), tiers });
const asked = (d: Draft, p: BudgetPlan) => Object.fromEntries([...questions(d, p)].map(([c, q]) => [c, { from: q.from.map((o) => o.category), tier: q.tier }]));

const actions = () => ({ tier: vi.fn(), applySuggested: vi.fn(), move: vi.fn(), month: vi.fn(), raise: vi.fn(), toggle: vi.fn(), details: vi.fn(), health: vi.fn() }) satisfies BudgetActions;
/** The page for a draft: the server repeats the priorities it was sent. */
const view = (d: Draft, p: BudgetPlan, on: BudgetActions = actions()): El =>
  budgetView<El>(h, { ...p, categories: p.categories.map((c) => ({ ...c, tier: d.tiers[c.category] ?? null })) }, d, on);
const rows = (n: El): El[] => all(n, (x) => x.tag === "li" && String(x.attrs.class).includes("budget-row"));
const row = (n: El, label: string): El => rows(n).find((r) => text(tags(r, "strong")[0]!) === label)!;
const marked = (r: El): boolean => String(r.attrs.class).split(" ").includes("undecided");
const badges = (r: El): string[] => all(r, (x) => String(x.attrs.class).startsWith("badge")).map(text);
const chosen = (r: El): string[] => tags(r, "option").filter((o) => o.attrs.selected).map(text);
const options = (r: El): string[] => tags(r, "option").map(text);
const pick = (r: El, label: string): void => {
  const value = tags(r, "option").find((o) => text(o) === label)!.attrs.value;
  (tags(r, "select")[0]!.attrs.onchange as (e: unknown) => void)({ currentTarget: { value } });
};

describe("the review reminder", () => {
  const at = (latestPeriodId: string | null) => ({ savedPeriodId: "2026-12", baseline: { latestPeriodId, categories: [], merchants: {} } });
  const due = (draft: Parameters<typeof draftReview>[0], ...m: string[]) => draftReview(draft, months(...m));

  it("comes with the first month past the one the draft was saved with, and not before", () => {
    expect(due(at("2026-12"), "2026-11", "2026-12")).toBeNull();
    expect(due(at("2026-12"), "2026-11", "2026-12", "2027-01")).toEqual({ since: "2026-12", latest: "2027-01", newer: 1 });
  });

  it("January imported after February does not turn it off, or make it look back", () => {
    const steps = [["2026-12"], ["2026-12", "2027-02"], ["2026-12", "2027-01", "2027-02"]].map((m) => due(at("2026-12"), ...m));
    expect(steps).toEqual([null, { since: "2026-12", latest: "2027-02", newer: 1 }, { since: "2026-12", latest: "2027-02", newer: 2 }]);
  });

  it("nor turn it back on once February was reviewed; March does", () => {
    const reviewed = at("2027-02");
    expect(due(reviewed, "2026-12", "2027-02")).toBeNull();
    expect(due(reviewed, "2026-12", "2027-01", "2027-02")).toBeNull();
    expect(due(reviewed, "2025-06", "2026-12", "2027-01", "2027-02")).toBeNull(); // older statements
    expect(due(reviewed, "2026-12", "2027-01", "2027-02", "2027-03")).toEqual({ since: "2027-02", latest: "2027-03", newer: 1 });
  });

  it("the same months in any order of import end in the same reminder", () => {
    const arrivals = [["2027-01", "2027-02", "2027-03"], ["2027-03", "2027-01", "2027-02"], ["2027-02", "2027-03", "2027-01"]];
    const ends = arrivals.map((order) => {
      const seen = ["2026-12"];
      const shown = order.map((m) => { seen.push(m); return due(at("2026-12"), ...[...seen].sort()) !== null; });
      expect(shown).toEqual([true, true, true]); // on from the first newer month, and never off again
      return due(at("2026-12"), ...[...seen].sort());
    });
    expect(new Set(ends.map((e) => JSON.stringify(e))).size).toBe(1);
  });

  it("goes when the newer months are deleted again", () => {
    expect(due(at("2026-12"), "2026-11")).toBeNull();
    expect(due(at("2026-12"))).toBeNull();
  });

  it.each<[BudgetState, number]>([["NO_HISTORY", 0], ["PARTIAL_WINDOW", 2], ["READY", 7]])("has nothing to do with having enough history (%s)", (data_state, complete_months) => {
    const p = months("2026-12", "2027-01"), state = { ...p, data_state, window: { ...p.window, complete_months } };
    expect(draftReview(at("2026-12"), state)).toEqual({ since: "2026-12", latest: "2027-01", newer: 1 });
    expect(draftReview(at("2027-01"), state)).toBeNull();
  });

  it("a draft saved before there was any transaction is due with the first one", () => {
    expect(due(at(null))).toBeNull();
    expect(due(at(null), "2026-10", "2026-11")).toEqual({ since: null, latest: "2026-11", newer: 2 });
  });

  it("a draft saved without a baseline counts from the month it was saved in", () => {
    expect(due({ savedPeriodId: "2026-12" }, "2026-12")).toBeNull();
    expect(due({ savedPeriodId: "2026-12" }, "2027-01")).toEqual({ since: "2026-12", latest: "2027-01", newer: 1 });
  });

  it.each([["a failed update", null], ["an older API", undefined]])("%s cannot tell, and does not count as no data when saving", (_, dataset) => {
    const p = { ...months("2027-01"), dataset };
    expect(draftReview(at("2026-12"), p)).toBeNull();
    expect(rebased(newDraft(), p).baseline).toBeUndefined();
    const before = rebased(with_({ DINING: "LOW" }), months("2026-12"));
    expect(rebased(before, p)).toBe(before);
  });

  it("invites a review and says that nothing is wrong", () => {
    expect(reviewText({ since: "2026-12", latest: "2027-02", newer: 2 })).toBe(
      "Optional review: this draft was based on transactions up to Dec 2026, and you now have them up to Feb 2027 (2 newer months). Nothing is wrong with the draft or your data: check whether the target and priorities still suit you, or keep the draft as it is.");
    expect(reviewText({ since: null, latest: "2026-11", newer: 1 })).toMatch(
      /^Optional review: this draft was saved before you had any transactions here, and you now have them up to Nov 2026 \(1 month\)\. Nothing is wrong/);
    for (const r of [{ since: "2026-12", latest: "2027-02", newer: 2 }, { since: null, latest: "2026-11", newer: 1 }]) {
      expect(reviewText(r)).not.toMatch(/error|corrupt|invalid|stale|outdated|expired|must|\d{4}-\d{2}/i);
    }
  });

  it("asks for nothing: one button, and Save is not switched on by it", () => {
    const keep = vi.fn(), note = reviewNote<El>(h, { since: "2026-12", latest: "2027-01", newer: 1 }, keep);
    expect(tags(note, "button").map(text)).toEqual(["Keep draft as it is"]);
    press(note, "Keep draft as it is");
    expect(keep).toHaveBeenCalledTimes(1);
    const store = memoryStore();
    const d = saved(with_({ DINING: "LOW" }), months("2026-12"), store);
    expect(draftReview(stored(store), months("2026-12", "2027-01"))).not.toBeNull();
    expect(buttonStates(d.min, d.max, rebased(d, months("2026-12", "2027-01")).tiers, draftSession("u1", new Map(), store).stored(), true))
      .toEqual({ save: false, plot: false, remove: true, noTarget: true });
  });

  it("Keep draft as it is moves the baseline on, and leaves the saved choices and the unsaved ones alone", () => {
    const store = memoryStore(), visit = new Map<string, Draft>(), later = months("2026-12", "2027-02");
    saved({ ...with_({ DINING: "LOW" }), target: { min_paise: 4_000_000, max_paise: null }, min: "40000" }, months("2026-12"), store);
    const session = draftSession("u1", visit, store), before = stored(store);
    session.keep(withTier(session.open(), "RENT", "HIGH"));
    keepDraft(session, later, { toast: vi.fn() });
    expect(draftReview(stored(store), later)).toBeNull();
    expect(draftReview(stored(store), months("2026-12", "2027-01", "2027-02"))).toBeNull(); // January turns up late
    expect(stored(store)).toMatchObject({ targetAmount: before.targetAmount, overridesByCategory: { DINING: "LOW" }, baseline: { latestPeriodId: "2027-02" } });
    expect(visit.get("u1")!.tiers).toEqual({ DINING: "LOW", RENT: "HIGH" });
  });

  it("a draft with a target above the limit is not kept as it is: it has to be saved again", () => {
    const store = memoryStore(), toast = vi.fn(), key = budgetDraftKey("u1");
    saved(with_({ DINING: "LOW" }), months("2026-12"), store);
    const older = store.data.get(key)!.replace('"targetAmount":null', '"targetAmount":{"min_paise":10000000000001,"max_paise":null}');
    store.data.set(key, older);
    keepDraft(draftSession("u1", new Map(), store), months("2026-12", "2027-02"), { toast });
    expect([store.data.get(key), toast.mock.calls]).toEqual([older, []]);
  });

  it("when it cannot be stored, that is said and the reminder stays", () => {
    const store = memoryStore(), toast = vi.fn(), later = months("2026-12", "2027-02");
    saved(with_({ DINING: "LOW" }), months("2026-12"), store);
    keepDraft(draftSession("u1", new Map(), { ...store, setItem: () => { throw new Error("full"); } }), later, { toast });
    expect(toast.mock.calls.map((c) => [c[0], c[1]])).toEqual([["error", DRAFT_NOT_SAVED]]);
    expect(draftReview(stored(store), later)).not.toBeNull();
  });
});

const BEFORE = plan({ CAFE: "DINING", PIZZA: "DINING", LANDLORD: "RENT", PUMP: "FUEL" });
const TIERS = { DINING: "LOW", RENT: "HIGH" } as const;

describe("a renamed category", () => {
  const AFTER = plan({ CAFE: "RESTAURANTS", PIZZA: "RESTAURANTS", LANDLORD: "RENT", PUMP: "FUEL" });
  const opened = (store?: Store) => saved(with_(TIERS), BEFORE, store);

  it("suggests its old priority and applies nothing", () => {
    const d = opened();
    expect(asked(d, BEFORE)).toEqual({});
    expect(asked(d, AFTER)).toEqual({ RESTAURANTS: { from: ["DINING"], tier: "LOW" } });
    expect(budgetQuery(d).priority_overrides).toEqual(TIERS); // the old name is still in the draft; the new one is not
  });

  it("is marked with a note and a badge, its old priority filled in as not confirmed", () => {
    const r = row(view(opened(), AFTER), "Restaurants");
    expect(marked(r)).toBe(true);
    expect(badges(r)).toEqual(["Confirmation needed"]);
    expect(text(r)).toContain("Looks renamed from Dining, going by its merchants. Dining was set to Low: confirm that for the new name, or pick another priority.");
    expect(chosen(r)).toEqual(["Low (not confirmed)"]);
    expect(options(r)).toEqual(["Low (not confirmed)", "High", "Medium", "Low", "No priority"]);
    expect(tags(r, "button").map(text)).toEqual(["Confirm Low", "Details"]);
    const why = tags(r, "select")[0]!.attrs["aria-describedby"];
    expect(all(r, (x) => x.attrs.id === why).map(text)[0]).toMatch(/^Looks renamed from Dining/);
  });

  it("leaves the other categories as they were, and usable", () => {
    const on = actions(), was = view(opened(), BEFORE), now = view(opened(), AFTER, on);
    for (const label of ["Rent", "Fuel"]) {
      expect(marked(row(now, label))).toBe(false);
      expect([badges(row(now, label)), chosen(row(now, label)), options(row(now, label))]).toEqual([[], chosen(row(was, label)), ["No priority", "High", "Medium", "Low"]]);
    }
    pick(row(now, "Fuel"), "Medium");
    expect(on.tier.mock.calls).toEqual([["FUEL", "MEDIUM"]]);
    expect(all(now, (x) => x.attrs.disabled === true)).toEqual([]);
  });

  it("each answer is one click or one pick", () => {
    const on = actions(), r = row(view(opened(), AFTER, on), "Restaurants");
    press(r, "Confirm Low");
    for (const label of ["Low", "High", "No priority"]) pick(r, label);
    expect(on.tier.mock.calls).toEqual([["RESTAURANTS", "LOW"], ["RESTAURANTS", "LOW"], ["RESTAURANTS", "HIGH"], ["RESTAURANTS", ""]]);
  });

  it.each([["confirmed", "LOW", { RENT: "HIGH", RESTAURANTS: "LOW" }], ["changed", "MEDIUM", { RENT: "HIGH", RESTAURANTS: "MEDIUM" }], ["left without", "", { RENT: "HIGH" }]] as const)(
    "%s: the priority moves to the new name, there is something to save, and it is not asked again", (_, tier, tiers) => {
      const store = memoryStore(), d = withAnswer(opened(store), AFTER, "RESTAURANTS", tier);
      expect(d.tiers).toEqual(tiers);
      expect(asked(d, AFTER)).toEqual({});
      expect(buttonStates("", "", d.tiers, draftSession("u1", new Map(), store).stored(), true).save).toBe(true);
      expect(asked(saved(d, AFTER), AFTER)).toEqual({});
    });

  it("not answered, it is asked again after saving something else, and after keeping the draft", () => {
    const store = memoryStore(), again = { RESTAURANTS: { from: ["DINING"], tier: "LOW" } };
    const other = withRaisedTarget(rebased(opened(store), AFTER), 5_000_000);
    expect(asked(saved(other, AFTER, store), AFTER)).toEqual(again);
    keepDraft(draftSession("u1", new Map(), store), AFTER, { toast: vi.fn() });
    expect(asked(draftSession("u1", new Map(), store).open(), AFTER)).toEqual(again);
    expect(stored(store).overridesByCategory).toEqual(TIERS);
  });

  it("renamed once more before it was answered, it is asked about under the latest name", () => {
    const d = saved(rebased(opened(), AFTER), AFTER);
    expect(asked(d, plan({ CAFE: "EATING OUT", PIZZA: "EATING OUT", LANDLORD: "RENT" }))).toEqual({ "EATING OUT": { from: ["DINING"], tier: "LOW" } });
  });

  it("back under its old name, it has its priority and there is nothing to ask", () => {
    const d = saved(rebased(opened(), AFTER), AFTER);
    expect(asked(d, BEFORE)).toEqual({});
    expect(chosen(row(view(d, BEFORE), "Dining"))).toEqual(["Low"]);
  });

  it("is recognised in the same visit too, before anything was saved", () => {
    const d = rebased(withAnswer(newDraft(), BEFORE, "FUEL", "MEDIUM"), BEFORE);
    expect(asked(d, plan({ PUMP: "PETROL" }))).toEqual({ PETROL: { from: ["FUEL"], tier: "MEDIUM" } });
  });

  it("the suggested priorities for everything else never answer it", () => {
    const d = opened(), suggested = { ...AFTER, categories: [cat("RESTAURANTS", { suggested_tier: "HIGH" }), cat("FUEL", { suggested_tier: "MEDIUM" })] };
    const buttons = (p: BudgetPlan) => tags(view(d, p), "button").map(text);
    expect(buttons(suggested)).toContain("Apply suggested tiers");
    expect(buttons({ ...suggested, categories: suggested.categories.slice(0, 1) })).not.toContain("Apply suggested tiers");
    const asked = tags(row(view(d, suggested), "Restaurants"), "option"); // the list still marks what is suggested; what is chosen is the open question
    expect([asked.map(text), asked.filter((o) => o.attrs.selected).map(text)]).toEqual([["Low (not confirmed)", "High (Suggested)", "Medium", "Low", "No priority"], ["Low (not confirmed)"]]);
    const others = suggested.categories.filter((c) => !questions(d, suggested).has(c.category));
    expect(withSuggested(d, others).tiers).toEqual({ ...TIERS, FUEL: "MEDIUM" });
    expect(pageSrc).toContain("plan.categories.filter((c) => !asked.has(c.category))");
  });
});

describe("categories that became one", () => {
  const two = plan({ CAFE: "DINING", BOX: "TAKEAWAY" });
  const FOOD = plan({ CAFE: "FOOD", BOX: "FOOD" });

  it("with the same priority: it is suggested, and both old names go with the answer", () => {
    const d = saved(with_({ DINING: "LOW", TAKEAWAY: "LOW" }), two), [q] = questions(d, FOOD).values();
    expect(asked(d, FOOD)).toEqual({ FOOD: { from: ["DINING", "TAKEAWAY"], tier: "LOW" } });
    expect(questionText(q!)).toBe("Dining and Takeaway look merged into this category, going by their merchants. They were set to Low: confirm that here, or pick another priority.");
    expect(withAnswer(d, FOOD, "FOOD", "LOW").tiers).toEqual({ FOOD: "LOW" });
  });

  it("with different ones: none is preferred", () => {
    const d = saved(with_({ DINING: "LOW", TAKEAWAY: "HIGH" }), two), [q] = questions(d, FOOD).values();
    expect(q!.tier).toBeNull();
    expect(questionText(q!)).toBe("Merchants from Dining (Low) and Takeaway (High) are now here. No priority was carried over: assign a tier.");
  });

  it("into one that was there without a priority: asked, and not called a rename", () => {
    const d = saved(with_({ DINING: "LOW" }), BEFORE), p = plan({ CAFE: "FUEL", PIZZA: "FUEL", PUMP: "FUEL" }), [q] = questions(d, p).values();
    expect(asked(d, p)).toEqual({ FUEL: { from: ["DINING"], tier: "LOW" } });
    expect(questionText(q!)).toBe("Dining looks merged into this category, going by its merchants. It was set to Low: confirm that here, or pick another priority.");
  });

  it("into one the user has given a priority: theirs stands, nothing is asked", () => {
    const d = saved(with_(TIERS), BEFORE), p = plan({ CAFE: "RENT", PIZZA: "RENT", LANDLORD: "RENT" });
    expect(asked(d, p)).toEqual({});
    expect(d.tiers.RENT).toBe("HIGH");
  });
});

describe("a split category", () => {
  const AFTER = plan({ CAFE: "COFFEE", PIZZA: "RESTAURANTS", LANDLORD: "RENT", PUMP: "FUEL" });
  const opened = (store?: Store) => saved(with_(TIERS), BEFORE, store);
  const part = (tier: null = null) => ({ from: ["DINING"], tier });

  it("asks for a priority for every part, and suggests none", () => {
    expect(asked(opened(), AFTER)).toEqual({ COFFEE: part(), RESTAURANTS: part() });
  });

  it("marks every part with a note and “Assign tier”; nothing is filled in, and there is nothing to confirm", () => {
    const shown = view(opened(), AFTER);
    expect(rows(shown).filter(marked).map((r) => text(tags(r, "strong")[0]!))).toEqual(["Coffee", "Restaurants"]);
    for (const label of ["Coffee", "Restaurants"]) {
      const r = row(shown, label);
      expect(badges(r)).toEqual(["Assign tier"]);
      expect(text(r)).toContain("Dining looks split, and part of it is now here, going by its merchants. It was set to Low, which was not carried over: assign a tier for this part.");
      expect(chosen(r)).toEqual(["Assign tier"]);
      expect(options(r)).toEqual(["Assign tier", "High", "Medium", "Low"]);
      expect(tags(r, "button").map(text)).toEqual(["Details"]);
    }
    expect([chosen(row(shown, "Rent")), chosen(row(shown, "Fuel"))]).toEqual([["High"], ["No priority"]]);
  });

  it("one part answered leaves the other one asked, still as a split, and the old name in the draft until both are", () => {
    const first = withAnswer(opened(), AFTER, "RESTAURANTS", "LOW");
    expect(first.tiers).toEqual({ ...TIERS, RESTAURANTS: "LOW" });
    expect(asked(first, AFTER)).toEqual({ COFFEE: part() });
    const reloaded = saved(first, AFTER); // saved halfway
    expect(asked(reloaded, AFTER)).toEqual({ COFFEE: part() });
    const both = withAnswer(reloaded, AFTER, "COFFEE", "HIGH");
    expect(both.tiers).toEqual({ RENT: "HIGH", RESTAURANTS: "LOW", COFFEE: "HIGH" });
    expect(asked(saved(both, AFTER), AFTER)).toEqual({});
    expect(asked(withAnswer(both, AFTER, "COFFEE", ""), AFTER)).toEqual({}); // settled: "No priority" is a choice like any other
  });

  it("a part that already has the user's priority keeps it; the rest is still a split", () => {
    const d = saved(with_({ ...TIERS, FUEL: "MEDIUM" }), BEFORE), p = plan({ CAFE: "FUEL", PIZZA: "RESTAURANTS", PUMP: "FUEL" });
    expect(asked(d, p)).toEqual({ RESTAURANTS: part() });
    expect(d.tiers.FUEL).toBe("MEDIUM");
  });

  it("a part without spending on screen counts: the one that shows is not taken for a rename", () => {
    const p = plan({ CAFE: "COFFEE", PIZZA: "RESTAURANTS", LANDLORD: "RENT", PUMP: "FUEL" }, undefined, { categories: [cat("RESTAURANTS"), cat("RENT")] }), d = opened();
    expect(questions(d, p).get("RESTAURANTS")!.tier).toBeNull();
    const answered = withAnswer(d, p, "RESTAURANTS", "LOW");
    expect(answered.tiers.DINING).toBe("LOW"); // Coffee has not been asked about on screen yet
    expect(asked(saved(answered, p), AFTER)).toEqual({ COFFEE: part() });
    expect(text(view(answered, p))).not.toContain("Coffee");
  });

  it("the old name still in use keeps its priority; only the new part is asked about", () => {
    const p = plan({ CAFE: "COFFEE", PIZZA: "DINING", LANDLORD: "RENT", PUMP: "FUEL" }), d = opened();
    expect(asked(d, p)).toEqual({ COFFEE: part() });
    expect([marked(row(view(d, p), "Dining")), chosen(row(view(d, p), "Dining"))]).toEqual([false, ["Low"]]);
    const done = withAnswer(rebased(d, p), p, "COFFEE", "MEDIUM");
    expect(done.tiers).toEqual({ ...TIERS, COFFEE: "MEDIUM" });
    expect(asked(saved(withAnswer(saved(done, p), p, "COFFEE", ""), p), p)).toEqual({});
  });

  it("not answered, the new part is asked about again after a save, also while the old name is in use", () => {
    const p = plan({ CAFE: "COFFEE", PIZZA: "DINING", LANDLORD: "RENT", PUMP: "FUEL" });
    let d = opened();
    for (let trip = 0; trip < 2; trip++) {
      d = saved(withRaisedTarget(rebased(d, p), 5_000_000 + trip), p);
      expect(asked(d, p)).toEqual({ COFFEE: part() });
      expect(asked(d, AFTER)).toEqual({ COFFEE: part(), RESTAURANTS: part() }); // and the rest still counts if it moves later
    }
  });

  it("spending still on screen under the old name counts as in use, even when its merchants have all moved on", () => {
    const p = plan({ CAFE: "RESTAURANTS", PIZZA: "RESTAURANTS" }, undefined, { categories: [cat("DINING"), cat("RESTAURANTS")] }), d = opened();
    expect(asked(d, p)).toEqual({ RESTAURANTS: part() });
    expect(withAnswer(d, p, "RESTAURANTS", "LOW").tiers).toMatchObject({ DINING: "LOW", RESTAURANTS: "LOW" });
  });

  it("one merchant sorted into a category that was already there is a correction, not a split", () => {
    expect(asked(opened(), plan({ CAFE: "FUEL", PIZZA: "DINING", LANDLORD: "RENT", PUMP: "FUEL" }))).toEqual({});
  });
});

describe("the 3- and the 6-month view of the same data", () => {
  // Dining's last rows are four months old, so only the longer view has them on screen; `recorded_categories` is the
  // same in both (tests/test_budget_advisor.py), and so must be everything that is read off it
  const views = (merchants: Record<string, string>): BudgetPlan[] => [["RESTAURANTS", "RENT", "FUEL"], ["RESTAURANTS", "RENT", "FUEL", "DINING"]]
    .map((onScreen) => plan(merchants, undefined, { categories: onScreen.map((c) => cat(c)), recorded_categories: ["DINING", "FUEL", "RENT", "RESTAURANTS"] }));
  const renamed = views({ CAFE: "RESTAURANTS", PIZZA: "RESTAURANTS", LANDLORD: "RENT", PUMP: "FUEL" });
  const opened = () => saved(with_(TIERS), BEFORE);

  it("asks the same, with the same badge: a priority to assign, none to confirm", () => {
    for (const p of renamed) {
      expect(asked(opened(), p)).toEqual({ RESTAURANTS: { from: ["DINING"], tier: null } });
      expect(badges(row(view(opened(), p), "Restaurants"))).toEqual(["Assign tier"]);
    }
  });

  it("asks nothing in either about a merchant that went into a category that was already there", () => {
    for (const p of views({ CAFE: "FUEL", PIZZA: "FUEL", LANDLORD: "RENT", PUMP: "FUEL" })) expect(asked(opened(), p)).toEqual({});
  });

  it("an answer given in one leaves the other as it was: Dining keeps its priority, and nothing is asked again", () => {
    for (const p of renamed) for (const other of renamed) {
      const d = withAnswer(opened(), p, "RESTAURANTS", "MEDIUM");
      expect(d.tiers).toEqual({ ...TIERS, RESTAURANTS: "MEDIUM" });
      expect(asked(saved(d, p), other)).toEqual({});
    }
  });

  it("a draft saved in either is based on the same data", () => {
    const [short, long] = renamed.map((p) => saved(opened(), p).baseline);
    expect(short).toEqual(long);
    expect(short!.categories).toEqual(["DINING", "FUEL", "RENT"]); // not Restaurants, which is still asked about
  });
});

describe("when there is nothing to go by", () => {
  it("a category without spending is not a renamed one: its priority waits in the draft", () => {
    const d = saved(with_(TIERS), BEFORE), quiet = plan({ LANDLORD: "RENT", PUMP: "FUEL", SHOE: "SHOPPING" });
    expect(asked(d, quiet)).toEqual({});
    expect(saved(d, quiet).tiers).toEqual(TIERS);
    expect(asked(saved(d, quiet), plan({ CAFE: "RESTAURANTS", PIZZA: "RESTAURANTS" }))).toEqual({ RESTAURANTS: { from: ["DINING"], tier: "LOW" } });
  });

  it("the names suggested before the first import are not categories in use", () => {
    const cold = plan({ CAFE: "DINING" }, undefined, { data_state: "NO_HISTORY",
      categories: [cat("DINING", { median_paise: null, current_paise: 100 }), cat("RENT", { median_paise: null })] });
    expect(rebased(with_({ DINING: "LOW" }), cold).baseline).toEqual({ latestPeriodId: "2026-12", categories: ["DINING"], merchants: { DINING: ["CAFE"] } });
    const renamed = plan({ CAFE: "COFFEE" }, undefined, { data_state: "NO_HISTORY",
      categories: [cat("COFFEE", { median_paise: null, current_paise: 100 }), cat("DINING", { median_paise: null })] });
    expect(asked(rebased(with_({ DINING: "LOW" }), cold), renamed)).toEqual({ COFFEE: { from: ["DINING"], tier: "LOW" } });
  });

  it("a draft without a baseline, and a plan that cannot tell, ask nothing", () => {
    expect(asked(with_(TIERS), plan({ CAFE: "RESTAURANTS" }))).toEqual({});
    expect(asked(saved(with_(TIERS), BEFORE), { ...BEFORE, dataset: null })).toEqual({});
  });

  it("names like an object's own are only names", () => {
    const d: Draft = { ...with_({ DINING: "LOW" }), baseline: { latestPeriodId: null, categories: [], merchants: { DINING: ["constructor", "toString"] } } };
    expect(asked(d, plan({ CAFE: "RESTAURANTS" }))).toEqual({});
    expect(asked(with_({}), plan({ CAFE: "constructor" }))).toEqual({});
    expect([...questions({ ...d, baseline: { ...d.baseline!, merchants: { DINING: ["CAFE"] } } }, plan({ CAFE: "constructor" })).keys()]).toEqual(["constructor"]);
  });
});

describe("a category that only this visit's sorting shows", () => {
  // as the server answers while CAFE is sorted into Transport: the row is on screen, but nothing is stored under it
  const sorted = plan({ CAFE: "DINING", PIZZA: "DINING", LANDLORD: "RENT" }, undefined,
    { categories: [cat("DINING"), cat("RENT"), cat("TRANSPORT")], recorded_categories: ["DINING", "RENT"] });
  const reallyMoved = plan({ CAFE: "TRANSPORT", PIZZA: "DINING", LANDLORD: "RENT" });
  const stillAsked = { TRANSPORT: { from: ["DINING"], tier: null } };

  it("is not noted by Save draft, so a real move into it is still asked about", () => {
    const d = saved(with_(TIERS), sorted);
    expect(d.baseline!.categories).toEqual(["DINING", "RENT"]);
    expect(asked(d, reallyMoved)).toEqual(stillAsked);
  });

  it("nor by Keep draft as it is", () => {
    const store = memoryStore();
    saved(with_(TIERS), plan({ CAFE: "DINING", PIZZA: "DINING", LANDLORD: "RENT" }), store);
    keepDraft(draftSession("u1", new Map(), store), sorted, { toast: vi.fn() });
    expect(stored(store).baseline!.categories).toEqual(["DINING", "RENT"]);
    expect(asked(draftSession("u1", new Map(), store).open(), reallyMoved)).toEqual(stillAsked);
  });

  it("and sorting merchants away does not make their stored category look gone", () => {
    // Dining's older rows are still in the window; on screen the sorting has emptied it
    const p = plan({ CAFE: "RESTAURANTS" }, undefined, { categories: [cat("TRANSPORT")], recorded_categories: ["DINING", "RESTAURANTS"] });
    const d = saved(with_({ DINING: "LOW" }), BEFORE);
    expect(asked(d, p)).toEqual({ RESTAURANTS: { from: ["DINING"], tier: null } }); // a split still, not a rename
  });
});

describe("a name that is only written another way", () => {
  const change = (from: string, to: string) => {
    const d = saved(with_({ [from]: "LOW", RENT: "HIGH" }), plan({ SWIGGY: from, ZOMATO: from, LANDLORD: "RENT" }));
    const after = plan({ SWIGGY: to, ZOMATO: to, LANDLORD: "RENT" });
    return { d, after, q: questions(d, after).get(to)! };
  };

  it("says that the formatting changed, with both names as stored", () => {
    const { q } = change("APP ORDERS", "APP_ORDER");
    expect(questionText(q)).toBe("Category formatting changed (APP ORDERS -> APP_ORDER). Prior tier was Low - confirm if you want to keep it.");
  });

  it("still applies nothing until it is confirmed", () => {
    const { d, after, q } = change("APP ORDERS", "APP_ORDER"), r = row(view(d, after), "App Order");
    expect(text(r)).toContain(questionText(q));
    expect([marked(r), badges(r), chosen(r)]).toEqual([true, ["Confirmation needed"], ["Low (not confirmed)"]]);
    expect(tags(r, "button").map(text)).toEqual(["Confirm Low", "Details"]);
    expect(budgetQuery(d).priority_overrides).toEqual({ "APP ORDERS": "LOW", RENT: "HIGH" });
    expect(withAnswer(d, after, "APP_ORDER", "LOW").tiers).toEqual({ RENT: "HIGH", APP_ORDER: "LOW" });
  });

  // The names are the rows of contracts/names.json: tests/test_contracts.py runs them on the server's side.
  const bothWays = (a: string, b: string): [string, string][] => [[a, b], [b, a]];
  /** As `change`, with one merchant left under the old name: only a name that is alike has a priority to suggest then. */
  const part = (from: string, to: string) =>
    questions(saved(with_({ [from]: "LOW" }), plan({ SWIGGY: from, ZOMATO: from })), plan({ SWIGGY: to, ZOMATO: from })).get(to)!;

  it.each(names.alike)("%s -> %s is never called a rename, a merge or a split (%s)", (a, b) => {
    for (const [from, to] of bothWays(a, b)) {
      const { q } = change(from, to), words = questionText(q);
      expect(words).toBe(`Category formatting changed (${from} -> ${to}). Prior tier was Low - confirm if you want to keep it.`);
      expect(words).not.toMatch(/renamed|merged|split|merchants/);
      expect(part(from, to)).toMatchObject({ reformatted: true, tier: "LOW" });
    }
  });

  it.each(names.different)("%s -> %s is another name, told by its merchants (%s)", (a, b) => {
    for (const [from, to] of bothWays(a, b)) {
      expect(questionText(change(from, to).q)).toMatch(/^Looks renamed from .+, going by its merchants\./);
      expect(part(from, to)).toMatchObject({ reformatted: false, tier: null });
      expect(questionText(part(from, to))).toMatch(/^.+ looks split, and part of it is now here, .+ assign a tier for this part\.$/);
    }
  });

  it.each(names.alike)("%s and %s are two categories all the same, each with the priority it was given (%s)", (a, b) => {
    const d = saved(with_({ [a]: "LOW", [b]: "HIGH" }), plan({ SWIGGY: a, ZOMATO: b }));
    expect(asked(d, plan({ SWIGGY: b, ZOMATO: b }))).toEqual({});
    expect(budgetQuery(d).priority_overrides).toEqual({ [a]: "LOW", [b]: "HIGH" });
  });

  it("with rows left under the old spelling, the new one is still only a confirmation, and the old keeps its priority", () => {
    const d = saved(with_({ "APP ORDERS": "LOW" }), plan({ SWIGGY: "APP ORDERS", ZOMATO: "APP ORDERS" }));
    const p = plan({ SWIGGY: "APP_ORDER", ZOMATO: "APP ORDERS" });
    expect(questions(d, p).get("APP_ORDER")).toMatchObject({ reformatted: true, tier: "LOW" });
    expect(withAnswer(d, p, "APP_ORDER", "LOW").tiers).toEqual({ "APP ORDERS": "LOW", APP_ORDER: "LOW" });
  });

  it("merchants that went to another category as well are told by their merchants there", () => {
    const d = saved(with_({ "APP ORDERS": "LOW" }), plan({ SWIGGY: "APP ORDERS", ZOMATO: "APP ORDERS" }));
    const p = plan({ SWIGGY: "APP_ORDER", ZOMATO: "GROCERIES" });
    expect(questionText(questions(d, p).get("APP_ORDER")!)).toMatch(/^Category formatting changed \(APP ORDERS -> APP_ORDER\)/);
    expect(questions(d, p).get("GROCERIES")!.tier).toBeNull();
    expect(questionText(questions(d, p).get("GROCERIES")!)).toMatch(/^App Orders looks split/);
  });

  it("two spellings with different priorities: both names, and none preferred", () => {
    const d = saved(with_({ "APP ORDERS": "LOW", "APP-ORDERS": "HIGH" }), plan({ SWIGGY: "APP ORDERS", ZOMATO: "APP-ORDERS" }));
    const q = questions(d, plan({ SWIGGY: "APP_ORDER", ZOMATO: "APP_ORDER" })).get("APP_ORDER")!;
    expect(q.tier).toBeNull();
    expect(questionText(q)).toBe("Category formatting changed (APP ORDERS, APP-ORDERS -> APP_ORDER). Prior tiers were Low and High - assign one.");
  });

  it.each([[{ "APP ORDERS": "LOW", DINING: "LOW" }], [{ DINING: "LOW", "APP ORDERS": "LOW" }]] as const)(
    "a spelling that another category joins is a move between categories, whichever is listed first (%o)", (tiers) => {
      const d = saved(with_({ ...tiers }), plan({ SWIGGY: "APP ORDERS", CAFE: "DINING" }));
      const q = questions(d, plan({ SWIGGY: "APP_ORDER", CAFE: "APP_ORDER" })).get("APP_ORDER")!;
      expect(q).toMatchObject({ reformatted: false, tier: "LOW" });
      expect(questionText(q)).toContain("look merged into this category, going by their merchants.");
    });
});

describe("where the questions show", () => {
  const many = Array.from({ length: BUDGET_LIST + 3 }, (_, i) => `GROUP ${i}`);
  const p = plan({ ...Object.fromEntries(many.map((c) => [`SHOP ${c}`, c])), CAFE: "RESTAURANTS" });
  const d = saved(with_({ DINING: "LOW" }), plan({ CAFE: "DINING" }));

  it("a marked category is never hidden behind Show more, and stays in place when answered", () => {
    const labels = (n: El) => rows(n).map((r) => text(tags(r, "strong")[0]!));
    const shown = view(d, p);
    expect(labels(shown)).toEqual([...many.slice(0, BUDGET_LIST).map((c) => c.replace("GROUP", "Group")), "Restaurants"]);
    expect(tags(shown, "button").map(text)).toContain("Show more");
    const answered = withAnswer(d, p, "RESTAURANTS", "LOW");
    expect(answered.open.categories).toBe(true);
    expect(labels(view(answered, p))).toHaveLength(BUDGET_LIST + 4);
    expect(withAnswer(d, p, "GROUP 0", "LOW").open.categories).toBe(false);
  });

  it("the figures say which categories they count without a priority, and that nothing is blocked", () => {
    expect(text(view(d, p))).toContain("Restaurants has no priority in this plan yet, because categories changed since you set your priorities. Choose under “Categories and priorities” when you are ready; everything else works as usual.");
    expect(waitingText(["COFFEE", "RESTAURANTS"])).toMatch(/^Coffee and Restaurants have no priority/);
    expect(waitingText(["A", "B", "C", "D", "E"])).toMatch(/^A, B, C and 2 more have no priority/);
    expect(text(view(withAnswer(d, p, "RESTAURANTS", "LOW"), p))).not.toContain("no priority in this plan yet");
  });
});

describe("what is stored of it", () => {
  it("the latest month, the categories, and the merchants of those with a priority only", () => {
    const store = memoryStore(), toast = vi.fn();
    saveDraft(draftSession("u1", new Map(), store), rebased(with_(TIERS), BEFORE), "2026-12", { toast });
    expect(JSON.parse(store.data.get(budgetDraftKey("u1"))!).baseline).toEqual({
      latestPeriodId: "2026-12", categories: ["DINING", "FUEL", "RENT"], merchants: { DINING: ["CAFE", "PIZZA"], RENT: ["LANDLORD"] } });
    expect(toast.mock.calls.map((c) => c[0])).toEqual(["ok"]);
  });

  const good = (baseline: unknown) => JSON.stringify({ schemaVersion: 1, targetAmount: null, overridesByCategory: { DINING: "LOW" }, savedPeriodId: "2026-12", updatedAt: NOW.toISOString(), baseline });
  const fine: Baseline = { latestPeriodId: "2026-12", categories: ["DINING"], merchants: { DINING: ["CAFE"] } };

  it("is read back, also without any month; what does not belong is dropped", () => {
    expect(parseSavedDraft(good(fine))).toMatchObject({ status: "saved", saved: { baseline: fine } });
    expect(parseSavedDraft(good({ ...fine, latestPeriodId: null, extra: 1 }))).toMatchObject({ status: "saved", saved: { baseline: { ...fine, latestPeriodId: null } } });
    const read = parseSavedDraft(good({ ...fine, extra: 1 }));
    expect(read.status === "saved" && Object.keys(read.saved.baseline!)).toEqual(["latestPeriodId", "categories", "merchants"]);
  });

  it.each([
    ["null", null], ["a list", []], ["no month", { ...fine, latestPeriodId: undefined }], ["a month written backwards", { ...fine, latestPeriodId: "12-2026" }],
    ["categories that are not names", { ...fine, categories: [1] }], ["no categories", { ...fine, categories: undefined }],
    ["merchants as a list", { ...fine, merchants: ["CAFE"] }], ["merchants that are not names", { ...fine, merchants: { DINING: [null] } }],
  ])("a damaged one (%s) makes the draft unreadable, like any other field", (_, wrong) => {
    expect(parseSavedDraft(good(wrong))).toEqual({ status: "unreadable" });
  });
});

describe("on the page (source text: there is no DOM here)", () => {
  it("every change and every save goes by the plan on screen", () => {
    expect(pageSrc).toContain("const next = plan ? rebased(wanted, plan) : wanted;");
    expect(pageSrc).toMatch(/draft = rebased\(draft, plan\);\s+saveDraft\(session, draft, plan\.current_month\.month, \{ toast \}\);/);
  });

  it("the reminder is about the saved draft, sits below the buttons, and is no browser notification", () => {
    expect(pageSrc).toContain('stored.status === "saved" ? draftReview(stored.saved, plan) : null');
    expect(pageSrc).toContain('h("div", { class: "budget-plot" }, remove, save, plotButton),\n    targetNote, draftNote, review.el);');
    expect(pageSrc).not.toMatch(/Notification|alert\(|confirm\(/);
  });

  it("Confirm hands the focus to the choice beside it", () => {
    expect(pageSrc).toContain('control(key.replace(/^confirm:/, "tier:"))');
  });
});
