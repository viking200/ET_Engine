/// <reference types="vite/client" />
// The two entry forms on Transactions, drawn for real on a stand-in for a page (fakeDom.ts): the card and the date stay for the next
// entry, and nothing that is half typed goes without a question.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type FakeElement, type FakePage, fakePage } from "./fakeDom";
import { deleteDiscards } from "./homeGuard";
import mainSrc from "./main.ts?raw";
import { createShape } from "./pageShape";
import type { Ctx } from "./state";

type Row = Record<string, unknown>;
const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await new Promise((go) => { setTimeout(go); }); };
const card = (card_id: string): Row => ({ card_id, display_name: `Card ${card_id}`, is_active: true, emi: { allowed_tenures_months: [3, 6] } });
const purchase = (txn_id: string, card_id = "A"): Row => ({ txn_id, card_id, txn_date: "2026-12-01", merchant_raw: `Shop ${txn_id}`, merchant_key: `SHOP ${txn_id}`, category: "OTHER", description: null, txn_type: "PURCHASE", amount_paise: 1000, source_txn_ref: `ref-${txn_id}`, is_emi_converted: false, is_unlinked_refund: false, refund_count: 0, refunded_paise: 0, refundable_paise: 1000 });

let page: FakePage, cards: Row[], history: Row[], sent: [string, Row | null][], fails: boolean;
beforeEach(() => {
  page = fakePage();
  page.window.matchMedia = () => ({ matches: true, addEventListener: () => undefined }); // nothing fades, so dialogs close at once
  cards = [card("A"), card("B"), card("C")]; history = [purchase("t1")]; sent = []; fails = false;
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-28T10:00:00") });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal("MutationObserver", class { observe(): void { /* a notice stays where it is put */ } });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname.replace("/users/u1", ""), method = init?.method ?? "GET";
    if (method === "GET") return Response.json(path.startsWith("/cards/") ? cards.find((c) => path.endsWith(`/${String(c.card_id)}`)) : { run: null, data: path === "/silver/transactions" ? history : [] });
    sent.push([`${method} ${path}`, init?.body ? (JSON.parse(String(init.body)) as Row) : null]);
    return Response.json({ run_id: "r", status: fails ? "FAILED" : "SUCCESS", dq_results: [], txn_ref: "x", transaction: {} }, { status: fails ? 500 : 200 });
  }));
});
afterEach(async () => { await settle(); vi.useRealTimers(); vi.unstubAllGlobals(); });

/** The page; every save draws it anew with the same `desk`. */
async function draw(desk = new Map<string, unknown>()): Promise<FakeElement> {
  const { renderTransactions } = await import("./pages/transactions"), parts: Promise<unknown>[] = [];
  const known: Record<string, unknown> = { cards, merchants: [], cycles: { data: [] }, mappings: [], rules: [], history, ledger: [] };
  const ctx = { user: { user_id: "u1", display_name: "U" }, desk, shape: createShape("u1", () => 1280, { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }),
    read: async (name: string) => structuredClone(known[name]), health: async () => ({ env: null, error: null, health: null, checks: [] }), later: (p: Promise<unknown>) => { parts.push(p); }, refresh: async () => { await draw(desk); } } as unknown as Ctx;
  const el = (await renderTransactions(ctx)) as unknown as FakeElement;
  page.body.replaceChildren(el);
  await Promise.all(parts);
  return el;
}
const now = (): FakeElement => page.body.children[0]!;
const form = (n: number): FakeElement => now().querySelectorAll("form")[n]!;
const box = (f: FakeElement, name: string): FakeElement => f.querySelectorAll("select, input").find((x) => x.name === name)!;
/** Fills boxes in as someone would. */
const fill = (f: FakeElement, values: Record<string, string>): void => { for (const [name, value] of Object.entries(values)) { const b = box(f, name); b.value = value; b.fire("input"); b.fire("change"); } };
const at = (f: FakeElement, ...names: string[]): string[] => names.map((n) => box(f, n).value);
const submit = async (f: FakeElement): Promise<void> => { f.fire("submit"); await settle(); };
const marked = (): boolean => !!now().querySelector("form[data-typed]"); // what main.ts goes by

describe("the card and the date after a save", () => {
  it("of a purchase stay for the next one, and what was saved is gone", async () => {
    await draw();
    fill(form(0), { card_id: "B", txn_date: "2026-12-20", amount: "250", merchant: "Bakery", description: "Bread", mcc_code: "5462" });
    await submit(form(0));
    expect(sent.map(([to, b]) => [to, b!.card_id, b!.txn_date, b!.amount_paise])).toEqual([["POST /transactions", "B", "2026-12-20", 25_000]]);
    expect(at(form(0), "card_id", "txn_date", "txn_type", "amount", "merchant", "description", "mcc_code")).toEqual(["B", "2026-12-20", "PURCHASE", "", "", "", ""]);
    expect(marked()).toBe(false); // nothing is typed, so nobody is asked about it
    fill(form(0), { amount: "40", merchant: "Kiosk" }); await submit(form(0)); // three in a row on one card, chosen once
    fill(form(0), { amount: "60", merchant: "Cafe" }); await submit(form(0));
    expect(sent.map(([, b]) => [b!.card_id, b!.txn_date])).toEqual(Array(3).fill(["B", "2026-12-20"]));
  });

  it("of a payment stay in its own form; the two do not follow each other", async () => {
    await draw();
    fill(form(1), { card_id: "C", payment_date: "2026-12-15", amount: "900" });
    await submit(form(1));
    expect([sent[0]![0], at(form(1), "card_id", "payment_date", "amount"), at(form(0), "card_id", "txn_date")]).toEqual(["POST /cards/C/payments", ["C", "2026-12-15", ""], ["A", "2026-12-28"]]);
    fill(form(0), { card_id: "B", amount: "1", merchant: "Kiosk" }); await submit(form(0));
    expect([at(form(0), "card_id", "txn_date"), at(form(1), "card_id", "payment_date")]).toEqual([["B", "2026-12-28"], ["C", "2026-12-15"]]);
  });

  it("are there as soon as they are chosen, whatever the page is drawn anew for", async () => {
    const desk = new Map<string, unknown>(); await draw(desk);
    fill(form(0), { card_id: "C", txn_date: "2026-12-20" });
    await draw(desk);
    expect([at(form(0), "card_id", "txn_date"), marked()]).toEqual([["C", "2026-12-20"], false]);
  });

  it("a date that nobody chose is today's, also on the page that is drawn the next morning", async () => {
    const desk = new Map<string, unknown>(); await draw(desk);
    fill(form(0), { card_id: "B" });
    vi.setSystemTime(new Date("2026-12-29T08:00:00"));
    await draw(desk);
    expect([at(form(0), "card_id", "txn_date"), at(form(1), "payment_date")]).toEqual([["B", "2026-12-29"], ["2026-12-29"]]);
  });

  it("not after the page was left, and not of a card that is gone", async () => {
    const desk = new Map<string, unknown>(); await draw(desk);
    fill(form(0), { card_id: "C", txn_date: "2026-12-20" });
    cards = cards.slice(0, 2); await draw(desk);
    expect(at(form(0), "card_id", "txn_date")).toEqual(["A", "2026-12-20"]);
    await draw();
    expect(at(form(0), "card_id", "txn_date")).toEqual(["A", "2026-12-28"]);
  });
});

describe("what is half typed when something else is saved", () => {
  it("a payment is there again after a purchase was saved, and the other way round; both are marked as typed", async () => {
    await draw();
    fill(form(1), { card_id: "B", amount: "900" });
    fill(form(0), { amount: "10", merchant: "Kiosk" }); await submit(form(0));
    expect([at(form(1), "card_id", "amount"), at(form(0), "amount"), marked()]).toEqual([["B", "900"], [""], true]);
    fill(form(0), { merchant: "Bakery", description: "Bread" }); await submit(form(1));
    expect([at(form(0), "merchant", "description"), at(form(1), "amount"), marked()]).toEqual([["Bakery", "Bread"], [""], true]);
  });

  it("an entry that the server took back, because its update failed, is there again to be sent once more", async () => {
    await draw(); fails = true;
    fill(form(0), { card_id: "B", txn_date: "2026-12-20", amount: "250", merchant: "Bakery" }); await submit(form(0));
    expect([at(form(0), "card_id", "txn_date", "amount", "merchant"), marked()]).toEqual([["B", "2026-12-20", "250", "Bakery"], true]);
    fill(form(1), { amount: "900" }); await submit(form(1));
    expect([at(form(1), "amount"), at(form(0), "amount")]).toEqual([["900"], ["250"]]);
  });
});

describe("deleting a transaction", () => {
  const dialog = (): FakeElement | undefined => page.body.querySelectorAll("dialog").at(-1);
  const press = async (text: string): Promise<void> => { dialog()!.querySelectorAll("button").find((b) => b.textContent === text)!.click(); await settle(); };
  /** Picks Delete… on the first row and agrees to that. */
  const del = async (): Promise<void> => { now().querySelectorAll(".menu-item").find((b) => b.textContent === "Delete…")!.click(); await settle(); await press("Delete"); };

  it("asks before it takes a half-typed entry along; Cancel leaves both", async () => {
    await draw(); fill(form(0), { card_id: "B", amount: "250" });
    await del();
    expect([dialog()!.textContent, sent]).toEqual([`${deleteDiscards.title}${deleteDiscards.body}Cancel${deleteDiscards.confirm}`, []]);
    await press("Cancel");
    expect([dialog(), sent, at(form(0), "card_id", "amount")]).toEqual([undefined, [], ["B", "250"]]);
  });

  it("on a yes it deletes; the card stays chosen, the rest is gone as was said", async () => {
    await draw(); fill(form(0), { card_id: "B", amount: "250" });
    await del(); await press(deleteDiscards.confirm);
    expect([sent, at(form(0), "card_id", "amount"), marked()]).toEqual([[["DELETE /transactions/t1", null]], ["B", ""], false]);
  });

  it("asks about a half-typed payment too, and about a file that was chosen for an import", async () => {
    await draw(); fill(form(1), { amount: "900" });
    await del(); expect(dialog()!.textContent).toContain(deleteDiscards.title); await press("Cancel");
    fill(form(1), { amount: "" });
    now().querySelectorAll("button").find((b) => b.textContent === "Import CSV")!.click();
    const file = now().querySelectorAll("input").find((x) => x.type === "file")! as FakeElement & { files: File[] };
    file.files = [new File(["Date,Merchant,Debit\n05/01/2026,Shop,10.00"], "a.csv")]; file.fire("change"); await settle();
    await del(); expect(dialog()!.textContent).toContain(deleteDiscards.title);
    expect(sent).toEqual([]);
  });

  it("does not ask twice where nothing is typed: a card or a date that was chosen is no entry, and stays", async () => {
    await draw(); fill(form(0), { card_id: "C", txn_date: "2026-12-20" });
    await del();
    expect([dialog(), sent.map(([to]) => to), at(form(0), "card_id", "txn_date")]).toEqual([undefined, ["DELETE /transactions/t1"], ["C", "2026-12-20"]]);
  });
});

describe("what counts as an edit to ask about (main.ts)", () => {
  it("not the choices that stay by themselves: the card and the date of each form", async () => {
    await draw();
    expect(now().querySelectorAll("[data-stays]").map((x) => x.name)).toEqual(["card_id", "txn_date", "card_id", "payment_date"]);
    expect(mainSrc).toContain('dirty.note(e, !!on?.closest?.("form, .import-panel") && !on.matches("[data-stays]"));');
  });
});
