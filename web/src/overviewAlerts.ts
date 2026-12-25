// Overview "Notify me": opt-in per profile and per kind, all off to start with. Payment due-date reminders are the main
// one; high utilization and unpaid carry-forward are extras. Each reads the server's statement rows (due date,
// outstanding, available credit) and changes nothing. Alerts are checked when Overview is on screen; nothing runs in
// the background. Pure (no DOM); the wording is in overviewAlertText.ts.
import { type CardCycles, groupCycles } from "./cycleView";
import { browserStore, type KeyValueStore } from "./dismissals";
import {
  browserNotifyEnv, deliver, type Fallback, forgetSent, type NotifyEnv, type Pause, pauseFor, readFlag, setFlag, writeFlag,
} from "./notify";
import * as say from "./overviewAlertText";
import type { Card, CycleSummary } from "./types";

export const KINDS = ["due", "utilization", "carry"] as const;
export type AlertKind = (typeof KINDS)[number];

/** A statement is reminded about from this many days before its due date. */
export const DUE_SOON_DAYS = 7;
/** Utilization counts as high from here (8000 bps = 80% of the limit). */
export const HIGH_UTILIZATION_BPS = 8_000;

export interface Snapshot {
  cards: Card[];
  rows: CycleSummary[];
  /** The calendar date here, YYYY-MM-DD. */
  today: string;
  /** The latest update, as reported with `rows`: it decides whether anything is sent (notify.ts `pauseFor`). */
  run: { status: string } | null;
  dq_failed: boolean;
}

/** One sentence about one card; `alert` when it is worth notifying. */
export interface Finding {
  text: string;
  alert?: { key: string; title: string };
}

/** Whole days since 1970 for YYYY-MM-DD; null for anything else. */
function dayNumber(iso: string | null | undefined): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? "");
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000 : null;
}

const owed = (rows: CycleSummary[]): number => rows.reduce((sum, r) => sum + r.outstanding_paise, 0);

/** `today` as `dayNumber` counts it; `month` is today's YYYY-MM. */
type Check = (card: Card, cycles: CardCycles, today: number, month: string) => Finding[];

/** Generated statements with a balance: overdue ones together (one alert, however many), then each still to come. */
const due: Check = ({ card_id, display_name: name }, { statements }, today) => {
  if (!statements.length) return [{ text: say.noStatement(name) }];
  const owing = statements.filter((r) => r.outstanding_paise > 0).reverse(); // oldest first
  if (!owing.length) return [{ text: say.nothingToPay(name) }];
  const late: CycleSummary[] = [], coming: Finding[] = [], undated: Finding[] = [];
  for (const r of owing) {
    const day = dayNumber(r.due_date);
    if (day === null) { undated.push({ text: say.noDueDate(name, r.billing_cycle) }); continue; }
    const days = day - today;
    if (days < 0) late.push(r);
    else if (days > DUE_SOON_DAYS) coming.push({ text: say.dueLaterLine(name, r.outstanding_paise, r.billing_cycle, r.due_date, DUE_SOON_DAYS) });
    else {
      coming.push({ text: say.dueSoonLine(name, r.outstanding_paise, r.billing_cycle, r.due_date, days),
        alert: { key: `due:soon:${card_id}:${r.billing_cycle}:${r.due_date}`, title: say.dueTitle(name, days) } });
    }
  }
  const newest = late.at(-1);
  const overdue: Finding[] = newest ? [{ text: say.overdueLine(name, owed(late), late[0]!.due_date, late.length),
    alert: { key: `due:overdue:${card_id}:${newest.billing_cycle}:${newest.due_date}`, title: say.overdueTitle(name) } }] : [];
  return [...overdue, ...coming, ...undated];
};

/** The latest started cycle's available credit (server: it counts EMI principal not billed yet) against the limit. */
const utilization: Check = ({ card_id, display_name: name, credit_limit_paise, is_active }, cycles) => {
  const latest = cycles.current ?? cycles.statements[0];
  const limit = latest ? cycles.creditLimitPaise : credit_limit_paise ?? null;
  if (limit === null || limit <= 0) return is_active ? [{ text: say.noLimit(name) }] : [];
  const available = cycles.availableCreditPaise;
  if (!latest || available === null) return [{ text: say.noUsage(name) }];
  const used = limit - available;
  const percent = Math.floor((used * 100) / limit);
  const level = available < 0 ? "over" : used * 10_000 >= limit * HIGH_UTILIZATION_BPS ? "high" : null;
  const text = level === "over" ? say.overLimitLine(name, used, limit) : say.usageLine(name, percent, used, limit);
  if (!level) return [{ text }];
  return [{ text, alert: { key: `util:${level}:${card_id}:${latest.billing_cycle}:${limit}`,
    title: level === "over" ? say.overLimitTitle(name) : say.highTitle(name) } }];
};

/** Money still owed past its due date has rolled into a later cycle, whether or not that cycle has a row yet (one is
 *  made only once something is spent or paid in it). Alerts once a month while it stays owed, and again when a further
 *  statement joins it. */
const carry: Check = ({ card_id, display_name: name }, { statements }, today, month) => {
  if (!statements.length) return [{ text: say.noStatement(name) }];
  const owing = statements.filter((r) => r.outstanding_paise > 0); // newest first
  const rolled = owing.filter((r) => (dayNumber(r.due_date) ?? Infinity) < today);
  const undated: Finding[] = owing.filter((r) => dayNumber(r.due_date) === null).reverse()
    .map((r) => ({ text: say.noDueDate(name, r.billing_cycle) }));
  const newest = rolled[0];
  if (!newest) return undated.length ? undated : [{ text: say.noneCarried(name) }];
  return [{ text: say.carriedLine(name, owed(rolled)),
    alert: { key: `carry:${card_id}:${newest.billing_cycle}:${month}`, title: say.carriedTitle(name) } }, ...undated];
};

const CHECKS: Record<AlertKind, Check> = { due, utilization, carry };

/** What one kind of alert finds across the cards. An inactive card with no statements is not mentioned. */
export function findings(kind: AlertKind, { cards, rows, today }: Snapshot): Finding[] {
  const day = dayNumber(today);
  if (day === null) return [];
  return cards.flatMap((card) => {
    const mine = rows.filter((r) => r.card_id === card.card_id);
    return card.is_active || mine.length ? CHECKS[kind](card, groupCycles(mine), day, today.slice(0, 7)) : [];
  });
}

// --- the choices, and what was sent ----------------------------------------------------------------------------------
export const overviewNotifyKey = (userId: string, kind: AlertKind): string => `cc.overviewNotify.v1.${kind}.${userId}`;
/** Sent alerts are kept apart from Budget Plotter's (notify.ts `sentKey`): neither can collide with, or crowd out, the
 *  other's. */
export const overviewScope = (userId: string): string => `overview.${userId}`;

export type Toggles = Record<AlertKind, boolean>;

export const readToggles = (userId: string, store: KeyValueStore = browserStore): Toggles => {
  const on = (kind: AlertKind) => readFlag(store, overviewNotifyKey(userId, kind));
  return { due: on("due"), utilization: on("utilization"), carry: on("carry") };
};

/** A switch was clicked (see `setFlag`). False when the choice could not be kept. */
export const setOverviewNotify = (userId: string, kind: AlertKind, on: boolean, changed: () => void,
  env: NotifyEnv = browserNotifyEnv()): Promise<boolean> => setFlag(overviewNotifyKey(userId, kind), on, changed, env);

/** A deleted profile's choices and sent alerts go with it. */
export function forgetOverviewAlerts(userId: string, store: KeyValueStore = browserStore): void {
  for (const kind of KINDS) writeFlag(store, overviewNotifyKey(userId, kind), false);
  forgetSent(overviewScope(userId), store);
}

// --- what the controls show ------------------------------------------------------------------------------------------
export interface OverviewNotifyState {
  on: Toggles;
  /** Why the latest update holds alerts back; null while they go out. */
  pause: Pause | null;
  fallback: Fallback | null;
  /** Alerts first. */
  lines: { alert: boolean; text: string }[];
}

/** The controls as things stand, sending what is worth an alert and has not been sent, unless the latest update holds
 *  alerts back. Safe to call as often as the page is drawn: it never asks for permission, and an alert goes out once. */
export function checkOverviewAlerts(userId: string, snapshot: Snapshot, env: NotifyEnv = browserNotifyEnv()): OverviewNotifyState {
  const on = readToggles(userId, env.store);
  const kinds = KINDS.filter((kind) => on[kind]);
  if (!kinds.length) return { on, pause: null, fallback: null, lines: [] };
  const pause = pauseFor(snapshot.run, snapshot.dq_failed);
  const found: Finding[] = pause === "update" ? [] : kinds.flatMap((kind) => findings(kind, snapshot));
  const fallback = deliver(overviewScope(userId),
    pause ? [] : found.flatMap(({ text, alert }) => (alert ? [{ ...alert, body: text }] : [])), env);
  // two kinds can say the same of a card (no statement yet): said once
  const lines = [...new Map(found.map((f) => [f.text, { alert: !!f.alert, text: f.text }])).values()]
    .sort((a, b) => Number(b.alert) - Number(a.alert));
  return { on, pause, fallback, lines };
}
