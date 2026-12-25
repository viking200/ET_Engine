// Browser notifications for opt-in alerts, whatever they are about. Permission is asked for by `askPermission` alone,
// which belongs in a click handler; everything else only reads it. What was sent is remembered per scope (a profile) in
// this browser's storage, so a reload does not send it again. Nothing here throws: the caller is told what happened and
// shows the alert on the page when the browser would not. Pure (no DOM).
import { browserStore, type KeyValueStore } from "./dismissals";

export type NotifyPermission = "default" | "granted" | "denied" | "unsupported";

/** The part of the browser's `Notification` that is used, so a test can stand in for it. */
export interface Notifier {
  new (title: string, options?: { body?: string; tag?: string }): unknown;
  readonly permission: "default" | "granted" | "denied";
  requestPermission(): Promise<unknown>;
}

export interface NotifyEnv {
  /** Null where the browser has no notifications. */
  api: Notifier | null;
  store: KeyValueStore;
}

export const browserNotifyEnv = (): NotifyEnv => ({
  api: (globalThis as { Notification?: Notifier }).Notification ?? null, store: browserStore,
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

export interface Message {
  /** What makes this the same alert again. */
  key: string;
  title: string;
  body: string;
}

/** "sent" and "duplicate" are delivered. "unrecorded": storage would not keep the key, so nothing was shown, as it
 *  would be shown again on every load. "unsupported" also covers a browser that has `Notification` but refuses to
 *  construct one from a page (Chrome on Android). */
export type NotifyResult = { status: "sent" | "duplicate" | "unrecorded" | "default" | "denied" | "unsupported" };

export const sentKey = (scope: string): string => `cc.notified.v1.${scope}`;
/** Most alerts remembered per scope; the oldest go first. */
export const MAX_SENT = 100;

function sentList(store: KeyValueStore, scope: string): string[] {
  try {
    const data: unknown = JSON.parse(store.getItem(sentKey(scope)) ?? "[]");
    return Array.isArray(data) ? data.filter((k): k is string => typeof k === "string") : [];
  } catch { return []; }
}

function remember(store: KeyValueStore, scope: string, keys: string[]): boolean {
  const text = JSON.stringify(keys.slice(-MAX_SENT));
  try { store.setItem(sentKey(scope), text); return store.getItem(sentKey(scope)) === text; } catch { return false; }
}

/** Shows `message` unless it was shown before. */
export function notifyOnce(scope: string, message: Message, { api, store }: NotifyEnv): NotifyResult {
  const state = permissionState(api);
  if (state !== "granted") return { status: state };
  const sent = sentList(store, scope);
  if (sent.includes(message.key)) return { status: "duplicate" };
  if (!remember(store, scope, [...sent, message.key])) return { status: "unrecorded" };
  try {
    new api!(message.title,{ body: message.body, tag: `${scope}:${message.key}` });
  } catch {
    remember(store, scope, sent); // it was not shown after all
    return { status: "unsupported" };
  }
  return { status: "sent" };
}

/** Why alerts show on the page only. */
export type Fallback = Exclude<NotifyPermission, "granted"> | "unrecorded";

/** Sends each message not sent before. Says why the page has to show them instead; null while the browser shows them. */
export function deliver(scope: string, messages: Message[], env: NotifyEnv): Fallback | null {
  const permission = permissionState(env.api);
  let fallback: Fallback | null = permission === "granted" ? null : permission;
  for (const message of messages) {
    const { status } = notifyOnce(scope, message, env);
    if (status !== "sent" && status !== "duplicate") fallback = status;
  }
  return fallback;
}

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
  try { store.removeItem(sentKey(scope)); } catch { /* blocked */ }
}
