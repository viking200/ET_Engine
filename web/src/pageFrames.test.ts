/// <reference types="vite/client" />
// The frame of every page, made for real (fakeDom.ts), before the server has said anything.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type FakeElement, fakePage } from "./fakeDom";
import mainSrc from "./main.ts?raw";
import { createShape } from "./pageShape";
import type { FrameCtx } from "./state";

type Frame = (ctx: FrameCtx) => HTMLElement;
const frames: Record<string, Frame> = {}, fetched = vi.fn(() => new Promise<never>(() => undefined));

beforeAll(async () => {
  fakePage();
  vi.stubGlobal("fetch", fetched);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  const [overview, transactions, rewards, budget, setup, dq, quarantine] = await Promise.all([import("./pages/overview"), import("./pages/transactions"), import("./pages/rewards"),
    import("./pages/budget"), import("./pages/setup"), import("./pages/dq"), import("./pages/quarantine")]);
  Object.assign(frames, { overview: overview.overviewFrame, transactions: transactions.transactionsFrame, rewards: rewards.rewardsFrame, budget: budget.budgetFrame, setup: setup.setupFrame, health: dq.healthFrame, quarantine: quarantine.quarantineFrame });
});
afterAll(() => { vi.unstubAllGlobals(); });

/** `was`: how long the lists of the profile were, and how high the blocks of the page. */
function frame(route: string, was: { counts?: Record<string, number>; blocks?: number[] } = {}): FakeElement {
  const shape = createShape("u1", () => 1280, { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  for (const [name, n] of Object.entries(was.counts ?? {})) shape.counted(name, n);
  if (was.blocks) shape.measured(route, was.blocks);
  const nothing = (): never => { throw new Error("a frame does nothing"); };
  return frames[route]!({ user: { user_id: "u1", display_name: "A" }, shape, desk: new Map(), refresh: nothing, afterWrite: nothing, go: nothing }) as unknown as FakeElement;
}
const many = { cards: 3, rules: 5, ledger: 40, caps: 9, history: 60, quarantine: 12 };
const ROUTES = ["overview", "transactions", "rewards", "budget", "setup", "health", "quarantine"];
const words = (el: FakeElement): string => el.textContent.replace(/\s+/g, " ");
const seen = (el: FakeElement): string => { for (const bar of el.querySelectorAll(".bone")) bar.remove(); return words(el); }; // the words of a bar are not to be read: they are its width

describe("every page has a frame", () => {
  it("one for each route the app knows, and no route without", () => {
    const list = mainSrc.slice(mainSrc.indexOf("const FRAMES"), mainSrc.indexOf("};", mainSrc.indexOf("const FRAMES")));
    for (const route of ROUTES) expect(list, route).toContain(`${{ setup: "[SETUP]", health: "[HEALTH]", quarantine: "[QUARANTINE_ROUTE]" }[route] ?? route}: ${route}Frame`);
    expect(ROUTES).toHaveLength([...mainSrc.slice(mainSrc.indexOf("const TABS"), mainSrc.indexOf("\n];")).matchAll(/^ {2}\[/gm)].length + 1); // the pages of the panel, and Quarantine
  });

  it.each(ROUTES)("%s: has the look and the panels of the page and bars in them, says that it is loading to those who do not see it, and asks the server for nothing", (route) => {
    for (const counts of [undefined, many]) {
      const el = frame(route, { counts });
      expect(el.className).toMatch(/^stack [\w-]+ (layered|layered focus-cue)$/);
      expect(el.getAttribute("aria-busy")).toBe("true");
      expect(el.querySelectorAll(".panel").length).toBeGreaterThan(0);
      expect(el.querySelectorAll(".skeleton, .bone").length).toBeGreaterThan(0);
      for (const bar of el.querySelectorAll(".bone")) expect(bar.getAttribute("aria-hidden")).toBe("true");
      for (const rows of el.querySelectorAll(".skeleton")) expect([rows.getAttribute("role"), rows.getAttribute("aria-label")]).toEqual(["status", "Loading"]);
    }
    expect(fetched).not.toHaveBeenCalled();
  });

  it.each(ROUTES)("%s: no “Loading…”, no figure and no name that could be taken for a real one", (route) => {
    const text = seen(frame(route, { counts: many }));
    expect(text).not.toMatch(/loading|…|₹\d|undefined|null|NaN/i);
  });

  it.each([
    ["overview", ["h2:Statements"]],
    ["transactions", ["h1:Transactions", "h2:Add a transaction", "h2:Record a card payment", "h2:Transaction history"]],
    ["rewards", ["h2:Reward cap usage", "h2:Reward ledger"]],
    ["budget", ["h1:Budget Plotter", "h2:Your target"]],
    ["setup", ["h2:Cards", "h2:Reward rules", "h2:Merchants", "h2:Setup coverage", "h2:System Health"]],
    ["health", ["h1:System Health", "h2:Latest update"]],
    ["quarantine", ["h1:Quarantine"]],
  ])("%s: the headings that are always there are there at once", (route, headings) => {
    const el = frame(route, { counts: { cards: 1 } }), found = [...el.querySelectorAll("h1, h2")].map((e) => `${e.tagName.toLowerCase()}:${e.textContent}`);
    for (const heading of headings) expect(found).toContain(heading);
  });

  it.each(ROUTES)("%s: nothing in it can be pressed or filled in, but for links that lead on", (route) => {
    const el = frame(route, { counts: many });
    for (const control of el.querySelectorAll("button, input, select")) expect(control.disabled || !!control.closest("[inert]"), control.textContent || control.name).toBe(true);
  });
});

describe("as large as the page was", () => {
  const rows = (route: string, counts: Record<string, number>): number => frame(route, { counts }).querySelectorAll(".skeleton-row").length;

  it("as many rows as the lists had, up to a screenful", () => {
    expect([rows("setup", { cards: 1, rules: 0 }), rows("setup", { cards: 3, rules: 5 }), rows("setup", { cards: 30, rules: 80 })]).toEqual([1, 8, 20]);
    expect(rows("setup", { cards: 4, rules: 30 })).toBe(4 + 4); // folded: a line for each card, not one for each rule
    expect([rows("setup", { cards: 1, rules: 0, mappings: 4 }), rows("setup", { cards: 1, rules: 0, mappings: 60 })]).toEqual([5, 11]); // the merchants; the rest of them are folded
    expect([rows("quarantine", { quarantine: 2 }), rows("quarantine", { quarantine: 500 })]).toEqual([2, 8]);
    expect(rows("transactions", { cards: 1, history: 3 })).toBe(3);
  });

  it("a panel of figures and one of statements for each card that had them", () => {
    const panels = (blocks: number[]): number[] => { const el = frame("overview", { blocks }); return [el.querySelectorAll(".hero").length, el.querySelectorAll(".statements").length]; };
    expect([panels([1, 1, 1, 1]), panels([1, 1, 1, 1, 1, 1, 1, 1]), panels([])]).toEqual([[1, 1], [3, 3], [1, 1]]);
  });

  it("over several cards the line on what is due, and a panel for those without statements when there were any", () => {
    const parts = (cards: number, blocks: number): number[] => { const el = frame("overview", { counts: { cards }, blocks: Array(blocks).fill(1) }); return [".due-bar", ".hero", ".waiting", ".statements"].map((c) => el.querySelectorAll(c).length); };
    expect([parts(1, 4), parts(3, 9), parts(4, 10), parts(10, 23)]).toEqual([[0, 1, 0, 1], [1, 3, 0, 3], [1, 3, 1, 3], [1, 10, 0, 10]]);
  });

  it("Setup has what is missing above the rules, as the page has it; without a card it is last there too", () => {
    const heads = (cards: number): string[] => frame("setup", { counts: { cards, rules: 3 } }).querySelectorAll("h2").map((x) => x.textContent);
    expect([heads(2), heads(0)]).toEqual([["Cards", "Setup coverage", "System Health", "Reward rules", "Merchants"], ["Cards", "Reward rules", "Merchants", "Setup coverage", "System Health"]]);
  });

  it.each(["overview", "transactions", "rewards"])("%s: without a card it is an empty panel, which promises nothing", (route) => {
    const el = frame(route, { counts: { cards: 0 } });
    expect([el.querySelectorAll(".panel").length, words(el)]).toEqual([1, ""]);
  });
});

describe("nowhere in the app", () => {
  const sources = import.meta.glob<string>(["./**/*.ts", "!./**/*.test.ts"], { query: "?raw", import: "default", eager: true });
  const code = Object.entries(sources).map(([file, text]) => [file, text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1")] as const);

  it("does a page or a part of one say “Loading…”: bars stand where it will be", () => {
    expect(code.length).toBeGreaterThan(50);
    for (const [file, text] of code) expect(text.match(/["'`>]Loading(…|\.\.\.)/g), file).toBeNull();
  });

  it("a list to choose from says that its choices are coming, and only once that takes a moment", () => {
    const [, page] = code.find(([file]) => file.endsWith("pages/transactions.ts"))!;
    expect(code.flatMap(([, text]) => text.match(/"Loading [^"]*"/g) ?? [])).toEqual(['"Loading purchases…"']);
    expect(page).toContain('setTimeout(() => { first.textContent = "Loading purchases…"; }, BARS_AFTER_MS)');
  });
});
