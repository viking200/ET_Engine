import { afterEach, describe, expect, it, vi } from "vitest";
import { checkBudgetAlerts, forgetBudgetAlerts, writeOptIn } from "./budgetAlerts";
import { NOTIFY_FALLBACK, NOTIFY_PAUSED } from "./budgetText";
import { type El, h, tags, text } from "./fakeEl";
import { fakeNotifier, latestRun, memoryStore } from "./fakeNotify";
import mainSrc from "./main.ts?raw";
import { type NotifyEnv, sentKey } from "./notify";
import { DUE_OFF, OVERVIEW_WHEN } from "./overviewAlertText";
import {
  type AlertKind, checkOverviewAlerts, findings, forgetOverviewAlerts, KINDS, type OverviewNotifyState, overviewNotifyKey, overviewScope,
  readToggles, setOverviewNotify, type Snapshot,
} from "./overviewAlerts";
import { dueSwitch, extraSwitches, notSavedNote, overviewNote } from "./overviewNotifyView";
import pageSrc from "./pages/overview.ts?raw";
import { users } from "./state";
import type { Card, CycleSummary } from "./types";

const TODAY = "2026-12-25";
const LIMIT = 10_000_000; // ₹1,00,000

const card = (o: Partial<Card> = {}): Card => ({ card_id: "c1", display_name: "Card A", is_active: true, credit_limit_paise: LIMIT, ...o }) as Card;

/** A generated, unpaid statement; `o` changes it. */
const statement = (billing_cycle: string, due_date: string, outstanding_paise: number, o: Partial<CycleSummary> = {}): CycleSummary => ({
  card_id: "c1", billing_cycle, cycle_start_date: `${billing_cycle}-01`, cycle_end_date: `${billing_cycle}-28`, due_date,
  cycle_status: "BILLED", payment_status: outstanding_paise > 0 ? "UNPAID" : "PAID", outstanding_paise, as_of_date: TODAY,
  amount_due_paise: outstanding_paise, credit_limit_paise: LIMIT, available_credit_paise: LIMIT, ...o,
}) as CycleSummary; // only the figures the alerts and groupCycles read

/** The cycle in progress (December), with `available` of the limit left. */
const running = (available: number | null = LIMIT, o: Partial<CycleSummary> = {}): CycleSummary =>
  statement("2026-12", "2027-01-20", 0, { cycle_status: "OPEN", available_credit_paise: available, ...o });

const snap = (rows: CycleSummary[], o: Partial<Snapshot> = {}): Snapshot =>
  ({ cards: [card()], rows, today: TODAY, ...latestRun("SUCCESS"), ...o });
const texts = (kind: AlertKind, s: Snapshot) => findings(kind, s).map((f) => f.text);
const keys = (kind: AlertKind, s: Snapshot) => findings(kind, s).flatMap((f) => (f.alert ? [f.alert.key] : []));

function setup(on: AlertKind[] = ["due"], permission: "default" | "granted" | "denied" = "granted") {
  const fake = fakeNotifier(permission), store = memoryStore();
  for (const kind of on) store.data.set(overviewNotifyKey("u1", kind), "on");
  const env: NotifyEnv = { api: fake.api, store };
  return { fake, store, env, check: (s: Snapshot) => checkOverviewAlerts("u1", s, env) };
}

afterEach(() => vi.unstubAllGlobals());

// Everything that could alert at once: an overdue statement, one due in three days, and a card nearly at its limit.
const BUSY = [statement("2026-10", "2026-11-20", 100_000), statement("2026-11", "2026-12-28", 200_000), running(500_000)];

describe("off by default", () => {
  it("has every switch off, sends nothing and asks for nothing", () => {
    const { check, fake, store } = setup([], "default");
    expect(readToggles("u1", store)).toEqual({ due: false, utilization: false, carry: false });
    expect(check(snap(BUSY))).toEqual({ on: { due: false, utilization: false, carry: false }, pause: null, fallback: null, lines: [] });
    expect([fake.shown.length, fake.ask.mock.calls.length, store.data.size]).toEqual([0, 0, 0]);
  });

  it("the main switch brings due dates only, not the optional two", () => {
    const { check, fake } = setup(["due"]);
    const state = check(snap(BUSY));
    expect(state.on).toEqual({ due: true, utilization: false, carry: false });
    expect(fake.shown.map((n) => n.title)).toEqual(["Payment overdue: Card A", "Payment due in 3 days: Card A"]);
    expect(state.lines.map((l) => l.text).join(" ")).not.toMatch(/limit|carried/);
  });

  it.each([["utilization", "High utilization: Card A"], ["carry", "Balance carried forward: Card A"]] as const)(
    "%s alone sends only its own", (kind, title) => {
      const { check, fake } = setup([kind]);
      check(snap(BUSY));
      expect(fake.shown.map((n) => n.title)).toEqual([title]);
    });
});

describe("payment due-date reminders", () => {
  it.each([
    ["2026-12-25", "today"], ["2026-12-26", "tomorrow"], ["2027-01-01", "in 7 days"],
  ])("a statement due %s is reminded about (%s)", (due, when) => {
    const [found] = findings("due", snap([statement("2026-11", due, 123_450)]));
    expect(found!.text).toContain(`Card A: ₹1,234.50 for Nov 2026 is due ${when} (`);
    expect(found!.alert).toEqual({ key: `due:soon:c1:2026-11:${due}`, title: `Payment due ${when}: Card A` });
  });

  it("further off than seven days it is only mentioned", () => {
    const [found] = findings("due", snap([statement("2026-11", "2027-01-02", 100)]));
    expect(found).toEqual({ text: "Card A: ₹1.00 for Nov 2026 is due 2 Jan 2027. The reminder starts 7 days before." });
  });

  it("overdue statements are one alert with their total, however many", () => {
    const months = ["2026-07", "2026-08", "2026-09", "2026-10"];
    const rows = months.map((m, i) => statement(m, `2026-${String(i + 8).padStart(2, "0")}-20`, 100_000));
    const found = findings("due", snap(rows));
    expect(found).toHaveLength(1);
    expect(found[0]!.text).toBe("Card A: ₹4,000.00 is overdue across 4 statements, the oldest due 20 Aug 2026.");
    expect(found[0]!.alert!.key).toBe("due:overdue:c1:2026-10:2026-11-20");
    expect(texts("due", snap(rows.slice(0, 1)))).toEqual(["Card A: ₹1,000.00 is overdue (due 20 Aug 2026)."]);
  });

  it("paid statements, the cycle in progress and cycles not begun are never reminded about", () => {
    const rows = [statement("2026-11", "2026-12-28", 0), running(LIMIT, { outstanding_paise: 5_000, due_date: "2026-12-26" }),
      statement("2027-01", "2027-02-20", 5_000, { cycle_start_date: "2027-01-01" })];
    expect(findings("due", snap(rows))).toEqual([{ text: "Card A: no statement balance left to pay." }]);
  });

  it("each card is read on its own, and an inactive one still owes what it owes", () => {
    const cards = [card(), card({ card_id: "c2", display_name: "Card B", is_active: false }),
      card({ card_id: "c3", display_name: "Card C", is_active: false })];
    const rows = [statement("2026-11", "2026-12-28", 100), statement("2026-11", "2026-12-27", 200, { card_id: "c2" })];
    expect(keys("due", snap(rows, { cards }))).toEqual(["due:soon:c1:2026-11:2026-12-28", "due:soon:c2:2026-11:2026-12-27"]);
    expect(texts("due", snap(rows, { cards })).join(" ")).not.toContain("Card C");
  });
});

describe("missing due date or limit: said plainly, never an alert", () => {
  it.each(["", "soon", null, undefined])("a due date of %j", (bad) => {
    const rows = [statement("2026-10", bad as unknown as string, 100_000), running()];
    for (const kind of ["due", "carry"] as const) {
      expect(findings(kind, snap(rows))).toEqual([{ text: "Card A: the Oct 2026 statement has no due date, so there is no reminder for it." }]);
    }
  });

  it("an undated statement does not hide a dated one", () => {
    const rows = [statement("2026-10", "", 100), statement("2026-11", "2026-12-28", 200), running()];
    expect(keys("due", snap(rows))).toEqual(["due:soon:c1:2026-11:2026-12-28"]);
    expect(findings("due", snap(rows))).toHaveLength(2);
  });

  it("no statement yet", () => {
    for (const rows of [[], [running()]]) {
      expect(findings("due", snap(rows))).toEqual([{ text: "Card A: no statement generated yet." }]);
      expect(findings("carry", snap(rows))).toEqual([{ text: "Card A: no statement generated yet." }]);
    }
  });

  it("no credit limit", () => {
    const bare = [running(null, { credit_limit_paise: null })];
    const none = "Card A: no credit limit set, so utilization cannot be checked. You can add one in Setup.";
    expect(findings("utilization", snap(bare, { cards: [card({ credit_limit_paise: null })] }))).toEqual([{ text: none }]);
    expect(findings("utilization", snap([], { cards: [card({ credit_limit_paise: undefined })] }))).toEqual([{ text: none }]);
    expect(findings("utilization", snap([]))).toEqual([{ text: "Card A: no statement figures yet to check utilization against." }]);
  });

  it("a date that cannot be read today finds nothing rather than guessing", () => {
    expect(findings("due", snap(BUSY, { today: "" }))).toEqual([]);
  });
});

describe("high utilization / limit breach", () => {
  const at = (available: number) => findings("utilization", snap([running(available)]))[0]!;

  it("starts at 80% of the limit", () => {
    expect(at(2_000_001)).toEqual({ text: "Card A: 79% of the credit limit used (₹79,999.99 of ₹1,00,000.00)." });
    expect(at(2_000_000).alert).toEqual({ key: `util:high:c1:2026-12:${LIMIT}`, title: "High utilization: Card A" });
    expect(at(0).alert!.key).toContain("util:high:"); // all of it used, not beyond
  });

  it("over the limit is its own alert", () => {
    const over = at(-50_000);
    expect(over.alert).toEqual({ key: `util:over:c1:2026-12:${LIMIT}`, title: "Over credit limit: Card A" });
    expect(over.text).toBe("Card A is over its credit limit: ₹1,00,500.00 used of ₹1,00,000.00.");
  });
});

describe("unpaid carry-forward", () => {
  it("is everything past its due date, not what is still to fall due", () => {
    const rows = [statement("2026-09", "2026-10-20", 100_000), statement("2026-10", "2026-11-20", 50_000),
      statement("2026-11", "2026-12-28", 70_000), running()];
    expect(findings("carry", snap(rows))).toEqual([{
      text: "Card A: ₹1,500.00 left unpaid past its due date has carried forward.",
      alert: { key: "carry:c1:2026-10:2026-12", title: "Balance carried forward: Card A" },
    }]);
  });

  // a cycle gets a row only once something is spent or paid in it
  it("counts the last statement too when nothing has happened since", () => {
    const rows = [statement("2026-10", "2026-11-20", 100_000), statement("2026-11", "2026-12-20", 50_000)];
    expect(texts("carry", snap(rows))).toEqual(["Card A: ₹1,500.00 left unpaid past its due date has carried forward."]);
  });

  it("reminds again the next month while it stays unpaid, though nothing else changed", () => {
    const { check, fake } = setup(["carry"]);
    const rows = [statement("2026-11", "2026-12-20", 50_000)];
    check(snap(rows));
    check(snap(rows, { today: "2026-12-31" }));
    expect(fake.shown).toHaveLength(1);
    check(snap(rows, { today: "2027-01-01" }));
    expect(fake.shown).toHaveLength(2);
  });

  it.each([
    ["not due yet", [statement("2026-11", "2026-12-28", 100), running()]],
    ["due today", [statement("2026-11", "2026-12-25", 100), running()]],
    ["paid", [statement("2026-11", "2026-12-01", 0), running()]],
  ] as [string, CycleSummary[]][])("a balance %s is not carried forward", (_, rows) => {
    expect(findings("carry", snap(rows))).toEqual([{ text: "Card A: no unpaid balance carried forward." }]);
  });
});

describe("once per cycle or due date", () => {
  it("reloading, redrawing and switching off and on send nothing again", async () => {
    const { check, fake, env } = setup([...KINDS]);
    for (let i = 0; i < 3; i++) check(snap(BUSY));
    expect(fake.shown).toHaveLength(4);
    await setOverviewNotify("u1", "due", false, vi.fn(), env);
    await setOverviewNotify("u1", "due", true, vi.fn(), env);
    check(snap(BUSY.map((r) => ({ ...r, outstanding_paise: r.outstanding_paise / 2 })))); // part paid: the same alerts
    check(snap(BUSY, { today: "2026-12-27" })); // nearer the due date: still the same reminder
    expect(fake.shown).toHaveLength(4);
  });

  it("going overdue, a new statement and a new cycle are new alerts", () => {
    const { check, fake } = setup([...KINDS]);
    check(snap(BUSY));
    fake.shown.length = 0;
    check(snap(BUSY, { today: "2026-12-29" })); // November's due date has passed
    expect(fake.shown.map((n) => n.title)).toEqual(["Payment overdue: Card A", "Balance carried forward: Card A"]);
    fake.shown.length = 0;
    const january = [...BUSY.slice(0, 2), statement("2026-12", "2027-01-20", 300_000),
      running(500_000, { billing_cycle: "2027-01", cycle_start_date: "2027-01-01", as_of_date: "2027-01-15" })];
    check(snap(january, { today: "2027-01-15" }));
    expect(fake.shown.map((n) => n.title)).toEqual(
      ["Payment due in 5 days: Card A", "High utilization: Card A", "Balance carried forward: Card A"]);
  });

  it("is kept per profile, apart from Budget Plotter's", () => {
    const { check, fake, store, env } = setup([...KINDS]);
    check(snap(BUSY));
    checkOverviewAlerts("u2", snap(BUSY), env); // u2 never turned anything on
    expect(fake.shown).toHaveLength(4);
    expect(overviewScope("u1")).not.toBe("u1");
    expect([...store.data.keys()].filter((k) => k.startsWith("cc.notified."))).toEqual([sentKey(overviewScope("u1"))]);
    expect(sentKey(overviewScope("u1"))).not.toBe(sentKey("u1"));
    // Budget Plotter's choice and record are not Overview's to read or write
    expect(checkBudgetAlerts("u1", null, { status: "none" }, env)).toMatchObject({ on: false });
    writeOptIn("u1", true, store);
    expect(readToggles("u1", store)).toEqual({ due: true, utilization: true, carry: true });
  });

  it("alerts are listed first, and what two kinds both say is said once", () => {
    const { check } = setup(["due", "carry"]);
    expect(check(snap([running()])).lines).toEqual([{ alert: false, text: "Card A: no statement generated yet." }]);
    expect(check(snap(BUSY)).lines.map((l) => l.alert)).toEqual([true, true, true]);
  });

  it("changes nothing it reads", () => {
    const rows = BUSY.map((r) => Object.freeze({ ...r })), frozen = Object.freeze([...rows]) as CycleSummary[];
    expect(() => setup([...KINDS]).check(snap(frozen))).not.toThrow();
  });

});

describe("held back by the latest update", () => {
  const record = sentKey(overviewScope("u1"));
  const after = (status: string | null) => snap(BUSY, latestRun(status));

  it.each(["SUCCESS", "WARN", null])("run %s: sends, and remembers what it sent", (status) => {
    const { check, fake, store } = setup([...KINDS]);
    expect(check(after(status))).toMatchObject({ pause: null, fallback: null });
    expect(fake.shown).toHaveLength(4);
    expect(JSON.parse(store.data.get(record)!)).toHaveLength(4);
  });

  it("DQ_FAILED: the lines stay, with why nothing is sent or remembered", () => {
    const { check, fake, store } = setup([...KINDS]);
    const state = check(after("DQ_FAILED"));
    expect(state).toMatchObject({ pause: "data", fallback: null });
    expect(state.lines).toEqual(setup([...KINDS]).check(after("SUCCESS")).lines);
    expect([fake.shown.length, store.data.has(record)]).toEqual([0, false]);
    const note = overviewNote<El>(h, state)!;
    expect(tags(note, "p").map(text)).toEqual([NOTIFY_PAUSED.data, ...state.lines.map((l) => l.text), OVERVIEW_WHEN]);
  });

  it.each(["FAILED", "RUNNING", "SOMETHING_NEW"])("run %s: only the pause note, no alert lines", (status) => {
    const { check, fake, store } = setup([...KINDS]);
    const state = check(after(status));
    expect(state).toMatchObject({ pause: "update", fallback: null, lines: [] });
    expect([fake.shown.length, store.data.has(record)]).toEqual([0, false]);
    expect(text(overviewNote<El>(h, state)!)).toBe(`${NOTIFY_PAUSED.update}${OVERVIEW_WHEN}`);
  });

  it.each(["DQ_FAILED", "FAILED", "RUNNING"])("%s used nothing up: it goes out once the figures are good, and only once", (status) => {
    const { check, fake } = setup([...KINDS]);
    check(after(status));
    check(after("SUCCESS"));
    expect(fake.shown).toHaveLength(4);
    check(after(status));
    check(after("WARN"));
    expect(fake.shown).toHaveLength(4); // what was sent before the pause is still remembered
  });

  it("the page hands over the run and the data flag that came with the statement rows", () => {
    expect(pageSrc).toContain("run: summary.run, dq_failed: summary.dq_failed");
  });
});

describe("when the browser cannot or will not notify", () => {
  it.each(["denied", "default"] as const)("permission %s: stays on, shows the alerts in the app, never asks by itself", (permission) => {
    const { check, fake } = setup(["due"], permission);
    const state = check(snap(BUSY));
    expect(state).toMatchObject({ on: { due: true }, fallback: permission });
    expect(state.lines.filter((l) => l.alert)).toHaveLength(2);
    expect([fake.shown.length, fake.ask.mock.calls.length]).toEqual([0, 0]);
  });

  it("no notifications, or one that cannot be constructed, is the same fallback", () => {
    const { store } = setup(["due"]);
    const none = checkOverviewAlerts("u1", snap(BUSY), { api: null, store });
    const android = checkOverviewAlerts("u1", snap(BUSY), { api: fakeNotifier("granted", "granted", true).api, store });
    for (const state of [none, android]) expect(state).toMatchObject({ fallback: "unsupported", on: { due: true } });
  });

  it.each(KINDS)("%s: asks from the click that turns it on, not after", async (kind) => {
    const { env, fake, store } = setup([], "default");
    const changed = vi.fn();
    const done = setOverviewNotify("u1", kind, true, changed, env);
    expect(fake.ask).toHaveBeenCalledTimes(1); // before anything is awaited
    expect(await done).toBe(true);
    expect([changed.mock.calls.length, readToggles("u1", store)[kind]]).toEqual([2, true]);
  });

  it.each([
    ["a full or blocked storage", () => { throw new Error("full"); }],
    ["a storage that keeps nothing", () => {}],
  ])("%s: the switch stays off and nothing is asked", async (_, setItem) => {
    const fake = fakeNotifier("default"), env = { api: fake.api, store: memoryStore({ setItem }) };
    expect(await setOverviewNotify("u1", "due", true, vi.fn(), env)).toBe(false);
    expect(checkOverviewAlerts("u1", snap(BUSY), env).on.due).toBe(false);
    expect(fake.ask).not.toHaveBeenCalled();
  });
});

describe("the controls", () => {
  const off: OverviewNotifyState = { on: { due: false, utilization: false, carry: false }, pause: null, fallback: null, lines: [] };
  const input = (n: El) => tags(n, "input")[0]!.attrs;

  it("start unticked, with no status under them", () => {
    const main = dueSwitch<El>(h, off, vi.fn()), extras = extraSwitches<El>(h, off, vi.fn());
    expect(text(main)).toBe(`Notify me${DUE_OFF}`);
    expect(extras.map(text)).toEqual(["High utilization / limit breach", "Unpaid carry-forward"]);
    expect([main, ...extras].map((n) => input(n).checked)).toEqual([false, false, false]);
    expect(overviewNote<El>(h, off)).toBeNull();
  });

  it("pass on the click with their kind", () => {
    const toggle = vi.fn();
    for (const n of [dueSwitch<El>(h, off, toggle), ...extraSwitches<El>(h, off, toggle)]) {
      (input(n).onchange as (e: unknown) => void)({ currentTarget: { checked: true } });
    }
    expect(toggle.mock.calls).toEqual([["due", true], ["utilization", true], ["carry", true]]);
  });

  it("say when alerts are in the app only, why, and what they are", () => {
    const state: OverviewNotifyState = { ...off, on: { ...off.on, due: true }, fallback: "denied", lines: [{ alert: true, text: "Due." }] };
    expect(text(dueSwitch<El>(h, state, vi.fn()))).toBe("Notify me (in-app)Browser blocked them.");
    const note = overviewNote<El>(h, state)!;
    expect(text(note)).toBe(`${NOTIFY_FALLBACK.denied}Due.${OVERVIEW_WHEN}`);
    expect(tags(note, "p").find((p) => text(p) === "Due.")!.attrs.class).toBe("budget-over");
  });

  it("with only an extra on, the note still explains the fallback", () => {
    const state: OverviewNotifyState = { ...off, on: { ...off.on, carry: true }, fallback: "unsupported", lines: [] };
    expect(text(dueSwitch<El>(h, state, vi.fn()))).toBe(`Notify me${DUE_OFF}`);
    expect(text(overviewNote<El>(h, state)!)).toContain(NOTIFY_FALLBACK.unsupported);
  });

  it("with permission say so", () => {
    expect(text(dueSwitch<El>(h, { ...off, on: { ...off.on, due: true } }, vi.fn()))).toBe("Notify meBrowser alerts on.");
  });

  it("say when a choice was not kept", () => {
    const n = notSavedNote<El>(h);
    expect(n.attrs.role).toBe("alert");
    expect(text(n)).toBe("Notify me not saved. This browser is blocking storage or has none left.");
  });
});

describe("dropped with the profile", () => {
  it("a deleted profile keeps neither choices nor what was sent, for both screens", () => {
    const store = memoryStore();
    for (const id of ["gone", "stays"]) {
      for (const kind of KINDS) store.data.set(overviewNotifyKey(id, kind), "on");
      store.data.set(sentKey(overviewScope(id)), "[]");
      writeOptIn(id, true, store);
    }
    forgetOverviewAlerts("gone", store);
    forgetBudgetAlerts("gone", store);
    expect([...store.data.keys()].filter((k) => k.includes("gone"))).toEqual([]);
    expect([...store.data.keys()].filter((k) => k.includes("stays"))).toHaveLength(5);
    vi.stubGlobal("localStorage", store);
    users.remove("stays");
    expect([...store.data.keys()].filter((k) => /Notify|notified/.test(k))).toEqual([]);
    expect(mainSrc).toContain("forgetOverviewAlerts(id)"); // also for a profile the database no longer has
  });

  // source text: there is no DOM here
  it("the page asks for permission only through a switch", () => {
    expect(pageSrc).not.toMatch(/askPermission|requestPermission/);
    expect(pageSrc.match(/setOverviewNotify\(uid/g)).toHaveLength(1);
    // a choice the browser would not keep must not leave the box ticked
    expect(pageSrc).toMatch(/showing = "";[^\n]*\n\s+problem\.replaceChildren\(\);\n\s+void setOverviewNotify\(uid/);
  });
});
