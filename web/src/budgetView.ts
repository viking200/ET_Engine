// Budget Plotter: the draft a user builds up, what is asked of the server for it, and the views of its answer. Pure:
// elements are made through the `h` passed in, so all of this renders in tests without a DOM. Every amount comes from
// the server; wording is in budgetText.ts.
import {
  APPLY_SUGGESTED, AS_RECORDED, capLabel, categoryLabel, confidenceText, culpritsText, currentMonthText, floorText, headline,
  HOW_IT_WORKS, merchantLabel, MERCHANTS_NOTE, merchantSpend, noteText, OPEN_HEALTH, PAUSED, raiseLabel, REBUILD_FAILED_FIX,
  savingsText, stateBanner, TIER_LABEL, TIER_OPTIONS, uncoveredText,
} from "./budgetText";
import { cycleLabel } from "./cycleView";
import type { MakeEl } from "./mccFix";
import { formatPaise, ParseError, paiseToInput, parseRupeesToPaise } from "./money";
import type { BudgetCategory, BudgetMerchant, BudgetPlan, BudgetQuery, BudgetTarget, BudgetTier } from "./types";

/** Categories and merchants listed before "Show more". */
export const BUDGET_LIST = 6;
/** The detail dialog fits one screen: at most this many months and merchants. */
export const DETAIL_MONTHS = 6, DETAIL_MERCHANTS = 5;

// --- the draft: this visit only, never sent anywhere but in the plan request ------------------------------------
export type BudgetList = "categories" | "merchants";
export interface Draft {
  /** The target boxes as typed. */
  min: string; max: string;
  target: BudgetTarget | null;
  months: 3 | 6;
  tiers: Record<string, BudgetTier>;
  moved: Record<string, string>;
  excluded: string[];
  open: Record<BudgetList, boolean>;
}
export const newDraft = (): Draft => ({ min: "", max: "", target: null, months: 3, tiers: {}, moved: {}, excluded: [], open: { categories: false, merchants: false } });

const without = <T>(o: Record<string, T>, key: string): Record<string, T> => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

export const withTier = (d: Draft, category: string, tier: BudgetTier | ""): Draft =>
  ({ ...d, tiers: tier ? { ...d.tiers, [category]: tier } : without(d.tiers, category) });

/** Fills in the suggested tier wherever the user has not picked one; their own picks stay. */
export const withSuggested = (d: Draft, categories: readonly BudgetCategory[]): Draft => ({
  ...d, tiers: { ...Object.fromEntries(categories.flatMap((c) => (c.suggested_tier ? [[c.category, c.suggested_tier] as const] : []))), ...d.tiers },
});

export const withCategory = (d: Draft, merchant: string, category: string): Draft =>
  ({ ...d, moved: category ? { ...d.moved, [merchant]: category } : without(d.moved, merchant) });

export const withMonth = (d: Draft, month: string, include: boolean): Draft =>
  ({ ...d, excluded: include ? d.excluded.filter((m) => m !== month) : [...new Set([...d.excluded, month])].sort() });

/** The upper end of the target raised to `paise`; the lower end stays where the user put it. */
export const withRaisedTarget = (d: Draft, paise: number): Draft => {
  const target = { min_paise: d.target?.min_paise ?? paise, max_paise: paise };
  return { ...d, target, min: paiseToInput(target.min_paise), max: paiseToInput(paise) };
};

/** The two target boxes -> a range. One box alone is a single amount; both empty is no target. */
export function parseTarget(min: string, max: string): BudgetTarget | null {
  const [low, high] = [min, max].map((s) => (s.trim() ? parseRupeesToPaise(s) : null)) as [number | null, number | null];
  if (low === null && high === null) return null;
  const target = { min_paise: (low ?? high)!, max_paise: (high ?? low)! };
  if (target.min_paise === 0 || target.max_paise === 0) throw new ParseError("The target must be more than ₹0");
  if (target.min_paise > target.max_paise) throw new ParseError("The first amount is above the second. Enter the lower end of your target first.");
  return target;
}

export const budgetQuery = (d: Draft): BudgetQuery => ({
  target_min: d.target?.min_paise, target_max: d.target?.max_paise, months: d.months,
  priority_overrides: d.tiers, category_overrides: d.moved, exclude_months: d.excluded,
});

/** Runs loads so that only the newest one reports back: an answer that was overtaken, or its failure, is dropped. */
export function createLatest() {
  let newest = 0;
  return async <T>(load: () => Promise<T>, done: (value: T) => void, failed: (e: unknown) => void): Promise<void> => {
    const mine = ++newest;
    let value: T;
    try { value = await load(); } catch (e) { if (mine === newest) failed(e); return; }
    if (mine === newest) done(value);
  };
}

// --- the answer ------------------------------------------------------------------------------------------------------
export interface BudgetActions {
  tier(category: string, tier: BudgetTier | ""): void;
  applySuggested(): void;
  move(merchant: string, category: string): void;
  month(month: string, include: boolean): void;
  raise(paise: number): void;
  toggle(list: BudgetList): void;
  details(c: BudgetCategory): void;
  health(): void;
}

const button = <N>(h: MakeEl<N>, label: string, key: string, onclick: () => void, o: { cls?: string; aria?: string; expanded?: boolean } = {}): N =>
  h("button", { type: "button", class: `btn sm${o.cls ? ` ${o.cls}` : ""}`, dataset: { key }, "aria-label": o.aria, "aria-expanded": o.expanded === undefined ? undefined : String(o.expanded), onclick }, label);

const choice = <N>(h: MakeEl<N>, key: string, aria: string, options: readonly (readonly [string, string])[], value: string, onPick: (v: string) => void): N =>
  h("select", { class: "filter-select", dataset: { key }, "aria-label": aria, onchange: (e: Event) => onPick((e.currentTarget as HTMLSelectElement).value) },
    options.map(([v, label]) => h("option", { value: v, selected: v === value }, label)));

/** The first few rows, and one button that shows the rest or puts them away. */
function shortList<N>(h: MakeEl<N>, name: BudgetList, rows: N[], open: boolean, on: BudgetActions): N[] {
  return [h("ul", { class: "items" }, open ? rows : rows.slice(0, BUDGET_LIST)),
    ...(rows.length > BUDGET_LIST ? [h("div", { class: "row end" },
      button(h, open ? "Show less" : "Show more", `toggle:${name}`, () => on.toggle(name), { cls: "ghost", expanded: open }))] : [])];
}

const fact = <N>(h: MakeEl<N>, label: string, value: string): N => h("div", { class: "fact" }, h("dt", null, label), h("dd", null, value));

function categoryRow<N>(h: MakeEl<N>, p: BudgetPlan, c: BudgetCategory, on: BudgetActions): N {
  const label = categoryLabel(c.category);
  const facts = c.median_paise !== null ? `Typical month ${formatPaise(c.median_paise)} · lowest ${formatPaise(c.lowest_paise)}`
    : c.current_paise ? `${formatPaise(c.current_paise)} so far this month` : "No spending yet";
  return h("li", { class: "item budget-row" },
    h("div", { class: "item-main" },
      h("strong", null, label),
      h("div", { class: "muted" }, facts),
      c.suggested_cap_paise !== null ? h("div", { class: "budget-cap" }, `Suggested cap ${formatPaise(c.suggested_cap_paise)} a month`) : null,
      !c.tier && c.suggested_tier ? h("div", { class: "muted" }, `Suggested: ${TIER_LABEL[c.suggested_tier]}`) : null),
    choice(h, `tier:${c.category}`, `Priority of ${label}`, TIER_OPTIONS, c.tier ?? "", (v) => on.tier(c.category, v as BudgetTier | "")),
    p.window.used.length ? button(h, "Details", `details:${c.category}`, () => on.details(c), { cls: "ghost", aria: `Details of ${label}` }) : null);
}

function categoriesPanel<N>(h: MakeEl<N>, p: BudgetPlan, d: Draft, on: BudgetActions): N | null {
  if (!p.categories.length && !p.committed.emi_paise && !p.committed.fees_paise) return null;
  const pending = p.categories.some((c) => c.suggested_tier && !c.tier);
  const committed = ([["EMI instalments", p.committed.emi_paise], ["Card fees", p.committed.fees_paise]] as const).filter(([, paise]) => paise);
  return h("section", { class: "panel" },
    h("div", { class: "row between wrap" }, h("h2", null, "Categories and priorities"),
      pending ? button(h, APPLY_SUGGESTED, "apply", on.applySuggested) : null),
    h("p", { class: "muted" }, "Nothing is locked or cut until you choose a priority."),
    shortList(h, "categories", p.categories.map((c) => categoryRow(h, p, c, on)), d.open.categories, on),
    committed.length ? h("dl", { class: "facts budget-committed" }, committed.map(([label, paise]) => fact(h, `${label} (already committed)`, `${formatPaise(paise)} in a typical month`))) : null);
}

function merchantsPanel<N>(h: MakeEl<N>, p: BudgetPlan, d: Draft, on: BudgetActions): N | null {
  if (!p.merchants.length) return null;
  const known = [...new Set([...p.recommended, ...p.categories].map((c) => c.category))].sort();
  const row = (m: BudgetMerchant): N => h("li", { class: "item budget-row" },
    h("div", { class: "item-main" }, h("strong", null, merchantLabel(m.merchant)), h("div", { class: "muted" }, merchantSpend(m, p.window.used.length))),
    choice(h, `move:${m.merchant}`, `Category of ${merchantLabel(m.merchant)}`,
      [["", m.moved ? AS_RECORDED : `${AS_RECORDED}: ${categoryLabel(m.category)}`], ...known.map((c) => [c, categoryLabel(c)] as const)],
      m.moved ? m.category : "", (v) => on.move(m.merchant, v)));
  return h("section", { class: "panel" }, h("h2", null, "Sort merchants into categories"), h("p", { class: "muted" }, MERCHANTS_NOTE),
    shortList(h, "merchants", p.merchants.map(row), d.open.merchants, on));
}

function monthsPanel<N>(h: MakeEl<N>, p: BudgetPlan, on: BudgetActions): N | null {
  if (!p.months.length) return null;
  const parts = (m: BudgetPlan["months"][number]): string => [m.emi_paise ? `EMIs ${formatPaise(m.emi_paise)}` : "", m.fees_paise ? `fees ${formatPaise(m.fees_paise)}` : ""].filter(Boolean).join(" · ");
  return h("section", { class: "panel" }, h("h2", null, "Complete months"),
    p.notes.length ? h("ul", { class: "plain-list budget-notes" }, p.notes.map((n) => h("li", null, noteText(n, p.target)))) : null,
    h("ul", { class: "items" }, p.months.map((m) => {
      const label = cycleLabel(m.month);
      return h("li", { class: `item${m.included ? "" : " left-out"}` },
        h("div", { class: "item-main" }, h("strong", null, label), h("span", { class: "muted" }, m.included ? "" : " left out"),
          parts(m) ? h("div", { class: "muted" }, `Includes ${parts(m)}`) : null),
        h("span", { class: "num" }, formatPaise(m.spent_paise)),
        button(h, m.included ? "Leave out" : "Include", `month:${m.month}`, () => on.month(m.month, !m.included),
          { cls: "ghost", aria: `${m.included ? "Leave out" : "Include"} ${label}` }));
    })),
    h("p", { class: "muted" }, currentMonthText(p)));
}

/** What is not covered, with the two ways to close it. Neither happens by itself. */
function uncovered<N>(h: MakeEl<N>, p: BudgetPlan, on: BudgetActions): N | null {
  const { remaining_uncovered_gap_paise: left, target_to_close_paise: raise } = p.gap;
  if (!left) return null;
  const medium = p.categories.filter((c) => c.tier === "MEDIUM" && c.cap_room_paise);
  return h("div", { class: "note" }, h("p", null, uncoveredText(left)),
    h("div", { class: "row wrap" },
      medium.map((c) => button(h, capLabel(c.category, c.cap_room_paise!), `cap:${c.category}`, () => on.tier(c.category, "LOW"))),
      raise ? button(h, raiseLabel(raise), "raise", () => on.raise(raise)) : null));
}

function summaryPanel<N>(h: MakeEl<N>, p: BudgetPlan, on: BudgetActions): N {
  const banner = stateBanner(p), confidence = confidenceText(p), over = !!p.gap.total_paise;
  const top = p.totals.max_month, lines = [culpritsText(p), savingsText(p)];
  return h("section", { class: "panel" },
    banner ? h("p", { class: "note budget-banner", role: "status" }, banner) : null,
    headline(p) ? h("h2", { class: over ? "budget-over" : "" }, headline(p)) : null,
    lines.map((line) => (line ? h("p", null, line) : null)),
    uncovered(h, p, on),
    p.totals.median_paise !== null ? h("dl", { class: "facts" },
      fact(h, "Typical month", formatPaise(p.totals.median_paise)),
      p.totals.months_over_target !== null ? fact(h, "Months over target", `${p.totals.months_over_target} of ${p.window.used.length}`) : null,
      top ? fact(h, "Largest month", `${cycleLabel(top.month)} (${formatPaise(top.spent_paise)})`) : null,
      p.data_state === "READY" ? null : fact(h, "Savings estimate", PAUSED)) : null,
    confidence ? h("p", { class: "muted" }, confidence) : null,
    !p.months.length && p.current_month.spent_paise ? h("p", { class: "muted" }, currentMonthText(p)) : null,
    h("details", { class: "disclosure" }, h("summary", null, "How this is worked out"),
      h("div", { class: "disclosure-body" }, h("ul", { class: "plain-list" }, [...HOW_IT_WORKS, floorText(p)].map((t) => h("li", null, t))))));
}

export function budgetView<N>(h: MakeEl<N>, p: BudgetPlan, d: Draft, on: BudgetActions): N {
  if (p.data_state === "REBUILD_FAILED") return h("div", { class: "banner error", role: "alert" },
    h("strong", null, stateBanner(p)), h("p", null, h("strong", null, "How to fix: "), REBUILD_FAILED_FIX),
    button(h, OPEN_HEALTH, "health", on.health));
  return h("div", { class: "stack" }, summaryPanel(h, p, on), monthsPanel(h, p, on), categoriesPanel(h, p, d, on), merchantsPanel(h, p, d, on));
}

/** One category, for the dialog: a fixed number of short lines, so that it never needs to scroll. */
export function categoryDetail<N>(h: MakeEl<N>, c: BudgetCategory, merchants: readonly BudgetMerchant[]): N {
  const mine = merchants.filter((m) => m.category === c.category), more = mine.length - DETAIL_MERCHANTS;
  const line = (label: string, paise: number): N => h("li", null, h("span", { class: "budget-name" }, label), h("span", { class: "num" }, formatPaise(paise)));
  return h("div", { class: "budget-detail" },
    h("dl", { class: "facts" },
      fact(h, "Priority", c.tier ? TIER_LABEL[c.tier] : "Not set"),
      fact(h, "Typical month", formatPaise(c.median_paise)),
      fact(h, "Lowest month", formatPaise(c.lowest_paise)),
      c.suggested_cap_paise !== null ? fact(h, "Suggested cap", formatPaise(c.suggested_cap_paise)) : null),
    h("div", { class: "budget-columns" },
      h("div", null, h("h4", null, "By month"), h("ul", null, c.months.slice(-DETAIL_MONTHS).map((m) => line(cycleLabel(m.month), m.spent_paise)))),
      mine.length ? h("div", null, h("h4", null, "Top merchants"),
        h("ul", null, mine.slice(0, DETAIL_MERCHANTS).map((m) => line(merchantLabel(m.merchant), m.spent_paise))),
        more > 0 ? h("p", { class: "muted" }, `and ${more} more`) : null) : null));
}
