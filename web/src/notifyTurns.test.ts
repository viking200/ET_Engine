// Tabs take turns at an alert record (notify.ts `deliver`): two at the same moment, one that hangs, a browser that
// refuses. The alert rules themselves are in notify.test.ts and the two screens' tests, one tab at a time.
import { afterEach, describe, expect, it, vi } from "vitest";
import { budgetNotifyKey, checkBudgetAlerts, type Held, writeOptIn } from "./budgetAlerts";
import { NOTIFY_NEEDS_DRAFT } from "./budgetText";
import { fakeLocks, fakeNotifier, latestRun, memoryStore, STORAGE_LAG_MS, tabStores } from "./fakeNotify";
import {
  browserNotifyEnv, type Check, deliver, FIRST_DRAW_MS, firstState, LOCK_HOLD_MS, LOCK_WAIT_MS, type Locks, type Look, type NotifyEnv,
  type Sent, sentKey,
} from "./notify";
import {
  checkOverviewAlerts, forgetOverviewAlerts, overviewNotifyKey, overviewScope, peekOverviewAlerts, type Snapshot,
} from "./overviewAlerts";
import type { BudgetPlan, Card, CycleSummary } from "./types";

const wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });
const patient = () => ({ signal: new AbortController().signal });
type State = { fallback: string | null };
/** A screen with these alerts to send. */
const look = (...keys: string[]) => (): Look<{ fallback: null }> => {
  const check: Check = { messages: keys.map((key) => ({ key, title: key, body: "Body" })), cleared: [], run: "", day: "d1", fromV1: (key) => ({ key }) };
  return { state: { fallback: null }, check };
};
const recorded = (store: { getItem(key: string): string | null }, scope: string): string[] =>
  (JSON.parse(store.getItem(sentKey(scope)) ?? '{"alerts":[]}') as { alerts: Sent[] }).alerts.map((a) => a.key).sort();

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** Two tabs of one browser: the same notifications and locks, and each its own view of the storage. */
function twoTabs(locks: Locks | null) {
  const fake = fakeNotifier(), open = tabStores();
  const [a, b] = [open(), open()].map((store): NotifyEnv => ({ api: fake.api, store, locks }));
  return { fake, a: a!, b: b! };
}

// Node has had Web Locks of its own since 24.5: a second opinion on the stand-in, in real time.
const REAL: [string, Locks | undefined][] = [["the stand-in", fakeLocks()], ["Node's own", globalThis.navigator?.locks]];
for (const [name, given] of REAL) {
  describe.skipIf(!given)(`Web Locks: ${name}`, () => {
    const locks = given!;

    it("one turn at a time, in the order asked, and never within the call that asks", async () => {
      const log: string[] = [];
      const turn = (id: string, ms: number) => locks.request("order", patient(), async () => { log.push(`${id} in`); await wait(ms); log.push(`${id} out`); });
      const all = [turn("a", 15), turn("b", 1), turn("c", 5)];
      expect(log).toEqual([]);
      await Promise.all(all);
      expect(log).toEqual(["a in", "a out", "b in", "b out", "c in", "c out"]);
    });

    it("a turn that throws hands the error back and frees the lock", async () => {
      const broken = locks.request("throws", patient(), async () => { throw new Error("mine"); });
      const next = vi.fn(async () => {});
      const after = locks.request("throws", patient(), next);
      await expect(broken).rejects.toThrow("mine");
      await after;
      expect(next).toHaveBeenCalledTimes(1);
    });

    it("a wait that is given up, even at once, never gets its turn, and the rest move up", async () => {
      const never = vi.fn(async () => {}), late = new AbortController(), early = new AbortController();
      early.abort(new Error("early"));
      const holder = locks.request("given up", patient(), () => wait(20));
      const results = Promise.allSettled([locks.request("given up", { signal: late.signal }, never), locks.request("given up", { signal: early.signal }, never)]);
      const last = vi.fn(async () => {}), done = locks.request("given up", patient(), last);
      late.abort(new Error("late"));
      expect((await results).map((r) => (r as PromiseRejectedResult).reason.message)).toEqual(["late", "early"]);
      await Promise.all([holder, done]);
      expect([never.mock.calls.length, last.mock.calls.length]).toEqual([0, 1]);
    });

    it("giving up changes nothing once the turn has come", async () => {
      const c = new AbortController();
      await expect(locks.request("too late", { signal: c.signal }, async () => { c.abort(); await wait(1); })).resolves.toBeUndefined();
    });

    it("two tabs at the same moment: the alert goes out once, and both have it on record", async () => {
      const { fake, a, b } = twoTabs(locks);
      expect(await Promise.all([deliver("both", look("x"), a), deliver("both", look("x"), b)])).toEqual([{ fallback: null }, { fallback: null }]);
      expect(fake.shown).toHaveLength(1);
      expect([recorded(a.store, "both"), recorded(b.store, "both")]).toEqual([["x"], ["x"]]);
    });

    it("four checks in two tabs, all at once: each alert goes out once, and no record is written over", async () => {
      const { fake, a, b } = twoTabs(locks);
      await Promise.all([deliver("each", look("x", "y"), a), deliver("each", look("y", "z"), b), deliver("each", look("z"), a), deliver("each", look("w", "x"), b)]);
      await wait(STORAGE_LAG_MS * 2);
      expect(fake.shown.map((n) => n.title).sort()).toEqual(["w", "x", "y", "z"]);
      expect([recorded(a.store, "each"), recorded(b.store, "each")]).toEqual([["w", "x", "y", "z"], ["w", "x", "y", "z"]]);
    });
  });
}

describe("what the tests above would see go wrong", () => {
  it("a lock freed as soon as the turn has written: the other tab does not see that yet, and sends as well", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); // no time passes, so what was written is still on its way
    const locks = fakeLocks();
    const { fake, a, b } = twoTabs({ request: (name, options, turn) => locks.request(name, options, async () => { void turn(); }) });
    await Promise.all([deliver("u1", look("x"), a), deliver("u1", look("x"), b)]);
    expect(fake.shown).toHaveLength(2);
  });

  it("no Web Locks: both tabs send, but under the same tag, so one notification shows", async () => {
    const { fake, a, b } = twoTabs(null);
    await Promise.all([deliver("u1", look("x"), a), deliver("u1", look("x"), b)]);
    expect(fake.shown.map((n) => n.tag)).toEqual(["u1:x", "u1:x"]);
    expect(fake.replaced).toEqual(["u1:x"]);
  });
});

describe("the browser's own locks", () => {
  it("are used where it has them; a page on plain http has none", () => {
    vi.stubGlobal("navigator", {});
    expect(browserNotifyEnv().locks).toBeNull();
    vi.stubGlobal("navigator", undefined);
    expect(browserNotifyEnv().locks).toBeNull();
    const locks = fakeLocks();
    vi.stubGlobal("navigator", { locks });
    expect(browserNotifyEnv().locks).toBe(locks);
  });
});

describe("no tab waits for ever", () => {
  /** Time stands still unless a test moves it: whatever waits for a timer it should not need never gets through. */
  function setup() {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const fake = fakeNotifier(), store = memoryStore(), locks = fakeLocks();
    return { fake, store, locks, env: { api: fake.api, store, locks } };
  }
  /** Another tab that hangs in its turn. What comes back lets it go. */
  function hang(locks: Locks, name: string): () => void {
    let free = (): void => {};
    void locks.request(name, patient(), () => new Promise<void>((go) => { free = go; }));
    return () => free();
  }
  const settle = () => vi.advanceTimersByTimeAsync(0);

  it("past a stuck tab after LOCK_WAIT_MS: sent once, out of the line, and not again when that tab lets go", async () => {
    const { fake, locks, env } = setup(), name = sentKey("u1"), free = hang(locks, name);
    let state: State | undefined;
    void deliver("u1", look("x"), env).then((s) => { state = s; });
    await vi.advanceTimersByTimeAsync(LOCK_WAIT_MS - 1);
    expect([state, fake.shown.length, locks.waiting(name)]).toEqual([undefined, 0, 1]);
    await vi.advanceTimersByTimeAsync(1);
    expect([state, fake.shown.length, locks.waiting(name)]).toEqual([{ fallback: null }, 1, 0]);
    free();
    await settle();
    expect([fake.shown.length, locks.isHeld(name), vi.getTimerCount()]).toEqual([1, false, 0]);
  });

  it("waits longer than a turn can last, also where a background tab stretches it to a second", () => {
    expect(LOCK_WAIT_MS).toBeGreaterThan(1_000 + LOCK_HOLD_MS);
    expect(LOCK_HOLD_MS).toBeGreaterThan(STORAGE_LAG_MS);
  });

  it("a browser that refuses the lock: sent at once, and only once", async () => {
    const { fake, store } = setup();
    const request = vi.fn(() => Promise.reject(new DOMException("denied in this context", "SecurityError")));
    expect(await deliver("u1", look("x"), { api: fake.api, store, locks: { request } })).toEqual({ fallback: null });
    expect([request.mock.calls.length, fake.shown.length, vi.getTimerCount()]).toEqual([1, 1, 0]);
  });

  it("a check that throws ends its turn: the next one gets through", async () => {
    const { fake, locks, env } = setup();
    let calls = 0;
    const broken = () => { if (++calls === 2) throw new Error("mine"); return look("x")(); }; // in its turn, not before
    await expect(deliver("u1", broken, env)).rejects.toThrow("mine");
    await settle();
    expect(locks.isHeld(sentKey("u1"))).toBe(false);
    await deliver("u1", look("x"), env);
    expect(fake.shown).toHaveLength(1);
  });

  it("a check asked for from within a turn comes after it, and neither blocks the other", async () => {
    const { fake, env } = setup();
    vi.setTimerTickMode("nextTimerAsync");
    let inner: Promise<State> | undefined, calls = 0;
    await deliver("u1", () => { if (++calls === 2) inner = deliver("u1", look("x", "y"), env); return look("x")(); }, env);
    await inner;
    expect(fake.shown.map((n) => n.title)).toEqual(["x", "y"]);
  });

  it("kept for LOCK_HOLD_MS after a write, while the page has its answer; free at once when nothing was written", async () => {
    const { locks, env } = setup(), name = sentKey("u1");
    await deliver("u1", look("x"), env);
    await vi.advanceTimersByTimeAsync(LOCK_HOLD_MS - 1);
    expect(locks.isHeld(name)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(locks.isHeld(name)).toBe(false);
    await deliver("u1", look("x"), env); // on record already
    await settle();
    expect([locks.isHeld(name), vi.getTimerCount()]).toEqual([false, 0]);
  });

  // one statement overdue, and a month over its target
  const snapshot = { cards: [{ card_id: "c1", display_name: "Card A", is_active: true }] as Card[], today: "2026-12-25", ...latestRun("SUCCESS"),
    rows: [{ card_id: "c1", billing_cycle: "2026-10", cycle_start_date: "2026-10-01", due_date: "2026-11-20", as_of_date: "2026-12-25", cycle_status: "BILLED",
      outstanding_paise: 100 }] as CycleSummary[] } satisfies Snapshot;
  const held: Held = {
    plan: { ...latestRun("SUCCESS"), data_state: "READY", as_of: "2026-12-15", months: [], current_month: { month: "2026-12", spent_paise: 200 } } as unknown as BudgetPlan,
    stored: { status: "saved", saved: { schemaVersion: 1, targetAmount: { min_paise: 100, max_paise: null }, overridesByCategory: {}, savedPeriodId: "2026-12", updatedAt: "" } },
  };

  it("what a page draws first: the outcome when it comes at once, also a browser that turns out to show nothing", async () => {
    const { store, locks } = setup(), env = { api: fakeNotifier("granted", "granted", true).api, store, locks };
    store.data.set(overviewNotifyKey("u1", "due"), "on");
    const known = vi.fn(() => peekOverviewAlerts("u1", snapshot, env).state);
    expect(await firstState(checkOverviewAlerts("u1", snapshot, env), known)).toMatchObject({ fallback: "unsupported" });
    expect(known).not.toHaveBeenCalled();
  });

  it("what a page draws first while another tab has the turn: what is known, after FIRST_DRAW_MS, long before that tab is given up", async () => {
    const { fake, store, locks, env } = setup();
    store.data.set(overviewNotifyKey("u1", "due"), "on");
    hang(locks, sentKey(overviewScope("u1")));
    const outcome = checkOverviewAlerts("u1", snapshot, env), first = firstState(outcome, () => peekOverviewAlerts("u1", snapshot, env).state);
    await vi.advanceTimersByTimeAsync(FIRST_DRAW_MS);
    const drawn = await first;
    expect([drawn.on.due, drawn.lines.length, fake.shown.length]).toEqual([true, 1, 0]);
    expect(FIRST_DRAW_MS).toBeLessThanOrEqual(100);
    await vi.advanceTimersByTimeAsync(LOCK_WAIT_MS - FIRST_DRAW_MS);
    expect(await outcome).toEqual(drawn); // nothing left to correct
    expect(fake.shown).toHaveLength(1);
  });

  it("a stuck turn holds up neither the other screen nor another profile", async () => {
    const { fake, store, locks, env } = setup();
    hang(locks, sentKey("u1")); // Budget Plotter's, for u1
    store.data.set(overviewNotifyKey("u1", "due"), "on");
    writeOptIn("u2", true, store);
    await checkOverviewAlerts("u1", snapshot, env);
    await checkBudgetAlerts("u2", () => held, env);
    expect(fake.shown.map((n) => n.title)).toEqual(["Payment overdue: Card A", "Budget: month to date (Dec 2026)"]);
  });

  it("while everything is off no turn is asked for", async () => {
    const { store, locks } = setup(), request = vi.fn(locks.request), env = { api: null, store, locks: { request } };
    await checkOverviewAlerts("u1", snapshot, env);
    await checkBudgetAlerts("u1", () => held, env);
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    ["switched off", (store: ReturnType<typeof memoryStore>) => { store.data.delete(overviewNotifyKey("u1", "due")); }],
    ["its profile deleted", (store: ReturnType<typeof memoryStore>) => forgetOverviewAlerts("u1", store)],
  ])("Overview, %s in another tab while it waited: nothing goes out or on record", async (_, meanwhile) => {
    const { fake, store, locks, env } = setup();
    store.data.set(overviewNotifyKey("u1", "due"), "on");
    const free = hang(locks, sentKey(overviewScope("u1"))), state = checkOverviewAlerts("u1", snapshot, env);
    await settle();
    meanwhile(store);
    free();
    expect(await state).toMatchObject({ on: { due: false }, lines: [] });
    expect([fake.shown.length, store.data.size]).toEqual([0, 0]);
  });

  it("Budget Plotter, its draft deleted while it waited: nothing goes out, and the switch says what it needs", async () => {
    const { fake, store, locks, env } = setup();
    writeOptIn("u1", true, store);
    let now = held;
    const free = hang(locks, sentKey("u1")), state = checkBudgetAlerts("u1", () => now, env);
    await settle();
    now = { ...held, stored: { status: "none" } };
    free();
    expect(await state).toMatchObject({ blocked: NOTIFY_NEEDS_DRAFT, on: false });
    expect([fake.shown.length, [...store.data.keys()]]).toEqual([0, [budgetNotifyKey("u1")]]);
  });
});
