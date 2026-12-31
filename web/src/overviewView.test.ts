/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { contrast, css, hex, media, rule, ruleIn, THEME_RULES } from "./cssTestUtil";
import { amountDueTone, byUrgency, cycleFacts, cycleTone, dueSummary, groupCycles, olderWords, pastDue, rowFacts, splitStatements } from "./cycleView";
import { type FakeElement, type FakePage, fakePage } from "./fakeDom";
import { type El, h } from "./fakeEl";
import type { OverviewNotifyState } from "./overviewAlerts";
import { overviewNote } from "./overviewNotifyView";
import { keepFolds } from "./pageKeep";
import { createShape } from "./pageShape";
import pageSrc from "./pages/overview.ts?raw";
import { createSlide, SLIDE_CLOSED } from "./slide";
import type { Ctx } from "./state";
import type { Card, CycleSummary } from "./types";

/** A generated statement as of 26 Dec 2026, due 8 Jan 2027; `o` changes it. */
const statement = (o: Partial<CycleSummary> = {}): CycleSummary => ({
  card_id: "c1", billing_cycle: "2026-11", cycle_start_date: "2026-11-20", cycle_end_date: "2026-12-19", due_date: "2027-01-08",
  as_of_date: "2026-12-26", cycle_status: "BILLED", payment_status: "UNPAID", billed_paise: 100, outstanding_paise: 100, amount_due_paise: 100,
  opening_balance_paise: 0, refunds_paise: 0, payments_paise: 0, closing_balance_paise: 100, credit_limit_paise: null, available_credit_paise: null, ...o,
}) as CycleSummary;
const PAID = { payment_status: "PAID", outstanding_paise: 0, amount_due_paise: 0 } as const;
const OPEN = { billing_cycle: "2026-12", cycle_start_date: "2026-12-20", cycle_end_date: "2027-01-19", due_date: "2027-02-08", cycle_status: "OPEN" } as const;
/** July to November unpaid and long overdue, and December in progress with nothing spent: the newest cycle is not the one to pay. */
const overdueSince = (card_id: string): CycleSummary[] => ([["2026-07", "2026-08-10", 2_670_100], ["2026-08", "2026-09-10", 2_920_000], ["2026-09", "2026-10-10", 2_640_000], ["2026-10", "2026-11-10", 2_800_000], ["2026-11", "2026-12-10", 3_091_490], ["2026-12", "2027-01-10", 0]] as const)
  .map(([key, due_date, owed]) => statement({ card_id, billing_cycle: key, cycle_start_date: `${key}-01`, cycle_end_date: `${key}-28`, due_date, as_of_date: "2026-12-29", billed_paise: owed, outstanding_paise: owed, amount_due_paise: 14_121_590,
    ...(owed ? {} : { cycle_status: "OPEN", payment_status: "PAID" } as const) }));
const labels = (r: CycleSummary, current = false) => {
  const { lead, dates, rest } = rowFacts(cycleFacts(r, current));
  return [lead.label, dates.map((f) => f.label), rest.map((f) => f.label)];
};

describe("what a statement row leads with", () => {
  it("is what is left to pay, else what was spent so far, else the closing balance, else what was billed", () => {
    expect(labels(statement({ opening_balance_paise: 50, closing_balance_paise: 150 }))).toEqual(["Left to pay", ["Due date"], ["Opening", "Closing"]]);
    expect(labels(statement({ ...OPEN, opening_balance_paise: 50, closing_balance_paise: 150 }), true))
      .toEqual(["Spent so far", ["Statement date", "Due date"], ["Opening", "Closing"]]);
    expect(labels(statement({ ...PAID, opening_balance_paise: 50, closing_balance_paise: 150 }))).toEqual(["Closing", [], ["Opening", "Billed"]]);
    expect(labels(statement({ ...PAID, payments_paise: 300, closing_balance_paise: -200 }))).toEqual(["Billed", [], ["Payments"]]);
  });

  it("drops Billed and Closing only where they repeat it, and never an opening balance, refund or payment", () => {
    expect(labels(statement())).toEqual(["Left to pay", ["Due date"], []]);
    expect(labels(statement({ opening_balance_paise: 100, refunds_paise: 100, payments_paise: 100, closing_balance_paise: 100 })))
      .toEqual(["Left to pay", ["Due date"], ["Opening", "Refunds", "Payments"]]);
  });

  it("loses no other figure", () => {
    const facts = cycleFacts(statement({ opening_balance_paise: 1, billed_paise: 2, refunds_paise: 3, payments_paise: 4, closing_balance_paise: 5, outstanding_paise: 6 }), false);
    const { lead, dates, rest } = rowFacts(facts);
    expect(new Set([lead, ...dates, ...rest])).toEqual(new Set(facts));
  });
});

describe("which statements are listed at once", () => {
  /** Newest first; P = paid, U = unpaid, H = partly paid. */
  const split = (marks: string) => {
    const status = { P: "PAID", U: "UNPAID", H: "PARTIALLY_PAID" } as const;
    const rows = [...marks].map((m, i) => statement({ billing_cycle: `${m}${i}`, payment_status: status[m as "P" | "U" | "H"] }));
    const { listed, older } = splitStatements(rows, 3);
    return [listed, older].map((part) => part.map((r) => r.billing_cycle).join(" "));
  };

  it("the newest three, and older unpaid ones until three unpaid are there", () => {
    expect(split("PUPPUPHP")).toEqual(["P0 U1 P2 U4 H6", "P3 P5 P7"]);
    expect(split("PPPUHU")).toEqual(["P0 P1 P2 U3 H4 U5", ""]);
    expect(split("PPPUPHUUP")).toEqual(["P0 P1 P2 U3 H5 U6", "P4 U7 P8"]);
  });

  it("a card that is a year behind shows three of them, not twelve", () => {
    expect(split("UUUUUUUUUUUU")).toEqual(["U0 U1 U2", "U3 U4 U5 U6 U7 U8 U9 U10 U11"]);
    expect(split("HUUU")).toEqual(["H0 U1 U2", "U3"]);
  });

  it("puts nothing away when there is nothing older", () => {
    expect(split("PPP")).toEqual(["P0 P1 P2", ""]);
    expect(split("")).toEqual(["", ""]);
  });

  it("the fold says how many there are and whether something in it is still to be paid, in the colour of the most urgent", () => {
    const paid = statement(PAID), due = statement(), late = statement({ due_date: "2026-12-09" });
    expect(olderWords([paid])).toEqual({ show: "Show 1 older paid statement", hide: "Hide older paid statements", tone: "" });
    expect(olderWords([paid, paid])).toEqual({ show: "Show 2 older paid statements", hide: "Hide older paid statements", tone: "" });
    expect(olderWords([due])).toEqual({ show: "Show 1 older unpaid statement", hide: "Hide older unpaid statements", tone: "due" });
    expect(olderWords([paid, due, late])).toEqual({ show: "Show 3 older statements, 2 of them unpaid, 1 overdue", hide: "Hide older statements", tone: "late" });
  });

  it("what is overdue in it is said in words, exactly where the colour says so; a paid one never is, however old", () => {
    const paid = statement({ ...PAID, due_date: "2026-01-09" }), due = statement(), late = statement({ due_date: "2026-12-09" }), part = statement({ due_date: "2026-11-09", payment_status: "PARTIALLY_PAID" });
    expect([[late], [late, part], [late, due, due], [paid, late, part], [paid, due]].map((rows) => olderWords(rows).show)).toEqual(["Show 1 older unpaid statement, overdue", "Show 2 older unpaid statements, all overdue",
      "Show 3 older unpaid statements, 1 overdue", "Show 3 older statements, 2 of them unpaid, 2 overdue", "Show 2 older statements, 1 of them unpaid"]);
    for (const rows of [[paid], [due], [late], [paid, due], [paid, late], [due, late], [paid, due, late]]) { const { show, tone } = olderWords(rows); expect(show.includes("overdue"), show).toBe(tone === "late"); }
  });
});

describe("several cards", () => {
  const on = (name: string, ...rows: CycleSummary[]) => ({ name, cycles: groupCycles(rows) });
  const late = (due_date: string, o: Partial<CycleSummary> = {}) => statement({ billing_cycle: "2026-10", due_date, ...o });

  it("the longest overdue comes first, then the next due date, then those with nothing to pay; equals stay as they were", () => {
    const cards = [on("paid", statement(PAID)), on("soon", statement({ due_date: "2026-12-30" })), on("just late", late("2026-12-25")), on("later", statement({ due_date: "2027-01-08" })), on("credit", statement({ ...PAID, amount_due_paise: -500 })),
      on("today", statement({ due_date: "2026-12-26" })), on("long late", late("2026-01-27")), on("also soon", statement({ due_date: "2026-12-30" })), on("no date", statement({ due_date: "" })), on("open only", statement(OPEN))];
    expect(byUrgency(cards).map((c) => c.name)).toEqual(["long late", "just late", "today", "soon", "also soon", "later", "no date", "paid", "credit", "open only"]);
    expect(cards[0]!.name).toBe("paid"); // the list that was given is left alone
  });

  it("the line on top names the statement to pay next, with its own amount, and counts the cards; it adds nothing up", () => {
    const zen = on("Zen", late("2026-12-09", { outstanding_paise: 500_000 }), statement({ outstanding_paise: 70_000, amount_due_paise: 570_000 }));
    expect(dueSummary([on("Axis", statement()), zen, on("Idle", statement(PAID))], 5)).toEqual({ tone: "late", next: { name: "Zen", amount: "₹5,000.00", about: "Oct 2026 statement, overdue since 9 Dec 2026" }, count: "2 of 5 cards have something due" });
    expect(dueSummary([on("Axis", statement())], 2)).toEqual({ tone: "due", next: { name: "Axis", amount: "₹1.00", about: "Nov 2026 statement, due 8 Jan 2027" }, count: "1 of 2 cards has something due" });
    expect(dueSummary([on("Idle", statement(PAID)), on("Open", statement(OPEN))], 3)).toEqual({ tone: "clear", next: null, count: "Nothing is due on your 3 cards" });
  });

  it("the month, the amount and the date on top are those of the oldest unpaid statement, whatever is newer and in whatever order the rows come", () => {
    const rows = overdueSince("c1"), next = { name: "sampleCard", amount: "₹26,701.00", about: "Jul 2026 statement, overdue since 10 Aug 2026" };
    for (let i = 0; i < rows.length; i++) expect(dueSummary([on("sampleCard", ...rows.slice(i), ...rows.slice(0, i))], 2).next, `from row ${i}`).toEqual(next);
    expect(dueSummary([on("sampleCard", ...[...rows].reverse())], 2).next).toEqual(next);
    // once July is paid it is August's turn, with all three of its own; a cycle in progress never has one, however it is marked
    const paid = rows.map((r) => (r.billing_cycle === "2026-07" ? { ...r, ...PAID } : r));
    expect(dueSummary([on("sampleCard", ...paid)], 2).next).toEqual({ ...next, amount: "₹29,200.00", about: "Aug 2026 statement, overdue since 10 Sep 2026" });
    expect(dueSummary([on("sampleCard", ...rows.filter((r) => r.cycle_status === "OPEN").map((r) => ({ ...r, payment_status: "UNPAID" as const, outstanding_paise: 100 })))], 2).next).toBeNull();
  });
});

describe("the page of several cards, drawn for real", () => {
  let page: FakePage;
  beforeEach(() => { page = fakePage(); vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }); });
  afterEach(() => { vi.unstubAllGlobals(); });
  const named = (id: string, name: string, o: Partial<Card> = {}) => ({ card_id: id, display_name: name, is_active: true, reward_unit: "CASHBACK", ...o }) as Card;
  async function draw(cards: Card[], cycles: CycleSummary[], status = "SUCCESS"): Promise<FakeElement> {
    const { renderOverview } = await import("./pages/overview"), known: Record<string, unknown> = { cards, cycles: { run: { status }, dq_failed: false, data: cycles }, emi: { data: [] } };
    const el = (await renderOverview({ user: { user_id: "u1", display_name: "U" }, desk: new Map(), shape: createShape("u1", () => 1280, { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }),
      read: async (name: string) => structuredClone(known[name]), confirmed: async () => undefined, go: () => undefined } as unknown as Ctx)) as unknown as FakeElement;
    page.body.replaceChildren(el);
    return el;
  }
  const words = (el: FakeElement | null): string => (el?.textContent ?? "").replace(/\s+/g, " ");
  const heads = (el: FakeElement, cls: string): string[] => el.querySelectorAll(cls).map((p) => words(p.querySelector(cls === ".hero" ? "h2" : ".card-head .muted")));
  /** `n` statements, the newest due on 8 Jan 2027 and one a month before it, all unpaid. */
  const behind = (card_id: string, n: number): CycleSummary[] => Array.from({ length: n }, (_, i) => { const d = new Date(Date.UTC(2026, 10 - i, 1)), key = d.toISOString().slice(0, 7), due = new Date(Date.UTC(2027, -i, 8)).toISOString().slice(0, 10); return statement({ card_id, billing_cycle: key, cycle_start_date: `${key}-01`, due_date: due }); });

  it("ten cards: the most urgent first, in the strips and in the statements, and none is missing", async () => {
    const cards = [named("a", "Axis"), named("b", "Blue"), named("c", "Coral"), named("d", "Digi"), named("e", "Echo"), named("f", "Fresh"), named("g", "Gold"), named("h", "Hill"), named("i", "Iris"), named("j", "Jade", { is_active: false })];
    const el = await draw(cards, [statement({ card_id: "a", ...PAID, amount_due_paise: -900 }), statement({ card_id: "b", ...PAID }), statement({ card_id: "c", due_date: "2026-12-30" }), ...behind("d", 12), statement({ card_id: "e", due_date: "2026-12-20" }),
      statement({ card_id: "g", ...OPEN }), statement({ card_id: "h", due_date: "2026-12-28", outstanding_paise: 4_200 })]);
    const order = ["Digi", "Echo", "Hill", "Coral", "Axis", "Blue", "Gold"];
    expect([heads(el, ".hero"), heads(el, ".statements")]).toEqual([order, order]);
    expect(el.querySelector(".waiting")!.querySelectorAll("li").map(words)).toEqual(["Fresh", "Iris", "JadeInactive"]);
    expect(words(el.querySelector(".due-bar"))).toBe("Next payment Digi ₹1.00 Dec 2025 statement, overdue since 8 Feb 20264 of 10 cards have something due");
    expect(el.children.map((x) => x.className.replace(/^panel ?|compact ?| tone-\w+/g, ""))).toEqual(["due-bar", ...Array(7).fill("hero"), "waiting", "alert-bar", ...Array(7).fill("statements"), ""]); // the last one is the EMIs
  });

  it("a card that is a year behind lists its three newest statements; the rest is one press away, and said to be unpaid", async () => {
    const el = await draw([named("d", "Digi"), named("e", "Echo")], [...behind("d", 12), statement({ card_id: "e", ...PAID })]), panel = el.querySelector(".statements")!, fold = panel.querySelector(".show-all")!;
    expect(panel.querySelector(".cycles")!.children.map((li) => words(li.querySelector("strong")))).toEqual(["Nov 2026", "Oct 2026", "Sep 2026"]);
    expect([fold.open, fold.querySelectorAll("li").length, fold.querySelector("summary")!.className, words(fold.querySelector("summary"))]).toEqual([false, 9, "tone-late", "Show 9 older unpaid statements, all overdueHide older unpaid statements of Digi"]);
    expect(fold.querySelectorAll(".cycle-act button")).toHaveLength(9); // each can still be paid by itself
  });

  it("the line on top says what the row of that statement says, also when that row is folded away and a newer cycle is not billed yet", async () => {
    const el = await draw([named("s", "sampleCard"), named("t", "sampleCard_02")], [...overdueSince("s"), statement({ card_id: "t", ...OPEN })]), rows = el.querySelector(".statements")!.querySelectorAll(".cycle");
    expect(rows.map((li) => words(li.querySelector("strong")))).toEqual(["Dec 2026", "Nov 2026", "Oct 2026", "Sep 2026", "Aug 2026", "Jul 2026"]);
    const row = rows.at(-1)!, said = words(el.querySelector(".due-next"));
    expect(row.closest(".show-all")!.open).toBe(false); // it is in the fold
    expect(said).toBe("Next payment sampleCard ₹26,701.00 Jul 2026 statement, overdue since 10 Aug 2026");
    const [month, amount, date] = [words(row.querySelector("strong")), words(row.querySelector(".cycle-lead dd")), words(row.querySelector(".cycle-dates"))];
    expect([amount, date]).toEqual(["₹26,701.00", "Overdue since 10 Aug 2026"]);
    expect(said).toBe(`Next payment sampleCard ${amount} ${month} statement, ${date.replace("Overdue", "overdue")}`);
  });

  it("one card: nothing over its own strip, which says the same", async () => {
    const el = await draw([named("a", "Axis")], [statement({ card_id: "a" })]);
    expect([el.querySelector(".due-bar"), el.children[0]!.className, el.querySelector(".waiting")]).toEqual([null, "panel hero", null]);
    expect(el.querySelector(".cycle-act button")!.getAttribute("aria-label")).toBe("Mark cleared: Nov 2026");
  });

  it("no statements at all: the cards are named with what to do next; after a failed update a missing one is not said to have none", async () => {
    const two = [named("a", "Axis"), named("b", "Blue")], none = await draw(two, []);
    expect([words(none.children[0]!), none.querySelector(".due-bar")]).toEqual(["No statements yet. Add a transaction or import a CSV.Add transactionsAxisBlue", null]);
    const waiting = async (status: string): Promise<string> => words((await draw(two, [statement({ card_id: "a" })], status)).querySelector(".waiting"));
    expect(await waiting("SUCCESS")).toBe("No statements yetA card shows its figures once it has a transaction.BlueAdd transactions");
    expect(await waiting("FAILED")).toBe("No statements to showThe last update failed, so statements may be missing here.Blue");
  });

  it("what was open stays with its card when paying one changes the order", async () => {
    const cards = [named("a", "Axis"), named("e", "Echo")], paid = statement({ card_id: "a", ...PAID });
    const before = await draw(cards, [statement({ card_id: "a", due_date: "2026-12-20" }), statement({ card_id: "e" })]);
    const details = (el: FakeElement, card: string): FakeElement => el.querySelectorAll("details").find((d) => words(d.querySelector("summary")) === `Statement details of ${card}`)!;
    expect(heads(before, ".hero")).toEqual(["Axis", "Echo"]);
    details(before, "Axis").open = true;
    const after = await draw(cards, [paid, statement({ card_id: "e" })]);
    keepFolds(before as unknown as ParentNode, after as unknown as ParentNode);
    expect([heads(after, ".hero"), details(after, "Axis").open, details(after, "Echo").open]).toEqual([["Echo", "Axis"], true, false]);
    expect(after.querySelectorAll(".cycle-act button").map((b) => b.getAttribute("aria-label"))).toEqual(["Mark cleared: Nov 2026, Echo"]);
  });

  it("the older statements stay unfolded when what is said of them changes: the last overdue one in it was paid, or all of them were", async () => {
    const cards = [named("d", "Digi"), named("e", "Echo")], open = (el: FakeElement): FakeElement => el.querySelectorAll(".show-all").find((f) => words(f).includes("Digi"))!, said = (el: FakeElement): string => words(open(el).querySelector(".when-closed"));
    const rows = behind("d", 6), before = await draw(cards, [...rows, statement({ card_id: "e" })]);
    expect([said(before), open(before).open]).toEqual(["Show 3 older unpaid statements, all overdue", false]);
    open(before).open = true;
    for (const [paid, words_] of [[1, "Show 3 older statements, 2 of them unpaid, 2 overdue"], [3, "Show 3 older paid statements"]] as const) {
      const after = await draw(cards, [...rows.map((r, i) => (i >= rows.length - paid ? { ...r, ...PAID } : r)), statement({ card_id: "e" })]);
      keepFolds(before as unknown as ParentNode, after as unknown as ParentNode);
      expect([said(after), open(after).open], words_).toEqual([words_, true]);
    }
  });

  it("its tables have a name each, and with several cards say whose they are", async () => {
    const names = (el: FakeElement): (string | null)[] => el.querySelectorAll("table").map((t) => t.getAttribute("aria-label"));
    expect(names(await draw([named("a", "Axis"), named("e", "Echo")], [statement({ card_id: "a" }), statement({ card_id: "e" })]))).toEqual(["Statement details of Axis", "Statement details of Echo"]);
    expect(names(await draw([named("a", "Axis")], [statement({ card_id: "a" })]))).toEqual(["Statement details"]);
    expect(pageSrc).toContain('table<EmiRow>("EMI instalments", [');
  });
});

describe("tones", () => {
  const late = statement({ billing_cycle: "2026-10", due_date: "2026-12-09" });

  it("a row is overdue from the day after its due date, and a cycle in progress never is", () => {
    expect(cycleTone(late)).toBe("late");
    expect(cycleTone(statement())).toBe("due");
    expect(cycleTone(statement({ due_date: "2026-12-26" }))).toBe("due"); // due today
    expect(cycleTone(statement({ ...late, payment_status: "PARTIALLY_PAID" }))).toBe("late");
    expect(cycleTone(statement({ ...late, ...PAID }))).toBe("clear");
    expect(cycleTone(statement({ ...OPEN, due_date: "2026-01-01" }))).toBe("now");
    expect(pastDue(statement({ due_date: "" }))).toBe(false); // no due date: not overdue
  });

  it("Amount due follows its oldest unpaid statement; credit and nothing owed are clear; no statement is neutral", () => {
    const tone = (...rows: CycleSummary[]) => amountDueTone(groupCycles(rows));
    expect(tone(late, statement())).toBe("late");
    expect(tone(statement())).toBe("due");
    expect(tone(statement(PAID))).toBe("clear");
    expect(tone(statement({ ...PAID, amount_due_paise: -500 }))).toBe("clear");
    expect(tone(statement({ ...OPEN, amount_due_paise: 0 }))).toBe("");
  });

  it("the alert callout: held back or shown here instead first, then something to act on, then quiet", () => {
    const state = (o: Partial<OverviewNotifyState>): OverviewNotifyState =>
      ({ on: { due: true, utilization: false, carry: false }, pause: null, fallback: null, lines: [], ...o });
    const cls = (o: Partial<OverviewNotifyState>) => overviewNote<El>(h, state(o))!.attrs.class;
    const alert = [{ alert: true, text: "Due." }];
    expect(cls({ pause: "data", lines: alert })).toBe("note alert-note tone-due");
    expect(cls({ fallback: "denied", lines: alert })).toBe("note alert-note tone-due");
    expect(cls({ lines: alert })).toBe("note alert-note tone-late");
    expect(cls({ lines: [{ alert: false, text: "Nothing." }] })).toBe("note alert-note tone-now");
  });
});

describe("room that opens and closes smoothly", () => {
  /** Two stand-in elements: `heights` says how tall each content is, `moves` records the row heights set. */
  function setup({ connected = true, motion = true } = {}) {
    const heights: Record<string, number> = { one: 40, two: 90 };
    const classes = new Set<string>(), moves: string[] = [], finish: (() => void)[] = [];
    let shown: string[] = [], row = "";
    const inner = { get offsetHeight() { return shown.reduce((sum, n) => sum + heights[n]!, 0); }, replaceChildren: (...nodes: string[]) => { shown = nodes; } };
    const outer = {
      isConnected: connected, get offsetHeight() { return 0; },
      classList: { toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c)) },
      style: { get gridTemplateRows() { return row; }, set gridTemplateRows(v: string) { row = v; moves.push(v); } },
      getBoundingClientRect: () => ({ height: row ? parseFloat(row) : inner.offsetHeight }),
      getAnimations: () => (motion ? [{ finished: new Promise<void>((done) => { finish.push(done); }) }] : []),
    };
    const settle = async (i: number) => { finish[i]!(); await new Promise((r) => setTimeout(r)); };
    return { slide: createSlide<string>(outer, inner), moves, settle, shown: () => shown, closed: () => classes.has(SLIDE_CLOSED) };
  }

  it("opens from nothing to the height of its content, then lets go of the height", async () => {
    const t = setup();
    expect(t.closed()).toBe(true);
    t.slide.replaceChildren("one");
    expect([t.moves, t.closed()]).toEqual([["0px", "40px"], false]);
    await t.settle(0);
    expect(t.moves).toEqual(["0px", "40px", ""]);
  });

  it("keeps what goes until the space has closed", async () => {
    const t = setup();
    t.slide.replaceChildren("one"); await t.settle(0);
    t.slide.replaceChildren();
    expect([t.shown(), t.closed()]).toEqual([["one"], true]);
    await t.settle(1);
    expect(t.shown()).toEqual([]);
  });

  it("glides between two contents, and a change half way starts from there", async () => {
    const t = setup();
    t.slide.replaceChildren("one"); await t.settle(0);
    t.slide.replaceChildren("two");
    expect(t.moves.slice(-2)).toEqual(["40px", "90px"]);
    t.slide.replaceChildren(); // before that has finished
    t.slide.replaceChildren("one");
    await t.settle(1); await t.settle(2);
    expect([t.shown(), t.closed()]).toEqual([["one"], false]); // the closing that was overtaken removes nothing
  });

  it("changes at once with motion off, and before it is on the page", async () => {
    const off = setup({ motion: false });
    off.slide.replaceChildren("one"); off.slide.replaceChildren();
    await new Promise((r) => setTimeout(r));
    expect([off.shown(), off.moves.at(-1)]).toEqual([[], ""]);
    const early = setup({ connected: false });
    early.slide.replaceChildren("two");
    expect([early.shown(), early.moves, early.closed()]).toEqual([["two"], [""], false]);
  });
});

describe("Overview styling (style.css)", () => {
  const LIGHT = rule(":root");

  it.each(THEME_RULES)("%s: every tone's words reach 4.5:1 on its tint and on a panel, its rail 3:1 on the tint", (_, block) => {
    for (const tone of ["late", "due", "clear", "reward"]) {
      const words = hex(block, `${tone}-text`), tint = hex(block, `${tone}-bg`);
      expect(contrast(words, tint), `${tone} words on tint`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(words, hex(block, "panel")), `${tone} words on panel`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(hex(block, "text"), tint), `${tone} figure`).toBeGreaterThanOrEqual(7);
      expect(contrast(hex(block, tone), tint), `${tone} rail`).toBeGreaterThanOrEqual(3);
    }
    expect(contrast(hex(block, "off"), hex(block, "off-bg"))).toBeGreaterThanOrEqual(4.5); // "Not billed yet"
  });

  it("moves for 150 to 220ms, ease-out, from three tokens", () => {
    const tokens = [...LIGHT.matchAll(/--motion-\w+:\s*(\d+)ms ([\w-]+);/g)].map((m) => [Number(m[1]), m[2]]);
    expect(tokens).toEqual([[150, "ease-out"], [180, "ease-out"], [220, "ease-out"]]);
    const own = css.split("\n").filter((l) => /\.(overview|layered|txn-page)\b.*transition:/.test(l) && !/transition: (none|.* !important)/.test(l)); // but for what reduced motion sets
    expect(own.length).toBeGreaterThan(3);
    for (const line of own) expect(line).not.toMatch(/\d+m?s\b/); // tokens only
  });

  it("reduced motion also reaches the opening of a disclosure, which `*` does not", () => {
    expect(media("(prefers-reduced-motion: reduce)")).toContain(".layered .disclosure::details-content { transition: none !important; }");
  });

  it("has two still washes behind everything, and no animation, cursor or image of its own", () => {
    const wash = rule(".layered::before");
    expect(wash).toContain("position: fixed");
    expect(wash).toContain("z-index: -1");
    expect(wash).toContain("pointer-events: none");
    expect(wash.match(/radial-gradient/g)).toHaveLength(2);
    for (const [theme, block] of THEME_RULES) {
      const washes = [...block.matchAll(/--wash-[ab]: ([^;]+);/g)].map((m) => m[1]!);
      expect(washes, theme).toHaveLength(2);
      for (const w of washes) expect(theme === "pitch" ? w === "transparent" : Number(/^rgba\([^)]*, (\.\d+)\)$/.exec(w)![1]) <= 0.08, `${theme}: ${w}`).toBe(true); // true black stays black
    }
    const own = [...css.matchAll(/^\s*\.(?:overview|layered|txn-page)\b[^{]*\{([^}]*)\}/gm)].map((m) => m[1]!).join("\n");
    expect(own).not.toMatch(/animation: (?!none)|url\(|cursor: (?!pointer|not-allowed)/);
  });

  it("no other page changes: Overview's parts are styled only under .overview, tones and slides only on layered pages", () => {
    const plain = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const scoped = (parts: RegExp, scope: RegExp) => {
      const found = [...plain.matchAll(/[^{};]+(?=\{)/g)].flatMap((m) => m[0].split(",")).filter((part) => parts.test(part));
      expect(found.length).toBeGreaterThan(5);
      for (const part of found) expect(part.trim()).toMatch(scope);
    };
    scoped(/\.(cycle|cycles|cycle-[a-z]+|alert-[a-z]+|kpi-quiet|kpi-sub|due-[a-z]+|card-names|unseen)\b/, /^\.overview\b/);
    scoped(/\.(tone-[a-z]+|slide)\b/, /^(:is\()?\.(overview|layered|txn-page|rewards-page|budget-page|setup-page)\b/);
  });
});

describe("Overview page source", () => {
  it("shows what to pay next and where the cards stand, then the alerts, then the statements", () => {
    expect(pageSrc).toContain("root.append(...due, ...heroes, ...waiting, notify, ...statements, emiSection(emi.data, nameOf));");
  });

  it("keeps the action apart from the status, and says which statement it clears", () => {
    expect(pageSrc).toContain('h("div", { class: "cycle-state" }, badge(st.text, st.kind)');
    expect(pageSrc).toContain('h("div", { class: "cycle-act" }');
    expect(pageSrc).toContain('"aria-label": `Mark cleared: ${label}${card ? `, ${card}` : ""}`'); // the visible words come first
  });

  it("updates the switches in place, so the one being used keeps the focus", () => {
    expect(pageSrc).not.toMatch(/main\.replaceChildren|extras\.replaceChildren/);
  });

  it("sends nothing about figures the server has not confirmed: a page that is opened again starts with the ones it had", () => {
    expect(pageSrc).toContain("const check = (): Promise<OverviewNotifyState> => ctx.confirmed().then(() => checkOverviewAlerts(uid, snapshot));");
    expect(pageSrc.match(/checkOverviewAlerts\(/g)).toHaveLength(1); // also when a switch is turned on
    expect(pageSrc).toContain("draw(await firstState(outcome, () => peekOverviewAlerts(uid, snapshot).state));"); // meanwhile it shows what was sent before, and the page does not wait
  });

  it("the statement details fit a tablet: boxes with three figures to a line instead of a table that scrolls sideways", () => {
    const tablet = media("(min-width: 721px) and (max-width: 940px)");
    expect(ruleIn(tablet, ".overview .statements tr")).toContain("display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));");
    expect(tablet).toContain(".overview .statements td::before { content: attr(data-label);"); // the headings go, so each figure says what it is
  });
});
