// Overview "Notify me": opt-in per profile and per kind, all off to start with. Payment due-date reminders are the main
// one; high utilization and unpaid carry-forward are extras. Each reads the server's statement rows (due date,
// outstanding, available credit) and changes nothing. Alerts are checked when Overview is on screen; nothing runs in
// the background. A statement seen paid is armed again. Pure (no DOM); the wording is in overviewAlertText.ts.
import { type CardCycles, groupCycles } from "./cycleView";
import { browserStore, type KeyValueStore } from "./dismissals";
import {
  type AlertId, browserNotifyEnv, deliver, type Fallback, fallbackFor, forgetSent, joinKey, type Look, type Message, type NotifyEnv,
  type Pause, pauseFor, readFlag, setFlag, writeFlag,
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
  run: { status: string; finished_at: string | null } | null;
  dq_failed: boolean;
}

/** One sentence about one card; `alert` when it is worth notifying. */
export interface Finding {
  text: string;
  alert?: Omit<Message, "body">;
}

/** Whole days since 1970 for YYYY-MM-DD; null for anything else. */
function dayNumber(iso: string | null | undefined): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? "");
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000 : null;
}

const owed = (rows: CycleSummary[]): number => rows.reduce((sum, r) => sum + r.outstanding_paise, 0);

// Alert keys, without amounts. Each statement has its own, also where one alert speaks for several (its group).
type Statement = Pick<CycleSummary, "card_id" | "billing_cycle" | "due_date">;
const soonKey = (r: Statement): string => joinKey("due", "soon", r.card_id, r.billing_cycle, r.due_date);
const overdueKey = (r: Statement): string => joinKey("due", "overdue", r.card_id, r.billing_cycle, r.due_date);
const overdueGroup = (card_id: string): string => joinKey("due", "overdue", card_id);
const carryKey = (r: Statement, month: string): string => joinKey("carry", r.card_id, month, r.billing_cycle);
const carryGroup = (card_id: string, month: string): string => joinKey("carry", card_id, month);
const utilKey = (level: "high" | "over", r: Statement): string => joinKey("util", level, r.card_id, r.billing_cycle);

/** The latest started cycle: the one utilization is read on. */
const latestCycle = (c: CardCycles): CycleSummary | undefined => c.current ?? c.statements[0];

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
        alert: { key: soonKey(r), title: say.dueTitle(name, days) } });
    }
  }
  // each overdue statement goes on record, so paying the newest does not make the older ones news
  const covers = late.map(overdueKey);
  const overdue: Finding[] = late.length ? [{ text: say.overdueLine(name, owed(late), late[0]!.due_date, late.length),
    alert: { key: covers.at(-1)!, covers, group: overdueGroup(card_id), title: say.overdueTitle(name) } }] : [];
  return [...overdue, ...coming, ...undated];
};

/** The latest started cycle's available credit (server: it counts EMI principal not billed yet) against the limit. */
const utilization: Check = ({ display_name: name, credit_limit_paise, is_active }, cycles) => {
  const latest = latestCycle(cycles);
  const limit = latest ? cycles.creditLimitPaise : credit_limit_paise ?? null;
  if (limit === null || limit <= 0) return is_active ? [{ text: say.noLimit(name) }] : [];
  const available = cycles.availableCreditPaise;
  if (!latest || available === null) return [{ text: say.noUsage(name) }];
  const used = limit - available;
  const percent = Math.floor((used * 100) / limit);
  const level = available < 0 ? "over" : used * 10_000 >= limit * HIGH_UTILIZATION_BPS ? "high" : null;
  const text = level === "over" ? say.overLimitLine(name, used, limit) : say.usageLine(name, percent, used, limit);
  if (!level) return [{ text }];
  return [{ text, alert: { key: utilKey(level, latest), against: String(limit),
    title: level === "over" ? say.overLimitTitle(name) : say.highTitle(name) } }];
};

/** Money still owed past its due date has rolled into a later cycle, whether or not that cycle has a row yet (one is
 *  made only once something is spent or paid in it). Alerts once a month while it stays owed, and again when a further
 *  statement joins it or a paid one comes back. */
const carry: Check = ({ card_id, display_name: name }, { statements }, today, month) => {
  if (!statements.length) return [{ text: say.noStatement(name) }];
  const owing = statements.filter((r) => r.outstanding_paise > 0); // newest first
  const rolled = owing.filter((r) => (dayNumber(r.due_date) ?? Infinity) < today);
  const undated: Finding[] = owing.filter((r) => dayNumber(r.due_date) === null).reverse()
    .map((r) => ({ text: say.noDueDate(name, r.billing_cycle) }));
  if (!rolled.length) return undated.length ? undated : [{ text: say.noneCarried(name) }];
  const covers = rolled.map((r) => carryKey(r, month)).reverse(); // oldest first
  return [{ text: say.carriedLine(name, owed(rolled)),
    alert: { key: covers.at(-1)!, covers, group: carryGroup(card_id, month), title: say.carriedTitle(name) } }, ...undated];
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

/** What one kind of alert sees is over: a statement with nothing left to pay. Utilization has none: back over the line
 *  within the same cycle is not news. */
export function settled(kind: AlertKind, { rows, today }: Snapshot): AlertId[] {
  const keys: Record<AlertKind, (r: CycleSummary) => string[]> =
    { due: (r) => [soonKey(r), overdueKey(r)], utilization: () => [], carry: (r) => [carryKey(r, today.slice(0, 7))] };
  return rows.filter((r) => r.outstanding_paise <= 0).flatMap(keys[kind]).map((key) => ({ key }));
}

/** Every key these figures could still bring up, whatever is switched on (notify.ts `Check.watched`). Not among them, as
 *  their time is over: a reminder once its due date has passed, what was carried in an earlier month, and utilization in
 *  any but a card's latest cycle. */
function watchedKeys({ cards, rows, today }: Snapshot): string[] {
  const latest = cards.flatMap(({ card_id }) => latestCycle(groupCycles(rows.filter((r) => r.card_id === card_id))) ?? []);
  return [
    ...rows.flatMap((r) => [...(r.due_date >= today ? [soonKey(r)] : []), overdueKey(r), carryKey(r, today.slice(0, 7))]),
    ...latest.flatMap((r) => [utilKey("high", r), utilKey("over", r)]),
  ];
}

// --- the choices, and what was sent ----------------------------------------------------------------------------------
/** A version 1 key as it is recorded now. Its parts were joined unescaped, but only the card ID could hold a ":", so the
 *  two after it are read from the end. The last was the due date, the credit limit or, for carry-forward, the month; a
 *  card's overdue or carried statements were known by the newest alone. */
function fromV1(v1: string): AlertId & { upTo?: string } {
  const m = /^(due:soon|due:overdue|util:high|util:over|carry):(.+):([^:]+):([^:]+)$/s.exec(v1);
  if (!m) return { key: v1 }; // not one of ours: it matches nothing, and goes with the rest of history
  const [, kind, card_id, billing_cycle, last] = m, r: Statement = { card_id, billing_cycle, due_date: last };
  switch (kind) {
    case "due:soon": return { key: soonKey(r) };
    case "due:overdue": return { key: overdueKey(r), upTo: overdueGroup(card_id) };
    case "carry": return { key: carryKey(r, last), upTo: carryGroup(card_id, last) };
    default: return { key: utilKey(kind === "util:over" ? "over" : "high", r), against: last };
  }
}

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

/** The controls as things stand, and what there is to send. Only looks, so a page can draw it at once. */
export function peekOverviewAlerts(userId: string, snapshot: Snapshot, env: NotifyEnv = browserNotifyEnv()): Look<OverviewNotifyState> {
  const on = readToggles(userId, env.store);
  const kinds = KINDS.filter((kind) => on[kind]);
  if (!kinds.length) return { state: { on, pause: null, fallback: null, lines: [] }, check: null };
  const pause = pauseFor(snapshot.run, snapshot.dq_failed);
  const found: Finding[] = pause === "update" ? [] : kinds.flatMap((kind) => findings(kind, snapshot));
  const check = {
    messages: pause ? [] : found.flatMap(({ text, alert }) => (alert ? [{ ...alert, body: text }] : [])),
    cleared: pause ? [] : kinds.flatMap((kind) => settled(kind, snapshot)),
    watched: pause ? [] : watchedKeys(snapshot),
    run: (!pause && snapshot.run?.finished_at) || "",
    day: snapshot.today,
    fromV1,
  };
  // two kinds can say the same of a card (no statement yet): said once
  const lines = [...new Map(found.map((f) => [f.text, { alert: !!f.alert, text: f.text }])).values()]
    .sort((a, b) => Number(b.alert) - Number(a.alert));
  return { state: { on, pause, fallback: fallbackFor(env.api), lines }, check };
}

/** The same controls, sending what is worth an alert and has not been sent, unless the latest update holds alerts back.
 *  Safe to call as often as the page is drawn: it never asks for permission, and an alert goes out once, and again only
 *  after it was seen to clear. It waits for other tabs (notify.ts `deliver`), so the page must not wait for it. */
export const checkOverviewAlerts = (userId: string, snapshot: Snapshot, env: NotifyEnv = browserNotifyEnv()): Promise<OverviewNotifyState> =>
  deliver(overviewScope(userId), () => peekOverviewAlerts(userId, snapshot, env), env);
