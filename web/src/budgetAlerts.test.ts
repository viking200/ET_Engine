import { afterEach, describe, expect, it, vi } from "vitest";
import {
  budgetNotifyKey, checkBudgetAlerts, forgetBudgetAlerts, type NotifyState, readings, readOptIn, setBudgetNotify, targetCeiling, writeOptIn,
} from "./budgetAlerts";
import type { StoredDraft } from "./budgetDraft";
import { notifyNote, notifyToggle } from "./budgetNotifyView";
import { NOTIFY_NEEDS_DRAFT, NOTIFY_NEEDS_TARGET, NOTIFY_PAUSED } from "./budgetText";
import { type El, h, tags, text } from "./fakeEl";
import { fakeNotifier, latestRun, memoryStore } from "./fakeNotify";
import mainSrc from "./main.ts?raw";
import { type NotifyEnv, pauseFor, sentKey } from "./notify";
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
    ...latestRun("SUCCESS"), data_state: "READY", target: null,
    months: final === null ? [] : [row("2026-10", 9_900_000), row("2026-11", final)],
    current_month: { month: "2026-12", spent_paise: now, emi_paise: 0, fees_paise: 0 }, ...o,
  } as BudgetPlan;
}

function setup(permission: "default" | "granted" | "denied" = "granted", optedIn = true) {
  const fake = fakeNotifier(permission), store = memoryStore();
  if (optedIn) writeOptIn("u1", true, store);
  const env: NotifyEnv = { api: fake.api, store };
  return { fake, store, env, check: (p: BudgetPlan | null, d: StoredDraft = saved()) => checkBudgetAlerts("u1", p, d, env) };
}
const over = (s: NotifyState) => s.lines.filter((l) => l.over).map((l) => l.text);

afterEach(() => vi.unstubAllGlobals());

describe("gated on a saved draft with a target", () => {
  it.each([
    ["no draft", { status: "none" }, NOTIFY_NEEDS_DRAFT],
    ["an unreadable draft", { status: "unreadable" }, NOTIFY_NEEDS_DRAFT],
    ["a draft of priorities only", saved(null), NOTIFY_NEEDS_TARGET],
  ] as const)("%s: blocked, off, and nothing is sent even with an old opt-in", (_, stored, reason) => {
    const { check, fake } = setup();
    expect(check(plan(9_000_000, 9_000_000), stored)).toEqual({ blocked: reason, on: false, pause: null, fallback: null, lines: [] });
    expect(fake.shown).toEqual([]);
  });

  it("is off until turned on", () => {
    const { check, fake } = setup("granted", false);
    expect(check(plan(9_000_000, 9_000_000))).toEqual({ blocked: null, on: false, pause: null, fallback: null, lines: [] });
    expect(fake.shown).toEqual([]);
  });

  it("before the plan arrives there is nothing to report or send", () => {
    const { check, fake } = setup();
    expect(check(null)).toEqual({ blocked: null, on: true, pause: null, fallback: null, lines: [] });
    expect(fake.shown).toEqual([]);
  });

  it("watches the saved target, not the one on screen", () => {
    const { check } = setup();
    expect(over(check(plan(100, 4_600_000, { target: { min_paise: 9_000_000, max_paise: null } })))).toHaveLength(1);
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
  it("the month in progress is so far, never a finished month", () => {
    const { check, fake } = setup();
    const [line, ...rest] = over(check(plan(100, 4_600_000)));
    expect(rest).toEqual([]);
    expect(line).toBe("Month-to-date spend is over your target: ₹46,000.00 so far in Dec 2026, against ₹45,000.00.");
    expect(fake.shown).toEqual([expect.objectContaining({ title: "Budget: month to date (Dec 2026)", body: line })]);
    expect(`${fake.shown[0]!.title} ${line}`).not.toMatch(/final|finished/i);
  });

  it("the complete month is final", () => {
    const { check, fake } = setup();
    const [line] = over(check(plan(4_800_000, 100), saved(RANGE)));
    expect(line).toBe("Final Nov 2026 spend finished over your target: ₹48,000.00, against ₹45,000.00 (top of your range).");
    expect(fake.shown).toEqual([expect.objectContaining({ title: "Budget: Final Nov 2026", body: line })]);
    expect(line).not.toMatch(/so far|month.to.date|MTD/i);
  });

  it("months within the target are reported without an alert", () => {
    const { check, fake } = setup();
    expect(check(plan(4_000_000, 1_000_000)).lines).toEqual([
      { over: false, text: "Final Nov 2026: ₹40,000.00, not over your target of ₹45,000.00." },
      { over: false, text: "Month to date (MTD): ₹10,000.00 so far in Dec 2026, not over your target of ₹45,000.00." },
    ]);
    expect(fake.shown).toEqual([]);
  });
});

describe("once per month, kind and target", () => {
  it("reloading, redrawing and switching off and on send nothing again", async () => {
    const { check, fake, env } = setup();
    for (let i = 0; i < 3; i++) check(plan(5_000_000, 5_000_000));
    expect(fake.shown).toHaveLength(2); // one final, one month to date
    await setBudgetNotify("u1", false, vi.fn(), env);
    await setBudgetNotify("u1", true, vi.fn(), env);
    check(plan(5_000_000, 6_000_000)); // more spent in the same month: the same alert
    expect(fake.shown).toHaveLength(2);
  });

  it("a new month and a changed target are new alerts", () => {
    const { check, fake } = setup();
    check(plan(100, 5_000_000));
    check(plan(100, 5_000_000), saved({ min_paise: 4_600_000, max_paise: null }));
    expect(fake.shown).toHaveLength(2);
    check(plan(100, 5_000_000), saved({ min_paise: 4_000_000, max_paise: 4_600_000 }));
    expect(fake.shown).toHaveLength(3);
    // December closes over the target: its final is its own alert, and January starts afresh
    const january = plan(100, 5_000_000, {
      months: [{ month: "2026-12", spent_paise: 5_000_000, emi_paise: 0, fees_paise: 0, included: true }],
      current_month: { month: "2027-01", spent_paise: 5_000_000, emi_paise: 0, fees_paise: 0 },
    });
    check(january);
    expect(fake.shown.slice(3).map((n) => n.title)).toEqual(["Budget: Final Dec 2026", "Budget: month to date (Jan 2027)"]);
  });
});

// The figures arrive net from the server (tests/test_budget_advisor.py); here, what a lower one does.
describe("a refund or reversal that brings net spend back", () => {
  it.each([["to the target", 4_500_000], ["below it", 4_000_000], ["below zero", -100_000]])("%s: no alert, and the note is updated", (_, net) => {
    const { check, fake } = setup("denied");
    expect(over(check(plan(100, 4_600_000)))).toHaveLength(1);
    const after = check(plan(100, net));
    expect(over(after)).toEqual([]);
    expect(after.lines.at(-1)!.text).toContain("not over your target");
    expect(fake.shown).toEqual([]);
  });

  it("applied before the first check, nothing is ever sent", () => {
    const { check, fake, store } = setup();
    check(plan(4_500_000, 4_400_000));
    expect(fake.shown).toEqual([]);
    expect(store.data.has(sentKey("u1"))).toBe(false);
  });
});

describe("held back by the latest update", () => {
  // the server has no figures to plan from after a failed or unfinished update
  const after = (status: string | null, o: Partial<BudgetPlan> = {}) =>
    plan(5_000_000, 5_000_000, { ...latestRun(status), ...o });

  it.each(["SUCCESS", "WARN", null])("run %s: sends, and remembers what it sent", (status) => {
    const { check, fake, store } = setup();
    expect(check(after(status))).toMatchObject({ pause: null, fallback: null });
    expect(fake.shown).toHaveLength(2);
    expect(JSON.parse(store.data.get(sentKey("u1"))!)).toHaveLength(2);
  });

  it("DQ_FAILED: the lines stay, with why nothing is sent or remembered", () => {
    const { check, fake, store } = setup();
    const state = check(after("DQ_FAILED"));
    expect(state).toMatchObject({ on: true, pause: "data", fallback: null });
    expect(over(state)).toHaveLength(2);
    expect([fake.shown.length, store.data.has(sentKey("u1"))]).toEqual([0, false]);
    const note = notifyNote<El>(h, state)!;
    expect(tags(note, "p").map(text)).toEqual([NOTIFY_PAUSED.data, ...state.lines.map((l) => l.text), "Checked when you open Budget Plotter."]);
  });

  it.each(["FAILED", "RUNNING", "SOMETHING_NEW"])("run %s: only the pause note, even if figures came with it", (status) => {
    for (const data_state of ["REBUILD_FAILED", "READY"] as const) {
      const { check, fake, store } = setup();
      const state = check(after(status, { data_state }));
      expect(state).toMatchObject({ on: true, pause: "update", fallback: null, lines: [] });
      expect([fake.shown.length, store.data.has(sentKey("u1"))]).toEqual([0, false]);
      expect(text(notifyNote<El>(h, state)!)).toBe(`${NOTIFY_PAUSED.update}Checked when you open Budget Plotter.`);
    }
  });

  it.each(["DQ_FAILED", "FAILED", "RUNNING"])("%s used nothing up: it goes out once the figures are good, and only once", (status) => {
    const { check, fake } = setup();
    check(after(status));
    check(after("SUCCESS"));
    expect(fake.shown).toHaveLength(2);
    check(after(status));
    check(after("WARN"));
    expect(fake.shown).toHaveLength(2); // what was sent before the pause is still remembered
  });

  it("a flagged read is held even if its run status says otherwise", () => {
    expect(pauseFor({ status: "SUCCESS" }, true)).toBe("data");
    expect(pauseFor(null, false)).toBeNull();
  });

  it("the browser's answer is still reported while paused", () => {
    const { check } = setup("denied");
    expect(check(after("DQ_FAILED"))).toMatchObject({ pause: "data", fallback: "denied" });
  });
});

describe("when the browser cannot or will not notify", () => {
  it.each(["denied", "default"] as const)("permission %s: stays on, in the app, and never asks by itself", (permission) => {
    const { check, fake } = setup(permission);
    const state = check(plan(100, 4_600_000));
    expect(state).toMatchObject({ on: true, fallback: permission });
    expect(over(state)).toHaveLength(1);
    expect([fake.shown.length, fake.ask.mock.calls.length]).toEqual([0, 0]);
  });

  it("no notifications, or one that cannot be constructed, is the same fallback", () => {
    const { store } = setup();
    const none = checkBudgetAlerts("u1", plan(100, 4_600_000), saved(), { api: null, store });
    const android = checkBudgetAlerts("u1", plan(100, 4_600_000), saved(), { api: fakeNotifier("granted", "granted", true).api, store });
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
    for (const id of ["gone", "stays"]) { writeOptIn(id, true, store); store.data.set(sentKey(id), "[]"); }
    forgetBudgetAlerts("gone", store);
    expect([...store.data.keys()]).toEqual([budgetNotifyKey("stays"), sentKey("stays")]);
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
});
