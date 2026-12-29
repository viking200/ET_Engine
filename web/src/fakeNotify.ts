// Test helper: stand-ins for the browser's `Notification`, `localStorage` and Web Locks, also as two tabs share them, and
// the latest run as a read reports it.
import { vi } from "vitest";
import type { KeyValueStore } from "./dismissals";
import type { Locks, Notifier, NotifyEnv } from "./notify";

type Permission = Notifier["permission"];

/** `run` and `dq_failed` as the API sends them for the latest run's `status`; null is before the first run. */
export const latestRun = (status: string | null, finished_at: string | null = null) => ({
  run: status === null ? null : { status, finished_at }, dq_failed: status === "DQ_FAILED",
});

/** `answer` is what the user picks in the prompt. `broken` refuses construction, as Chrome on Android does. `replaced` has
 *  the tag of every one that took the place of one still in `shown`, which a browser does without a sound. */
export function fakeNotifier(permission: Permission = "granted", answer: Permission = "granted", broken = false) {
  const shown: { title: string; body?: string; tag?: string }[] = [], replaced: string[] = [];
  class Fake {
    static permission = permission;
    static requestPermission = vi.fn(async () => (Fake.permission = answer));
    constructor(title: string, options?: { body?: string; tag?: string }) {
      if (broken) throw new TypeError("Illegal constructor");
      if (options?.tag && shown.some((n) => n.tag === options.tag)) replaced.push(options.tag);
      shown.push({ title, ...options });
    }
  }
  return { api: Fake as Notifier, shown, replaced, ask: Fake.requestPermission };
}

export function memoryStore(broken: Partial<KeyValueStore> = {}) {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    ...broken,
  };
}

/** How long after a tab wrote the others see it, in `tabStores`. In browsers it is a few milliseconds. */
export const STORAGE_LAG_MS = 20;

/** `localStorage` as tabs in processes of their own see it: what one writes is there for it at once, and for the others a
 *  little later, whatever locks they hold. Each call opens a tab; open them all before the first write. */
export function tabStores() {
  const tabs: ReturnType<typeof memoryStore>[] = [];
  return () => {
    const own = memoryStore();
    const write = (change: (tab: KeyValueStore) => void): void => {
      change(own);
      setTimeout(() => { for (const tab of tabs) if (tab.data !== own.data) change(tab); }, STORAGE_LAG_MS);
    };
    tabs.push(own);
    return { ...own, setItem: (key: string, value: string) => write((tab) => tab.setItem(key, value)),
      removeItem: (key: string) => write((tab) => tab.removeItem(key)) };
  };
}

/** Web Locks by their real rules: one holder per name, the rest in line in the order they asked; never granted within the
 *  call that asks; free again when the holder is done, or has thrown; and a wait that is given up leaves the line.
 *  Given to two environments, they are two tabs of one browser. notifyTurns.test.ts holds this to what Node's own do. */
export function fakeLocks() {
  const held = new Set<string>(), lines = new Map<string, (() => void)[]>();
  const line = (name: string): (() => void)[] => lines.get(name) ?? [];
  const next = (name: string): void => {
    const [first, ...rest] = line(name);
    if (held.has(name) || !first) return;
    held.add(name);
    lines.set(name, rest);
    queueMicrotask(first);
  };
  const request: Locks["request"] = (name, { signal }, turn) => new Promise((resolve, reject) => {
    const leave = (): void => { lines.set(name, line(name).filter((f) => f !== start)); reject(signal.reason); };
    const start = async (): Promise<void> => {
      signal.removeEventListener("abort", leave); // its turn has come: giving up changes nothing any more
      try { if (!signal.aborted) resolve(await turn()); } catch (e) { reject(e); }
      held.delete(name);
      next(name);
    };
    if (signal.aborted) { leave(); return; }
    signal.addEventListener("abort", leave);
    lines.set(name, [...line(name), start]);
    next(name);
  });
  return { request, isHeld: (name: string) => held.has(name), waiting: (name: string) => line(name).length };
}

/** The browser the alert tests run in. noWebLocks.test.ts runs all of them again in one without Web Locks. */
export const browser = { webLocks: true };

/** What a page gets from that browser. */
export const fakeEnv = (api: Notifier | null, store: KeyValueStore): NotifyEnv => ({ api, store, locks: browser.webLocks ? fakeLocks() : null });

/** Timers go off in their order as soon as nothing else is left to do, so a test does not sit out the wait after a write.
 *  Undone by `vi.useRealTimers()`. */
export function skipWaits(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.setTimerTickMode("nextTimerAsync");
}
