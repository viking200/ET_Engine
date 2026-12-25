// All wording of Overview's "Notify me" (overviewAlerts.ts). The switch, permission and fallback wording is shared with
// Budget Plotter (budgetText.ts). Pure (no DOM): amounts and dates come from the server, nothing is computed here.
import { cycleLabel, shortDate } from "./cycleView";
import { formatPaise } from "./money";

export const UTILIZATION_LABEL = "High utilization / limit breach";
export const CARRY_LABEL = "Unpaid carry-forward";
export const MORE_ALERTS = "More alerts";
/** Beside the main switch while it is off. Fits one line on a phone. */
export const DUE_OFF = "Payment due dates.";
export const OVERVIEW_WHEN = "Checked when you open Overview.";
export const PAUSED = "Your figures could not be updated, so alerts are paused.";

export const noStatement = (card: string): string => `${card}: no statement generated yet.`;
export const nothingToPay = (card: string): string => `${card}: no statement balance left to pay.`;
export const noDueDate = (card: string, cycle: string): string =>
  `${card}: the ${cycleLabel(cycle)} statement has no due date, so there is no reminder for it.`;

export const overdueTitle = (card: string): string => `Payment overdue: ${card}`;
export function overdueLine(card: string, paise: number, oldestDue: string, statements: number): string {
  const owed = `${card}: ${formatPaise(paise)} is overdue`;
  return statements > 1 ? `${owed} across ${statements} statements, the oldest due ${shortDate(oldestDue)}.`
    : `${owed} (due ${shortDate(oldestDue)}).`;
}

const inDays = (days: number): string => (days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`);
export const dueTitle = (card: string, days: number): string => `Payment due ${inDays(days)}: ${card}`;
export const dueSoonLine = (card: string, paise: number, cycle: string, due: string, days: number): string =>
  `${card}: ${formatPaise(paise)} for ${cycleLabel(cycle)} is due ${inDays(days)} (${shortDate(due)}).`;
export const dueLaterLine = (card: string, paise: number, cycle: string, due: string, leadDays: number): string =>
  `${card}: ${formatPaise(paise)} for ${cycleLabel(cycle)} is due ${shortDate(due)}. The reminder starts ${leadDays} days before.`;

export const noLimit = (card: string): string =>
  `${card}: no credit limit set, so utilization cannot be checked. You can add one in Setup.`;
export const noUsage = (card: string): string => `${card}: no statement figures yet to check utilization against.`;
export const overLimitTitle = (card: string): string => `Over credit limit: ${card}`;
export const overLimitLine = (card: string, used: number, limit: number): string =>
  `${card} is over its credit limit: ${formatPaise(used)} used of ${formatPaise(limit)}.`;
export const highTitle = (card: string): string => `High utilization: ${card}`;
export const usageLine = (card: string, percent: number, used: number, limit: number): string =>
  `${card}: ${percent}% of the credit limit used (${formatPaise(used)} of ${formatPaise(limit)}).`;

export const carriedTitle = (card: string): string => `Balance carried forward: ${card}`;
export const carriedLine = (card: string, paise: number): string =>
  `${card}: ${formatPaise(paise)} left unpaid past its due date has carried forward.`;
export const noneCarried = (card: string): string => `${card}: no unpaid balance carried forward.`;
