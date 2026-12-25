import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkBudgetAlerts, forgetBudgetAlerts, writeOptIn } from "./budgetAlerts";
import { NOTIFY_FALLBACK, NOTIFY_PAUSED } from "./budgetText";
import { type El, h, tags, text } from "./fakeEl";
import { fakeEnv, fakeNotifier, latestRun, memoryStore, skipWaits } from "./fakeNotify";
import mainSrc from "./main.ts?raw";
import { MAX_AGAIN, MAX_SENT, type Sent, sentKey, v1SentKey } from "./notify";
import { DUE_OFF, OVERVIEW_WHEN } from "./overviewAlertText";
import {
  type AlertKind, checkOverviewAlerts, findings, forgetOverviewAlerts, KINDS, type OverviewNotifyState, overviewNotifyKey, overviewScope,
  peekOverviewAlerts, readToggles, setOverviewNotify, type Snapshot,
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
  const env = fakeEnv(fake.api, store);
  return { fake, store, env, check: (s: Snapshot) => checkOverviewAlerts("u1", s, env) };
}

beforeEach(skipWaits);
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

// Everything that could alert at once: an overdue statement, one due in three days, and a card nearly at its limit.
const BUSY = [statement("2026-10", "2026-11-20", 100_000), statement("2026-11", "2026-12-28", 200_000), running(500_000)];

// Two overdue statements and one still to fall due, and the same with nothing left to pay.
const SEP = statement("2026-09", "2026-10-20", 50_000), OCT = BUSY[0]!, NOV = BUSY[1]!;
const paid = (r: CycleSummary): CycleSummary => ({ ...r, outstanding_paise: 0 });
/** The latest run, finished `minute` minutes past ten. */
const ran = (minute: number, status = "SUCCESS") => latestRun(status, `2026-12-25T10:${String(minute).padStart(2, "0")}:00`);
const records = (store: ReturnType<typeof memoryStore>) =>
  (JSON.parse(store.data.get(sentKey(overviewScope("u1")))!) as { alerts: Sent[] }).alerts;

describe("off by default", () => {
  it("has every switch off, sends nothing and asks for nothing", async () => {
    const { check, fake, store } = setup([], "default");
    expect(readToggles("u1", store)).toEqual({ due: false, utilization: false, carry: false });
    expect(await check(snap(BUSY))).toEqual({ on: { due: false, utilization: false, carry: false }, pause: null, fallback: null, lines: [] });
    expect([fake.shown.length, fake.ask.mock.calls.length, store.data.size]).toEqual([0, 0, 0]);
  });

  it("the main switch brings due dates only, not the optional two", async () => {
    const { check, fake } = setup(["due"]);
    const state = await check(snap(BUSY));
    expect(state.on).toEqual({ due: true, utilization: false, carry: false });
    expect(fake.shown.map((n) => n.title)).toEqual(["Payment overdue: Card A", "Payment due in 3 days: Card A"]);
    expect(state.lines.map((l) => l.text).join(" ")).not.toMatch(/limit|carried/);
  });

  it.each([["utilization", "High utilization: Card A"], ["carry", "Balance carried forward: Card A"]] as const)(
    "%s alone sends only its own", async (kind, title) => {
      const { check, fake } = setup([kind]);
      await check(snap(BUSY));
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
    // every statement the one alert speaks for, oldest first
    expect(found[0]!.alert!.covers).toEqual(months.map((m, i) => `due:overdue:c1:${m}:2026-${String(i + 8).padStart(2, "0")}-20`));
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

  it.each([0, 100_000])("a statement without one does not stop the check (left to pay: %d)", async (left) => {
    const { check, fake } = setup([...KINDS]);
    await check(snap([statement("2026-10", null as unknown as string, left), NOV, running()]));
    expect(fake.shown.map((n) => n.title)).toEqual(["Payment due in 3 days: Card A"]);
  });
});

describe("high utilization / limit breach", () => {
  const at = (available: number) => findings("utilization", snap([running(available)]))[0]!;

  it("starts at 80% of the limit", () => {
    expect(at(2_000_001)).toEqual({ text: "Card A: 79% of the credit limit used (₹79,999.99 of ₹1,00,000.00)." });
    expect(at(2_000_000).alert).toEqual({ key: "util:high:c1:2026-12", against: String(LIMIT), title: "High utilization: Card A" });
    expect(at(0).alert!.key).toContain("util:high:"); // all of it used, not beyond
  });

  it("over the limit is its own alert", () => {
    const over = at(-50_000);
    expect(over.alert).toEqual({ key: "util:over:c1:2026-12", against: String(LIMIT), title: "Over credit limit: Card A" });
    expect(over.text).toBe("Card A is over its credit limit: ₹1,00,500.00 used of ₹1,00,000.00.");
  });
});

describe("unpaid carry-forward", () => {
  it("is everything past its due date, not what is still to fall due", () => {
    const rows = [statement("2026-09", "2026-10-20", 100_000), statement("2026-10", "2026-11-20", 50_000),
      statement("2026-11", "2026-12-28", 70_000), running()];
    expect(findings("carry", snap(rows))).toEqual([{
      text: "Card A: ₹1,500.00 left unpaid past its due date has carried forward.",
      alert: { key: "carry:c1:2026-12:2026-10", covers: ["carry:c1:2026-12:2026-09", "carry:c1:2026-12:2026-10"],
        group: "carry:c1:2026-12", title: "Balance carried forward: Card A" },
    }]);
  });

  // a cycle gets a row only once something is spent or paid in it
  it("counts the last statement too when nothing has happened since", () => {
    const rows = [statement("2026-10", "2026-11-20", 100_000), statement("2026-11", "2026-12-20", 50_000)];
    expect(texts("carry", snap(rows))).toEqual(["Card A: ₹1,500.00 left unpaid past its due date has carried forward."]);
  });

  it("reminds again the next month while it stays unpaid, though nothing else changed", async () => {
    const { check, fake } = setup(["carry"]);
    const rows = [statement("2026-11", "2026-12-20", 50_000)];
    await check(snap(rows));
    await check(snap(rows, { today: "2026-12-31" }));
    expect(fake.shown).toHaveLength(1);
    await check(snap(rows, { today: "2027-01-01" }));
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
    for (let i = 0; i < 3; i++) await check(snap(BUSY));
    expect(fake.shown).toHaveLength(4);
    await setOverviewNotify("u1", "due", false, vi.fn(), env);
    await setOverviewNotify("u1", "due", true, vi.fn(), env);
    await check(snap(BUSY.map((r) => ({ ...r, outstanding_paise: r.outstanding_paise / 2 })))); // part paid: the same alerts
    await check(snap(BUSY, { today: "2026-12-27" })); // nearer the due date: still the same reminder
    expect(fake.shown).toHaveLength(4);
  });

  it("going overdue, a new statement and a new cycle are new alerts", async () => {
    const { check, fake } = setup([...KINDS]);
    await check(snap(BUSY));
    fake.shown.length = 0;
    await check(snap(BUSY, { today: "2026-12-29" })); // November's due date has passed
    expect(fake.shown.map((n) => n.title)).toEqual(["Payment overdue: Card A", "Balance carried forward: Card A"]);
    fake.shown.length = 0;
    const january = [...BUSY.slice(0, 2), statement("2026-12", "2027-01-20", 300_000),
      running(500_000, { billing_cycle: "2027-01", cycle_start_date: "2027-01-01", as_of_date: "2027-01-15" })];
    await check(snap(january, { today: "2027-01-15" }));
    expect(fake.shown.map((n) => n.title)).toEqual(
      ["Payment due in 5 days: Card A", "High utilization: Card A", "Balance carried forward: Card A"]);
  });

  it("is kept per profile, apart from Budget Plotter's", async () => {
    const { check, fake, store, env } = setup([...KINDS]);
    await check(snap(BUSY));
    await checkOverviewAlerts("u2", snap(BUSY), env); // u2 never turned anything on
    expect(fake.shown).toHaveLength(4);
    expect(overviewScope("u1")).not.toBe("u1");
    expect([...store.data.keys()].filter((k) => k.startsWith("cc.notified."))).toEqual([sentKey(overviewScope("u1"))]);
    expect(sentKey(overviewScope("u1"))).not.toBe(sentKey("u1"));
    // Budget Plotter's choice and record are not Overview's to read or write
    expect(await checkBudgetAlerts("u1", () => ({ plan: null, stored: { status: "none" } }), env)).toMatchObject({ on: false });
    writeOptIn("u1", true, store);
    expect(readToggles("u1", store)).toEqual({ due: true, utilization: true, carry: true });
  });

  it("alerts are listed first, and what two kinds both say is said once", async () => {
    const { check } = setup(["due", "carry"]);
    expect((await check(snap([running()]))).lines).toEqual([{ alert: false, text: "Card A: no statement generated yet." }]);
    expect((await check(snap(BUSY))).lines.map((l) => l.alert)).toEqual([true, true, true]);
  });

  it("changes nothing it reads", async () => {
    const rows = BUSY.map((r) => Object.freeze({ ...r })), frozen = Object.freeze([...rows]) as CycleSummary[];
    await expect(setup([...KINDS]).check(snap(frozen))).resolves.toMatchObject({ pause: null });
  });

});

describe("held back by the latest update", () => {
  const record = sentKey(overviewScope("u1"));
  const after = (status: string | null) => snap(BUSY, latestRun(status));

  it.each(["SUCCESS", "WARN", null])("run %s: sends, and remembers what it sent", async (status) => {
    const { check, fake, store } = setup([...KINDS]);
    expect(await check(after(status))).toMatchObject({ pause: null, fallback: null });
    expect(fake.shown).toHaveLength(4);
    expect(records(store)).toHaveLength(4);
  });

  it("DQ_FAILED: the lines stay, with why nothing is sent or remembered", async () => {
    const { check, fake, store } = setup([...KINDS]);
    const state = await check(after("DQ_FAILED"));
    expect(state).toMatchObject({ pause: "data", fallback: null });
    expect(state.lines).toEqual((await setup([...KINDS]).check(after("SUCCESS"))).lines);
    expect([fake.shown.length, store.data.has(record)]).toEqual([0, false]);
    const note = overviewNote<El>(h, state)!;
    expect(tags(note, "p").map(text)).toEqual([NOTIFY_PAUSED.data, ...state.lines.map((l) => l.text), OVERVIEW_WHEN]);
  });

  it.each(["FAILED", "RUNNING", "SOMETHING_NEW"])("run %s: only the pause note, no alert lines", async (status) => {
    const { check, fake, store } = setup([...KINDS]);
    const state = await check(after(status));
    expect(state).toMatchObject({ pause: "update", fallback: null, lines: [] });
    expect([fake.shown.length, store.data.has(record)]).toEqual([0, false]);
    expect(text(overviewNote<El>(h, state)!)).toBe(`${NOTIFY_PAUSED.update}${OVERVIEW_WHEN}`);
  });

  it.each(["DQ_FAILED", "FAILED", "RUNNING"])("%s used nothing up: it goes out once the figures are good, and only once", async (status) => {
    const { check, fake } = setup([...KINDS]);
    await check(after(status));
    await check(after("SUCCESS"));
    expect(fake.shown).toHaveLength(4);
    await check(after(status));
    await check(after("WARN"));
    expect(fake.shown).toHaveLength(4); // what was sent before the pause is still remembered
  });

  it("the page hands over the run and the data flag that came with the statement rows", () => {
    expect(pageSrc).toContain("run: summary.run, dq_failed: summary.dq_failed");
  });
});

describe("each statement is on record by itself", () => {
  /** Overview after one newer run after another; `titles` takes what has gone out since it was last asked. */
  function visits(on: AlertKind[]) {
    const s = setup(on);
    let minute = 0;
    return {
      ...s,
      visit: (rows: CycleSummary[], today = TODAY) => s.check(snap(rows, { today, ...ran(++minute) })),
      titles: () => s.fake.shown.splice(0).map((n) => n.title),
    };
  }
  const BOTH = ["Payment overdue: Card A", "Balance carried forward: Card A"];

  it("paying the newest overdue or carried statement is not news about the older ones", async () => {
    const { visit, titles } = visits(["due", "carry"]);
    await visit([SEP, OCT]);
    expect(titles()).toEqual(BOTH);
    await visit([SEP, paid(OCT)]);
    expect(titles()).toEqual([]);
  });

  it("a paid statement that comes back is news again, once, under a tag of its own", async () => {
    const { visit, fake, titles } = visits(["due", "carry"]);
    await visit([SEP, OCT]);
    titles();
    await visit([SEP, paid(OCT)]);
    await visit([SEP, OCT]); // the payment was taken back
    expect(fake.shown.map((n) => n.tag)).toEqual([
      "overview.u1:due:overdue:c1:2026-10:2026-11-20:1", "overview.u1:carry:c1:2026-12:2026-10:1"]);
    expect(titles()).toEqual(BOTH);
    await visit([SEP, OCT]);
    expect(titles()).toEqual([]);
  });

  it("an older statement that turns up later does not take the place of the alert still showing", async () => {
    const { visit, fake } = visits(["due", "carry"]);
    await visit([OCT]);
    await visit([SEP, OCT]);
    expect(fake.shown.map((n) => n.tag)).toEqual([
      "overview.u1:due:overdue:c1:2026-10:2026-11-20", "overview.u1:carry:c1:2026-12:2026-10",
      "overview.u1:due:overdue:c1:2026-09:2026-10-20", "overview.u1:carry:c1:2026-12:2026-09"]);
    expect(fake.replaced).toEqual([]);
  });

  it("no two alerts about a card share a tag, overdue or carried, in whatever order three statements are owed and paid", async () => {
    const three = [statement("2026-08", "2026-09-20", 50_000), SEP, OCT];
    let sends = 0;
    /** Every way on from here, a day at a time: each day any of the three may be owed. */
    async function days(day: number, kept: Map<string, string>, tags: string[]): Promise<void> {
      for (let owed = 0; owed < 8; owed++) {
        const fake = fakeNotifier(), store = memoryStore(), today = `2026-12-${day}`;
        for (const [key, value] of kept) store.data.set(key, value);
        await checkOverviewAlerts("u1", snap(three.map((r, i) => (owed & (1 << i) ? r : paid(r))), { today, ...latestRun("SUCCESS", today) }), { api: fake.api, store });
        const all = [...tags, ...fake.shown.map((n) => n.tag!)];
        sends += fake.shown.length;
        if (new Set(all).size < all.length) expect(all).toEqual([...new Set(all)]);
        if (day < 28) await days(day + 1, store.data, all);
      }
    }
    await days(25, new Map([[overviewNotifyKey("u1", "due"), "on"], [overviewNotifyKey("u1", "carry"), "on"]]), []);
    expect(sends).toBeGreaterThan(1_000);
  });

  it("the cap: 1 first send + MAX_AGAIN (2) repeats, one repeat a day", async () => {
    const { visit, fake } = visits(["due"]);
    const again = async (today: string) => { await visit([paid(NOV)], today); await visit([NOV], today); };
    await visit([NOV]);
    await again(TODAY);
    await again(TODAY); // held: one a day
    expect(fake.shown).toHaveLength(1 + 1);
    await again("2026-12-26");
    await again("2026-12-27"); // two repeats made: no more
    expect(fake.shown).toHaveLength(1 + MAX_AGAIN);
  });

  it.each(["due", "carry"] as const)("the cap is per statement (%s): using up one's repeats leaves another's", async (kind) => {
    const { visit, fake } = visits([kind]);
    await visit([SEP, OCT]); // one first send for both
    for (const day of [25, 26, 27]) { await visit([SEP, paid(OCT)], `2026-12-${day}`); await visit([SEP, OCT], `2026-12-${day}`); }
    expect(fake.shown).toHaveLength(1 + MAX_AGAIN);
    for (const day of [28, 29, 30]) { await visit([paid(SEP), OCT], `2026-12-${day}`); await visit([SEP, OCT], `2026-12-${day}`); }
    expect(fake.shown).toHaveLength(1 + MAX_AGAIN + MAX_AGAIN);
  });

  it("utilization back over the line in the same cycle is not news", async () => {
    const { visit, titles } = visits(["utilization"]);
    await visit([running(500_000)]);
    expect(titles()).toEqual(["High utilization: Card A"]);
    await visit([running(LIMIT)]);
    await visit([running(500_000)]);
    expect(titles()).toEqual([]);
  });

  it("another limit is another alert, with the limit beside the key and not in it", async () => {
    const { visit, fake, store } = visits(["utilization"]);
    for (const limit of [LIMIT, LIMIT * 2, LIMIT]) await visit([running(500_000, { credit_limit_paise: limit })]);
    expect(fake.shown).toHaveLength(2);
    expect(records(store).map((a) => [a.key, a.against])).toEqual(
      [["util:high:c1:2026-12", String(LIMIT)], ["util:high:c1:2026-12", String(LIMIT * 2)]]);
  });

  it("orphan-refund recovery: only a run that passes the data check can arm a statement again", async () => {
    const { check, fake } = setup(["due"]);
    await check(snap([OCT], ran(1)));
    // a refund without its purchase fails the check, and October looks paid
    expect((await check(snap([paid(OCT)], ran(2, "DQ_FAILED")))).pause).toBe("data");
    await check(snap([OCT], ran(3))); // removed again: it was owed all along
    expect(fake.shown).toHaveLength(1);
    await check(snap([paid(OCT)], ran(4))); // booked against its purchase
    await check(snap([OCT], ran(5)));
    expect(fake.shown).toHaveLength(2);
  });
});

describe("upgrade from version 1", () => {
  // what version 1 recorded: one key per card for all that was overdue or carried, under the newest statement
  const OVERDUE = "due:overdue:c1:2026-10:2026-11-20", CARRY = "carry:c1:2026-10:2026-12";
  function upgrade(keys: string[], on: AlertKind[] = [...KINDS]) {
    const s = setup(on);
    s.store.data.set(v1SentKey(overviewScope("u1")), JSON.stringify(keys));
    return s;
  }

  it("shows nothing again, older statements included", async () => {
    const { check, fake, store } = upgrade([OVERDUE, "due:soon:c1:2026-11:2026-12-28", `util:high:c1:2026-12:${LIMIT}`, CARRY]);
    await check(snap([SEP, ...BUSY], ran(1)));
    expect(records(store).map((a) => a.key)).toEqual([OVERDUE, "due:soon:c1:2026-11:2026-12-28", "util:high:c1:2026-12",
      "carry:c1:2026-12:2026-10", "due:overdue:c1:2026-09:2026-10-20", "carry:c1:2026-12:2026-09"]);
    expect(records(store).some((a) => a.upTo)).toBe(false);
    await check(snap([SEP, paid(OCT), ...BUSY.slice(1)], ran(2))); // and they are told apart from here on
    expect(fake.shown).toEqual([]);
  });

  it("the newest paid before the upgrade still stands for the older ones", async () => {
    const { check, fake } = upgrade([OVERDUE, CARRY]);
    await check(snap([SEP, paid(OCT), running()]));
    expect(fake.shown).toEqual([]);
  });

  it("orphan-refund recovery, with no good run since the upgrade: figures that failed the data check still arm nothing", async () => {
    const { check, fake } = upgrade([OVERDUE, CARRY]);
    await check(snap([paid(OCT)], ran(1, "DQ_FAILED"))); // a refund without its purchase: October looks paid
    await check(snap([OCT], ran(2)));
    expect(fake.shown).toEqual([]);
  });

  it("a statement gone overdue since version 1 last looked is still news", async () => {
    const { check, fake } = upgrade(["due:overdue:c1:2026-09:2026-10-20"], ["due"]);
    await check(snap([SEP, OCT]));
    expect(fake.shown.map((n) => n.title)).toEqual(["Payment overdue: Card A"]);
  });

  it("the newest stands for older ones at the upgrade only", async () => {
    const { check, fake } = upgrade([OVERDUE], ["due"]);
    await check(snap([OCT]));
    await check(snap([SEP, OCT])); // September turns up later
    expect(fake.shown).toHaveLength(1);
  });

  it.each(["c1", "a:b", "a:2026-10", "50%:x"])("is silent for card ID %s, and leaves a key it does not know alone", async (card_id) => {
    const { check, fake, store } = upgrade([`due:overdue:${card_id}:2026-10:2026-11-20`, `due:soon:${card_id}:2026-11:2026-12-28`,
      `util:high:${card_id}:2026-12:${LIMIT}`, `carry:${card_id}:2026-10:2026-12`, "not one of ours"]);
    const rows = [SEP, ...BUSY].map((r) => ({ ...r, card_id }));
    await check(snap(rows, { cards: [card({ card_id })] }));
    expect(fake.shown).toEqual([]);
    expect(records(store)).toHaveLength(7); // the five, and September's two
    expect(records(store).map((a) => a.key)).toContain("not one of ours");
  });
});

describe("what is kept on record", () => {
  const month = (i: number) => `${2022 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;

  // what the switched-off kinds sent is not history for being off
  it.each(["due", "utilization"] as const)("history goes first: past cycles, months and due dates, and statements gone (only %s on)", async (kind) => {
    const { check, fake, store } = setup([kind]);
    // a second card with nothing but overdue statements, up to the limit together with the first card's five
    const late = Array.from({ length: MAX_SENT - 5 }, (_, i) => statement(`${1900 + i}-01`, `${1900 + i}-02-20`, 100, { card_id: "c2" }));
    const active = ["util:high:c1:2026-12", "util:over:c1:2026-12", "carry:c1:2026-12:2026-10", "due:overdue:c1:2026-10:2026-11-20",
      "due:soon:c1:2026-11:2026-12-28", ...late.map((r) => `due:overdue:c2:${r.billing_cycle}:${r.due_date}`)];
    const past = ["util:high:c1:2026-11", "util:over:c1:2026-10", "carry:c1:2026-11:2026-10", "due:soon:c1:2026-10:2026-11-20",
      "due:overdue:c1:2026-10:2026-11-18", "due:overdue:gone:2026-10:2026-11-20"];
    const alerts = [...active, ...past].map((key) => ({ key, live: true, ...(key.startsWith("util:") ? { against: String(LIMIT) } : {}) }));
    store.data.set(sentKey(overviewScope("u1")), JSON.stringify({ run: "", alerts }));
    const kept = async (status: string) => {
      await check(snap([...BUSY, ...late], { cards: [card(), card({ card_id: "c2", display_name: "Card B" })], ...ran(1, status) }));
      return records(store).map((a) => a.key);
    };
    expect(await kept("DQ_FAILED")).toEqual([...active, ...past]); // figures that may be wrong make nothing history
    expect(await kept("SUCCESS")).toEqual(active);
    expect(fake.shown).toEqual([]);
  });

  it("over years of use it stays within the limit, sends nothing twice, and still holds the cap", async () => {
    const { fake, store, env } = setup([...KINDS]);
    const cards = ["a", "b", "c"].map((card_id) => card({ card_id, display_name: card_id }));
    let run = 0;
    const visit = (rows: CycleSummary[], today: string) =>
      checkOverviewAlerts("u1", { cards, rows, today, ...latestRun("SUCCESS", String(++run).padStart(6, "0")) }, env);
    const rows: CycleSummary[] = [];
    for (let i = 1; i <= 60; i++) {
      // last month's statement is reminded about, goes overdue, carries and is paid; this month's cycle runs high
      const at = (cycle: string, due: string, left: number, o: Partial<CycleSummary> = {}) =>
        cards.map(({ card_id }) => statement(cycle, due, left, { card_id, as_of_date: `${month(i)}-28`, ...o }));
      const open = at(month(i), `${month(i + 1)}-20`, 0, { cycle_status: "OPEN", available_credit_paise: 500_000 });
      const owed = at(month(i - 1), `${month(i)}-20`, 50_000), before = [...rows];
      await visit([...before, ...owed, ...open], `${month(i)}-15`);
      await visit([...before, ...owed, ...open], `${month(i)}-25`);
      rows.push(...owed.map(paid));
      await visit([...rows, ...open], `${month(i)}-26`);
      expect(records(store).length).toBeLessThanOrEqual(MAX_SENT);
    }
    expect(fake.shown).toHaveLength(60 * cards.length * 4); // high use, due, overdue and carried
    expect(new Set(fake.shown.map((n) => n.tag)).size).toBe(fake.shown.length);
    fake.shown.length = 0;
    const last = rows.at(-1)!; // paid, and owed again and again: each time overdue and carried
    for (const day of [27, 28, 29, 30]) {
      await visit([...rows.slice(0, -1), { ...last, outstanding_paise: 50_000 }], `${month(60)}-${day}`);
      await visit(rows, `${month(60)}-${day}`);
    }
    expect(fake.shown).toHaveLength(2 * MAX_AGAIN);
  });
});

describe("when the browser cannot or will not notify", () => {
  it.each(["granted", "denied", "default"] as const)("permission %s: what the page draws at once stays right, and drawing it sends and records nothing", async (permission) => {
    const { check, env, fake, store } = setup([...KINDS], permission), before = [...store.data];
    const { state } = peekOverviewAlerts("u1", snap(BUSY), env);
    expect([fake.shown.length, [...store.data]]).toEqual([0, before]);
    expect(await check(snap(BUSY))).toEqual(state);
  });

  it.each(["denied", "default"] as const)("permission %s: stays on, shows the alerts in the app, never asks by itself", async (permission) => {
    const { check, fake } = setup(["due"], permission);
    const state = await check(snap(BUSY));
    expect(state).toMatchObject({ on: { due: true }, fallback: permission });
    expect(state.lines.filter((l) => l.alert)).toHaveLength(2);
    expect([fake.shown.length, fake.ask.mock.calls.length]).toEqual([0, 0]);
  });

  it("no notifications, or one that cannot be constructed, is the same fallback", async () => {
    const { store } = setup(["due"]);
    const none = await checkOverviewAlerts("u1", snap(BUSY), fakeEnv(null, store));
    const android = await checkOverviewAlerts("u1", snap(BUSY), fakeEnv(fakeNotifier("granted", "granted", true).api, store));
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
    const fake = fakeNotifier("default"), env = fakeEnv(fake.api, memoryStore({ setItem }));
    expect(await setOverviewNotify("u1", "due", true, vi.fn(), env)).toBe(false);
    expect((await checkOverviewAlerts("u1", snap(BUSY), env)).on.due).toBe(false);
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
      store.data.set(v1SentKey(overviewScope(id)), "[]");
      writeOptIn(id, true, store);
    }
    forgetOverviewAlerts("gone", store);
    forgetBudgetAlerts("gone", store);
    expect([...store.data.keys()].filter((k) => k.includes("gone"))).toEqual([]);
    expect([...store.data.keys()].filter((k) => k.includes("stays"))).toHaveLength(6);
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

  it("the page draws the switches without waiting for another tab, and again once its own turn is over", () => {
    expect(pageSrc).toContain("draw(await firstState(outcome, () => peekOverviewAlerts(uid, snapshot).state));");
    expect(pageSrc).toContain("void outcome.then(draw);");
    expect(pageSrc).not.toMatch(/await (outcome|sync\()/);
  });
});
