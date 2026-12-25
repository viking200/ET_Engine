// Browser notifications for opt-in alerts, whatever they are about. Permission is asked for by `askPermission` alone,
// which belongs in a click handler; everything else only reads it. What was sent is kept on record per scope (a profile)
// in this browser's storage, so a reload does not send it again: an alert goes out again only after it was seen to
// clear. Tabs take turns at a record (`deliver`), so two open at once do not both send. Nothing here throws: the caller
// is told what happened and shows the alert on the page when the browser would not. Pure (no DOM).
import { browserStore, type KeyValueStore } from "./dismissals";

export type NotifyPermission = "default" | "granted" | "denied" | "unsupported";

/** The part of the browser's `Notification` that is used, so a test can stand in for it. */
export interface Notifier {
  new (title: string, options?: { body?: string; tag?: string }): unknown;
  readonly permission: "default" | "granted" | "denied";
  requestPermission(): Promise<unknown>;
}

/** The part of the browser's `navigator.locks` (Web Locks) that is used. */
export interface Locks {
  request(name: string, options: { signal: AbortSignal }, turn: () => Promise<void>): Promise<unknown>;
}

export interface NotifyEnv {
  /** Null where the browser has no notifications. */
  api: Notifier | null;
  store: KeyValueStore;
  /** Null, or left out, where there are no Web Locks: an old browser, or a page neither on https nor on localhost. */
  locks?: Locks | null;
}

export const browserNotifyEnv = (): NotifyEnv => ({
  api: (globalThis as { Notification?: Notifier }).Notification ?? null, store: browserStore,
  locks: globalThis.navigator?.locks ?? null,
});

export const permissionState = (api: Notifier | null): NotifyPermission => api?.permission ?? "unsupported";

/** Asks only while the browser has not been answered yet. Call it from a click: browsers refuse, or hide, the prompt
 *  otherwise. */
export async function askPermission(api: Notifier | null): Promise<NotifyPermission> {
  if (api?.permission === "default") {
    try { await api.requestPermission(); } catch { /* still unanswered: read below */ }
  }
  return permissionState(api);
}

/** A key from its parts. ":" and "%" inside a part are escaped, so two keys are equal only when every part is, and an
 *  ordinary ID reads as it is. Keys are only ever compared, never split. A missing date is a part like any other. */
export const joinKey = (...parts: string[]): string =>
  parts.map((part) => String(part).replace(/[%:]/g, encodeURIComponent)).join(":");

export interface AlertId {
  /** What makes this the same alert again (`joinKey`). No amounts: a figure that moves would make every change a new
   *  alert. */
  key: string;
  /** What the user set it against (a budget target, a credit limit): against another one it is another alert. */
  against?: string;
}

export interface Message extends AlertId {
  title: string;
  body: string;
  /** Alerts announced together as this one (a card's statements), by key, oldest first; `key` is the newest. It goes
   *  out when any of them is news, so one dropping off sends nothing. */
  covers?: string[];
  /** Their group, for a version 1 record that stood for all of them (`Sent.upTo`). */
  group?: string;
}

/** An alert on record as sent. */
export interface Sent extends AlertId {
  /** Not seen to clear since. Nothing is sent for such a record, and it is not dropped until it is history. */
  live: boolean;
  /** Repeats so far, and the day of the last of them. Going along with another statement of its group counts too. */
  again?: number;
  day?: string;
  /** From version 1, which sent one alert for a card's statements under the newest: the group it stood for. */
  upTo?: string;
}

/** Where the figures of a check come from. */
export interface RunAt {
  /** When their run finished ("" before the first). One older than the last one used arms and repeats nothing. */
  run: string;
  /** The date (YYYY-MM-DD), for the daily limit. */
  day: string;
}

export interface Check extends RunAt {
  /** What is worth an alert now. */
  messages: Message[];
  /** What was seen not to be: the next time it is, that is news. */
  cleared: AlertId[];
  /** Every key these figures could still bring up, alert or not. A record under any other is history: its month, cycle or
   *  due date is over, or its statement is gone. Left out or empty, nothing is. */
  watched?: string[];
  /** A version 1 key as it is recorded now. */
  fromV1: (key: string) => AlertId & { upTo?: string };
}

/** "sent" and "duplicate" are delivered; "duplicate" also covers a repeat held by the limits. "unrecorded": storage
 *  would not keep the key, so nothing was shown, as it would be shown again on every load. "unsupported" also covers a
 *  browser that has `Notification` but refuses to construct one from a page (Chrome on Android). */
export type NotifyResult = { status: "sent" | "duplicate" | "unrecorded" | "default" | "denied" | "unsupported" };

export const sentKey = (scope: string): string => `cc.notified.v2.${scope}`;
/** Version 1 kept bare keys. They are taken over once, and left for a tab still running that version. */
export const v1SentKey = (scope: string): string => `cc.notified.v1.${scope}`;
/** Most records kept per scope, unless more than that are active (`trim`). */
export const MAX_SENT = 100;
/** The repeat cap. One record (an alert, or one statement of a group) causes at most 1 first send + MAX_AGAIN repeats, so
 *  3 sends. A repeat needs it seen to clear since the last send, and only one goes out a day: another waits for a later
 *  day, if it is still true then. */
export const MAX_AGAIN = 2;

interface Ledger {
  /** The newest run used. */
  run: string;
  alerts: Sent[];
}

function get(store: KeyValueStore, key: string): string | null {
  try { return store.getItem(key); } catch { return null; }
}

/** Null removes. False when storage would not keep it. */
function put(store: KeyValueStore, key: string, text: string | null): boolean {
  try {
    if (text === null) store.removeItem(key); else store.setItem(key, text);
    return store.getItem(key) === text;
  } catch { return false; }
}

function parse(text: string | null): unknown {
  try { return JSON.parse(text ?? "null"); } catch { return null; }
}

/** A damaged record is started over. */
function load(store: KeyValueStore, scope: string): Ledger {
  const data = parse(get(store, sentKey(scope))) as Partial<Ledger> | null;
  return {
    run: typeof data?.run === "string" ? data.run : "",
    alerts: Array.isArray(data?.alerts) ? data.alerts.filter((a) => typeof a?.key === "string") : [],
  };
}

const same = (a: AlertId, b: AlertId): boolean => a.key === b.key && a.against === b.against;
const find = (ledger: Ledger, id: AlertId): Sent | undefined => ledger.alerts.find((a) => same(a, id));
const idsOf = ({ key, against, covers }: Message): AlertId[] => (covers ?? [key]).map((k) => ({ key: k, against }));

/** Whether a record is history: nothing can bring its alert up again, so forgetting it sends nothing. */
type IsHistory = (a: Sent) => boolean;
const noHistory: IsHistory = () => false;

/** What a check says is history. One on figures older than the `newest` used, or that looked at nothing, cannot say. */
function historyOf({ messages, watched, run }: Check, newest: string): IsHistory {
  if (!watched?.length || run < newest) return noHistory;
  const keys = new Set([...watched, ...messages.flatMap(idsOf).map(({ key }) => key)]);
  return (a) => !keys.has(a.key);
}

/** False when storage would not keep the record; what was there before then stays as it was. A refused write (storage is
 *  full) is tried once more without history. Nothing else is given up for room: it could be sent again. */
function save(store: KeyValueStore, scope: string, { run, alerts }: Ledger, history: IsHistory): boolean {
  const write = (kept: Sent[]) => put(store, sentKey(scope), JSON.stringify({ run, alerts: kept }));
  if (write(alerts)) return true;
  const kept = alerts.filter((a) => !history(a));
  return kept.length < alerts.length && write(kept);
}

/** Shows `message` unless it is on record: sent and not seen to clear since, or repeated as often as is allowed. It reads
 *  the record and writes it back, so a page only gets here in its turn (`deliver`). */
export function notifyOnce(scope: string, message: Message, { api, store }: NotifyEnv, { run, day }: RunAt = { run: "", day: "" },
  history: IsHistory = noHistory): NotifyResult {
  const state = permissionState(api);
  if (state !== "granted") return { status: state };
  const ledger = load(store, scope), ids = idsOf(message), fresh = run >= ledger.run;
  const news = (a: Sent | undefined) => !a || (!a.live && fresh && (a.again ?? 0) < MAX_AGAIN && a.day !== day);
  if (!ids.some((id) => news(find(ledger, id)))) return { status: "duplicate" };
  let about = message.key; // the newest statement this is news of
  for (const id of ids) {
    const a = find(ledger, id);
    if (!a) ledger.alerts.push({ ...id, live: true });
    else if (!a.live && fresh) Object.assign(a, { live: true, again: (a.again ?? 0) + 1, day });
    else continue;
    about = id.key;
  }
  // The tag is `about` and how often that has been news so far (again, or against something else), so no two sends share
  // one. The browser swaps in a notification with the tag of one still showing without a sound, and `message.key` alone
  // stays the same when an older statement turns up or comes back.
  const times = ledger.alerts.filter((a) => a.key === about).reduce((n, a) => n + 1 + (a.again ?? 0), 0);
  const before = get(store, sentKey(scope));
  if (!save(store, scope, { run: fresh ? run : ledger.run, alerts: ledger.alerts }, history)) return { status: "unrecorded" };
  try {
    new api!(message.title, { body: message.body, tag: `${scope}:${about}${times > 1 ? `:${times - 1}` : ""}` });
  } catch {
    put(store, sentKey(scope), before); // it was not shown after all
    return { status: "unsupported" };
  }
  return { status: "sent" };
}

/** Why alerts show on the page only. */
export type Fallback = Exclude<NotifyPermission, "granted"> | "unrecorded";

/** The same, as far as it is known before anything is sent. */
export function fallbackFor(api: Notifier | null): Fallback | null {
  const permission = permissionState(api);
  return permission === "granted" ? null : permission;
}

function v1Keys(store: KeyValueStore, scope: string): string[] {
  const data = parse(get(store, v1SentKey(scope)));
  return Array.isArray(data) ? data.filter((k): k is string => typeof k === "string") : [];
}

/** Before anything is sent: takes over the version 1 record, and arms again what was seen to clear. False when storage
 *  would not keep that. */
function observe(scope: string, { messages, cleared, run, fromV1 }: Check, store: KeyValueStore, history: IsHistory): boolean {
  const ledger = load(store, scope), before = JSON.stringify(ledger);
  if (get(store, sentKey(scope)) === null) ledger.alerts = v1Keys(store, scope).map((key) => ({ ...fromV1(key), live: true }));
  // version 1 sent one alert for a card's statements, under the newest: the older ones count as sent too, this once
  for (const old of ledger.alerts.filter((a) => a.upTo)) {
    const covers = messages.find((m) => m.group === old.upTo)?.covers ?? [];
    for (const key of covers) if (key < old.key && !find(ledger, { key })) ledger.alerts.push({ key, live: true });
    if (covers.length || cleared.some((id) => same(id, old))) delete old.upTo;
  }
  if (run >= ledger.run && ledger.alerts.length) {
    for (const id of cleared) { const a = find(ledger, id); if (a) a.live = false; }
    ledger.run = run;
  }
  return JSON.stringify(ledger) === before || save(store, scope, ledger, history);
}

/** Over `MAX_SENT`, drops history first, then what has cleared (its repeats are then forgotten too), each oldest first.
 *  What is active stays however many: live and not history, or true right now. */
function trim(scope: string, current: AlertId[], store: KeyValueStore, history: IsHistory): void {
  const ledger = load(store, scope), excess = ledger.alerts.length - MAX_SENT;
  if (excess <= 0) return;
  const cleared = ledger.alerts.filter((a) => !a.live && !history(a) && !current.some((id) => same(a, id)));
  const gone = new Set([...ledger.alerts.filter(history), ...cleared].slice(0, excess));
  if (gone.size) save(store, scope, { run: ledger.run, alerts: ledger.alerts.filter((a) => !gone.has(a)) }, history);
}

/** Records what the check saw and sends what is news. Says why the page has to show the alerts instead; null while the
 *  browser shows them. It reads, decides and writes in one go, and only `deliver` calls it. */
function send(scope: string, check: Check, env: NotifyEnv): Fallback | null {
  let fallback = fallbackFor(env.api);
  const history = historyOf(check, load(env.store, scope).run);
  // nothing goes out over a record that could not be brought up to date: what version 1 sent would go out again
  if (!observe(scope, check, env.store, history) && check.messages.length) return fallback ?? "unrecorded";
  for (const message of check.messages) {
    const { status } = notifyOnce(scope, message, env, check, history);
    if (status !== "sent" && status !== "duplicate") fallback = status;
  }
  trim(scope, check.messages.flatMap(idsOf), env.store, history);
  return fallback;
}

// --- one tab at a time ------------------------------------------------------------------------------------------------
/** How long a turn that wrote is kept. Browsers copy `localStorage` from one tab's process to another's in their own
 *  time, and a lock does not wait for that: measured in Edge and Chrome, a tab let in at once read the old record in 1%
 *  of turns, and in up to 40% on a busy machine. From 2 ms on it was none. */
export const LOCK_HOLD_MS = 100;
/** How long a turn is waited for. A tab in the background may stretch LOCK_HOLD_MS to a second; whoever still has the
 *  turn by now is stuck, and what it wrote has long arrived. */
export const LOCK_WAIT_MS = 2_000;

/** Waits for this tab's turn at `name`. What comes back ends it, told whether anything was written. Without Web Locks,
 *  when they refuse, or past a stuck tab, it goes on all the same: two tabs sending the same alert then give it the same
 *  tag, and the browser shows one. */
function turnAt(name: string, locks: Locks | null | undefined): Promise<(wrote: boolean) => void> {
  const unlocked = (): void => {};
  if (!locks) return Promise.resolve(unlocked);
  const wait = new AbortController(), timer = setTimeout(() => wait.abort(), LOCK_WAIT_MS);
  return new Promise<(wrote: boolean) => void>((go) => {
    locks.request(name, { signal: wait.signal }, () => new Promise<void>((free) => {
      go((wrote) => { if (wrote) setTimeout(free, LOCK_HOLD_MS); else free(); });
    })).catch(() => go(unlocked)); // once its turn has come, this changes nothing
  }).finally(() => clearTimeout(timer));
}

/** What a screen shows about its alerts, and what there is to record and send: null while they are off. */
export interface Look<S> {
  state: S;
  check: Check | null;
}

/** The one way a page sends alerts: one tab at a time per scope. `look` is asked in the turn, so neither the record nor
 *  the switch nor the figures can change between reading them and writing. Gives the state, with why the page has to show
 *  the alerts instead. A turn asks for no other, so no two can wait for each other, and it ends also when `look` throws. */
export async function deliver<S extends { fallback: Fallback | null }>(scope: string, look: () => Look<S>, env: NotifyEnv): Promise<S> {
  const now = look();
  if (!now.check) return now.state; // off: no turn to wait for
  const record = () => get(env.store, sentKey(scope));
  const done = await turnAt(sentKey(scope), env.locks), before = record();
  try {
    const { state, check } = look(); // again: it may have been switched off meanwhile, here or in another tab
    return check ? { ...state, fallback: send(scope, check, env) } : state;
  } finally {
    done(record() !== before);
  }
}

/** How long a page holds its first drawing for the outcome of `deliver`, which takes a few milliseconds unless another
 *  tab has the turn. */
export const FIRST_DRAW_MS = 50;

/** What a page draws first: the outcome, so it does not correct itself in front of the user (Chrome on Android has
 *  permission and still shows nothing), or, while another tab has the turn, what is `known` without it. */
export const firstState = <S>(outcome: Promise<S>, known: () => S): Promise<S> =>
  Promise.race([outcome, new Promise<S>((go) => { setTimeout(() => go(known()), FIRST_DRAW_MS); })]);

// --- whether the latest update lets an alert out ----------------------------------------------------------------------
/** "data": a data check failed, so the figures show but may be wrong. "update": the update failed or never finished, so
 *  there is nothing to hold an alert against. Either way nothing is sent, and so nothing is remembered as sent. */
export type Pause = "data" | "update";

/** Null, so alerts go out, only for a SUCCESS or WARN run, or before the first run. A status not known here holds them. */
export function pauseFor(run: { status: string } | null, dqFailed: boolean): Pause | null {
  if (run && !["SUCCESS", "WARN", "DQ_FAILED"].includes(run.status)) return "update";
  return dqFailed || run?.status === "DQ_FAILED" ? "data" : null;
}

// --- the on/off choices: one storage key each, absent while off -------------------------------------------------------
export function readFlag(store: KeyValueStore, key: string): boolean {
  try { return store.getItem(key) === "on"; } catch { return false; }
}

/** False when the browser did not keep the choice. */
export function writeFlag(store: KeyValueStore, key: string, on: boolean): boolean {
  try {
    if (on) store.setItem(key, "on"); else store.removeItem(key);
    return (store.getItem(key) === "on") === on;
  } catch { return false; }
}

/** A switch was clicked. The choice is kept first, then permission is asked for, still within the click. `changed`
 *  redraws after each step. False when the choice could not be kept. */
export async function setFlag(key: string, on: boolean, changed: () => void, { api, store }: NotifyEnv): Promise<boolean> {
  const kept = writeFlag(store, key, on);
  const answer = kept && on ? askPermission(api) : null;
  changed();
  if (answer) { await answer; changed(); }
  return kept;
}

/** Drops what was remembered for a scope (its profile was deleted). */
export function forgetSent(scope: string, store: KeyValueStore = browserStore): void {
  for (const key of [sentKey(scope), v1SentKey(scope)]) put(store, key, null);
}
