import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  budgetNotifyKey, checkBudgetAlerts, forgetBudgetAlerts, type NotifyState, peekBudgetAlerts, readings, readOptIn, setBudgetNotify,
  targetCeiling, writeOptIn,
} from "./budgetAlerts";
import type { StoredDraft } from "./budgetDraft";
import { notifyNote, notifyToggle } from "./budgetNotifyView";
import { NOTIFY_NEEDS_DRAFT, NOTIFY_NEEDS_TARGET, NOTIFY_PAUSED } from "./budgetText";
import { type El, h, tags, text } from "./fakeEl";
import { fakeEnv, fakeNotifier, latestRun, memoryStore, skipWaits } from "./fakeNotify";
import mainSrc from "./main.ts?raw";
import { MAX_AGAIN, MAX_SENT, pauseFor, type Sent, sentKey, v1SentKey } from "./notify";
import pageSrc from "./pages/budget.ts?raw";
import { users } from "./state";
import type { BudgetPlan, BudgetTarget } from "./types";

const TARGET: BudgetTarget = { min_paise: 4_500_000, max_paise: null };
const RANGE: BudgetTarget = { min_paise: 4_000_000, max_paise: 4_500_000 };

const saved = (targetAmount: BudgetTarget | null = TARGET): StoredDraft => ({
  status: "saved", saved: { schemaVersion: 1, targetAmount, overridesByCategory: {}, savedPeriodId: "2026-12", updatedAt: "2026-12-01T00:00:00Z" },
});

/** November is the latest complete month, December is in progress. `final` / `now`: their net spend. */
function plan(final: number | null, now: number | null, o: Partial<BudgetPlan> = {}): BudgetPlan {
  const row = (month: string, spent_paise: number) => ({ month, spent_paise, emi_paise: 0, fees_paise: 0, included: true });
  return {
    ...latestRun("SUCCESS"), data_state: "READY", target: null, as_of: "2026-12-15",
    months: final === null ? [] : [row("2026-10", 9_900_000), row("2026-11", final)],
    current_month: { month: "2026-12", spent_paise: now, emi_paise: 0, fees_paise: 0 }, ...o,
  } as BudgetPlan;
}

function setup(permission: "default" | "granted" | "denied" = "granted", optedIn = true) {
  const fake = fakeNotifier(permission), store = memoryStore();
  if (optedIn) writeOptIn("u1", true, store);
  const env = fakeEnv(fake.api, store);
  return { fake, store, env, check: (plan: BudgetPlan | null, stored: StoredDraft = saved()) => checkBudgetAlerts("u1", () => ({ plan, stored }), env) };
}
const over = (s: NotifyState) => s.lines.filter((l) => l.over).map((l) => l.text);
/** The latest run, finished `minute` minutes past ten. */
const ran = (minute: number, status = "SUCCESS") => latestRun(status, `2026-12-15T10:${String(minute).padStart(2, "0")}:00`);
const records = (store: ReturnType<typeof memoryStore>) => (JSON.parse(store.data.get(sentKey("u1"))!) as { alerts: Sent[] }).alerts;

beforeEach(skipWaits);
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("gated on a saved draft with a target", () => {
  it.each([
    ["no draft", { status: "none" }, NOTIFY_NEEDS_DRAFT],
    ["an unreadable draft", { status: "unreadable" }, NOTIFY_NEEDS_DRAFT],
    ["a draft with a target above the limit", { ...saved({ min_paise: 10_000_000_000_001, max_paise: null }), status: "targetTooLarge" } as StoredDraft, NOTIFY_NEEDS_DRAFT],
    ["a draft of priorities only", saved(null), NOTIFY_NEEDS_TARGET],
  ] as const)("%s: blocked, off, and nothing is sent even with an old opt-in", async (_, stored, reason) => {
    const { check, fake } = setup();
    expect(await check(plan(9_000_000, 9_000_000), stored)).toEqual({ blocked: reason, on: false, pause: null, fallback: null, lines: [] });
    expect(fake.shown).toEqual([]);
  });

  it("is off until turned on", async () => {
    const { check, fake } = setup("granted", false);
    expect(await check(plan(9_000_000, 9_000_000))).toEqual({ blocked: null, on: false, pause: null, fallback: null, lines: [] });
    expect(fake.shown).toEqual([]);
  });

  it("before the plan arrives there is nothing to report or send", async () => {
    const { check, fake } = setup();
    expect(await check(null)).toEqual({ blocked: null, on: true, pause: null, fallback: null, lines: [] });
    expect(fake.shown).toEqual([]);
  });

  it("watches the saved target, not the one on screen", async () => {
    const { check } = setup();
    expect(over(await check(plan(100, 4_600_000, { target: { min_paise: 9_000_000, max_paise: null } })))).toHaveLength(1);
  });
});

describe("which months, against what", () => {
  it("the latest complete month and the month in progress", () => {
    expect(readings(plan(5_000_000, 100), TARGET)).toEqual([
      { kind: "final", month: "2026-11", spent_paise: 5_000_000, over: true },
      { kind: "mtd", month: "2026-12", spent_paise: 100, over: false },
    ]);
  });

  it("a range is held against its upper end; being exactly on the target is not over it", () => {
    expect([targetCeiling(TARGET), targetCeiling(RANGE)]).toEqual([4_500_000, 4_500_000]);
    expect(readings(plan(4_500_000, 4_200_000), RANGE).map((r) => r.over)).toEqual([false, false]);
    expect(readings(plan(4_500_001, 4_500_001), RANGE).map((r) => r.over)).toEqual([true, true]);
  });

  it("without a complete month only the month in progress; after a failed update nothing", () => {
    expect(readings(plan(null, 9_000_000), TARGET).map((r) => r.kind)).toEqual(["mtd"]);
    expect(readings(plan(9_000_000, null, { data_state: "REBUILD_FAILED" }), TARGET)).toEqual([]);
  });
});

describe("month to date and final read differently", () => {
  it("the month in progress is so far, never a finished month", async () => {
    const { check, fake } = setup();
    const [line, ...rest] = over(await check(plan(100, 4_600_000)));
    expect(rest).toEqual([]);
    expect(line).toBe("Month-to-date spend is over your target: ₹46,000.00 so far in Dec 2026, against ₹45,000.00.");
    expect(fake.shown).toEqual([expect.objectContaining({ title: "Budget: month to date (Dec 2026)", body: line })]);
    expect(`${fake.shown[0]!.title} ${line}`).not.toMatch(/final|finished/i);
  });

  it("the complete month is final", async () => {
    const { check, fake } = setup();
    const [line] = over(await check(plan(4_800_000, 100), saved(RANGE)));
    expect(line).toBe("Final Nov 2026 spend finished over your target: ₹48,000.00, against ₹45,000.00 (top of your range).");
    expect(fake.shown).toEqual([expect.objectContaining({ title: "Budget: Final Nov 2026", body: line })]);
    expect(line).not.toMatch(/so far|month.to.date|MTD/i);
  });

  it("months within the target are reported without an alert", async () => {
    const { check, fake } = setup();
    expect((await check(plan(4_000_000, 1_000_000))).lines).toEqual([
      { over: false, text: "Final Nov 2026: ₹40,000.00, not over your target of ₹45,000.00." },
      { over: false, text: "Month to date (MTD): ₹10,000.00 so far in Dec 2026, not over your target of ₹45,000.00." },
    ]);
    expect(fake.shown).toEqual([]);
  });
});

describe("once per month, kind and target", () => {
  it("reloading, redrawing and switching off and on send nothing again", async () => {
    const { check, fake, env } = setup();
    for (let i = 0; i < 3; i++) await check(plan(5_000_000, 5_000_000));
    expect(fake.shown).toHaveLength(2); // one final, one month to date
    await setBudgetNotify("u1", false, vi.fn(), env);
    await setBudgetNotify("u1", true, vi.fn(), env);
    await check(plan(5_000_000, 6_000_000)); // more spent in the same month: the same alert
    expect(fake.shown).toHaveLength(2);
  });

  it("a new month and a changed target are new alerts", async () => {
    const { check, fake } = setup();
    await check(plan(100, 5_000_000));
    await check(plan(100, 5_000_000), saved({ min_paise: 4_600_000, max_paise: null }));
    expect(fake.shown).toHaveLength(2);
    await check(plan(100, 5_000_000), saved({ min_paise: 4_000_000, max_paise: 4_600_000 }));
    expect(fake.shown).toHaveLength(3);
    // December closes over the target: its final is its own alert, and January starts afresh
    const january = plan(100, 5_000_000, {
      months: [{ month: "2026-12", spent_paise: 5_000_000, emi_paise: 0, fees_paise: 0, included: true }],
      current_month: { month: "2027-01", spent_paise: 5_000_000, emi_paise: 0, fees_paise: 0 },
    });
    await check(january);
    expect(fake.shown.slice(3).map((n) => n.title)).toEqual(["Budget: Final Dec 2026", "Budget: month to date (Jan 2027)"]);
  });
});

// The figures arrive net from the server (tests/test_budget_advisor.py); here, what a lower one does.
describe("a refund or reversal that brings net spend back", () => {
  it.each([["to the target", 4_500_000], ["below it", 4_000_000], ["below zero", -100_000]])("%s: no alert, and the note is updated", async (_, net) => {
    const { check, fake } = setup("denied");
    expect(over(await check(plan(100, 4_600_000)))).toHaveLength(1);
    const after = await check(plan(100, net));
    expect(over(after)).toEqual([]);
    expect(after.lines.at(-1)!.text).toContain("not over your target");
    expect(fake.shown).toEqual([]);
  });

  it("applied before the first check, nothing is ever sent", async () => {
    const { check, fake, store } = setup();
    await check(plan(4_500_000, 4_400_000));
    expect(fake.shown).toEqual([]);
    expect(store.data.has(sentKey("u1"))).toBe(false);
  });
});

describe("held back by the latest update", () => {
  // the server has no figures to plan from after a failed or unfinished update
  const after = (status: string | null, o: Partial<BudgetPlan> = {}) =>
    plan(5_000_000, 5_000_000, { ...latestRun(status), ...o });

  it.each(["SUCCESS", "WARN", null])("run %s: sends, and remembers what it sent", async (status) => {
    const { check, fake, store } = setup();
    expect(await check(after(status))).toMatchObject({ pause: null, fallback: null });
    expect(fake.shown).toHaveLength(2);
    expect(records(store)).toHaveLength(2);
  });

  it("DQ_FAILED: the lines stay, with why nothing is sent or remembered", async () => {
    const { check, fake, store } = setup();
    const state = await check(after("DQ_FAILED"));
    expect(state).toMatchObject({ on: true, pause: "data", fallback: null });
    expect(over(state)).toHaveLength(2);
    expect([fake.shown.length, store.data.has(sentKey("u1"))]).toEqual([0, false]);
    const note = notifyNote<El>(h, state)!;
    expect(tags(note, "p").map(text)).toEqual([NOTIFY_PAUSED.data, ...state.lines.map((l) => l.text), "Checked when you open Budget Plotter."]);
  });

  it.each(["FAILED", "RUNNING", "SOMETHING_NEW"])("run %s: only the pause note, even if figures came with it", async (status) => {
    for (const data_state of ["REBUILD_FAILED", "READY"] as const) {
      const { check, fake, store } = setup();
      const state = await check(after(status, { data_state }));
      expect(state).toMatchObject({ on: true, pause: "update", fallback: null, lines: [] });
      expect([fake.shown.length, store.data.has(sentKey("u1"))]).toEqual([0, false]);
      expect(text(notifyNote<El>(h, state)!)).toBe(`${NOTIFY_PAUSED.update}Checked when you open Budget Plotter.`);
    }
  });

  it.each(["DQ_FAILED", "FAILED", "RUNNING"])("%s used nothing up: it goes out once the figures are good, and only once", async (status) => {
    const { check, fake } = setup();
    await check(after(status));
    await check(after("SUCCESS"));
    expect(fake.shown).toHaveLength(2);
    await check(after(status));
    await check(after("WARN"));
    expect(fake.shown).toHaveLength(2); // what was sent before the pause is still remembered
  });

  it("a flagged read is held even if its run status says otherwise", () => {
    expect(pauseFor({ status: "SUCCESS" }, true)).toBe("data");
    expect(pauseFor(null, false)).toBeNull();
  });

  it("the browser's answer is still reported while paused", async () => {
    const { check } = setup("denied");
    expect(await check(after("DQ_FAILED"))).toMatchObject({ pause: "data", fallback: "denied" });
  });
});

describe("sent again only after it was seen back within the target", () => {
  const MTD = "budget:mtd:2026-12";
  /** Month-to-date spend as one newer run after another reports it, on `day`. */
  function visits() {
    const s = setup();
    let minute = 0;
    return { ...s, visit: (spent: number, day = "2026-12-15") => s.check(plan(100, spent, { ...ran(++minute), as_of: day })) };
  }

  it("no spend is part of a key, so more of it is the same alert", async () => {
    const { visit, fake, store } = visits();
    for (const spent of [4_600_000, 4_700_000, 9_000_000]) await visit(spent);
    expect(fake.shown.map((n) => n.tag)).toEqual([`u1:${MTD}`]);
    expect(records(store)).toEqual([{ key: MTD, against: "4500000-", live: true }]);
  });

  it("a refund that brings it back arms it again", async () => {
    const { visit, fake } = visits();
    for (const spent of [4_600_000, 4_400_000, 4_600_000]) await visit(spent);
    expect(fake.shown.map((n) => n.tag)).toEqual([`u1:${MTD}`, `u1:${MTD}:1`]);
  });

  it("the cap: 1 first send + MAX_AGAIN (2) repeats, one repeat a day", async () => {
    const { visit, fake } = visits();
    const again = async (day: string) => { await visit(4_400_000, day); await visit(4_600_000, day); };
    await visit(4_600_000);
    await again("2026-12-15");
    await again("2026-12-15"); // held: one a day
    expect(fake.shown).toHaveLength(1 + 1);
    await visit(4_600_000, "2026-12-16"); // still over the next day: the held one goes out
    expect(fake.shown).toHaveLength(1 + MAX_AGAIN);
    await again("2026-12-17");
    expect(fake.shown).toHaveLength(1 + MAX_AGAIN);
  });

  it("a recovery on a flagged, failed or older run arms nothing, and an older run repeats nothing", async () => {
    const { check, fake } = setup();
    await check(plan(100, 4_600_000, ran(5)));
    for (const status of ["DQ_FAILED", "FAILED", "RUNNING"]) await check(plan(100, 4_400_000, ran(6, status)));
    await check(plan(100, 4_400_000, ran(4))); // a tab showing older figures
    await check(plan(100, 4_600_000, ran(7)));
    expect(fake.shown).toHaveLength(1);
    await check(plan(100, 4_400_000, ran(8))); // now it is armed
    await check(plan(100, 4_600_000, ran(7)));
    expect(fake.shown).toHaveLength(1);
    await check(plan(100, 4_600_000, ran(9)));
    expect(fake.shown).toHaveLength(2);
  });

  it("orphan-refund recovery: only a run that passes the data check can arm it again", async () => {
    const { check, fake } = setup();
    await check(plan(100, 4_600_000, ran(1)));
    // a refund without its purchase fails the check, and the month looks back within the target
    expect((await check(plan(100, 4_400_000, ran(2, "DQ_FAILED")))).pause).toBe("data");
    await check(plan(100, 4_600_000, ran(3))); // removed again: nothing was ever seen to clear
    expect(fake.shown).toHaveLength(1);
    expect((await check(plan(100, 4_400_000, ran(4)))).pause).toBeNull(); // booked against its purchase
    await check(plan(100, 4_600_000, ran(5)));
    expect(fake.shown).toHaveLength(2);
  });

  it("switching the target away and back sends nothing again; the same ceiling as a range is still another alert", async () => {
    const { check, fake } = setup();
    for (const target of [TARGET, RANGE, TARGET, RANGE]) await check(plan(100, 5_000_000), saved(target));
    expect(fake.shown.map((n) => n.tag)).toEqual([`u1:${MTD}`, `u1:${MTD}:1`]);
  });
});

describe("upgrade from version 1", () => {
  const v1 = (kind: string, month: string) => `budget:${kind}:${month}:4500000-`;

  it("what it sent stays sent, and is armed again like any other", async () => {
    const { check, fake, store } = setup();
    store.data.set(v1SentKey("u1"), JSON.stringify([v1("final", "2026-11"), v1("mtd", "2026-12")]));
    await check(plan(4_800_000, 4_600_000, ran(1)));
    expect(fake.shown).toEqual([]);
    expect(records(store)).toEqual([
      { key: "budget:final:2026-11", against: "4500000-", live: true }, { key: "budget:mtd:2026-12", against: "4500000-", live: true }]);
    await check(plan(4_800_000, 4_400_000, ran(2)));
    await check(plan(4_800_000, 4_600_000, ran(3)));
    expect(fake.shown.map((n) => n.title)).toEqual(["Budget: month to date (Dec 2026)"]);
  });

  it("orphan-refund recovery, with no good run since the upgrade: figures that failed the data check still arm nothing", async () => {
    const { check, fake, store } = setup();
    store.data.set(v1SentKey("u1"), JSON.stringify([v1("mtd", "2026-12")]));
    await check(plan(100, 4_400_000, ran(1, "DQ_FAILED"))); // a refund without its purchase: back within the target
    await check(plan(100, 4_600_000, ran(2)));
    expect(fake.shown).toEqual([]);
  });

  it("what it never sent still goes out, and a key it does not know is left alone", async () => {
    const { check, fake, store } = setup();
    store.data.set(v1SentKey("u1"), JSON.stringify([v1("mtd", "2026-12"), "not one of ours"]));
    await check(plan(4_800_000, 4_600_000));
    expect(fake.shown.map((n) => n.title)).toEqual(["Budget: Final Nov 2026"]);
    expect(records(store).map((a) => a.key)).toEqual(["budget:mtd:2026-12", "not one of ours", "budget:final:2026-11"]);
  });
});

describe("what is kept on record", () => {
  it("all of the two months being read, however many targets were tried; once those are over they make room", async () => {
    const { check, fake, store } = setup();
    const target = (i: number) => saved({ min_paise: 1_000 + i, max_paise: null });
    for (let i = 0; i < MAX_SENT; i++) await check(plan(5_000_000, 5_000_000, ran(1)), target(i)); // two alerts each
    await check(plan(5_000_000, 5_000_000, ran(1)), target(0));
    expect([records(store).length, fake.shown.length]).toEqual([2 * MAX_SENT, 2 * MAX_SENT]); // the first is still known
    await check(plan(100, 5_000_000, ran(1)), target(0)); // back within that target: only this one has cleared
    expect(records(store)).toHaveLength(2 * MAX_SENT - 1);
    const row = (month: string) => ({ month, spent_paise: 5_000_000, emi_paise: 0, fees_paise: 0, included: true });
    const february = plan(null, null, { ...ran(2), as_of: "2027-02-10", months: [row("2027-01")], current_month: row("2027-02") });
    await check(february);
    await check(february);
    expect(records(store)).toHaveLength(MAX_SENT);
    expect(records(store).slice(-2).map((a) => a.key)).toEqual(["budget:final:2027-01", "budget:mtd:2027-02"]);
    expect(fake.shown).toHaveLength(2 * MAX_SENT + 2);
  });
});

describe("when the browser cannot or will not notify", () => {
  it.each(["granted", "denied", "default"] as const)("permission %s: what the page draws at once stays right, and drawing it sends and records nothing", async (permission) => {
    const { check, env, fake, store } = setup(permission), before = [...store.data], figures = plan(5_000_000, 5_000_000);
    const { state } = peekBudgetAlerts("u1", { plan: figures, stored: saved() }, env);
    expect([fake.shown.length, [...store.data]]).toEqual([0, before]);
    expect(await check(figures)).toEqual(state);
  });

  it.each(["denied", "default"] as const)("permission %s: stays on, in the app, and never asks by itself", async (permission) => {
    const { check, fake } = setup(permission);
    const state = await check(plan(100, 4_600_000));
    expect(state).toMatchObject({ on: true, fallback: permission });
    expect(over(state)).toHaveLength(1);
    expect([fake.shown.length, fake.ask.mock.calls.length]).toEqual([0, 0]);
  });

  it("no notifications, or one that cannot be constructed, is the same fallback", async () => {
    const { store } = setup(), held = () => ({ plan: plan(100, 4_600_000), stored: saved() });
    const none = await checkBudgetAlerts("u1", held, fakeEnv(null, store));
    const android = await checkBudgetAlerts("u1", held, fakeEnv(fakeNotifier("granted", "granted", true).api, store));
    for (const state of [none, android]) expect(state).toMatchObject({ on: true, fallback: "unsupported" });
  });

  it("asks from the click that turns it on, keeping the choice, and redraws before and after the answer", async () => {
    const { env, fake, store } = setup("default", false);
    const changed = vi.fn();
    const done = setBudgetNotify("u1", true, changed, env);
    expect(fake.ask).toHaveBeenCalledTimes(1); // before anything is awaited: still within the click
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await done).toBe(true);
    expect(changed).toHaveBeenCalledTimes(2);
    expect(readOptIn("u1", store)).toBe(true);
  });

  it("turning it off asks nothing; a choice that cannot be kept asks nothing either", async () => {
    const off = setup("default");
    expect(await setBudgetNotify("u1", false, vi.fn(), off.env)).toBe(true);
    const full = fakeNotifier("default");
    const store = memoryStore({ setItem: () => { throw new Error("full"); } });
    expect(await setBudgetNotify("u1", true, vi.fn(), { api: full.api, store })).toBe(false);
    expect([off.fake.ask.mock.calls.length, full.ask.mock.calls.length]).toEqual([0, 0]);
  });
});

describe("the control", () => {
  const toggle = (s: NotifyState, on = vi.fn()): El => notifyToggle<El>(h, s, on);
  const input = (n: El) => tags(n, "input")[0]!.attrs;
  const off: NotifyState = { blocked: null, on: false, pause: null, fallback: null, lines: [] };

  it("is disabled with its reason until there is a draft", () => {
    const n = toggle({ ...off, blocked: NOTIFY_NEEDS_DRAFT });
    expect(input(n)).toMatchObject({ disabled: true, checked: false });
    expect(text(n)).toBe(`Notify me${NOTIFY_NEEDS_DRAFT}`);
    expect(notifyNote<El>(h, { ...off, blocked: NOTIFY_NEEDS_DRAFT })).toBeNull();
  });

  it("passes on the click", () => {
    const on = vi.fn();
    (input(toggle(off, on)).onchange as (e: unknown) => void)({ currentTarget: { checked: true } });
    expect(on).toHaveBeenCalledWith(true);
  });

  it("says when alerts are in the app only, why, and what they are", () => {
    const state: NotifyState = { blocked: null, on: true, pause: null, fallback: "denied", lines: [{ over: true, text: "Over." }] };
    expect(input(toggle(state))).toMatchObject({ disabled: false, checked: true });
    expect(text(toggle(state))).toBe("Notify me (in-app)Browser blocked them.");
    const note = notifyNote<El>(h, state)!;
    expect(text(note)).toContain("Notifications are blocked for this site, so alerts show here.");
    expect(tags(note, "p").find((p) => text(p) === "Over.")!.attrs.class).toBe("budget-over");
    // amber while something is in the way of an alert, coral over the target, else plain
    const tone = (o: Partial<NotifyState>) => String(notifyNote<El>(h, { ...state, fallback: null, lines: [], ...o })!.attrs.class);
    expect([tone({ fallback: "denied" }), tone({ pause: "data" }), tone({ lines: state.lines }), tone({})]).toEqual(["note tone-due", "note tone-due", "note tone-late", "note tone-now"]);
  });

  it("with permission it says so, with no fallback text", () => {
    const state: NotifyState = { blocked: null, on: true, pause: null, fallback: null, lines: [] };
    expect(text(toggle(state))).toBe("Notify meBrowser alerts on.");
    expect(text(notifyNote<El>(h, state)!)).toBe("Checked when you open Budget Plotter.");
  });
});

describe("kept apart, and dropped with the profile", () => {
  it("the choice has its own versioned key, leaving the draft as it is", () => {
    const store = memoryStore();
    writeOptIn("u1", true, store);
    expect([...store.data]).toEqual([["cc.budgetNotify.v1.u1", "on"]]);
    expect(budgetNotifyKey("u1")).toBe("cc.budgetNotify.v1.u1");
  });

  it("a deleted profile keeps neither the choice nor what was sent", () => {
    const store = memoryStore();
    for (const id of ["gone", "stays"]) { writeOptIn(id, true, store); store.data.set(sentKey(id), "[]"); store.data.set(v1SentKey(id), "[]"); }
    forgetBudgetAlerts("gone", store);
    expect([...store.data.keys()]).toEqual([budgetNotifyKey("stays"), sentKey("stays"), v1SentKey("stays")]);
    vi.stubGlobal("localStorage", store);
    users.remove("stays");
    expect([...store.data.keys()].filter((k) => k.startsWith("cc.budgetNotify.") || k.startsWith("cc.notified."))).toEqual([]);
    expect(mainSrc).toContain("forgetBudgetAlerts(id)"); // also for a profile the database no longer has
  });

  // source text: there is no DOM here
  it("the page asks for permission only through the switch, and Delete draft turns it off", () => {
    expect(pageSrc).not.toMatch(/askPermission|requestPermission/);
    expect(pageSrc.match(/setBudgetNotify\(uid/g)).toHaveLength(1);
    expect(pageSrc).toContain("writeOptIn(uid, false);");
    // a choice the browser would not keep must not leave the box ticked
    expect(pageSrc).toMatch(/showing = "";[^\n]*\n\s+void setBudgetNotify\(uid/);
  });

  it("the page draws the switch at once, does not wait for its turn to send, and is asked again when that comes", () => {
    expect(pageSrc).toMatch(/\n  drawNotify\(peekBudgetAlerts\(uid, held\(\)\)\.state\);[^\n]*\n  load\(\);/);
    expect(pageSrc).toContain("checkBudgetAlerts(uid, held)");
    expect(pageSrc).not.toContain("await syncNotify(");
  });
});
