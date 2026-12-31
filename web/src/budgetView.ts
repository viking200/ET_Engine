// Budget Plotter: the draft a user builds up, what is asked of the server for it, and the views of its answer. Pure:
// elements are made through the `h` passed in, so all of this renders in tests without a DOM. Every amount comes from
// the server; wording is in budgetText.ts.
import { type Baseline, type DraftReview, moves, type Question, questions } from "./budgetBaseline";
import {
  APPLY_NOTE, APPLY_SUGGESTED, AS_RECORDED, ASSIGN_TIER, capLabel, categoryLabel, confidenceText, CONFIRM_NEEDED, confirmLabel, culpritsText,
  currentMonthText, floorText, headline, HOW_IT_WORKS, INCLUDE_AGAIN, KEEP_DRAFT, LEAVE_OUT, LEFT_OUT, merchantLabel, MERCHANTS_NOTE, merchantSpend,
  monthsUsed, NOT_OVER, notConfirmed, noteText, OPEN_HEALTH, OVER_BANDS, PAUSED, PAUSED_NOTE, PER_MONTH, PRIORITY_ORDER, questionText,
  raiseLabel, REBUILD_FAILED_FIX, reviewText, savingsText, stateBanner, suggestedTier, TARGET_NEEDS_FROM, TARGET_TOO_LARGE, TARGET_UPSIDE_DOWN,
  TARGET_ZERO, TIER_LABEL, TIER_MEANS, TIER_OPTIONS, tierPriority, typicalNote, uncoveredText, waitingText,
} from "./budgetText";
import { cycleLabel, type Tone } from "./cycleView";
import type { MakeEl } from "./mccFix";
import { formatPaise, ParseError, paiseToInput, parseRupeesToPaise } from "./money";
import { AMOUNT_NUMBERS_ONLY, amountTextError } from "./numericInput";
import type { BudgetCategory, BudgetMerchant, BudgetPlan, BudgetQuery, BudgetTarget, BudgetTier } from "./types";

/** Categories and merchants listed before "Show more". */
export const BUDGET_LIST = 6;
/** The detail dialog fits one screen: at most this many months and merchants. */
export const DETAIL_MONTHS = 6, DETAIL_MERCHANTS = 5;
/** The most a monthly target can be, at either end of a range: 10^13 paise (₹1,00,00,00,00,000). The server has the same
 *  limit (`MAX_TARGET_PAISE` in budget_advisor.py) and gives no plan at all for more. */
export const MAX_TARGET_PAISE = 10_000_000_000_000;

// --- the draft: sent nowhere but in the plan request; stored only on Save draft (budgetDraft.ts) ----------------
export type BudgetList = "categories" | "merchants";
export interface Draft {
  /** The target boxes as typed. */
  min: string; max: string;
  /** What the plan is asked with, so never above the limit, whatever the boxes hold (budgetDraft.ts `restoreDraft`). */
  target: BudgetTarget | null;
  months: 3 | 6;
  tiers: Record<string, BudgetTier>;
  moved: Record<string, string>;
  excluded: string[];
  open: Record<BudgetList, boolean>;
  /** What the priorities were last looked at with (budgetBaseline.ts); missing until a plan has been on screen. */
  baseline?: Baseline;
}
export const newDraft = (): Draft => ({ min: "", max: "", target: null, months: 3, tiers: {}, moved: {}, excluded: [], open: { categories: false, merchants: false } });

const without = <T>(o: Record<string, T>, key: string): Record<string, T> => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

export const withTier = (d: Draft, category: string, tier: BudgetTier | ""): Draft =>
  ({ ...d, tiers: tier ? { ...d.tiers, [category]: tier } : without(d.tiers, category) });

/** Fills in the suggested tier wherever the user has not picked one; their own picks stay. */
export const withSuggested = (d: Draft, categories: readonly BudgetCategory[]): Draft => ({
  ...d, tiers: { ...Object.fromEntries(categories.flatMap((c) => (c.suggested_tier ? [[c.category, c.suggested_tier] as const] : []))), ...d.tiers },
});

/** The user's pick for a category in the plan. When that answers a question about it (budgetBaseline.ts), the name its
 *  merchants had before goes too, once nothing is left under it and nothing else waits on it. */
export function withAnswer(d: Draft, p: BudgetPlan, category: string, tier: BudgetTier | ""): Draft {
  const next = withTier(d, category, tier);
  if (!questions(d, p).has(category)) return next;
  const waiting = tier ? [...questions(next, p).values()].flatMap((q) => q.from.map((o) => o.category)) : [];
  const done = moves(d, p).filter((m) => m.whole && m.into.includes(category) && !waiting.includes(m.from));
  // below the short list it was shown only because it waited: with the list open it stays where it was clicked
  const below = p.categories.findIndex((c) => c.category === category) >= BUDGET_LIST;
  return done.reduce((out, m) => withTier(out, m.from, ""), below ? { ...next, open: { ...next.open, categories: true } } : next);
}

export const withCategory = (d: Draft, merchant: string, category: string): Draft =>
  ({ ...d, moved: category ? { ...d.moved, [merchant]: category } : without(d.moved, merchant) });

export const withMonth = (d: Draft, month: string, include: boolean): Draft =>
  ({ ...d, excluded: include ? d.excluded.filter((m) => m !== month) : [...new Set([...d.excluded, month])].sort() });

/** A target in its one stored form: an upper end equal to the start is just that amount. */
export const budgetTarget = (min_paise: number, max_paise: number | null): BudgetTarget =>
  ({ min_paise, max_paise: max_paise === min_paise ? null : max_paise });

/** Whether a target is above the limit. The upper end of a range is never the smaller one. */
export const isTooLarge = (t: BudgetTarget | null): boolean => t !== null && (t.max_paise ?? t.min_paise) > MAX_TARGET_PAISE;

/** The target raised to `paise`: a range moves its upper end; a single amount is replaced, and "to" stays blank. */
export const withRaisedTarget = (d: Draft, paise: number): Draft => {
  const target = d.target && d.target.max_paise !== null ? budgetTarget(d.target.min_paise, paise) : budgetTarget(paise, null);
  return { ...d, target, min: paiseToInput(target.min_paise), max: target.max_paise === null ? "" : paiseToInput(target.max_paise) };
};

/** "to" was filled in before there is a target to start from: something to ask for, not a mistake in what was typed. */
export class TargetHint extends ParseError {}

/** The two target boxes. "from" is the target; "to" is optional and makes it a range. Both empty is no target. */
export function parseTarget(from: string, to: string): BudgetTarget | null {
  const [low, high] = [from, to].map((s) => (s.trim() ? parseRupeesToPaise(s) : null)) as [number | null, number | null];
  // before the two are looked at together: nothing in the other box can make it right
  if (Math.max(low ?? 0, high ?? 0) > MAX_TARGET_PAISE) throw new ParseError(TARGET_TOO_LARGE);
  if (low === null) {
    if (high === null) return null;
    throw new TargetHint(TARGET_NEEDS_FROM);
  }
  if (low === 0 || high === 0) throw new ParseError(TARGET_ZERO);
  if (high !== null && high < low) throw new ParseError(TARGET_UPSIDE_DOWN);
  return budgetTarget(low, high);
}

/** What to say under the two boxes, each about its own. It never decides anything: `parseTarget` does. */
export interface TargetProblem {
  from: string | null; to: string | null;
  /** Something is missing, not wrong; shown under "from". */
  hint: string | null;
  /** No further typing can make it right (letters, too many decimals, too large), so it is said at once. "4" on the way to
   *  "45000" is below the start of the range too, but that is for when the box is left. */
  now: boolean;
}
export function targetProblem(from: string, to: string): TargetProblem | null {
  const reason = (low: string, high: string): ParseError | null => {
    try { parseTarget(low, high); return null; } catch (e) { if (e instanceof ParseError) return e; throw e; }
  };
  const own = (text: string): string | null => (!text.trim() ? null : amountTextError(text) ?? (/\d/.test(text) ? reason(text, "")?.message ?? null : AMOUNT_NUMBERS_ONLY));
  const both = reason(from, to), wrong = { from: own(from), to: own(to) };
  if (wrong.from || wrong.to) {
    const now = [from, to].some((text) => amountTextError(text) !== null) || wrong.from === TARGET_TOO_LARGE || wrong.to === TARGET_TOO_LARGE;
    return { ...wrong, hint: null, now };
  }
  if (!both) return null;
  return both instanceof TargetHint ? { from: null, to: null, hint: both.message, now: false } : { from: null, to: both.message, hint: null, now: false };
}

/** The amount in the "from" box, while it is one; else null. */
export function fromAmount(from: string): number | null {
  try { return parseTarget(from, "")?.min_paise ?? null; } catch (e) { if (e instanceof ParseError) return null; throw e; }
}

/** The example in an empty "to" box: the next round amount above "from" (40000 -> 45000). "" when there is no room above. */
export function toExample(from_paise: number | null): string {
  if (from_paise === null) return "e.g. 45000";
  const rupees = Math.trunc(from_paise / 100), step = Math.max(1, 10 ** (String(rupees).length - 1) / 2);
  const next = (Math.trunc(rupees / step) + 1) * step;
  return next * 100 <= MAX_TARGET_PAISE ? `e.g. ${next}` : "";
}

export const budgetQuery = (d: Draft): BudgetQuery => ({
  target_min: d.target?.min_paise, target_max: d.target?.max_paise ?? undefined, months: d.months,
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

const button = <N>(h: MakeEl<N>, label: string, key: string, onclick: () => void, o: { cls?: string; aria?: string; about?: string; expanded?: boolean } = {}): N =>
  h("button", { type: "button", class: `btn sm${o.cls ? ` ${o.cls}` : ""}`, dataset: { key }, "aria-label": o.aria, "aria-describedby": o.about, "aria-expanded": o.expanded === undefined ? undefined : String(o.expanded), onclick }, label);

const choice = <N>(h: MakeEl<N>, key: string, aria: string, options: readonly (readonly [string, string])[], value: string, onPick: (v: string) => void, describedBy?: string): N =>
  h("select", { class: "filter-select", dataset: { key }, "aria-label": aria, "aria-describedby": describedBy, onchange: (e: Event) => onPick((e.currentTarget as HTMLSelectElement).value) },
    options.map(([v, label]) => h("option", { value: v, selected: v === value }, label)));

/** The heading over one of the two short lists. */
const listTitle = (name: BudgetList): string => `budget-${name}-title`;

/** The first few rows (and any that must be seen), and one button that shows the rest or puts them away. Both lists can have it, so it is
 *  described by the heading over its own. */
function shortList<N>(h: MakeEl<N>, name: BudgetList, rows: N[], open: boolean, on: BudgetActions, mustSee: (i: number) => boolean = () => false): N[] {
  const short = rows.filter((_, i) => i < BUDGET_LIST || mustSee(i));
  return [h("ul", { class: "items" }, open ? rows : short),
    ...(rows.length > short.length ? [h("div", { class: "row end" },
      button(h, open ? "Show less" : "Show more", `toggle:${name}`, () => on.toggle(name), { cls: "budget-outlined", about: listTitle(name), expanded: open }))] : [])];
}

const fact = <N>(h: MakeEl<N>, label: string, value: string): N => h("div", { class: "fact" }, h("dt", null, label), h("dd", null, value));
const pill = <N>(h: MakeEl<N>, text: string, tone: Tone): N => h("span", { class: `badge tone-badge${tone ? ` tone-${tone}` : ""}` }, text);

/** A priority's colour: High is safe, Medium is to be looked at, Low is what a plan cuts. The words say so too. */
const TIER_TONE: Record<BudgetTier, Tone> = { HIGH: "clear", MEDIUM: "due", LOW: "late" };
/** The colours of OVER_BANDS, by the same count. "severe" is this page's own: deeper than the coral of a plain overrun. */
const OVER_TONE = ["clear", "due", "late", "severe"] as const;
/** Which of the bands a count of months over the target is in. */
export const overBand = (months: number): number => Math.min(months, OVER_BANDS.length - 1);

/** The answer "No priority" to a question: the blank choice there means that it is not answered yet. */
const NO_TIER = "NONE";
/** The priorities to pick from. The suggested one is marked as such whatever is picked, so also while it is the pick itself. */
const tierOptions = (c: BudgetCategory): [string, string][] =>
  TIER_OPTIONS.map(([v, label]) => [v, v && v === c.suggested_tier ? suggestedTier(v) : label]);
/** A renamed category shows its old priority, not applied; a part of a split has none to show and must be given one. */
const questionOptions = ({ tier }: Question, c: BudgetCategory): [string, string][] => (tier
  ? [["", notConfirmed(tier)], ...tierOptions(c).slice(1), [NO_TIER, TIER_OPTIONS[0]![1]]] : [["", ASSIGN_TIER], ...tierOptions(c).slice(1)]);

function categoryRow<N>(h: MakeEl<N>, p: BudgetPlan, c: BudgetCategory, i: number, q: Question | undefined, on: BudgetActions): N {
  const label = categoryLabel(c.category), old = q?.tier, why = q ? `budget-why-${i}` : undefined;
  const figure = (name: string, paise: number | null, cls = ""): N => h("div", { class: cls }, h("dt", null, name), h("dd", null, formatPaise(paise)));
  return h("li", { class: `item budget-row${q ? " undecided" : ""}${c.tier ? ` tone-${TIER_TONE[c.tier]}` : ""}` },
    h("div", { class: "item-main" },
      h("strong", null, label), q ? h("span", { class: "badge warn" }, old ? CONFIRM_NEEDED : ASSIGN_TIER) : null,
      q ? h("div", { class: "budget-why", id: why }, questionText(q)) : null,
      c.median_paise !== null ? h("dl", { class: "budget-figures" }, figure("Typical month", c.median_paise, "budget-typical"), figure("Lowest month", c.lowest_paise),
        c.suggested_cap_paise !== null ? figure("Suggested cap", c.suggested_cap_paise, "budget-cap") : null)
        : h("div", { class: "muted" }, c.current_paise ? `${formatPaise(c.current_paise)} so far this month` : "No spending yet")),
    choice(h, `tier:${c.category}`, `Priority of ${label}`, q ? questionOptions(q, c) : tierOptions(c), c.tier ?? "",
      (v) => on.tier(c.category, v === NO_TIER ? "" : v as BudgetTier | ""), why),
    old ? button(h, confirmLabel(old), `confirm:${c.category}`, () => on.tier(c.category, old), { aria: `${confirmLabel(old)} for ${label}` }) : null,
    p.window.used.length ? button(h, "Details", `details:${c.category}`, () => on.details(c), { cls: "ghost", aria: `Details of ${label}` }) : null);
}

/** What "Apply suggested tiers" would still fill in. A category with an open question waits for the user's own answer. */
const openSuggestions = (p: BudgetPlan, asked: Map<string, Question>): BudgetTier[] =>
  p.categories.flatMap((c) => (c.suggested_tier && !c.tier && !asked.has(c.category) ? [c.suggested_tier] : []));

function categoriesPanel<N>(h: MakeEl<N>, p: BudgetPlan, d: Draft, asked: Map<string, Question>, on: BudgetActions): N | null {
  if (!p.categories.length && !p.committed.emi_paise && !p.committed.fees_paise) return null;
  const pending = openSuggestions(p, asked).length > 0;
  const committed = ([["EMI instalments", p.committed.emi_paise], ["Card fees", p.committed.fees_paise]] as const).filter(([, paise]) => paise);
  return h("section", { class: "panel budget-categories" },
    h("div", { class: "row between wrap" }, h("h2", { id: listTitle("categories") }, "Categories and priorities"),
      pending ? button(h, APPLY_SUGGESTED, "apply", on.applySuggested, { cls: "budget-apply" }) : null),
    h("div", { class: "budget-order" }, h("span", { id: "budget-order-title" }, PRIORITY_ORDER), h("ul", { "aria-labelledby": "budget-order-title" },
      (["HIGH", "MEDIUM", "LOW"] as const).map((t) => h("li", { class: `tone-${TIER_TONE[t]}` }, h("strong", null, TIER_LABEL[t]), ` ${TIER_MEANS[t]}`)))),
    pending ? h("p", { class: "muted budget-apply-note" }, APPLY_NOTE) : null,
    shortList(h, "categories", p.categories.map((c, i) => categoryRow(h, p, c, i, asked.get(c.category), on)), d.open.categories, on,
      (i) => asked.has(p.categories[i]!.category)),
    committed.length ? h("dl", { class: "facts budget-committed" }, committed.map(([label, paise]) => fact(h, `${label} (already committed)`, `${formatPaise(paise)} in a typical month`))) : null);
}

function merchantsPanel<N>(h: MakeEl<N>, p: BudgetPlan, d: Draft, on: BudgetActions): N | null {
  if (!p.merchants.length) return null;
  const known = [...new Set([...p.recommended, ...p.categories].map((c) => c.category))].sort();
  const row = (m: BudgetMerchant): N => {
    const [amount, when] = merchantSpend(m, p.window.used.length);
    return h("li", { class: "item budget-row" },
      h("div", { class: "item-main" }, h("strong", null, merchantLabel(m.merchant)), h("div", { class: "budget-spend" }, h("span", { class: "num" }, amount), ` ${when}`)),
      choice(h, `move:${m.merchant}`, `Category of ${merchantLabel(m.merchant)}`,
        [["", m.moved ? AS_RECORDED : `${AS_RECORDED}: ${categoryLabel(m.category)}`], ...known.map((c) => [c, categoryLabel(c)] as const)],
        m.moved ? m.category : "", (v) => on.move(m.merchant, v)));
  };
  return h("section", { class: "panel budget-merchants" }, h("h2", { id: listTitle("merchants") }, "Sort merchants into categories"), h("p", { class: "muted" }, MERCHANTS_NOTE),
    shortList(h, "merchants", p.merchants.map(row), d.open.merchants, on));
}

function monthsPanel<N>(h: MakeEl<N>, p: BudgetPlan, on: BudgetActions): N | null {
  if (!p.months.length) return null;
  const parts = (m: BudgetPlan["months"][number]): string => [m.emi_paise ? `EMIs ${formatPaise(m.emi_paise)}` : "", m.fees_paise ? `fees ${formatPaise(m.fees_paise)}` : ""].filter(Boolean).join(" · ");
  return h("section", { class: "panel" },
    h("div", { class: "row between wrap" }, h("h2", null, "Complete months"), pill(h, monthsUsed(p), p.months.some((m) => m.included) ? "clear" : "")),
    p.notes.length ? h("ul", { class: "budget-notes" }, p.notes.map((n) => h("li", { class: "note tone-due" }, noteText(n, p.target)))) : null,
    h("ul", { class: "items budget-months" }, p.months.map((m) => {
      const label = cycleLabel(m.month), words = m.included ? LEAVE_OUT : INCLUDE_AGAIN;
      return h("li", { class: `item${m.included ? " counted tone-clear" : " left-out"}` },
        h("div", { class: "item-main" }, h("div", null, h("strong", null, label), m.included ? null : pill(h, LEFT_OUT, "")),
          parts(m) ? h("div", { class: "muted" }, `Includes ${parts(m)}`) : null),
        h("span", { class: "num" }, formatPaise(m.spent_paise)),
        button(h, words, `month:${m.month}`, () => on.month(m.month, !m.included), { cls: "budget-outlined", aria: `${words} ${label}` }));
    }), h("li", { class: "item partial" }, h("div", { class: "item-main" }, pill(h, NOT_OVER, ""), h("div", null, currentMonthText(p))))));
}

/** What is not covered, with the two ways to close it. Neither happens by itself. */
function uncovered<N>(h: MakeEl<N>, p: BudgetPlan, on: BudgetActions): N | null {
  const { remaining_uncovered_gap_paise: left, target_to_close_paise: raise } = p.gap;
  if (!left) return null;
  const medium = p.categories.filter((c) => c.tier === "MEDIUM" && c.cap_room_paise);
  return h("div", { class: "note tone-due" }, h("p", null, uncoveredText(left, p.categories.some((c) => c.suggested_cap_paise !== null))),
    h("div", { class: "row wrap" },
      medium.map((c) => button(h, capLabel(c.category, c.cap_room_paise!), `cap:${c.category}`, () => on.tier(c.category, "LOW"))),
      raise && raise <= MAX_TARGET_PAISE ? button(h, raiseLabel(raise), "raise", () => on.raise(raise)) : null));
}

function summaryPanel<N>(h: MakeEl<N>, p: BudgetPlan, asked: Map<string, Question>, on: BudgetActions): N {
  const banner = stateBanner(p), confidence = confidenceText(p), over = !!p.gap.total_paise;
  const top = p.totals.max_month, lines = [culpritsText(p), savingsText(p, openSuggestions(p, asked))];
  const waiting = p.categories.map((c) => c.category).filter((c) => asked.has(c));
  const range = p.target && `${formatPaise(p.target.min_paise)}${p.target.max_paise === null ? "" : `–${formatPaise(p.target.max_paise)}`}`;
  const tone: Tone = !p.target || p.data_state !== "READY" ? "now" : over ? "late" : "clear", overs = p.totals.months_over_target;
  // three lines each, so that the amounts and the lines under them stand level
  const tile = (label: string, value: string, note: string, t: Tone | "severe", cls = ""): N =>
    h("div", { class: `fact budget-tile${t ? ` tone-${t}` : ""}${cls}` }, h("dt", null, label), h("dd", null, value), h("dd", { class: "budget-sub" }, note));
  return h("section", { class: "panel budget-summary" },
    banner ? h("p", { class: "note budget-banner tone-now", role: "status" }, banner) : null,
    waiting.length ? h("p", { class: "note budget-banner tone-due" }, waitingText(waiting)) : null,
    headline(p) ? h("div", { class: `budget-callout tone-${tone}` }, h("h2", { class: over ? "budget-over" : "" }, headline(p)), lines.map((line) => (line ? h("p", null, line) : null))) : null,
    uncovered(h, p, on),
    p.totals.median_paise !== null ? h("dl", { class: "facts budget-tiles" },
      range ? tile("Your target", range, PER_MONTH, "spend", p.target!.max_paise === null ? "" : " wide") : null,
      tile("Typical month", formatPaise(p.totals.median_paise), typicalNote(p), tone),
      overs !== null ? tile("Months over target", `${overs} of ${p.window.used.length}`, OVER_BANDS[overBand(overs)]!, OVER_TONE[overBand(overs)]!, " budget-band") : null,
      top ? tile("Largest month", formatPaise(top.spent_paise), cycleLabel(top.month), "") : null,
      p.data_state === "READY" ? null : tile("Savings estimate", PAUSED, PAUSED_NOTE, "")) : null,
    confidence ? h("p", { class: "muted" }, confidence) : null,
    !p.months.length && p.current_month.spent_paise ? h("p", { class: "muted" }, currentMonthText(p)) : null);
}

/** What the figures rest on, for those who want to know; last, and closed. */
const howPanel = <N>(h: MakeEl<N>, p: BudgetPlan): N => h("section", { class: "panel compact" },
  h("details", { class: "disclosure" }, h("summary", null, "How this is worked out"),
    h("div", { class: "disclosure-body" }, h("div", { class: "budget-how" }, HOW_IT_WORKS.map(({ title, lines }, i) => h("div", null, h("h3", null, title),
      h("ul", { class: "plain-list" }, [...lines, ...(i ? [] : [floorText(p)])].map((t) => h("li", null, t)))))))));

export function budgetView<N>(h: MakeEl<N>, p: BudgetPlan, d: Draft, on: BudgetActions): N {
  if (p.data_state === "REBUILD_FAILED") return h("div", { class: "banner error", role: "alert" },
    h("strong", null, stateBanner(p)), h("p", null, h("strong", null, "How to fix: "), REBUILD_FAILED_FIX),
    button(h, OPEN_HEALTH, "health", on.health));
  const asked = questions(d, p);
  return h("div", { class: "stack" }, summaryPanel(h, p, asked, on), monthsPanel(h, p, on), categoriesPanel(h, p, d, asked, on), merchantsPanel(h, p, d, on), howPanel(h, p));
}

/** The reminder that the saved draft was based on older data. It asks for nothing: every control works as before. */
export const reviewNote = <N>(h: MakeEl<N>, r: DraftReview, keep: () => void): N => h("div", { class: "note tone-now" },
  h("p", null, reviewText(r)), h("div", { class: "row wrap" }, h("button", { type: "button", class: "btn sm", onclick: keep }, KEEP_DRAFT)));

/** The id of the dialog's title, which names it. */
export const DETAIL_TITLE = "budget-detail-title";
/** The dialog takes the colour of the category's priority. */
export const detailTone = (c: Pick<BudgetCategory, "tier">): string => (c.tier ? ` tone-${TIER_TONE[c.tier]}` : "");

/** One category, for the dialog, laid out like the one of a transaction (`slip-*`): its priority and name, the lowest month and
 *  the cap, then the lists. The typical month is on the row that opened it, so it is not said again. A fixed number of short
 *  lines, so that it fits one screen. */
export function categoryDetail<N>(h: MakeEl<N>, c: BudgetCategory, merchants: readonly BudgetMerchant[], onClose: () => void): N {
  const mine = merchants.filter((m) => m.category === c.category), more = mine.length - DETAIL_MERCHANTS;
  const line = (label: string, paise: number): N => h("li", null, h("span", { class: "budget-name" }, label), h("span", { class: "num" }, formatPaise(paise)));
  const cell = (label: string, value: string): N => h("div", { class: "slip-cell" }, h("dt", null, label), h("dd", null, value));
  return h("div", { class: "slip-card budget-detail" },
    h("div", { class: "slip-head" },
      h("div", { class: "slip-title" }, pill(h, tierPriority(c.tier), c.tier ? TIER_TONE[c.tier] : ""), h("h3", { id: DETAIL_TITLE }, categoryLabel(c.category))),
      h("button", { type: "button", class: "btn ghost slip-close", "aria-label": "Close", onclick: onClose }, "×")),
    h("dl", { class: "slip-grid" },
      cell("Lowest month", formatPaise(c.lowest_paise)), cell("Suggested cap", c.suggested_cap_paise === null ? "None" : formatPaise(c.suggested_cap_paise))),
    h("div", { class: "slip-band budget-columns" },
      h("div", null, h("h4", null, "By month"), h("ul", null, c.months.slice(-DETAIL_MONTHS).map((m) => line(cycleLabel(m.month), m.spent_paise)))),
      mine.length ? h("div", null, h("h4", null, "Top merchants"),
        h("ul", null, mine.slice(0, DETAIL_MERCHANTS).map((m) => line(merchantLabel(m.merchant), m.spent_paise))),
        more > 0 ? h("p", { class: "muted" }, `and ${more} more`) : null) : null));
}
