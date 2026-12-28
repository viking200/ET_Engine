/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { contrast, css, hex, media, rule, ruleIn, THEME_RULES } from "./cssTestUtil";
import { amountDueTone, cycleFacts, cycleTone, groupCycles, pastDue, rowFacts, splitStatements } from "./cycleView";
import { type El, h } from "./fakeEl";
import type { OverviewNotifyState } from "./overviewAlerts";
import { overviewNote } from "./overviewNotifyView";
import pageSrc from "./pages/overview.ts?raw";
import { createSlide, SLIDE_CLOSED } from "./slide";
import type { CycleSummary } from "./types";

/** A generated statement as of 26 Dec 2026, due 8 Jan 2027; `o` changes it. */
const statement = (o: Partial<CycleSummary> = {}): CycleSummary => ({
  card_id: "c1", billing_cycle: "2026-11", cycle_start_date: "2026-11-20", cycle_end_date: "2026-12-19", due_date: "2027-01-08",
  as_of_date: "2026-12-26", cycle_status: "BILLED", payment_status: "UNPAID", billed_paise: 100, outstanding_paise: 100, amount_due_paise: 100,
  opening_balance_paise: 0, refunds_paise: 0, payments_paise: 0, closing_balance_paise: 100, credit_limit_paise: null, available_credit_paise: null, ...o,
}) as CycleSummary;
const PAID = { payment_status: "PAID", outstanding_paise: 0, amount_due_paise: 0 } as const;
const OPEN = { billing_cycle: "2026-12", cycle_start_date: "2026-12-20", cycle_end_date: "2027-01-19", due_date: "2027-02-08", cycle_status: "OPEN" } as const;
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
    const { listed, olderPaid } = splitStatements(rows, 3);
    return [listed, olderPaid].map((part) => part.map((r) => r.billing_cycle).join(" "));
  };

  it("keeps everything not fully paid, however old, and puts away only paid ones past the newest three", () => {
    expect(split("PUPPUPHP")).toEqual(["P0 U1 P2 U4 H6", "P3 P5 P7"]);
  });

  it("puts nothing away when no older statement is paid", () => {
    expect(split("PPP")).toEqual(["P0 P1 P2", ""]);
    expect(split("PPPUHU")).toEqual(["P0 P1 P2 U3 H4 U5", ""]);
    expect(split("")).toEqual(["", ""]);
  });

  it("the page leaves the toggle out then, starts it closed, and says that they are paid", () => {
    expect(pageSrc).toContain('olderPaid.length ? h("details", { class: "disclosure show-all" },');
    expect(pageSrc).toContain('`Show ${olderPaid.length} older paid statement${olderPaid.length === 1 ? "" : "s"}`');
    expect(pageSrc).toContain('"Hide older paid statements"');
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
    scoped(/\.(cycle|cycles|cycle-[a-z]+|alert-[a-z]+|kpi-quiet|kpi-sub)\b/, /^\.overview\b/);
    scoped(/\.(tone-[a-z]+|slide)\b/, /^(:is\()?\.(overview|layered|txn-page|rewards-page|budget-page|setup-page)\b/);
  });
});

describe("Overview page source", () => {
  it("shows where the cards stand, then the alerts, then the statements", () => {
    expect(pageSrc).toContain("root.append(...heroes, notify, ...statements, emiSection(emi.data, nameOf));");
  });

  it("keeps the action apart from the status, and says which statement it clears", () => {
    expect(pageSrc).toContain('h("div", { class: "cycle-state" }, badge(st.text, st.kind)');
    expect(pageSrc).toContain('h("div", { class: "cycle-act" }');
    expect(pageSrc).toContain('"aria-label": `Mark cleared: ${label}`'); // the visible words come first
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
