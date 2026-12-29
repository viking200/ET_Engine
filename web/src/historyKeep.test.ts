/// <reference types="vite/client" />
// The history on Transactions, drawn for real on a stand-in for a page (fakeDom.ts): what someone made of it survives a save, more rows
// leave the ones that are there alone, and another card leaves no gap.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type FakeElement, type FakePage, fakePage } from "./fakeDom";
import { createShape } from "./pageShape";
import type { Ctx } from "./state";
import type { Card, SilverTxn } from "./types";

const settle = (): Promise<void> => new Promise((go) => { setTimeout(go); });
const card = (card_id: string, display_name: string) => ({ card_id, display_name, is_active: true, emi: { allowed_tenures_months: [3] } }) as unknown as Card;
/** `n` transactions of a card, the newest first; every third one is a refund. */
const rows = (card_id: string, n: number): SilverTxn[] => Array.from({ length: n }, (_, i) => ({ txn_id: `${card_id}${i}`, card_id, txn_date: `2026-${String(12 - Math.floor(i / 28)).padStart(2, "0")}-${String(28 - (i % 28)).padStart(2, "0")}`,
  merchant_raw: `Shop ${card_id}${i}`, merchant_key: `SHOP ${card_id}${i}`, category: "DINING", description: null, txn_type: i % 3 ? "PURCHASE" : "REFUND", amount_paise: 1000 + i, is_emi_converted: false, is_unlinked_refund: false, refund_count: 0 }) as unknown as SilverTxn);

let page: FakePage, asked: { url: string; answer(data: unknown): Promise<void>; fail(): Promise<void> }[];
beforeEach(() => {
  page = fakePage();
  asked = [];
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal("fetch", vi.fn((url: string) => new Promise<Response>((ok, no) => {
    asked.push({ url, answer: async (data) => { ok(Response.json({ run: null, data })); await settle(); }, fail: async () => { no(new TypeError("Failed to fetch")); await settle(); } });
  })));
});
afterEach(() => { vi.unstubAllGlobals(); });

/** The page as it is drawn from these answers; `desk` is what one drawing leaves for the next. */
async function draw(history: SilverTxn[], desk: Map<string, unknown> = new Map(), cards = [card("A", "Card A"), card("B", "Card B")]): Promise<FakeElement> {
  const { renderTransactions } = await import("./pages/transactions"), parts: Promise<unknown>[] = [];
  const known: Record<string, unknown> = { cards, merchants: [], cycles: { data: [] }, mappings: [], rules: [], history, ledger: [] };
  const ctx = { user: { user_id: "u1", display_name: "U" }, desk, shape: createShape("u1", () => 1280, { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }),
    read: async (name: string) => structuredClone(known[name]), health: async () => ({ env: null, error: null, health: null, checks: [] }), later: (p: Promise<unknown>) => { parts.push(p); } } as unknown as Ctx;
  const el = (await renderTransactions(ctx)) as unknown as FakeElement;
  page.body.replaceChildren(el);
  await settle();
  return el;
}
const list = (el: FakeElement): string[] => el.querySelectorAll(".txn-name").map((n) => n.textContent);
const box = (el: FakeElement, name: string): FakeElement => el.querySelectorAll("select, input").find((x) => x.name === name)!;
const set = (el: FakeElement, name: string, value: string): void => { const b = box(el, name); b.value = value; b.fire("change"); };
const button = (el: FakeElement, words: string): FakeElement => el.querySelectorAll("button").find((b) => b.textContent === words)!;
const count = (el: FakeElement): string => el.querySelector(".list-count")!.textContent;

describe("the history as the page opens", () => {
  it("is the one that was asked for along with the page: nothing is asked a second time", async () => {
    const el = await draw(rows("A", 30));
    expect([list(el).length, count(el), asked]).toEqual([25, "Showing 25 of 30", []]);
  });
});

describe("Show more", () => {
  it("adds rows under the ones that are there, which stay, and goes on from the first new one", async () => {
    const el = await draw(rows("A", 30)), before = el.querySelectorAll(".txn-item"), more = button(el, "Show more");
    more.focus(); more.click();
    const after = el.querySelectorAll(".txn-item");
    expect([after.length, before.every((row, i) => row === after[i]), count(el)]).toEqual([30, true, "Showing 30 of 30"]);
    expect([page.active.getAttribute("aria-label"), button(el, "Show more")]).toEqual(["Actions for Shop A25 on 03 Dec 2026", undefined]);
  });
});

describe("what someone made of it", () => {
  it("is there again when a save draws the page anew: the card, the order, the filter and its panel, and how many rows were shown", async () => {
    const desk = new Map<string, unknown>(), all = [...rows("A", 60), ...rows("B", 60)], first = await draw(all, desk);
    button(first, "Filter").click();
    set(first, "f_type", "PURCHASE"); set(first, "history_sort", "date_asc");
    button(first, "Show more").click();
    const saved = await draw(all, desk);
    expect([box(saved, "f_type").value, box(saved, "history_sort").value, count(saved), list(saved)]).toEqual(["PURCHASE", "date_asc", "Showing 50 of 80 (of 120 in total)", list(first)]);
    expect([button(saved, "Filter (1)").getAttribute("aria-expanded"), !!saved.querySelector(".history-filters")]).toEqual(["true", true]);
  });

  it("of one card: that card's rows are asked for, not everybody's", async () => {
    const desk = new Map<string, unknown>(), all = [...rows("A", 3), ...rows("B", 2)], first = await draw(all, desk);
    set(first, "history_card", "B");
    for (const a of asked.splice(0)) await a.answer(a.url.includes("reward-ledger") ? [] : rows("B", 2));
    const saved = await draw(all, desk);
    expect([box(saved, "history_card").value, asked.length, asked.every((a) => a.url.includes("card_id=B"))]).toEqual(["B", 2, true]);
  });

  it("of a card that has gone with the save: all cards are shown", async () => {
    const desk = new Map<string, unknown>(), first = await draw([...rows("A", 3), ...rows("B", 2)], desk, [card("A", "Card A"), card("B", "Card B"), card("C", "Card C")]);
    set(first, "history_card", "C");
    const saved = await draw(rows("A", 3), desk);
    expect([box(saved, "history_card").value, list(saved).length]).toEqual(["", 3]);
  });

  it("is not there when the page is come to anew: another desk", async () => {
    const all = rows("A", 30), first = await draw(all);
    button(first, "Filter").click(); set(first, "f_type", "REFUND");
    expect(count(first)).toBe("Showing 10 of 10 (of 30 in total)");
    expect(count(await draw(all))).toBe("Showing 25 of 30");
  });
});

describe("what came of a filter is read out", () => {
  /** The place under the rows that says how many there are, or why there are none. */
  const said = (el: FakeElement): FakeElement => el.querySelector(".history")!.children.at(-1)!;
  /** How often what it says was changed meanwhile: each time it is read out. */
  const changes = (el: FakeElement, act: () => void): number => {
    const place = said(el), line = el.querySelector(".list-count"), swapped = vi.spyOn(place, "replaceChildren"), worded = line && vi.spyOn(line, "textContent", "set");
    act();
    const n = swapped.mock.calls.length + (worded?.mock.calls.length ?? 0);
    swapped.mockRestore(); worded?.mockRestore();
    return n;
  };

  it("from one place that stays while the rows come and go: what is put up together with its words may not be heard", async () => {
    const el = await draw(rows("A", 30)), place = said(el);
    expect([place.getAttribute("role"), place.textContent]).toEqual(["status", "Showing 25 of 30"]);
    button(el, "Filter").click(); set(el, "f_type", "REFUND");
    expect([said(el) === place, place.textContent]).toEqual([true, "Showing 10 of 10 (of 30 in total)"]);
    expect(el.querySelectorAll(".history").flatMap((h) => h.querySelectorAll('[role="status"]'))).toEqual([place]); // one, or it would be said twice
  });

  it("once for each choice, and not at all where the number stays: another order, say", async () => {
    const el = await draw(rows("A", 60));
    button(el, "Filter").click();
    expect(changes(el, () => set(el, "history_sort", "date_asc"))).toBe(0);
    expect([changes(el, () => set(el, "f_type", "PURCHASE")), count(el)]).toEqual([1, "Showing 25 of 40 (of 60 in total)"]);
    expect([changes(el, () => button(el, "Show more").click()), count(el)]).toEqual([1, "Showing 40 of 40 (of 60 in total)"]);
  });

  it("that nothing matches as well, in the place where it is seen; Clear filters goes with it, so the focus goes on to Filter", async () => {
    const el = await draw(rows("A", 30)), place = said(el);
    button(el, "Filter").click();
    set(el, "f_merchant", "Nobody"); box(el, "f_merchant").fire("input");
    expect([list(el), said(el) === place, place.textContent]).toEqual([[], true, "No transactions match these filters.Clear filters"]);
    expect(changes(el, () => { box(el, "f_merchant").value = "Nobody at all"; box(el, "f_merchant").fire("input"); })).toBe(0); // it says so already
    const clear = place.querySelector("button")!;
    clear.focus(); clear.click();
    expect([count(el), page.active.textContent, said(el) === place]).toEqual(["Showing 25 of 30", "Filter", true]);
  });
});

describe("several EMIs", () => {
  it("each has a “Schedule” of that name, by which the focus finds it again, and says in its description of what it is", async () => {
    const plan = (o: SilverTxn): SilverTxn => ({ ...o, is_emi_converted: true, emi_tenure_months: 6 }), [, a, b] = rows("A", 3), el = await draw([plan(a!), plan(b!)]);
    const about = (n: FakeElement): string => n.getAttribute("aria-describedby")!.split(" ").map((id) => el.querySelector(`#${id}`)!.textContent).join(", ");
    const both = el.querySelectorAll(".emi-toggle");
    expect(both.map((x) => [x.textContent, x.getAttribute("aria-label"), about(x)])).toEqual([["Schedule", null, "Shop A1, 27 Dec 2026 · Card A"], ["Schedule", null, "Shop A2, 26 Dec 2026 · Card A"]]);
  });
});

describe("another card", () => {
  const host = (el: FakeElement): FakeElement => el.querySelector(".history")!;

  it("the rows that are there stay, marked as out of date, until its own have come: no gap and no “Loading…”", async () => {
    const el = await draw([...rows("A", 3), ...rows("B", 2)]);
    set(el, "history_card", "B");
    expect([host(el).getAttribute("aria-busy"), list(el).length, host(el).textContent.includes("Loading")]).toEqual(["true", 5, false]);
    for (const a of asked) await a.answer(a.url.includes("reward-ledger") ? [] : rows("B", 2));
    expect([host(el).getAttribute("aria-busy"), list(el)]).toEqual([null, ["Shop B0", "Shop B1"]]);
  });

  it("the last choice counts, whichever answer comes first", async () => {
    const el = await draw([...rows("A", 3), ...rows("B", 2)]);
    set(el, "history_card", "B"); set(el, "history_card", "A");
    const [b, , a] = asked;
    for (const ledger of asked.filter((x) => x.url.includes("reward-ledger"))) await ledger.answer([]);
    await a!.answer(rows("A", 3)); await b!.answer(rows("B", 2));
    expect(list(el)).toEqual(["Shop A0", "Shop A1", "Shop A2"]);
  });

  it("one that cannot be loaded takes their place with the reason and Retry, which works", async () => {
    const el = await draw(rows("A", 3));
    set(el, "history_card", "B");
    for (const a of asked.splice(0)) await a.fail();
    expect([host(el).textContent.startsWith("Transactions could not be loaded. Cannot reach CardLedger."), host(el).getAttribute("aria-busy"), list(el)]).toEqual([true, null, []]);
    button(el, "Retry").click();
    for (const a of asked) await a.answer(a.url.includes("reward-ledger") ? [] : rows("B", 1));
    expect(list(el)).toEqual(["Shop B0"]);
  });
});
