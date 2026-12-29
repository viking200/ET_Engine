// All wording of the Budget Plotter. Pure (no DOM). The server sends codes, month keys and integer paise; nothing of
// those is shown as it is: this turns them into sentences. No figure is computed here.
import type { Fallback, Reading } from "./budgetAlerts";
import type { DraftReview, Question } from "./budgetBaseline";
import type { StoredDraft } from "./budgetDraft";
import { displayCase } from "./combo";
import { cycleLabel, type Tone } from "./cycleView";
import { formatPaise } from "./money";
import type { Pause } from "./notify";
import type { BudgetMerchant, BudgetNote, BudgetPlan, BudgetTarget, BudgetTier } from "./types";

export const BUDGET_TITLE = "Budget Plotter";
export const ADVICE_NOTE = "Advice only: nothing here changes your transactions, statements or rewards. Your choices last until you reload the page; Save draft keeps your target and priorities in this browser.";
export const CALENDAR_NOTE = "Months here are calendar months, so they may not match your cards' billing cycles.";
/** The server plans as of its today. Short enough for one line on a phone. */
export const FUTURE_ROWS_NOTE = "Future-dated transactions are excluded until their date.";

export const SAVE_DRAFT = "Save draft";
export const DELETE_DRAFT = "Delete draft";
export const PLOT_BUDGET = "Plot budget";
export const TARGET_NOTE = "Enter a monthly target to plot a budget. A target or a category priority can be saved as a draft.";
export const DRAFT_SAVED = "Draft saved";
/** The Save draft notice names only what that draft holds. A draft holds a target, a priority or both. */
export function draftSavedNote(hasTarget: boolean, hasPriorities: boolean): string {
  const saved = !hasTarget ? "category priorities locally (no target set)"
    : hasPriorities ? "target and category priorities locally" : "target locally";
  return `Saved ${saved}. Window selection, excluded months, and sorting remain session-only.`;
}
export const DRAFT_NOT_SAVED = "Draft not saved";
export const DRAFT_DELETED = "Draft deleted";
export const DRAFT_DELETED_NOTE = "Removed the saved draft and reset the plotter to defaults.";
export const DRAFT_NOT_DELETED = "Draft not deleted";
export const STORAGE_BLOCKED_NOTE = "This browser is blocking storage or has none left.";

// --- Notify me (budgetAlerts.ts) ---------------------------------------------------------------------------------------
export const NOTIFY_LABEL = "Notify me";
export const NOTIFY_IN_APP_LABEL = "Notify me (in-app)";
/** Beside the switch. Each fits one line on a phone. */
export const NOTIFY_NEEDS_DRAFT = "Save a draft first.";
export const NOTIFY_NEEDS_TARGET = "Save a target first.";
export const NOTIFY_OFF = "For your saved target.";
export const NOTIFY_ON = "Browser alerts on.";
export const NOTIFY_STATE: Record<Fallback, string> = {
  default: "Not allowed yet.", denied: "Browser blocked them.", unsupported: "Not supported here.", unrecorded: "Storage is full.",
};
export const NOTIFY_FALLBACK: Record<Fallback, string> = {
  default: "Browser permission was not granted, so alerts show here. Turn Notify me off and on to be asked again.",
  denied: "Notifications are blocked for this site, so alerts show here. You can allow them in your browser’s site settings.",
  unsupported: "This browser cannot show notifications from this page, so alerts show here.",
  unrecorded: "This browser has no room to remember what it sent, so alerts show here.",
};
/** While nothing is sent (notify.ts `pauseFor`). Overview says the same. */
export const NOTIFY_PAUSED: Record<Pause, string> = {
  data: "A data quality check failed, so alerts are paused. These figures may be wrong: see System Health.",
  update: "Your figures could not be updated, so alerts are paused.",
};
export const NOTIFY_WHEN = "Checked when you open Budget Plotter.";
export const NOTIFY_NOT_SAVED = "Notify me not saved";

export const alertTitle = ({ kind, month }: Reading): string =>
  (kind === "mtd" ? `Budget: month to date (${cycleLabel(month)})` : `Budget: Final ${cycleLabel(month)}`);

/** One month against the saved target (`ranged`: the limit is the upper end of a range). The month in progress is
 *  always "so far": it has not finished over anything. */
export function alertLine({ kind, month, spent_paise, over }: Reading, limit_paise: number, ranged: boolean): string {
  const spent = formatPaise(spent_paise), label = cycleLabel(month);
  const limit = `${formatPaise(limit_paise)}${ranged ? " (top of your range)" : ""}`;
  if (kind === "mtd") {
    return over ? `Month-to-date spend is over your target: ${spent} so far in ${label}, against ${limit}.`
      : `Month to date (MTD): ${spent} so far in ${label}, not over your target of ${limit}.`;
  }
  return over ? `Final ${label} spend finished over your target: ${spent}, against ${limit}.`
    : `Final ${label}: ${spent}, not over your target of ${limit}.`;
}

/** The line under the target boxes: whether something is saved. Null when nothing is. */
export function draftStatusText(status: StoredDraft["status"]): string | null {
  switch (status) {
    case "none": return null;
    case "saved": return "Draft saved locally in this browser. Update your target or priorities and save again to overwrite.";
    case "unreadable": return "The draft saved in this browser could not be read, so it was not restored. Save draft to replace it, or delete it.";
    case "targetTooLarge": return "The draft saved in this browser has a target that is too large, so only its priorities are used. Change or clear the target and save again, or delete the draft.";
  }
}

/** The draft at a glance, beside the heading. "Unsaved changes" is there exactly while Save draft can be pressed (`canSave`);
 *  `notReady`: the target boxes cannot be read as they are. */
export function draftBadge(status: StoredDraft["status"], canSave: boolean, notReady: boolean): { text: string; tone: Tone } {
  if (canSave) return { text: "Unsaved changes", tone: "due" };
  if (status === "unreadable" || status === "targetTooLarge") return { text: "Draft needs attention", tone: "late" };
  if (notReady) return { text: "Target not ready", tone: "due" };
  return status === "saved" ? { text: "Draft saved", tone: "clear" } : { text: "No draft saved", tone: "" };
}

export const NO_HISTORY_BANNER = "No spending history yet — start with our recommended priority mapping, then adjust any category before plotting.";
export const NO_HISTORY_CONFIDENCE = "Confidence: Low (no complete months yet) — savings estimates stay paused until you have import history.";
export const REBUILD_FAILED_BANNER = "Your last update did not finish, so there are no reliable figures to plan from.";
export const REBUILD_FAILED_FIX = "Try your last change again. If it keeps failing, open System Health.";

export const APPLY_SUGGESTED = "Apply suggested tiers";
/** The suggested priority, where it can be picked: in the list of a category's dropdown. */
export const suggestedTier = (tier: BudgetTier): string => `${TIER_LABEL[tier]} (Suggested)`;
/** What that button does, and what it does not. */
export const APPLY_NOTE = "“Apply suggested tiers” sets each category without a priority to the one marked (Suggested) in its list, and updates this plan at once. Nothing is saved until you press Save draft.";
export const OPEN_HEALTH = "Open System Health";
export const PAUSED = "Paused";
export const MERCHANTS_NOTE = "For this plan only: your transactions, reward rules and rewards stay as they are.";
export const AS_RECORDED = "As recorded";

export const TIER_LABEL: Record<BudgetTier, string> = { HIGH: "High", MEDIUM: "Medium", LOW: "Low" };
export const TIER_OPTIONS: [BudgetTier | "", string][] = [
  ["", "No priority"], ["HIGH", TIER_LABEL.HIGH], ["MEDIUM", TIER_LABEL.MEDIUM], ["LOW", TIER_LABEL.LOW],
];
export const PRIORITY_ORDER = "Priority order";
/** What each priority means, in that order. */
export const TIER_MEANS: Record<BudgetTier, string> = { HIGH: "Protected from reductions", MEDIUM: "Requires user review", LOW: "Trim first" };
export const tierPriority = (tier: BudgetTier | null): string => (tier ? `${TIER_LABEL[tier]} priority` : "No priority");

/** How spend is counted, for the "How this is worked out" disclosure, by what one may want to know. */
export const HOW_IT_WORKS: { title: string; lines: string[] }[] = [
  { title: "A typical month", lines: ["A typical month is the middle one of the complete months in the window, so one odd month does not move it."] },
  { title: "What counts as spending", lines: [
    "Refunds count against the category of the purchase they reverse, in the month the money came back.",
    "EMIs count instalment by instalment, not as one big purchase. EMIs and card fees have no priority: they are already committed.",
    "Repayments to your card are not spending and are left out.",
  ] },
  { title: "What your priorities do", lines: ["High is never cut. Medium is never cut unless you choose to. Low is cut first, but never below its lowest month."] },
];

const count = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;
/** "A", "A and B", "A, B and C". */
const listed = (names: readonly string[]): string => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** "FOOD & DINING" -> "Food & Dining", "OTHER" -> "Other": stored category names are never shown as they are. */
export const categoryLabel = (name: string): string =>
  name.replace(/[_\s]+/g, " ").trim().toLowerCase().replace(/(^|[\s&/(-])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase());

export const KEEP_DRAFT = "Keep draft as it is";
/** The reminder that the data has moved past what the saved draft was based on. An invitation, not a problem. */
export function reviewText({ since, latest, newer }: DraftReview): string {
  const [basis, months] = since === null ? ["was saved before you had any transactions here", "month"]
    : [`was based on transactions up to ${cycleLabel(since)}`, "newer month"];
  return `Optional review: this draft ${basis}, and you now have them up to ${cycleLabel(latest)} (${count(newer, months)}). Nothing is wrong with the draft or your data: check whether the target and priorities still suit you, or keep the draft as it is.`;
}

export const CONFIRM_NEEDED = "Confirmation needed";
export const ASSIGN_TIER = "Assign tier";
export const confirmLabel = (tier: BudgetTier): string => `Confirm ${TIER_LABEL[tier]}`;
export const notConfirmed = (tier: BudgetTier): string => `${TIER_LABEL[tier]} (not confirmed)`;

/** Why a category's priority has to be looked at again. Nothing records a rename or a split, so it says how it was seen. */
export function questionText({ to, from, tier, known, reformatted }: Question): string {
  // Written another way, the two can read alike as labels: this is the one place the stored names are shown as they are.
  if (reformatted) {
    return `Category formatting changed (${from.map((o) => o.category).join(", ")} -> ${to}). ${tier
      ? `Prior tier was ${TIER_LABEL[tier]} - confirm if you want to keep it.`
      : `Prior tiers were ${listed(from.map((o) => TIER_LABEL[o.tier]))} - assign one.`}`;
  }
  const one = from.length === 1, names = listed(from.map((o) => categoryLabel(o.category)));
  const was = `${one ? "It was" : "They were"} set to ${TIER_LABEL[from[0]!.tier]}`;
  if (tier && one && !known) return `Looks renamed from ${names}, going by its merchants. ${names} was set to ${TIER_LABEL[tier]}: confirm that for the new name, or pick another priority.`;
  if (tier) return `${names} ${one ? "looks" : "look"} merged into this category, going by ${one ? "its" : "their"} merchants. ${was}: confirm that here, or pick another priority.`;
  if (one) return `${names} looks split, and part of it is now here, going by its merchants. ${was}, which was not carried over: assign a tier for this part.`;
  return `Merchants from ${listed(from.map((o) => `${categoryLabel(o.category)} (${TIER_LABEL[o.tier]})`))} are now here. No priority was carried over: assign a tier.`;
}

/** Above the figures while some categories wait for the user's word: they count as having no priority. */
export function waitingText(categories: readonly string[]): string {
  const names = categories.map(categoryLabel), more = names.length - 3;
  return `${listed(more > 0 ? [...names.slice(0, 3), `${more} more`] : names)} ${names.length === 1 ? "has" : "have"} no priority in this plan yet, because categories changed since you set your priorities. Choose under “Categories and priorities” when you are ready; everything else works as usual.`;
}

/** The merchant as one would write it (stored names are all in capitals); entries without one share a stored placeholder. */
export const merchantLabel = (name: string): string => (name === "UNKNOWN" ? "No merchant name" : displayCase(name));

/** Under the two target boxes while there is nothing wrong with them. */
export const FROM_HINT = "The most you want to spend in a month.";
export const toHint = (from_paise: number | null): string =>
  (from_paise === null ? "Optional. Fill it in to plan with a range." : `Optional. ${formatPaise(from_paise)} or more makes it a range.`);
export const WINDOW_HINT = "Complete calendar months only.";

export const TARGET_NEEDS_FROM = "Enter a starting target in “Monthly target from ₹” first.";
export const TARGET_ZERO = "The target must be more than ₹0";
export const TARGET_UPSIDE_DOWN = "The “to” amount is below the starting target. Make it the same or more, or leave it blank.";
/** The server's own words for it (budget_advisor.py). */
export const TARGET_TOO_LARGE = "That monthly target is too large.";

/** One amount reads as one amount; only two different ends read as a range. */
export const targetText = ({ min_paise: min, max_paise: max }: BudgetTarget): string =>
  `monthly target of ${formatPaise(min)}${max === null || max === min ? "" : `–${formatPaise(max)}`}`;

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

/** Always conditional: an overrun that would be avoided, never money already saved. Null while paused. `suggested`: the
 *  priorities the rows below still suggest. Those are not caps, which only a category set to Low has. */
export function savingsText(p: BudgetPlan, suggested: readonly BudgetTier[] = []): string | null {
  const amount = p.savings.amount_paise;
  switch (p.savings.kind) {
    case "PAUSED": return null;
    case "OVER_BUDGET":
      if (amount !== null) return `Conditional: keeping to the suggested caps would avoid ${formatPaise(amount)} of that overrun in a typical month.`;
      if (p.categories.some((c) => c.tier === "LOW")) return "No cap is suggested: your Low categories are already at their lowest month.";
      return `${suggested.length ? "Priorities are suggested below, but no spending cap is calculated yet" : "No spending cap is calculated yet"}: only a category set to Low gets one. ${
        suggested.includes("LOW") ? "Apply the suggested tiers, or set a category to Low," : "Set a category to Low"} to see how much of the overrun a cap could avoid.`;
    case "AVOIDED_OVERRUN": return amount === null || !p.totals.max_month ? null
      : `Conditional: staying at a typical month would avoid an overrun like the one in ${cycleLabel(p.totals.max_month.month)} (${formatPaise(amount)} over).`;
    case "WITHIN_TARGET": return "No month in the window went over, so there is no overrun to avoid.";
  }
}

export const uncoveredText = (paise: number, capped: boolean): string => (capped
  ? `${formatPaise(paise)} a month is still not covered by the suggested caps. You decide how to close it: cap a Medium category, or raise your target.`
  : `${formatPaise(paise)} a month is not covered by any cap yet. You decide how to close it: set a category to Low, or raise your target.`);
export const capLabel = (category: string, room: number): string => `Cap ${categoryLabel(category)} (up to ${formatPaise(room)})`;
export const raiseLabel = (paise: number): string => `Raise target to ${formatPaise(paise)}`;

export const floorText = (p: BudgetPlan): string => (p.floor.paise === null
  ? `Usual month-to-month change: not enough history (needs ${p.floor.months_needed} complete months).`
  : `Usual month-to-month change: ${formatPaise(p.floor.paise)}. A high month is pointed out only when it is at least this far above a typical one.`);

/** What is out of the ordinary about a month. One that the plan uses needs no words. */
export const LEFT_OUT = "Left out", NOT_OVER = "Not over yet";
export const LEAVE_OUT = "Leave out", INCLUDE_AGAIN = "Include again";
/** Beside the heading of the months: how many the figures above rest on. */
export const monthsUsed = (p: BudgetPlan): string => {
  const out = p.months.filter((m) => !m.included).length;
  return `${count(p.months.length - out, "month")} in the plan${out ? ` · ${out} left out` : ""}`;
};

// --- the figures under the answer: each has a line of its own below the amount ---------------------------------------
/** What the count of months over the target says, by the count itself: three or more is one step, whatever the window. */
export const OVER_BANDS = ["On track", "Watch", "Overrun", "Severe"] as const;
export const PER_MONTH = "Per month";
/** How the typical month stands to the target, or how many months it is the middle one of. */
export function typicalNote(p: BudgetPlan): string {
  if (p.target && p.data_state === "READY") return p.gap.total_paise ? "Over your target" : "Within your target";
  return p.window.used.length === 1 ? "The only month in use" : `Middle of ${count(p.window.used.length, "month")}`;
}
export const PAUSED_NOTE = "Needs more months";

export const currentMonthText = (p: BudgetPlan): string =>
  `${cycleLabel(p.current_month.month)} so far: ${formatPaise(p.current_month.spent_paise)}. It is not over yet, so the plan does not use it.`;

/** What was spent at a merchant, and when: over the window, or this month while there is no complete month yet. */
export const merchantSpend = (m: BudgetMerchant, monthsUsed: number): [amount: string, when: string] =>
  (monthsUsed ? [formatPaise(m.spent_paise), "in the window"] : [formatPaise(m.current_paise), "so far this month"]);
