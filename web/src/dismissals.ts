// Dismissal of System Health warnings, kept between visits. ONE engine serves every section: each section makes its
// own instance (own state, own storage key), so dismissing in one can never hide a warning in another. Dismissals are
// kept per profile in this browser's storage and survive a reload; they are never sent anywhere, and a dismissal
// changes no rule or transaction. A warning is dismissed under a fingerprint of what it is about (healthWarnings.ts),
// so one that comes back changed is a different warning and is shown.

export interface Dismissals<T> {
  readonly section: string;
  isDismissed(userId: string, item: T): boolean;
  /** The items not dismissed, in their own order. */
  active(userId: string, items: readonly T[]): T[];
  dismiss(userId: string, item: T): void;
  dismissAll(userId: string, items: readonly T[]): void;
  /** Everything dismissed for this profile, oldest first, as it was when dismissed. A copy: read only. */
  log(userId: string): T[];
  /** Drops this profile's dismissals (its profile was deleted). */
  forget(userId: string): void;
}

/** The part of `localStorage` that is used, so a test or a locked-down browser can stand in for it. */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** `localStorage`, looked up at each use. Outside a browser only a stand-in set on the global counts (merely reading
 *  Node's own property prints a warning). */
function local(): Storage | undefined {
  if (typeof window !== "undefined") return globalThis.localStorage;
  const d = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  return d && "value" in d ? (d.value as Storage | undefined) : undefined;
}

/** This browser's `localStorage`. Where it is missing or blocked, nothing is kept and dismissals last for the page
 *  only. A refused write (full) throws, so the engine can retry with fewer entries. */
export const browserStore: KeyValueStore = {
  getItem: (key) => { try { return local()?.getItem(key) ?? null; } catch { return null; } },
  setItem: (key, value) => { local()?.setItem(key, value); },
  removeItem: (key) => { try { local()?.removeItem(key); } catch { /* blocked */ } },
};

/** Most dismissals kept per profile and section; the oldest go first. */
export const MAX_DISMISSED = 200;

/** One key per profile and section: nothing is shared between them. */
export const dismissalsKey = (section: string, userId: string): string => `cc.dismissed.${section}.${userId}`;

interface Entry<T> { key: string; item: T }

/** What stored text holds, in order. Anything unusable (not JSON, not the expected shape, an entry `isItem` refuses,
 *  a repeated fingerprint) is dropped, never thrown. */
export function parseDismissed<T>(raw: string | null, isItem?: (x: unknown) => x is T): Entry<T>[] {
  if (!raw) return [];
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return []; }
  const list = (data as { entries?: unknown } | null)?.entries;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>(), out: Entry<T>[] = [];
  for (const e of list) {
    const { key, item } = (e && typeof e === "object" ? e : {}) as { key?: unknown; item?: unknown };
    if (typeof key !== "string" || seen.has(key) || item == null || (isItem && !isItem(item))) continue;
    seen.add(key);
    out.push({ key, item: item as T });
  }
  return out.slice(-MAX_DISMISSED);
}

export interface DismissalOptions<T> {
  /** Where dismissals are kept between visits. None: they last for this page only. */
  store?: KeyValueStore;
  /** What is kept of an item for the log (default: the item itself). Keep it small: it is stored. */
  snapshot?: (item: T) => T;
  /** Accepts what was read back from the store; anything else is dropped. */
  isItem?: (x: unknown) => x is T;
}

export function createDismissals<T>(section: string, fingerprint: (item: T) => string, opts: DismissalOptions<T> = {}): Dismissals<T> {
  const { store, snapshot = (item: T) => item, isItem } = opts;
  const buckets = new Map<string, Map<string, T>>();  // userId -> fingerprint -> the item as it was dismissed
  const stored = (userId: string): string | null => { try { return store?.getItem(dismissalsKey(section, userId)) ?? null; } catch { return null; } };
  const bucket = (userId: string): Map<string, T> => {
    let m = buckets.get(userId);
    if (!m) buckets.set(userId, (m = new Map(parseDismissed(stored(userId), isItem).map((e): [string, T] => [e.key, e.item]))));
    return m;
  };
  // Order is the contract: a Map keeps insertion order, the stored list is written and read in that order, so the
  // first entry is always the oldest dismissal. The cap is FIFO: the oldest go first, the newest is never dropped. (Not
  // LRU: a dismissed warning is hidden, so it cannot be dismissed again; there is no recency to refresh.)
  const write = (userId: string, entries: Entry<T>[]): boolean => {
    try { store!.setItem(dismissalsKey(section, userId), JSON.stringify({ v: 1, entries })); return true; } catch { return false; }
  };
  const save = (userId: string): void => {
    const b = bucket(userId);
    while (b.size > MAX_DISMISSED) b.delete(b.keys().next().value as string);
    if (!store) return;
    const entries = [...b].map(([key, item]) => ({ key, item }));
    // A refused write (quota) is retried with the oldest dropped; memory is trimmed only to what was stored, so the
    // log and the stored list never differ. If even the newest cannot be stored (blocked), memory keeps all.
    for (let drop = 0; drop < entries.length; drop++) {
      if (write(userId, entries.slice(drop))) { for (const e of entries.slice(0, drop)) b.delete(e.key); return; }
    }
  };
  /** Takes in what another tab stored meanwhile, so saving never overwrites it. What only this page
   *  still holds goes first: another tab evicted it as the oldest, so it must not come back as the newest. */
  const refresh = (userId: string): void => {
    if (!store) return;
    const b = bucket(userId), kept = parseDismissed(stored(userId), isItem).map((e): [string, T] => [e.key, e.item]);
    const keys = new Set(kept.map(([k]) => k));
    const merged = [...[...b].filter(([k]) => !keys.has(k)), ...kept].slice(-MAX_DISMISSED);
    b.clear();
    for (const [k, v] of merged) b.set(k, v);
  };
  const add = (userId: string, items: readonly T[]): void => {
    refresh(userId);
    const b = bucket(userId);
    let added = false;
    for (const item of items) {
      const key = fingerprint(item);
      if (!b.has(key)) { b.set(key, snapshot(item)); added = true; }  // dismissing twice is not two entries
    }
    if (added) save(userId);
  };
  return {
    section,
    isDismissed: (userId, item) => bucket(userId).has(fingerprint(item)),
    active: (userId, items) => items.filter((i) => !bucket(userId).has(fingerprint(i))),
    dismiss: (userId, item) => add(userId, [item]),
    dismissAll: add,
    log: (userId) => [...bucket(userId).values()],
    forget(userId) {
      buckets.delete(userId);
      try { store?.removeItem(dismissalsKey(section, userId)); } catch { /* blocked */ }
    },
  };
}

/** What a section shows: everything that is not dismissed, plus `warnings`, the dismissible part of it (what its
 *  counts and Dismiss all are about). An item `canDismiss` refuses (an error) is always shown. */
export function visibleItems<T>(d: Dismissals<T>, userId: string, items: readonly T[], canDismiss: (item: T) => boolean): { shown: T[]; warnings: T[] } {
  const shown = items.filter((i) => !canDismiss(i) || !d.isDismissed(userId, i));
  return { shown, warnings: shown.filter(canDismiss) };
}

// --- Dismiss all: shown only with 2+ active warnings, and only after a confirmation ----------------------------
export interface DismissAllCopy { title: string; body: string; confirm: string }

export const canDismissAll = (active: number): boolean => active >= 2;

/** The log's name, here and in the dialog that points to it. */
export const DISMISSED_LOG_LABEL = "Dismissed warnings";

export const dismissAllCopy = (sectionLabel: string, count: number): DismissAllCopy => ({
  title: `Dismiss all ${count} warnings in ${sectionLabel}?`,
  body: `This hides all ${count} warnings under ${sectionLabel}, also after you reload the page. You can still read them under “${DISMISSED_LOG_LABEL}”. Nothing in your rules or transactions changes, and a problem that comes back changed is shown again.`,
  confirm: "Dismiss all",
});

/** Asks first, then dismisses every item; false when there were fewer than two or the answer was Cancel. */
export async function dismissAllConfirmed<T>(d: Dismissals<T>, userId: string, items: readonly T[], sectionLabel: string,
  ask: (copy: DismissAllCopy) => Promise<boolean>): Promise<boolean> {
  if (!canDismissAll(items.length) || !(await ask(dismissAllCopy(sectionLabel, items.length)))) return false;
  d.dismissAll(userId, items);
  return true;
}
