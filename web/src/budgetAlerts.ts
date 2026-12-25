// Budget Plotter "Notify me": opt-in, per profile, and only with a saved draft that has a target. The server's net spend
// for a month (refunds already taken off, future-dated rows left out) is held against the SAVED target, never the one
// being typed: the month in progress ("mtd", month to date) and the latest complete month ("final"). Alerts are checked
// when the plan is on screen; nothing runs in the background. A month seen back within the target is armed again.
// Pure (no DOM); the wording is in budgetText.ts.
import type { StoredDraft } from "./budgetDraft";
import { alertLine, alertTitle, NOTIFY_NEEDS_DRAFT, NOTIFY_NEEDS_TARGET } from "./budgetText";
import { browserStore, type KeyValueStore } from "./dismissals";
import {
  type AlertId, browserNotifyEnv, deliver, type Fallback, forgetSent, joinKey, type NotifyEnv, type Pause, pauseFor, readFlag,
  setFlag, writeFlag,
} from "./notify";
import type { BudgetPlan, BudgetTarget } from "./types";

export type { Fallback };

export type AlertKind = "mtd" | "final";

export interface Reading {
  kind: AlertKind;
  /** YYYY-MM */
  month: string;
  /** Net: the server has taken refunds off. */
  spent_paise: number;
  over: boolean;
}

/** What spend is held against: the upper end of a range, else the one amount. */
export const targetCeiling = ({ min_paise, max_paise }: BudgetTarget): number => max_paise ?? min_paise;

/** The latest complete month, then the month in progress. A month left out of the plan is still read: leaving it out
 *  changes the typical month, not what was spent. */
export function readings(p: BudgetPlan, target: BudgetTarget): Reading[] {
  if (p.data_state === "REBUILD_FAILED") return [];
  const limit = targetCeiling(target);
  const reading = (kind: AlertKind, month: string, spent_paise: number): Reading => ({ kind, month, spent_paise, over: spent_paise > limit });
  // the server lists the complete months oldest first, and the latest one is always among them
  const last = p.months.at(-1), now = p.current_month;
  return [
    ...(last ? [reading("final", last.month, last.spent_paise)] : []),
    ...(now.spent_paise === null ? [] : [reading("mtd", now.month, now.spent_paise)]),
  ];
}

/** One alert per month and kind. The spend is never in it. */
export const alertKey = ({ kind, month }: Pick<Reading, "kind" | "month">): string => joinKey("budget", kind, month);
/** Held against the target as entered, so another target is another alert (the same ceiling as a range too). */
const targetId = ({ min_paise, max_paise }: BudgetTarget): string => `${min_paise}-${max_paise ?? ""}`;
/** A version 1 key as it is recorded now: it ended with the target. */
const fromV1 = (v1: string): AlertId => {
  const m = /^budget:(mtd|final):([^:]+):([^:]+)$/.exec(v1);
  return m ? { key: alertKey({ kind: m[1] as AlertKind, month: m[2] }), against: m[3] } : { key: v1 };
};

// --- the opt-in: kept apart from the draft, which it does not change --------------------------------------------------
export const budgetNotifyKey = (userId: string): string => `cc.budgetNotify.v1.${userId}`;

export const readOptIn = (userId: string, store: KeyValueStore = browserStore): boolean =>
  readFlag(store, budgetNotifyKey(userId));

/** False when the browser did not keep the choice. */
export const writeOptIn = (userId: string, on: boolean, store: KeyValueStore = browserStore): boolean =>
  writeFlag(store, budgetNotifyKey(userId), on);

/** A deleted profile's opt-in and sent alerts go with it. */
export function forgetBudgetAlerts(userId: string, store: KeyValueStore = browserStore): void {
  writeOptIn(userId, false, store);
  forgetSent(userId, store);
}

// --- what the control shows ------------------------------------------------------------------------------------------
export interface NotifyState {
  /** Why it cannot be turned on; null when it can. */
  blocked: string | null;
  on: boolean;
  /** Why the latest update holds alerts back; null while they go out. */
  pause: Pause | null;
  fallback: Fallback | null;
  lines: { over: boolean; text: string }[];
}

/** The control as things stand, sending whatever is over target and has not been sent, unless the latest update holds
 *  alerts back. Safe to call as often as the page changes: it never asks for permission, and an alert goes out once, and
 *  again only after its month was seen back within the target. */
export function checkBudgetAlerts(userId: string, plan: BudgetPlan | null, stored: StoredDraft, env: NotifyEnv = browserNotifyEnv()): NotifyState {
  const target = stored.status === "saved" ? stored.saved.targetAmount : null;
  const blocked = stored.status !== "saved" ? NOTIFY_NEEDS_DRAFT : target ? null : NOTIFY_NEEDS_TARGET;
  if (!target || !readOptIn(userId, env.store)) return { blocked, on: false, pause: null, fallback: null, lines: [] };
  const pause = plan ? pauseFor(plan.run, plan.dq_failed) : null;
  const read = (plan && pause !== "update" ? readings(plan, target) : [])
    .map((r) => ({ r, text: alertLine(r, targetCeiling(target), target.max_paise !== null) }));
  // while paused nothing is sent or seen to clear; delivering nothing still says whether the browser would show alerts
  const seen = pause ? [] : read, against = targetId(target);
  const fallback = deliver(userId, {
    messages: seen.filter(({ r }) => r.over).map(({ r, text }) => ({ key: alertKey(r), against, title: alertTitle(r), body: text })),
    cleared: seen.filter(({ r }) => !r.over).map(({ r }) => ({ key: alertKey(r), against })),
    watched: seen.map(({ r }) => alertKey(r)), // an earlier month is not read again
    run: (!pause && plan?.run?.finished_at) || "",
    day: plan?.as_of ?? "",
    fromV1,
  }, env);
  return { blocked: null, on: true, pause, fallback, lines: read.map(({ r, text }) => ({ over: r.over, text })) };
}

/** The toggle was clicked (see `setFlag`). */
export const setBudgetNotify = (userId: string, on: boolean, changed: () => void, env: NotifyEnv = browserNotifyEnv()): Promise<boolean> =>
  setFlag(budgetNotifyKey(userId), on, changed, env);
