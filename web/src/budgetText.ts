// All wording of the Budget Plotter. Pure (no DOM). The server sends codes, month keys and integer paise; nothing of
// those is shown as it is: this turns them into sentences. No figure is computed here.
import { cycleLabel } from "./cycleView";
import { formatPaise } from "./money";
import type { BudgetMerchant, BudgetNote, BudgetPlan, BudgetTarget, BudgetTier } from "./types";

export const BUDGET_TITLE = "Budget Plotter";
export const ADVICE_NOTE = "Advice only: nothing here changes your transactions, statements or rewards. Your choices last until you reload the page.";
export const CALENDAR_NOTE = "Months here are calendar months, so they may not match your cards' billing cycles.";

export const NO_HISTORY_BANNER = "No spending history yet — start with our recommended priority mapping, then adjust any category before plotting.";
export const NO_HISTORY_CONFIDENCE = "Confidence: Low (no complete months yet) — savings estimates stay paused until you have import history.";
export const REBUILD_FAILED_BANNER = "Your last update did not finish, so there are no reliable figures to plan from.";
export const REBUILD_FAILED_FIX = "Try your last change again. If it keeps failing, open System Health.";

export const APPLY_SUGGESTED = "Apply suggested tiers";
export const OPEN_HEALTH = "Open System Health";
export const PAUSED = "Paused";
export const MERCHANTS_NOTE = "For this plan only: your transactions, reward rules and rewards stay as they are.";
export const AS_RECORDED = "As recorded";

export const TIER_LABEL: Record<BudgetTier, string> = { HIGH: "High", MEDIUM: "Medium", LOW: "Low" };
export const TIER_OPTIONS: [BudgetTier | "", string][] = [
  ["", "No priority"], ["HIGH", TIER_LABEL.HIGH], ["MEDIUM", TIER_LABEL.MEDIUM], ["LOW", TIER_LABEL.LOW],
];
export const PRIORITY_ORDER = "Priority order: High – Protected from reductions · Medium – Requires user review · Low – Trim first";

/** How spend is counted, for the "How this is worked out" disclosure. */
export const HOW_IT_WORKS = [
  "A typical month is the middle one of the complete months in the window, so one odd month does not move it.",
  "Refunds count against the category of the purchase they reverse, in the month the money came back.",
  "EMIs count instalment by instalment, not as one big purchase. EMIs and card fees have no priority: they are already committed.",
  "Repayments to your card are not spending and are left out.",
  "High is never cut. Medium is never cut unless you choose to. Low is cut first, but never below its lowest month.",
];

const count = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;

/** "FOOD & DINING" -> "Food & Dining", "OTHER" -> "Other": stored category names are never shown as they are. */
export const categoryLabel = (name: string): string =>
  name.replace(/[_\s]+/g, " ").trim().toLowerCase().replace(/(^|[\s&/(-])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase());

/** The merchant as the user's own entries name it; entries without one share a stored placeholder. */
export const merchantLabel = (name: string): string => (name === "UNKNOWN" ? "No merchant name" : name);

export const targetText = (t: BudgetTarget): string =>
  `monthly target of ${t.min_paise === t.max_paise ? "" : `${formatPaise(t.min_paise)}–`}${formatPaise(t.max_paise)}`;

/** One month that stands out. It stays in the plan until the user leaves it out. */
export function noteText(n: BudgetNote, target: BudgetTarget | null): string {
  const month = `${cycleLabel(n.month)} (${formatPaise(n.spent_paise)})`;
  return n.code === "HIGH_SPIKE" && target
    ? `${month} is noticeably above your ${targetText(target)}.`
    : `${month} looks unusually low — check if imports are complete.`;
}

/** Fewer months in use than the history has: the user left some out. */
const thinnedOut = (p: BudgetPlan): boolean => p.window.complete_months >= p.floor.months_needed;

export function stateBanner(p: BudgetPlan): string | null {
  const { complete_months: complete, used } = p.window;
  switch (p.data_state) {
    case "NO_HISTORY": return NO_HISTORY_BANNER;
    case "REBUILD_FAILED": return REBUILD_FAILED_BANNER;
    case "READY": return null;
    case "PARTIAL_WINDOW": return thinnedOut(p)
      ? `${used.length ? `Only ${count(used.length, "complete month")} left` : "No complete month is left"} in the plan after the ones you left out — savings estimates stay paused until you include more.`
      : `Only ${count(complete, "complete month")} of spending so far — savings estimates and spike calibration stay paused until you have ${p.floor.months_needed}. Importing older statements gets you there sooner.`;
  }
}

export function confidenceText(p: BudgetPlan): string | null {
  const { complete_months: complete, months_requested: wanted, used } = p.window;
  switch (p.data_state) {
    case "NO_HISTORY": return NO_HISTORY_CONFIDENCE;
    case "REBUILD_FAILED": return null;
    case "PARTIAL_WINDOW": return thinnedOut(p)
      ? `Confidence: Low (${used.length} of ${count(complete, "complete month")} in use) — savings estimates stay paused until you include more.`
      : `Confidence: Low (${count(complete, "complete month")} so far) — savings estimates stay paused until enough history is imported.`;
    case "READY": return `Confidence: ${TIER_LABEL[p.confidence.level]} (based on ${count(used.length, "complete month")}${used.length < wanted ? ` of the ${wanted} asked for` : ""}).`;
  }
}

/** The first line of a plan: how a typical month compares with the target. */
export function headline(p: BudgetPlan): string | null {
  if (p.data_state !== "READY") return null;
  if (!p.target) return "Set a monthly target to see how a typical month compares.";
  return p.gap.total_paise
    ? `A typical month is ${formatPaise(p.gap.total_paise)} over your ${targetText(p.target)}.`
    : `A typical month (${formatPaise(p.totals.median_paise)}) fits your ${targetText(p.target)}.`;
}

/** The buckets behind an overrun, biggest first; null when there is no overrun. */
export const culpritsText = (p: BudgetPlan): string | null => (p.gap.culprits.length
  ? `Biggest buckets in a typical month: ${p.gap.culprits.map((c) => `${categoryLabel(c.category)} (${formatPaise(c.median_paise)})`).join(", ")}.` : null);

/** Always conditional: an overrun that would be avoided, never money already saved. Null while paused. */
export function savingsText(p: BudgetPlan): string | null {
  const amount = p.savings.amount_paise;
  switch (p.savings.kind) {
    case "PAUSED": return null;
    case "OVER_BUDGET":
      if (amount !== null) return `Conditional: keeping to the suggested caps would avoid ${formatPaise(amount)} of that overrun in a typical month.`;
      return p.categories.some((c) => c.tier === "LOW")
        ? "No cap is suggested: your Low categories are already at their lowest month."
        : "No cap is suggested yet. Set a category to Low to see how much of the overrun a cap could avoid.";
    case "AVOIDED_OVERRUN": return amount === null || !p.totals.max_month ? null
      : `Conditional: staying at a typical month would avoid an overrun like the one in ${cycleLabel(p.totals.max_month.month)} (${formatPaise(amount)} over).`;
    case "WITHIN_TARGET": return "No month in the window went over, so there is no overrun to avoid.";
  }
}

export const uncoveredText = (paise: number): string =>
  `${formatPaise(paise)} a month is still not covered by the suggested caps. You decide how to close it: cap a Medium category, or raise your target.`;
export const capLabel = (category: string, room: number): string => `Cap ${categoryLabel(category)} (up to ${formatPaise(room)})`;
export const raiseLabel = (paise: number): string => `Raise target to ${formatPaise(paise)}`;

export const floorText = (p: BudgetPlan): string => (p.floor.paise === null
  ? `Usual month-to-month change: not enough history (needs ${p.floor.months_needed} complete months).`
  : `Usual month-to-month change: ${formatPaise(p.floor.paise)}. A high month is pointed out only when it is at least this far above a typical one.`);

export const currentMonthText = (p: BudgetPlan): string =>
  `${cycleLabel(p.current_month.month)} so far: ${formatPaise(p.current_month.spent_paise)}. It is not over yet, so the plan does not use it.`;

/** What was spent at a merchant: over the window, or this month while there is no complete month yet. */
export const merchantSpend = (m: BudgetMerchant, monthsUsed: number): string =>
  (monthsUsed ? `${formatPaise(m.spent_paise)} in the window` : `${formatPaise(m.current_paise)} so far this month`);
