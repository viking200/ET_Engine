/// <reference types="vite/client" />
// What the pages say of data that is not the usual: lists longer than one answer, an update that failed and left its tables empty, cap
// periods that are over, a file that is too long. Drawn for real, on a stand-in for a page (fakeDom.ts), from a stand-in for the server
// that answers as the real one does: 1,000 rows at most from an offset on, its run in every envelope, and not a word when there are more.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import bronzeSrc from "../../src/cc_engine/bronze.py?raw";
import { AGAIN_NOTE, REFERENCE_NOTE } from "./csvImport";
import { CLEARED_NOTE } from "./cycleView";
import { type FakeElement, type FakePage, fakePage } from "./fakeDom";
import { createHealthFeed } from "./healthCard";
import { createReads, READS } from "./pageReads";
import { createShape } from "./pageShape";
import { REFUND_NOTE, UNLINKED_NOTE } from "./refund";
import { inBold, placeOf } from "./sourceTestUtil";
import type { Ctx } from "./state";
import { OFFER_FROM, SLICES } from "./tour";

type Row = Record<string, unknown>;
interface Db { status: string | null; cards: Row[]; cycles: Row[]; emi: Row[]; transactions: Row[]; ledger: Row[]; caps: Row[]; merchants: Row[]; rules: Row[]; mappings: Row[]; checks: Row[]; config: Row[]; refused: Row[]; plan: Row }

const settle = (): Promise<void> => new Promise((go) => { setTimeout(go, 0); });
let page: FakePage, db: Db, asked: string[], sent: Row[], hold: ((path: string, answer: () => void) => boolean) | null, onRun: () => void;

/** GET /users/u1/… and what a page writes here: POST /pipeline/run, and the merchants with a category. */
async function answer(url: string, init?: RequestInit): Promise<Response> {
  const u = new URL(url), path = u.pathname.replace("/users/u1", ""), q = u.searchParams, method = init?.method ?? "GET";
  asked.push(`${method} ${path}${u.search}`);
  if (hold) await new Promise<void>((go) => { if (!hold!(`${path}${u.search}`, go)) go(); });
  const run = db.status && { run_id: "r1", status: db.status, started_at: "2026-12-28T10:00:00", finished_at: db.status === "RUNNING" ? null : "2026-12-28T10:00:05", error_message: db.status === "FAILED" ? "RuntimeError: the reward step failed" : null };
  const list = (rows: Row[]): Response => {
    const some = rows.filter((r) => ["card_id", "txn_type", "txn_id", "entry_type"].every((k) => !q.get(k) || r[k] === q.get(k))), from = Number(q.get("offset") ?? 0), data = some.slice(from, from + Math.min(Number(q.get("limit") ?? 500), 1000));
    return Response.json({ user_id: "u1", run, dq_failed: false, failing_checks: [], warnings: [], count: data.length, data });
  };
  if (method === "POST" && path === "/pipeline/run") { onRun(); return Response.json({ run_id: "r2", status: db.status }, { status: db.status === "FAILED" ? 500 : 200 }); }
  if (method !== "GET" && path.startsWith("/merchant-map")) {
    const id = path.split("/")[2], body = init?.body ? (JSON.parse(String(init.body)) as Row) : null, mapping = body && { ...body, user_id: "u1" };
    sent.push({ [`${method} ${path}`]: body });
    db.mappings = [...db.mappings.filter((m) => m.map_id !== (id ?? body!.map_id)), ...(mapping ? [mapping] : [])];
    onRun();
    const pipeline = db.status === "FAILED" ? { run_id: "r2", status: "FAILED", error: "RuntimeError: the reward step failed", as_of: null, rows: null, dq_results: [] } : null;
    return Response.json(mapping ? { mapping, lint_warnings: [], pipeline } : { deleted: id, pipeline }, { status: method === "POST" ? 201 : 200 });
  }
  switch (path) {
    case "/cards": return Response.json(db.cards);
    case "/cards/one": return Response.json(db.cards[0]);
    case "/reward-rules": return Response.json(db.rules);
    case "/merchant-map": return Response.json(db.mappings);
    case "/merchants": return Response.json(db.merchants);
    case "/config-checks": return Response.json(db.config);
    case "/mcc-mismatches": return Response.json([]);
    case "/quarantine": return list(db.refused);
    case "/budget-plan": return Response.json(db.plan);
    case "/gold/cycle-summary": return list(db.cycles);
    case "/silver/emi-schedules": return list(db.emi);
    case "/silver/transactions": return list(db.transactions);
    case "/gold/reward-ledger": return list(db.ledger);
    case "/gold/cap-usage": return list(db.caps);
    case "/gold/dq-results": return list(db.checks);
    default: throw new Error(`nobody answers ${path}`);
  }
}

beforeEach(() => {
  page = fakePage();
  db = { status: "SUCCESS", cards: [], cycles: [], emi: [], transactions: [], ledger: [], caps: [], merchants: [], rules: [], mappings: [], checks: [], config: [], refused: [], plan: {} };
  asked = []; sent = []; told = []; hold = null; onRun = () => undefined;
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-28T10:00:00") });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal("MutationObserver", class { observe(): void { /* a notice stays where it is put */ } });
  vi.stubGlobal("fetch", vi.fn(answer));
});
afterEach(async () => { // what a page still has on its way comes while there is a page
  for (let i = 0; i < 6; i++) await settle();
  vi.useRealTimers(); vi.unstubAllGlobals();
});

type Route = "overview" | "transactions" | "rewards" | "budget" | "setup" | "health" | "quarantine";
/** What was said of each save: the acknowledgement, how its update went, and any remark. */
let told: unknown[] = [];
/** The page of this route, whole, drawn from what the server says now. `refresh` draws it once more, and so does a save: with the same `desk`. */
async function open(route: Route, desk = new Map<string, unknown>()): Promise<FakeElement> {
  const [o, t, r, b, s, d, q] = await Promise.all([import("./pages/overview"), import("./pages/transactions"), import("./pages/rewards"), import("./pages/budget"), import("./pages/setup"), import("./pages/dq"), import("./pages/quarantine")]);
  const render = { overview: o.renderOverview, transactions: t.renderTransactions, rewards: r.renderRewards, budget: b.renderBudget, setup: s.renderSetup, health: d.renderDq, quarantine: q.renderQuarantine }[route], parts: Promise<unknown>[] = [];
  const now = createReads("u1", READS).drawing(true, () => undefined), feed = createHealthFeed({ dqResults: () => now.read("update"), mccMismatches: () => now.read("mcc"), configChecks: () => now.read("checks") });
  const ctx = { user: { user_id: "u1", display_name: "U" }, desk, shape: createShape("u1", () => 1280, { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }), read: now.read, confirmed: now.confirmed,
    health: () => feed.read("u1"), later: (p: Promise<unknown>) => { parts.push(p); }, go: () => undefined, refresh: async () => { await open(route, desk); },
    afterWrite: async (what: string, run: { status?: string } | null, note?: { lines: string[] } | null) => { told.push([what, run?.status ?? null, ...(note?.lines ?? [])]); await open(route, desk); } } as unknown as Ctx;
  const el = (await render(ctx)) as unknown as FakeElement;
  page.body.replaceChildren(el);
  if (!hold) await Promise.all(parts);
  await settle();
  return el;
}
const words = (el: FakeElement): string => el.textContent.replace(/\s+/g, " ");
const button = (el: FakeElement, text: string): FakeElement | undefined => el.querySelectorAll("button").find((b) => b.textContent === text);
const box = (el: FakeElement, name: string): FakeElement => el.querySelectorAll("select, input").find((x) => x.name === name)!;
const set = (el: FakeElement, name: string, value: string): void => { const b = box(el, name); b.value = value; b.fire("change"); };
const options = (el: FakeElement): string[] => el.querySelectorAll("option").map((x) => x.textContent);

// --- data ------------------------------------------------------------------------------------------------------------
const card = (card_id: string, display_name: string): Row => ({ card_id, display_name, is_active: true, reward_unit: "CASHBACK", emi: { allowed_tenures_months: [12] } });
const month = (n: number): string => `${2018 + Math.floor((n + 1) / 12)}-${String(((n + 1) % 12) + 1).padStart(2, "0")}`; // 0 is Feb 2018
/** `n` cycles of a card, one a month, all paid but the last, which is overdue by ₹5,000. */
const cyclesOf = (card_id: string, n: number): Row[] => Array.from({ length: n }, (_, i) => {
  const key = month(i), last = i === n - 1, owed = last ? 500_000 : 0;
  return { card_id, billing_cycle: key, cycle_start_date: `${key}-01`, cycle_end_date: `${key}-28`, due_date: last ? "2026-12-20" : `${key}-28`, as_of_date: "2026-12-28", cycle_status: last ? "BILLED" : "CLEARED", payment_status: last ? "UNPAID" : "PAID",
    billed_paise: owed, outstanding_paise: owed, amount_due_paise: owed, opening_balance_paise: 0, closing_balance_paise: owed, refunds_paise: 0, payments_paise: 0, purchases_paise: owed, emi_installments_paise: 0, fees_paise: 0,
    credit_limit_paise: null, available_credit_paise: null, emi_outstanding_principal_paise: 0, net_rewards_paise: 0, net_reward_units: 0 };
});
const day = (n: number): string => new Date(Date.UTC(2026, 11, 28) - n * 86_400_000).toISOString().slice(0, 10); // `n` days ago
const purchase = (card_id: string, n: number, merchant = `Tea Stall ${n}`): Row => ({ txn_id: `${card_id}-${n}`, card_id, txn_date: day(n), billing_cycle: "2026-12", merchant_raw: merchant, merchant_key: merchant.toUpperCase(), category: "OTHER", description: null,
  txn_type: "PURCHASE", amount_paise: 12_000, source_txn_ref: `ref-${card_id}-${n}`, is_emi_converted: false, is_unlinked_refund: false, refund_count: 0, refunded_paise: 0, refundable_paise: 12_000, emi_installments_posted: null });

describe("more than one answer holds (Overview)", () => {
  it("the last of ten cards with a long history is not called paid when it owes", async () => {
    const ids = [..."abcdefghij"].map((c) => `${c}-card`);
    db.cards = ids.map((id) => card(id, id === "j-card" ? "Zen Cashback" : `Card ${id[0]}`));
    db.cycles = ids.flatMap((id) => cyclesOf(id, 106)); // 1,060, in the order the server has them: the newest of the last card come last
    const el = await open("overview"), heroes = el.querySelectorAll(".hero").map(words);
    expect(heroes).toHaveLength(10);
    expect(heroes.at(-1)).toMatch(/^Zen CashbackAmount due₹5,000\.00Overdue since 20 Dec 2026/);
    for (const hero of heroes) expect(hero).not.toContain("All statements paid");
    expect(asked.filter((a) => a.includes("cycle-summary"))).toEqual(["GET /gold/cycle-summary?limit=1000&offset=0", "GET /gold/cycle-summary?limit=1000&offset=1000"]);
  });

  it("the EMI list counts and names every instalment, also those of the last card", async () => {
    db.cards = [card("a", "Alpha"), card("z", "Zeta")];
    db.cycles = [...cyclesOf("a", 3), ...cyclesOf("z", 3)];
    const plan = (card_id: string, k: number): Row[] => Array.from({ length: 12 }, (_, i) => ({ emi_id: `${card_id}${k}`, txn_id: `t${k}`, card_id, installment_no: i + 1, tenure_months: 12, billing_cycle: "2026-11", monthly_installment_paise: 100, remaining_principal_paise: 0, is_posted: i < 6, posts_on: "2027-01-01" }));
    db.emi = [...Array.from({ length: 84 }, (_, k) => plan("a", k)).flat(), ...plan("z", 0)]; // 1,020
    const el = await open("overview"), list = el.querySelectorAll("details").find((d) => words(d).startsWith("EMI instalments"))!;
    expect(words(list.querySelector("summary")!)).toBe("EMI instalments (510 billed, 510 upcoming)");
    expect(new Set(list.querySelectorAll("tr").slice(1).map((tr) => tr.children[0]!.textContent))).toEqual(new Set(["Alpha", "Zeta"]));
  });
});

describe("a refund of an older purchase (Transactions)", () => {
  /** The form set to a refund on a card, dated `date`. */
  async function refund(date: string): Promise<FakeElement> {
    const el = await open("transactions");
    set(el, "txn_type", "REFUND");
    box(el, "txn_date").value = date; box(el, "txn_date").fire("change");
    await settle(); await settle();
    return el;
  }
  beforeEach(() => { db.cards = [card("one", "Everyday"), card("two", "Second")]; });

  it("the 61st purchase of a card can be refunded, and nobody is told that there is none", async () => {
    db.transactions = [...Array.from({ length: 60 }, (_, i) => purchase("one", i + 1)), purchase("one", 80, "Sofa Shop")];
    const el = await refund("2026-10-20"), pick = box(el, "ref_txn_id");
    expect(options(pick)).toEqual(["Choose the original purchase", "09 Oct 2026 · Sofa Shop · ₹120.00"]);
    expect([pick.disabled, box(el, "amount").disabled, button(el, "Add transaction")!.disabled]).toEqual([false, false, false]);
    expect(options(pick).join()).not.toContain("No purchases");
  });

  it("all of them are asked for, past the 1,000 of one answer", async () => {
    db.transactions = Array.from({ length: 1003 }, (_, i) => purchase("one", i));
    const el = await refund("2026-12-28");
    expect(options(box(el, "ref_txn_id"))).toHaveLength(1 + 1003);
    expect(asked.filter((a) => a.includes("txn_type=PURCHASE"))).toEqual([0, 1000].map((offset) => `GET /silver/transactions?card_id=one&txn_type=PURCHASE&limit=1000&offset=${offset}`)); // kept for this drawing: another date asks nobody
  });

  it("where there really is none it still says so, and keeps the form shut", async () => {
    db.transactions = [purchase("one", 5)];
    const el = await refund("2026-10-20");
    expect([options(box(el, "ref_txn_id")), box(el, "amount").disabled]).toEqual([["No purchases on or before this date"], true]);
  });

  it("the many of one card that come after the few of the next do not take their place", async () => {
    db.transactions = [purchase("one", 3, "Slow Shop"), purchase("two", 4, "Quick Shop")];
    const el = await open("transactions"), waiting: [string, () => void][] = [];
    hold = (path, go) => { if (!path.includes("txn_type=PURCHASE")) return false; waiting.push([path, go]); return true; };
    set(el, "txn_type", "REFUND"); await settle();
    set(el, "card_id", "two"); await settle();
    const let_ = async (one: string): Promise<void> => { waiting.find(([path]) => path.includes(`card_id=${one}`))![1](); for (let i = 0; i < 4; i++) await settle(); };
    await let_("two");
    expect(options(box(el, "ref_txn_id"))[1]).toContain("Quick Shop");
    await let_("one");
    expect(options(box(el, "ref_txn_id")).slice(1)).toEqual(["24 Dec 2026 · Quick Shop · ₹120.00"]);
  });

  it("purchases that cannot be loaded are not called none, and lock nothing", async () => {
    db.transactions = [purchase("one", 5)];
    const el = await open("transactions");
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { if (url.includes("txn_type=PURCHASE") && url.includes("offset=0")) throw new TypeError("Failed to fetch"); return answer(url, init); }));
    set(el, "txn_type", "REFUND"); await settle(); await settle();
    expect([options(box(el, "ref_txn_id")), box(el, "amount").disabled]).toEqual([["Purchases could not be loaded. Change the date or card to try again."], false]);
  });
});

describe("after an update that failed", () => {
  const FAILED = ["FAILED", "RUNNING"]; // the second one was cut off
  /** The notice that went up last. Drawing the page takes it off the stand-in, so it is read where it was put. */
  let notices: string[] = [];
  const notice = (): string | undefined => notices.at(-1);
  beforeEach(() => {
    db.cards = [card("one", "Everyday")];
    notices = [];
    const append = page.body.append.bind(page.body);
    page.body.append = (...nodes) => { append(...nodes); for (const n of nodes) if (typeof n !== "string" && (n as FakeElement).className === "toasts") notices.push(words((n as FakeElement).children.at(-1)!).replace("×", "")); };
  });

  it.each(FAILED)("%s, statements gone: Overview does not say that there are none yet", async (status) => {
    db.status = status;
    const el = await open("overview");
    expect(words(el)).toContain("Your statements cannot be shown, because the last update failed. Press “Try again” above.");
    expect(words(el)).not.toMatch(/No statements yet|Add a transaction/);
    expect(button(el, "Add transactions")).toBeUndefined();
  });

  it.each(FAILED)("%s, statements still there: they are shown as they are (the callout above says that they may be old)", async (status) => {
    db.status = status; db.cycles = cyclesOf("one", 3);
    expect(words(await open("overview"))).toMatch(/^EverydayAmount due₹5,000\.00/);
  });

  it.each(FAILED)("%s, rewards gone: Rewards claims neither ₹0.00 nor that no cap was used", async (status) => {
    db.status = status;
    expect(words(await open("rewards"))).toBe("Your rewards cannot be shown, because the last update failed. Press “Try again” above.");
  });

  it.each(FAILED)("%s, transactions gone: neither the history nor the refund picker says that there are none", async (status) => {
    db.status = status;
    const el = await open("transactions");
    expect(words(el.querySelector(".history")!)).toBe("Your transactions cannot be listed, because the last update failed. Press “Try again” above.");
    set(el, "txn_type", "REFUND"); await settle(); await settle();
    expect([options(box(el, "ref_txn_id")), box(el, "amount").disabled]).toEqual([["Your purchases cannot be listed until an update works."], false]);
  });

  it("transactions there but their rewards gone: View Details does not say that a purchase earned nothing", async () => {
    const reward = async (status: string): Promise<string> => {
      db.status = status; db.transactions = [purchase("one", 3)];
      const el = await open("transactions");
      expect(el.querySelectorAll(".txn-name").map((n) => n.textContent)).toEqual(["Tea Stall 3"]);
      el.querySelector(".kebab-btn")!.click();
      el.querySelectorAll(".menu-item").find((b) => b.textContent === "View Details")!.click();
      return words(page.body.querySelectorAll("dialog").at(-1)!.querySelectorAll(".slip-cell").find((c) => words(c).startsWith("Reward status"))!);
    };
    expect([await reward("FAILED"), await reward("SUCCESS")]).toEqual(["Reward statusThe rewards could not be loaded", "Reward statusNo reward for this transaction"]);
  });

  it("where nothing failed, a new profile is told that there is nothing yet, as before", async () => {
    for (const status of [null, "SUCCESS", "WARN", "DQ_FAILED"]) {
      db.status = status;
      expect(words(await open("overview")), String(status)).toContain("No statements yet. Add a transaction or import a CSV.");
      expect(words((await open("transactions")).querySelector(".history")!)).toBe("No transactions yet. Add one above or import a statement.");
      expect(words(await open("rewards"))).toMatch(/₹0\.00.*No capped rewards yet.*No ledger entries match\./);
    }
  });

  it("System Health says when it was tried, that figures may be missing, and why; a page without a callout has the button itself", async () => {
    db.status = "FAILED";
    const el = await open("health"), text = words(el);
    expect(text).toContain("Your figures could not be updated. Statements and rewards may be missing or out of date until an update works. Nothing you saved before is lost.");
    expect(text).toMatch(/Last tried 28 Dec 2026.*How to fix: Try again\. If it keeps failing, share the error details below when reporting it\..*Error details/);
    expect(text).not.toMatch(/Every check passed|Updated 28/);
    db.status = "RUNNING";
    expect(words(await open("health"))).toMatch(/Update failed.*How to fix: Try again\.Try again/); // there are no details of one that was cut off
  });

  it("its Try again works everything out anew, and the page is drawn from that", async () => {
    db.status = "FAILED";
    const el = await open("health");
    onRun = () => { db.status = "SUCCESS"; };
    button(el, "Try again")!.click();
    for (let i = 0; i < 8; i++) await settle();
    expect(asked.filter((a) => a.startsWith("POST"))).toEqual(["POST /pipeline/run"]);
    const now = page.body.querySelector(".health-page")!;
    expect([words(now).includes("✓ Every check passed."), !!button(now, "Try again"), notice()]).toEqual([true, false, "Your figures are up to date again."]);
  });

  it("one that fails again says so, and the button is there for the next go", async () => {
    db.status = "FAILED";
    const el = await open("health");
    button(el, "Try again")!.click();
    for (let i = 0; i < 8; i++) await settle();
    expect([notice(), button(page.body, "Try again")!.disabled]).toEqual(["The update failed again.Details are in System Health.", false]);
  });
});

describe("caps of a period that is over (Rewards)", () => {
  const cap = (card_id: string, cap_window_key: string, used: number): Row => ({ card_id, cap_group: `${card_id}-dine`, cap_window_type: "CYCLE", cap_window_key, cap_amount_paise: 50_000, accrued_paise: used, clawed_back_paise: 0, used_paise: used, remaining_paise: 50_000 - used, rule_names: ["Dining 5%"], merchants: [], categories: ["DINING"] });
  const cycle = (card_id: string, billing_cycle: string, cycle_end_date: string): Row => ({ card_id, billing_cycle, cycle_end_date });
  const rows = (el: FakeElement, list: string): [string, string][] => el.querySelectorAll(`.${list} .cap`).map((li) => [li.className, words(li)]);
  const tile = (el: FakeElement): string => words(el.querySelectorAll(".rw-tile")[1]!);
  beforeEach(() => {
    db.cards = [card("a", "Axis"), card("i", "Indigo")];
    db.cycles = [cycle("a", "2026-12", "2026-12-31"), cycle("i", "2026-10", "2026-11-24"), cycle("i", "2026-11", "2026-12-24"), cycle("i", "2026-12", "2027-01-24")];
    db.caps = [cap("a", "2026-12", 40_000), cap("i", "2026-10", 50_000), cap("i", "2026-11", 50_000)];
  });

  it("one that was used up says that it has ended, not that the cap is reached now; the ones before it are quiet too", async () => {
    const el = await open("rewards");
    expect(rows(el, "latest")).toEqual([["cap tone-due", "Dec 2026Per billing cycleAxisDining 5%80%₹400.00 of ₹500.00₹100.00 leftNear cap"], ["cap ended", "Nov 2026Per billing cycleIndigoDining 5%100%₹500.00 of ₹500.00₹0.00 unusedEnded"]]);
    expect(rows(el, "older")).toEqual([["cap ended", "Oct 2026Per billing cycleIndigoDining 5%100%₹500.00 of ₹500.00₹0.00 unused"]]);
    expect(words(el.querySelector(".cap-legend")!)).toMatch(/^The last period each cap was used in\..*Ended: nothing used since$/);
    expect(words(el)).not.toContain("Cap reached");
  });

  it("nor is it the fullest at the top", async () => {
    expect(tile(await open("rewards"))).toBe("Cap used80%Axis, Dec 2026 · Near cap");
    db.caps = db.caps.slice(1);
    expect(tile(await open("rewards"))).toBe("Cap used—Nothing used in the current period");
    db.caps = [];
    expect(tile(await open("rewards"))).toBe("Cap used—No capped rewards yet");
  });

  it("while its cycle runs a full cap is as loud as before, and the legend says nothing of ended ones", async () => {
    vi.setSystemTime(new Date("2026-12-24T23:00:00"));
    const el = await open("rewards");
    expect(rows(el, "latest")[1]).toEqual(["cap tone-late", "Nov 2026Per billing cycleIndigoDining 5%100%₹500.00 of ₹500.00₹0.00 leftCap reached"]);
    expect([tile(el), words(el.querySelector(".cap-legend")!).includes("Ended")]).toEqual(["Fullest of 2 current caps100%Indigo, Nov 2026 · Cap reached", false]);
  });

  it("without the statements the page is there all the same", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { if (url.includes("cycle-summary")) throw new TypeError("Failed to fetch"); return answer(url, init); }));
    expect(rows(await open("rewards"), "latest").map(([cls]) => cls)).toEqual(["cap tone-due", "cap tone-late"]);
  });
});

describe("a file with more rows than one import takes (Transactions)", () => {
  /** What stands under the file box once a file with `n` rows was chosen. */
  async function choose(n: number): Promise<{ el: FakeElement; body: FakeElement }> {
    db.cards = [card("one", "Everyday")];
    const el = await open("transactions");
    button(el, "Import CSV")!.click();
    const file = el.querySelectorAll("input").find((x) => x.type === "file")! as FakeElement & { files: File[] };
    file.files = [new File([["Date,Merchant,Debit", ...Array.from({ length: n }, (_, i) => `05/01/2026,Shop ${i},10.00`)].join("\n")], "year.csv")];
    file.fire("change");
    for (let i = 0; i < 4; i++) await settle();
    return { el, body: el.querySelector(".import-body")! };
  }

  it("the limit is beside the box, and is the server's own", async () => {
    const { el } = await choose(1);
    expect(words(el.querySelector(".import-panel")!)).toContain("Max 5 MB and 1,000 rows. Split a longer statement into several files.");
    expect(/^DEFAULT_MAX_ROWS = (\d+)/m.exec(bronzeSrc)![1]).toBe("1000");
  });

  it("is said first of all, before a row of it is corrected, and beside the button; the server still decides", async () => {
    const { body } = await choose(1001);
    expect([words(body.children[0]!), body.children[0]!.getAttribute("role")]).toEqual(["This file has 1,001 rows. One import takes at most 1,000.Split it into smaller files before you correct anything below.", "status"]);
    expect(words(body.querySelector(".import-summary")!)).toBe("1,001 ready · more than the 1,000 that one import takes");
    expect(button(body, "Import 1,001 rows")!.disabled).toBe(false);
  });

  it("is not mentioned for a file that fits", async () => {
    const { body } = await choose(1000);
    expect([body.querySelector(".banner"), words(body.querySelector(".import-summary")!), !!button(body, "Import 1,000 rows")]).toEqual([null, "1,000 ready", true]);
  });
});

describe("a file as it is heard (Transactions)", () => {
  const LINES = ["Date,Merchant,Debit,Credit", "05/01/2026,Swiggy,450.00,", "07/01/2026,Croma,oops,", "09/01/2026,,120.00,", "11/01/2026,Amazon,,300.00"];
  /** The import panel, open, and a way to choose a file with these lines. */
  async function panel(): Promise<{ el: FakeElement; said: FakeElement; choose(lines: string[]): Promise<void> }> {
    db.cards = [card("one", "Everyday")];
    const el = await open("transactions");
    button(el, "Import CSV")!.click();
    const file = el.querySelectorAll("input").find((x) => x.type === "file")! as FakeElement & { files: File[] };
    return { el, said: el.querySelector(".import-summary")!, async choose(lines) { file.files = [new File([lines.join("\n")], "a.csv")]; file.fire("change"); for (let i = 0; i < 4; i++) await settle(); } };
  }

  it("what came of it is said in a line that was there before the file, so that it is read out; it stays, and is there once", async () => {
    const { el, said, choose } = await panel();
    expect([said.getAttribute("role"), said.textContent, el.querySelector(".import-body")!.children.length]).toEqual(["status", "", 1]);
    await choose(LINES);
    expect([words(said), said.isConnected, el.querySelectorAll(".import-summary").length]).toEqual(["2 ready · 2 need attention (left out unless fixed)", true, 1]);
    await choose(LINES.slice(0, 2)); // another file
    expect([words(said), said.isConnected]).toEqual(["1 ready", true]);
  });

  it("it is said again when a correction changes it, and not when it does not", async () => {
    const { el, said, choose } = await panel();
    await choose(LINES);
    const set_ = vi.spyOn(said, "replaceChildren"), row = (): FakeElement => el.querySelectorAll(".flag-row")[0]!, amount = (value: string): void => { const b = box(row(), "amount"); b.value = value; b.fire("change"); };
    amount("nonsense");
    expect([set_.mock.calls.length, words(said)]).toEqual([0, "2 ready · 2 need attention (left out unless fixed)"]);
    amount("99.50");
    expect([set_.mock.calls.length, words(said)]).toEqual([1, "3 ready · 1 need attention (left out unless fixed)"]);
  });

  it("the boxes of every row are called the same, so each row is a group with a name", async () => {
    const { el, choose } = await panel();
    await choose(LINES);
    expect(el.querySelectorAll(".flag-row").map((r) => [r.getAttribute("role"), r.getAttribute("aria-label")])).toEqual([["group", "Line 3, Croma"], ["group", "Line 5, Amazon"]]);
    expect(el.querySelectorAll("table").map((t) => t.getAttribute("aria-label"))).toContain("Rows that are ready");
  });

  it("columns that are missing are said at once, and nothing of rows that could not be read yet", async () => {
    const { el, said, choose } = await panel();
    await choose(["Date,Merchant,Paid", "05/01/2026,Swiggy,450.00"]);
    const why = el.querySelector(".import-body")!.querySelectorAll("p").find((p) => p.getAttribute("role") === "alert")!;
    expect([words(why), said.textContent]).toEqual(["Could not find an Amount (or Debit / Credit) column. Match the columns below.", ""]);
    set(el, "col_2", "amount");
    expect([why.getAttribute("role"), words(said)]).toEqual([null, "1 ready"]); // matched by hand: from then on the line says it
  });

  it("the two forms of the page have a box for the card and one for the amount each, so they have a name each", async () => {
    const { el } = await panel();
    expect(el.querySelectorAll("form").map((f) => el.querySelector(`#${f.getAttribute("aria-labelledby")}`)!.textContent)).toEqual(["Add a transaction", "Record a card payment"]);
  });
});

describe("a choice on Rewards as it is heard", () => {
  const cap = (card_id: string, key: string): Row => ({ card_id, cap_group: `${card_id}-dine`, cap_window_type: "MONTH", cap_window_key: key, cap_amount_paise: 50_000, accrued_paise: 1000, clawed_back_paise: 0, used_paise: 1000, remaining_paise: 49_000, rule_names: ["Dining 5%"], merchants: [], categories: ["DINING"] });
  const entry = (n: number, card_id: string, units: number): Row => ({ ledger_id: `l${n}`, txn_id: `t${n}`, card_id, txn_date: day(n), entry_type: "ACCRUAL", merchant: `SHOP ${n}`, rule_name: "Dining 5%", mcc_code: null, signed_reward_units: units, cap_status: "APPLIED", settlement_status: "SETTLED" });
  const bars = (el: FakeElement): FakeElement[] => el.querySelectorAll(".rw-filters");
  /** The line of a filter bar: right after it. */
  const said = (el: FakeElement, n: number): FakeElement => { const bar = bars(el)[n]!, all = bar.parentElement!.children; return all[all.indexOf(bar) + 1]!; };
  beforeEach(() => {
    db.cards = [card("a", "Axis"), card("i", "Indigo")];
    db.caps = [cap("a", "2026-12"), cap("a", "2026-11"), cap("i", "2026-12")];
    db.ledger = [...Array.from({ length: 30 }, (_, i) => entry(i, "a", 100)), ...Array.from({ length: 27 }, (_, i) => entry(100 + i, "a", 0)), entry(200, "i", 50)];
  });

  it("both bars have a box called Card, so each is a group with a name", async () => {
    const el = await open("rewards");
    expect(bars(el).map((b) => [b.getAttribute("role"), b.getAttribute("aria-label"), b.querySelectorAll("select").map((s) => s.getAttribute("aria-label")).includes("Card")])).toEqual([["group", "Filter the caps", true], ["group", "Filter the reward ledger", true]]);
  });

  it("the caps: how many are left, from a line that stays; that none is, for everyone to see", async () => {
    const el = await open("rewards"), line = said(el, 0);
    expect([line.getAttribute("role"), line.textContent, line.className]).toEqual(["status", "2 caps, 1 older period", "sr-only"]);
    set(el, "cap_card_id", "i");
    expect([said(el, 0) === line, line.textContent]).toEqual([true, "1 cap"]);
    set(el, "cap_window", "MONTH|2026-11");
    expect([line.textContent, line.className, el.querySelectorAll(".cap").length, words(el).split("No caps match.").length - 1]).toEqual(["No caps match.", "muted", 0, 1]);
  });

  it("the ledger: how many entries there are, also when it is the same number as before; the list has its own “Showing…”", async () => {
    const el = await open("rewards"), line = said(el, 1);
    expect([line.textContent, line.className]).toEqual(["31 entries with a reward, 27 at zero", "sr-only"]);
    const heard: string[] = [], say = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(line), "textContent")!;
    Object.defineProperty(line, "textContent", { configurable: true, get: () => say.get!.call(line) as string, set: (s: string) => { heard.push(s); say.set!.call(line, s); } });
    for (const id of ["i", "", "i"]) { set(el, "card", id); for (let i = 0; i < 3; i++) await settle(); }
    expect(heard).toEqual(["", "1 entry with a reward, 0 at zero", "", "31 entries with a reward, 27 at zero", "", "1 entry with a reward, 0 at zero"]);
    set(el, "type", "CLAWBACK"); for (let i = 0; i < 3; i++) await settle();
    expect([line.textContent, line.className, words(el).split("No ledger entries match.").length - 1]).toEqual(["No ledger entries match.", "muted", 1]);
  });

  it("“Show more” is there twice once the zero-reward entries are unfolded: each is described by the list it belongs to", async () => {
    const el = await open("rewards"), more = el.querySelectorAll("button").filter((b) => b.textContent === "Show more");
    expect(more.map((b) => el.querySelector(`#${b.getAttribute("aria-describedby")}`)!.getAttribute("aria-label"))).toEqual(["Reward entries, newest first", "Entries with zero rewards, newest first"]);
  });
});

const merchant = (name: string, category: string, source: string): Row => ({ name, category, entry_text: name, uses: 1, last_used: null, source, mcc_codes: [] });
/** A merchant with a category, as the server keeps it. */
const mapping = (map_id: string, match_kind: string, merchant_pattern: string, category: string, o: Row = {}): Row => ({ user_id: "u1", map_id, match_kind, merchant_pattern, canonical_merchant: merchant_pattern, category, mcc_code: null, priority: 10, is_active: true, ...o });
const type = (el: FakeElement, name: string, value: string): void => { const b = box(el, name); b.value = value; b.fire("input"); };
/** What a merchant's entry applies to: one of three that are all there to see. */
const kinds = (d: FakeElement): FakeElement[] => d.querySelectorAll("input").filter((x) => x.name === "match_kind");
const kindOf = (d: FakeElement): string => kinds(d).filter((x) => x.checked).map((x) => x.value).join();
const setKind = (d: FakeElement, value: string): void => { for (const k of kinds(d)) k.checked = k.value === value; const on = kinds(d).find((k) => k.checked)!; on.fire("input"); on.fire("change"); };
/** Ticks that the new category in the box is to be made, as it is asked once the box is left. */
const makeIt = (d: FakeElement): string => { d.querySelector("form")!.fire("change"); const b = box(d, "make_category"); b.checked = true; b.fire("change"); return words(b.parentElement!); };
/** The dialog on top, if there is one. */
const dialog = (): FakeElement | undefined => page.body.querySelectorAll("dialog").at(-1);
/** Presses Save and waits until the dialog has gone and the page is drawn anew. */
const save = async (): Promise<FakeElement> => { dialog()!.querySelector("form")!.fire("submit"); await new Promise((go) => { setTimeout(go, 260); }); for (let i = 0; i < 6; i++) await settle(); return page.body.children[0]!; };
const action = async (el: FakeElement, row: number, what: string): Promise<void> => { el.querySelectorAll(".kebab")[row]!.querySelectorAll(".menu-item").find((b) => b.textContent === what)!.click(); for (let i = 0; i < 4; i++) await settle(); };

describe("the category a purchase will have (Transactions)", () => {
  const said = async (text: string): Promise<string> => {
    db.cards = [card("one", "Everyday")];
    db.merchants = [merchant("Swiggy", "DINING", "HISTORY"), merchant("Corner Shop", "OTHER", "HISTORY"), merchant("ZOMATO", "DINING", "MAPPING"), merchant("Amazon", "", "RULE")];
    db.mappings = [mapping("z", "PREFIX", "ZOMATO", "DINING")];
    const el = await open("transactions");
    type(el, "merchant", text);
    return box(el, "merchant").closest(".field")!.querySelectorAll(".hint")[0]!.textContent;
  };

  it("is promised only where the server is sure to give it: a merchant's own category does, a reward rule and an earlier import do not", async () => {
    expect(await said("Somewhere New")).toBe("New merchant · category Other");
    expect(await said("Swiggy")).toBe("Known merchant · category Other");
    expect(await said("Zomato")).toBe("Known merchant · category Dining");
    expect(await said("Zomato Gold")).toBe("Counts as Zomato · category Dining");
    expect(await said("Amazon")).toBe("In your reward rules · category Other");
    expect(await said("  ")).toBe("");
  });

  it("stands beside each merchant in the list too, not what earlier purchases there came with", async () => {
    await said("");
    box(page.body, "merchant").focus();
    expect(page.body.querySelectorAll(".combo-opt").map((o) => o.children.map((x) => x.textContent))).toEqual([["Swiggy", "OTHER"], ["Corner Shop", "OTHER"], ["Zomato", "DINING"], ["Amazon", "Reward rule"]]);
  });

  it("is not spoken of for a card fee, which has none; it can be set for a purchase, once there is a merchant", async () => {
    await said("Swiggy");
    const el = page.body.children[0]!, field = box(el, "merchant").closest(".field")!, hint = field.querySelectorAll(".hint")[0]!, shown = (kind: string): boolean[] => { set(el, "txn_type", kind); return [!hint.hidden, !!button(field, "Set category…")]; };
    expect([shown("FEE"), shown("PURCHASE"), shown("REFUND")]).toEqual([[false, false], [true, true], [true, false]]);
    set(el, "txn_type", "PURCHASE"); type(el, "merchant", " ");
    expect(button(field, "Set category…")).toBeUndefined();
  });

  it("is not claimed when the merchants could not be read; they are asked for again when one is to be set", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { if (url.includes("merchant-map")) throw new TypeError("Failed to fetch"); return answer(url, init); }));
    expect(await said("Zomato")).toBe("Known merchant · its category could not be loaded");
    box(page.body, "merchant").focus();
    expect(page.body.querySelectorAll(".combo-opt").map((o) => o.children.slice(1).map((x) => x.textContent))).toEqual([[], [], [], ["Reward rule"]]);
    vi.stubGlobal("fetch", vi.fn(answer));
    button(page.body, "Set category…")!.click(); for (let i = 0; i < 4; i++) await settle();
    expect([box(dialog()!, "category").value, kindOf(dialog()!)]).toEqual(["Dining", "PREFIX"]); // the entry there is, not a second one
  });
});

describe("Set category… (Transactions)", () => {
  beforeEach(() => {
    db.cards = [card("one", "Everyday"), card("two", "Second")];
    db.rules = [{ rule_id: "r1", card_id: "one", rule_name: "Dining 5%", match_type: "CATEGORY", match_value: "DINING", is_active: true, is_excluded: false }];
    db.transactions = [purchase("one", 1, "Swiggy"), purchase("two", 2, "Swiggy Instamart"), purchase("one", 3, "Cola Shop"), { ...purchase("one", 4, "Swiggy"), txn_type: "REFUND" }];
  });
  const menus = (el: FakeElement): string[] => el.querySelectorAll(".kebab-list").map((m) => m.querySelectorAll(".menu-item").map((b) => b.textContent).join(" | "));

  it("is offered for what has a category and a merchant to go by: not for a payment, a fee, or a purchase without a name", async () => {
    db.transactions = [purchase("one", 1, "Swiggy"), { ...purchase("one", 2, "Swiggy"), txn_type: "REFUND" }, { ...purchase("one", 3, "Late fee"), txn_type: "FEE" }, { ...purchase("one", 4), merchant_raw: null, txn_type: "PAYMENT" }, { ...purchase("one", 5), merchant_raw: "  ", merchant_key: "UNKNOWN" }];
    const all = "View Details | Set category… | Delete…", none = "View Details | Delete…";
    expect(menus(await open("transactions"))).toEqual([all, all, none, none, none]);
  });

  it("says what a save does besides, and to which purchases, before anything is sent", async () => {
    await action(await open("transactions"), 0, "Set category…");
    const d = dialog()!, notice = d.querySelector(".banner")!;
    expect(words(d.querySelector("h3")!)).toBe("Set the category of Swiggy");
    expect([d.getAttribute("aria-labelledby"), d.getAttribute("aria-describedby"), notice.id]).toEqual(["setup-title", "setup-notice", "setup-notice"]); // read out as it opens: it cannot be tabbed to
    expect(words(notice)).toBe("This category applies to past and future purchases, on all your cards.Covers 1 past purchase: Swiggy.Rewards and caps are recalculated. A saved Budget Plotter draft may ask for its priorities again.");
    expect([kinds(d).map((k) => words(k.parentElement!)), box(d, "match_text"), button(d, "Save category")!.disabled]).toEqual([["Exactly this name", "Names that start with", "Names that contain"], undefined, true]);
    setKind(d, "CONTAINS");
    expect([box(d, "match_text").value, words(notice).includes("Covers 2 past purchases: Swiggy and Swiggy Instamart.")]).toEqual(["Swiggy", true]);
    type(d, "category", "Dining");
    expect([button(d, "Save category")!.disabled, words(d).includes("“Dining 5%” is for this category."), sent]).toEqual([false, true, []]);
  });

  it("saves it, says so, and the row has it on the page that is drawn from that", async () => {
    await action(await open("transactions"), 1, "Set category…");
    onRun = () => { db.transactions[1]!.category = "GROCERIES"; };
    type(dialog()!, "category", "groceries"); expect(makeIt(dialog()!)).toBe("Create “groceries” as a new category");
    const el = await save();
    expect(sent).toEqual([{ "POST /merchant-map": { map_id: "swiggy-instamart", match_kind: "EXACT", merchant_pattern: "SWIGGY INSTAMART", canonical_merchant: "SWIGGY INSTAMART", category: "GROCERIES", mcc_code: null, priority: 0, is_active: true } }]);
    expect([told, dialog(), el.querySelectorAll(".txn-tags").map(words)]).toEqual([[["The category of “Swiggy Instamart” is saved successfully.", null]], undefined, ["OTHER", "GROCERIES", "OTHER", "OTHER"]]);
  });

  const wait = (ms: number): Promise<void> => new Promise((go) => { setTimeout(go, ms); });
  const under = (what: string): string => dialog()!.querySelectorAll("small").filter((x) => x.id.startsWith(`setup-${what}-`) && !x.hidden).map((x) => x.textContent).join(" | ");
  const canSave = (): boolean => !button(dialog()!, "Save category")!.disabled;

  it("another merchant can be picked, and its name typed as the text: that is for that merchant, and nothing stands in the way", async () => {
    db.merchants = [merchant("Swiggy", "OTHER", "HISTORY"), merchant("Cola Shop", "OTHER", "HISTORY")];
    await action(await open("transactions"), 0, "Set category…");
    const d = dialog()!, name = box(d, "merchant_name");
    type(d, "category", "Snacks"); makeIt(d); setKind(d, "PREFIX");
    name.fire("click");
    name.closest(".combo")!.querySelectorAll(".combo-opt").find((o) => words(o) === "Cola Shop")!.fire("mousedown");
    expect([name.value, box(d, "match_text").value, canSave(), under("merchant")]).toEqual(["Cola Shop", "Swiggy", true, "Its purchases then count as “Cola Shop”."]); // the text stays what was typed
    type(d, "match_text", "cola"); await wait(750);
    expect([canSave(), under("match_text"), d.querySelectorAll("[aria-invalid]").length]).toEqual([true, "“Swiggy” does not start with that, so it stays Other.", 0]);
    expect(words(d.querySelector(".banner")!)).toContain("Covers 1 past purchase: Cola Shop.");
    await save();
    expect(sent.map((s) => Object.values(s)[0] as Row).map((b) => [b.match_kind, b.merchant_pattern, b.canonical_merchant, b.category])).toEqual([["PREFIX", "COLA", "COLA SHOP", "SNACKS"]]);
  });

  it("while a text is typed what is said stays, and Save too; a text that no purchase has is pointed out after it, in any letter case", async () => {
    await action(await open("transactions"), 0, "Set category…");
    const d = dialog()!, look = (): unknown[] => [under("match_text"), words(d.querySelector(".banner")!), canSave()];
    type(d, "category", "Dining"); setKind(d, "PREFIX"); await wait(750);
    const before = look();
    expect(before).toEqual(["Also covers Swiggy Instam….", expect.stringContaining("Covers 2 past purchases:"), true]);
    for (const part of ["s", "sw", "swi", "swig", "swigg", "swiggy", "swiggyy"]) { type(d, "match_text", part); expect(look(), part).toEqual(before); }
    await wait(750);
    expect(look()).toEqual(["“Swiggy” does not start with that, so it stays Other.", expect.stringContaining("Covers no past purchase yet."), true]);
    type(d, "match_text", "  sWiGGy "); d.querySelector("form")!.fire("change"); // left: that is a pause too
    expect(look()).toEqual(before);
    type(d, "match_text", " "); await wait(750);
    expect(canSave()).toBe(false); // no text at all covers nothing
  });

  it("its lists open when they are asked for, over the notice and not over another box", async () => {
    db.merchants = [merchant("Cola Shop", "OTHER", "HISTORY")];
    await action(await open("transactions"), 0, "Set category…");
    const d = dialog()!, lists = (): boolean[] => d.querySelectorAll(".combo-list").map((l) => !l.hidden);
    expect([d.querySelectorAll("select").length, d.querySelectorAll("input").map((x) => x.name)]).toEqual([0, [...Array(3).fill("match_kind"), "category", "merchant_name"]]); // the text comes second, when it is asked for
    setKind(d, "PREFIX");
    expect(d.querySelectorAll("input").map((x) => x.name)).toEqual([...Array(3).fill("match_kind"), "match_text", "category", "merchant_name"]);
    box(d, "merchant_name").focus();
    expect(lists()).toEqual([false, false]);
    box(d, "merchant_name").fire("click");
    expect(lists()).toEqual([false, true]);
    box(d, "merchant_name").fire("blur"); type(d, "category", "din");
    expect(lists()).toEqual([true, false]);
  });

  const options_ = (d: FakeElement, name: string): string[] => { box(d, name).fire("click"); const seen = box(d, name).closest(".combo")!.querySelectorAll(".combo-opt").map(words); box(d, name).fire("blur"); return seen; };
  const pickOf = (d: FakeElement, name: string, what: string): void => { box(d, name).fire("click"); box(d, name).closest(".combo")!.querySelectorAll(".combo-opt").find((o) => words(o) === what)!.fire("mousedown"); };
  it("a merchant that is picked or typed is in its own box only, and never among the categories", async () => {
    db.merchants = [merchant("Swiggy", "OTHER", "HISTORY"), merchant("Bookmyshow", "ENTERTAINMENT", "HISTORY"), merchant("Amazon", "", "RULE")];
    db.mappings = [mapping("old", "EXACT", "CINEMA", "DININGBOOKMYSHOW")]; // as it was saved once
    await action(await open("transactions"), 0, "Set category…");
    const d = dialog()!, both = (): string[] => ["category", "merchant_name"].map((n) => box(d, n).value), categories = ["Dining", "Entertainment", "Other"];
    expect(options_(d, "category")).toEqual(categories);
    pickOf(d, "category", "Dining"); pickOf(d, "merchant_name", "Bookmyshow");
    expect(both()).toEqual(["Dining", "Bookmyshow"]);
    type(d, "merchant_name", "Bookmyshow Live"); await wait(750);
    expect([both(), options_(d, "category"), canSave()]).toEqual([["Dining", "Bookmyshow Live"], categories, true]);
    type(d, "category", "Fuel"); type(d, "merchant_name", "");
    expect(both()).toEqual(["Fuel", ""]);
    pickOf(d, "category", "Dining"); await save();
    expect((Object.values(sent[0]!)[0] as Row).category).toBe("DINING");
  });

  it("a category that there is not cannot be saved until it is ticked to be made; changed after that, it is asked again", async () => {
    await action(await open("transactions"), 0, "Set category…");
    const d = dialog()!, ask = (): string | null => { const b = box(d, "make_category"); return b ? `${words(b.parentElement!)} ${b.checked}` : null; }, left = (): void => { box(d, "category").fire("focusout", { relatedTarget: null }); };
    type(d, "category", "Din");
    expect([canSave(), ask(), under("category"), words(d.querySelector(".setup-state")!)]).toEqual([false, null, "Reward rules and the Budget Plotter go by it.", "Still needed: Category"]); // half a word is neither wrong nor asked about
    type(d, "category", "Snacks"); left();
    expect([canSave(), ask(), under("category"), box(d, "category").getAttribute("aria-invalid")]).toEqual([false, "Create “Snacks” as a new category false", "There is no such category yet. Pick one, or tick the box below.", "true"]);
    makeIt(d);
    expect([canSave(), under("category"), box(d, "category").getAttribute("aria-invalid")]).toEqual([true, "New category: no rule or purchase has it yet.", null]);
    type(d, "category", "Snacksx");
    expect([canSave(), ask()]).toEqual([false, "Create “Snacks” as a new category false"]);
    left(); expect(ask()).toBe("Create “Snacksx” as a new category false");
    type(d, "category", "dining"); left();
    expect(canSave()).toBe(true);
    await wait(300); expect(ask()).toBeNull(); // it slides out
    expect(sent).toEqual([]);
  });

  it("one with a merchant's name on its end cannot be saved at all: it says what ran together, at once", async () => {
    db.merchants = [merchant("Bookmyshow", "ENTERTAINMENT", "HISTORY")];
    await action(await open("transactions"), 0, "Set category…");
    const d = dialog()!;
    type(d, "category", "DiningBookmyshow");
    const seen = (): unknown[] => [canSave(), box(d, "make_category"), under("category"), words(d.querySelector(".setup-state")!)], wrong = [false, undefined, "“Dining” and “Bookmyshow” ran together: keep one.", "To fix: Category"];
    expect(seen()).toEqual(wrong);
    await wait(750); expect(seen()).toEqual(wrong);
    d.querySelector("form")!.fire("submit"); await settle(); expect(sent).toEqual([]);
    type(d, "category", "Dining"); expect(canSave()).toBe(true);
  });

  it("where an entry covers the purchase already, that one is changed, and an exception is one more", async () => {
    db.mappings = [mapping("m1", "CONTAINS", "SWIGGY", "DINING", { mcc_code: "5814" })];
    await action(await open("transactions"), 1, "Set category…");
    expect([...["category", "merchant_name", "match_text"].map((n) => box(dialog()!, n).value), kindOf(dialog()!)]).toEqual(["Dining", "Swiggy", "Swiggy", "CONTAINS"]);
    type(dialog()!, "category", "Food"); makeIt(dialog()!);
    await action(await save(), 1, "Set category…");
    type(dialog()!, "category", "Groceries"); makeIt(dialog()!); setKind(dialog()!, "EXACT");
    await save();
    expect(sent.map((s) => Object.entries(s)[0]!).map(([to, b]) => [to, (b as Row).category, (b as Row).canonical_merchant, (b as Row).mcc_code])).toEqual([["PUT /merchant-map/m1", "FOOD", "SWIGGY", "5814"], ["POST /merchant-map", "GROCERIES", "SWIGGY", null]]);
  });

  it("from the form of a new purchase: what is typed there is there again, with its category, and so is a payment", async () => {
    const desk = new Map<string, unknown>(), el = await open("transactions", desk);
    set(el, "card_id", "two"); type(el, "txn_date", "2026-12-20"); type(el, "description", "Lunch"); type(el, "mcc_code", "5814"); type(el, "merchant", "Bakery"); el.querySelectorAll("input").find((x) => x.name === "amount")!.value = "250";
    const pay = el.querySelectorAll("form")[1]!;
    box(pay, "amount").value = "900"; box(pay, "payment_date").value = "2026-12-22";
    box(el, "emi").checked = true; box(el, "emi").fire("change"); box(el, "tenure").value = "12";
    button(el, "Set category…")!.click(); await settle(); await settle();
    type(dialog()!, "category", "Dining");
    const now = await save(), [entry, payment] = now.querySelectorAll("form");
    expect(["card_id", "txn_type", "txn_date", "amount", "merchant", "description", "mcc_code", "tenure"].map((n) => box(entry!, n).value)).toEqual(["two", "PURCHASE", "2026-12-20", "250", "Bakery", "Lunch", "5814", "12"]);
    expect([box(entry!, "emi").checked, box(payment!, "amount").value, box(payment!, "payment_date").value]).toEqual([true, "900", "2026-12-22"]);
    expect([words(box(entry!, "merchant").closest(".field")!).includes("New merchant · category Dining"), entry!.dataset.typed]).toEqual([true, "yes"]); // main.ts goes by the mark
    // the next page that is drawn has it no more (after something else was saved, say), and one on which nothing was typed is not marked
    const fresh = await open("transactions", desk);
    expect([box(fresh, "merchant").value, fresh.querySelector("form")!.dataset.typed]).toEqual(["", undefined]);
    await action(fresh, 0, "Set category…"); type(dialog()!, "category", "Dining");
    expect((await save()).querySelector("form")!.dataset.typed).toBeUndefined();
  });

  it("the first purchase at such a merchant goes in as it was typed, not in the capitals the server keeps the name in", async () => {
    db.merchants = [merchant("CORNER BAKERY", "DINING", "MAPPING"), merchant("AMAZON PAY INDIA", "OTHER", "HISTORY")];
    db.mappings = [mapping("b", "EXACT", "CORNER BAKERY", "DINING")];
    const bought: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { if (!url.endsWith("/transactions")) return answer(url, init); bought.push((JSON.parse(String(init!.body)) as Row).merchant); return Response.json({ run_id: "r2", status: "SUCCESS", transaction: {}, txn_ref: "x" }); }));
    for (const name of ["Corner Bakery", "Amazon Pay India"]) {
      const el = await open("transactions"), form = el.querySelector("form")!;
      type(el, "merchant", name); type(el, "amount", "10");
      form.fire("submit"); for (let i = 0; i < 6; i++) await settle();
    }
    expect(bought).toEqual(["Corner Bakery", "AMAZON PAY INDIA"]); // one that is there keeps the text of its statement
  });

  it("a linked refund has the category of its purchase, so that is the one to set, whatever the refund calls the merchant", async () => {
    db.transactions = [purchase("one", 1, "Phone Company"), { ...purchase("one", 2, "Phone Co Reversal"), txn_type: "REFUND", ref_txn_id: purchase("one", 1).txn_id }, { ...purchase("one", 3, "Phone Co Reversal"), txn_type: "REFUND", is_unlinked_refund: true }];
    const el = await open("transactions");
    await action(el, 1, "Set category…");
    expect(words(dialog()!.querySelector("h3")!)).toBe("Set the category of Phone Company");
    button(dialog()!, "Cancel")!.click(); await wait(220);
    await action(el, 2, "Set category…");
    expect(words(dialog()!.querySelector("h3")!)).toBe("Set the category of Phone Co Reversal"); // an unlinked one has its own
  });

  it("a refund that is being entered says the category of the purchase it is of, not what its merchant's name would give", async () => {
    db.mappings = [mapping("m", "CONTAINS", "REVERSAL", "FEES")];
    db.transactions = [{ ...purchase("one", 3, "Phone Company"), category: "UTILITIES" }];
    const el = await open("transactions"), said = (): string => words(box(el, "merchant").closest(".field")!.querySelectorAll(".hint")[0]!);
    set(el, "txn_type", "REFUND"); await settle(); await settle();
    expect(said()).toBe("");
    set(el, "ref_txn_id", "ref-one-3"); await settle();
    expect(said()).toBe("Category Utilities, as its purchase");
    type(el, "merchant", "Phone Co Reversal");
    expect(said()).toBe("Category Utilities, as its purchase");
    set(el, "txn_type", "PURCHASE"); type(el, "merchant", "Phone Co Reversal");
    expect(said()).toContain("category Fees");
  });

  it("a refund that is being entered keeps the purchase it is of", async () => {
    const el = await open("transactions");
    set(el, "txn_type", "REFUND"); await settle(); await settle();
    set(el, "ref_txn_id", "ref-one-3"); await settle();
    el.querySelectorAll("input").find((x) => x.name === "amount")!.value = "50";
    await action(el, 0, "Set category…"); type(dialog()!, "category", "Dining");
    const now = await save();
    expect(["txn_type", "ref_txn_id", "amount", "merchant"].map((n) => box(now, n).value)).toEqual(["REFUND", "ref-one-3", "50", "Cola Shop"]);
  });

  it("a file that is being imported cannot be kept: it is asked first", async () => {
    const el = await open("transactions");
    button(el, "Import CSV")!.click();
    await action(el, 0, "Set category…");
    expect(words(dialog()!.querySelector("h3")!)).toBe("Set the category of Swiggy"); // no file yet: nothing to lose
    button(dialog()!, "Cancel")!.click(); await new Promise((go) => { setTimeout(go, 220); });
    const file = el.querySelectorAll("input").find((x) => x.type === "file")! as FakeElement & { files: File[] };
    file.files = [new File(["Date,Merchant,Debit\n05/01/2026,Shop,10.00"], "a.csv")]; file.fire("change"); for (let i = 0; i < 4; i++) await settle();
    await action(el, 0, "Set category…");
    expect(words(dialog()!)).toMatch(/^Leave the import\?Saving a category draws this page anew\./);
    button(dialog()!, "Cancel")!.click(); await settle();
    expect(dialog()).toBeUndefined();
    button(el, "Close")!.click(); // the panel, for a look at the history: the file is still in it
    await action(el, 0, "Set category…"); button(dialog()!, "Leave it")!.click(); await settle(); await settle();
    expect(words(dialog()!.querySelector("h3")!)).toBe("Set the category of Swiggy");
  });

  it("one that is saved while the update after it fails is not called lost", async () => {
    db.status = "FAILED";
    await action(await open("transactions"), 0, "Set category…"); type(dialog()!, "category", "Dining");
    await save();
    expect(told).toEqual([["The category of “Swiggy” is saved successfully.", "FAILED", "It is saved, but your figures could not be updated with it yet."]]); // the notice itself says that the update failed
  });
});

describe("Merchants (Setup)", () => {
  const section = (el: FakeElement): FakeElement => el.querySelectorAll("section").find((s) => s.querySelector("h2")?.textContent === "Merchants")!;
  beforeEach(() => { db.cards = [card("one", "Everyday")]; db.mappings = [mapping("m1", "CONTAINS", "SWIGGY", "DINING"), mapping("m2", "EXACT", "AMZN MKTP", "SHOPPING", { canonical_merchant: "AMAZON", is_active: false })]; });
  const kebabOf = (el: FakeElement, name: string): number => el.querySelectorAll(".kebab").findIndex((k) => k.querySelector(".kebab-btn")!.getAttribute("aria-label") === `Actions for ${name}`);

  it("lists each with what it covers and its category", async () => {
    const s = section(await open("setup"));
    expect([words(s.querySelector(".setup-heading")!), s.querySelectorAll("li").map((li) => [words(li.querySelector(".setup-name")!), ...li.querySelectorAll("dd").map(words)])]).toEqual(["Merchants1 active, 1 inactive", [["AmazonInactive", "Exactly “Amzn Mktp”", "Shopping"], ["Swiggy", "Contains “Swiggy”", "Dining"]]]);
  });

  it("one can be changed, all of it, and the same is said of the past", async () => {
    const el = await open("setup");
    await action(el, kebabOf(el, "Amazon"), "Edit");
    const d = dialog()!;
    expect([words(d.querySelector("h3")!), ["category", "merchant_name", "match_text"].map((n) => box(d, n).value), kindOf(d), box(d, "is_active").checked]).toEqual(["Edit Amazon", ["Shopping", "Amazon", "Amzn Mktp"], "EXACT", false]);
    expect(words(d.querySelector(".banner")!)).toMatch(/^Switched off, it covers no purchases\./);
    box(d, "is_active").checked = true; type(d, "match_text", "amzn"); setKind(d, "PREFIX"); type(d, "category", "Online shopping"); makeIt(d);
    await save();
    expect(sent).toEqual([{ "PUT /merchant-map/m2": { map_id: "m2", match_kind: "PREFIX", merchant_pattern: "AMZN", canonical_merchant: "AMAZON", category: "ONLINE SHOPPING", mcc_code: null, priority: 332, is_active: true } }]);
  });

  it("one can be removed, once that was confirmed", async () => {
    const el = await open("setup");
    await action(el, kebabOf(el, "Swiggy"), "Remove…");
    expect(words(dialog()!)).toMatch(/^Remove this category\?SwiggyDining · Contains “Swiggy”No purchase is deleted\..*Past rewards and caps are recalculated\./);
    button(dialog()!, "Cancel")!.click(); await new Promise((go) => { setTimeout(go, 220); });
    expect(sent).toEqual([]);
    await action(el, kebabOf(el, "Swiggy"), "Remove…"); button(dialog()!, "Remove")!.click();
    await new Promise((go) => { setTimeout(go, 260); }); for (let i = 0; i < 6; i++) await settle();
    expect([sent, told, words(section(page.body)).includes("Swiggy")]).toEqual([[{ "DELETE /merchant-map/m1": null }], [["The category of “Swiggy” is removed successfully.", null]], false]);
  });

  it("where there is none it says what that means and where to start; where they could not be read it does not say that there is none", async () => {
    db.mappings = [];
    expect(words(section(await open("setup")))).toBe("MerchantsNo merchant has a category yet, so every purchase you enter by hand is “Other”. On Transactions, pick “Set category…” in the ⋮ menu of a purchase.Go to Transactions");
    db.cards = [];
    expect(words(section(await open("setup")))).toBe("MerchantsCreate a card first. Merchants then get their category from their purchases, on Transactions.");
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { if (url.includes("merchant-map")) throw new TypeError("Failed to fetch"); return answer(url, init); }));
    expect(words(section(await open("setup")))).toBe("MerchantsYour merchants could not be loaded. Cannot reach CardLedger.Check your connection, then retry.Retry");
  });
});

describe("the ⋮ of a reward rule (Setup)", () => {
  const menus = (el: FakeElement): string[] => el.querySelectorAll(".kebab-btn").map((b) => b.getAttribute("aria-label")!).filter((n) => n.includes("Base"));
  const base = (card_id: string): Row => ({ rule_id: `${card_id}-base`, card_id, rule_name: "Base / Default Spend", rule_type: "BASE", match_type: "ALL", match_value: null, reward_rate_bps: 100, reward_unit: "CASHBACK", is_capped: false, is_exclusion: false, is_active: true, priority: 100 });

  it("says which card it is on where there are several: each can have a rule of the same name", async () => {
    db.cards = [card("a", "Alpha"), card("z", "Zeta")]; db.rules = [base("a"), base("z")];
    expect(menus(await open("setup"))).toEqual(["Actions for Base / Default Spend on Alpha", "Actions for Base / Default Spend on Zeta"]);
    db.cards = [card("a", "Alpha")]; db.rules = [base("a")];
    expect(menus(await open("setup"))).toEqual(["Actions for Base / Default Spend"]);
  });
});

describe("a history row (Transactions)", () => {
  it("has a code only where there is one, and no empty place for it", async () => {
    db.cards = [card("one", "Everyday")];
    db.transactions = [{ ...purchase("one", 1), txn_mcc_code: "5814" }, purchase("one", 2), { ...purchase("one", 3), txn_type: "PAYMENT" }];
    const el = await open("transactions");
    expect(el.querySelectorAll(".txn-item").map((li) => li.querySelectorAll(".txn-tags").map(words))).toEqual([["OTHERMCC 5814"], ["OTHER"], []]);
    expect(words(el)).not.toContain("No MCC");
  });
});

describe("the tour of each page (tour.ts)", () => {
  const finding = (check_name: string, severity: string): Row => ({ run_id: "r1", check_name, layer: "SILVER", severity, passed: false, checked_rows: 5, failed_rows: 1, metric_bps: null, threshold_bps: null, detail: "over_refunded_purchases=1", checked_at: "2026-12-28T10:00:00" });
  const entry = (n: number, units: number): Row => ({ ledger_id: `l${n}`, txn_id: `t${n}`, card_id: "a", txn_date: day(n), entry_type: "ACCRUAL", match_type: "ALL", merchant: `SHOP ${n}`, rule_name: "Base", mcc_code: null, signed_reward_units: units, cap_status: "APPLIED", settlement_status: "SETTLED" });
  /** A profile that has a bit of everything. */
  const lived = (): void => {
    db.cards = [card("a", "Axis"), card("i", "Indigo")];
    db.cycles = [...cyclesOf("a", 3), ...cyclesOf("i", 3)];
    db.transactions = [purchase("a", 1), purchase("i", 2)];
    db.ledger = [entry(1, 100), entry(2, 0)];
    db.caps = [{ card_id: "a", cap_group: "g", cap_window_type: "MONTH", cap_window_key: "2026-12", cap_amount_paise: 50_000, accrued_paise: 1000, clawed_back_paise: 0, used_paise: 1000, remaining_paise: 49_000, rule_names: ["Base"], merchants: [], categories: [] }];
    db.rules = [{ rule_id: "b", card_id: "a", rule_name: "Base", rule_type: "BASE", match_type: "ALL", match_value: null, reward_rate_bps: 100, reward_unit: "CASHBACK", is_capped: false, is_exclusion: false, is_active: true, priority: 100 }];
    db.mappings = [mapping("m1", "CONTAINS", "SWIGGY", "DINING")];
    db.checks = [finding("REFUND_EXCEEDS_PURCHASE", "WARN")];
    db.config = [{ severity: "WARN", code: "NO_BASE_RULE", subject: "Indigo", detail: "no active base rule" }];
    db.refused = [{ user_id: "u1", file_hash: "h", source_file: "dec.csv", source_row_number: 3, raw_record: "[\"a\"]", reason_code: "BAD_DATE", reason_detail: "txn_date", run_id: "r1", ingested_at: "2026-12-21T10:00:00" }];
    const months = ["2026-10", "2026-11"].map((m) => ({ month: m, spent_paise: 500_000, emi_paise: 0, fees_paise: 0, included: true }));
    db.plan = { run: { status: "SUCCESS", finished_at: null }, dq_failed: false, data_state: "PARTIAL_WINDOW", as_of: "2026-12-28", window: { months_requested: 3, complete_months: 2, used: ["2026-10", "2026-11"], excluded: [] }, months,
      current_month: { month: "2026-12", spent_paise: 1000, emi_paise: 0, fees_paise: 0 }, target: null, confidence: { level: "LOW" }, floor: { state: "NOT_ENOUGH_HISTORY", paise: null, months_needed: 2 },
      totals: { median_paise: 500_000, months_over_target: null, max_month: months[0] }, committed: { emi_paise: 0, fees_paise: 0 },
      categories: [{ category: "DINING", tier: null, suggested_tier: "LOW", median_paise: 9000, lowest_paise: 7000, cap_room_paise: 2000, suggested_cap_paise: null, current_paise: 0, months: [] }], merchants: [{ merchant: "UNKNOWN", category: "OTHER", moved: false, spent_paise: 5000, current_paise: 0 }],
      recommended: [], notes: [], gap: { total_paise: null, covered_paise: null, remaining_uncovered_gap_paise: null, target_to_close_paise: null, culprits: [] }, savings: { kind: "PAUSED", amount_paise: null } };
  };
  const spotOf = async (el: FakeElement, route: string): Promise<(FakeElement | null)[]> => { const view = await import("./tourView"); return SLICES[route]!.map((s) => view.spotOf(el as unknown as ParentNode, s) as unknown as FakeElement | null); };
  const inOrder = (el: FakeElement): FakeElement[] => el.children.flatMap((c) => [c, ...inOrder(c)]);

  it.each(Object.keys(SLICES) as Route[])("%s: every part is found on the page as it is drawn, and they come in the order of the page", async (route) => {
    lived();
    const el = await open(route), spots = await spotOf(el, route), all = inOrder(el);
    expect(SLICES[route]!.filter((_, i) => !spots[i]).map((s) => s.title)).toEqual([]);
    const order = spots.map((spot) => all.indexOf(spot!));
    expect(SLICES[route]!.map((s, i) => [order[i], s.title])).toEqual(SLICES[route]!.map((s, i) => [order[i], s.title] as const).sort((x, y) => x[0]! - y[0]!));
  });

  it("a new profile is offered none where there is nothing to see yet; Setup, where it begins, has one", async () => {
    db.status = null; // no update so far
    db.plan = { run: null, dq_failed: false, data_state: "NO_HISTORY", as_of: "2026-12-28", window: { months_requested: 3, complete_months: 0, used: [], excluded: [] }, months: [], current_month: { month: "2026-12", spent_paise: 0, emi_paise: 0, fees_paise: 0 }, target: null, confidence: { level: "LOW" }, floor: { state: "NOT_ENOUGH_HISTORY", paise: null, months_needed: 4 }, totals: { median_paise: null, months_over_target: null, max_month: null }, committed: { emi_paise: null, fees_paise: null }, categories: [], merchants: [], recommended: [], notes: [], gap: { total_paise: null, covered_paise: null, remaining_uncovered_gap_paise: null, target_to_close_paise: null, culprits: [] }, savings: { kind: "PAUSED", amount_paise: null } };
    const seen: Record<string, string[]> = {};
    for (const route of Object.keys(SLICES) as Route[]) { const spots = await spotOf(await open(route), route); seen[route] = SLICES[route]!.filter((_, i) => spots[i]).map((s) => s.title); }
    expect(seen).toEqual({ overview: [], transactions: [], rewards: [], quarantine: [], budget: ["Your target", "Save draft", "Notify me"], setup: ["Cards", "Reward rules", "Merchants"], health: ["Open Quarantine"] });
    expect(OFFER_FROM).toBe(2); // so few parts are no tour: main.ts offers none then
  });
});

describe("what a control changes elsewhere is said where it is used", () => {
  /** As it is read: no asterisks, and the arrow is not parted from its page. */
  const plain = (note: string): string => note.replaceAll("**", ""), read = (el: FakeElement): string => words(el).replaceAll("\u00a0", " ");
  const bold = (el: FakeElement): string[] => el.querySelectorAll("strong").map(read);
  const at = (el: FakeElement, id: string | null): FakeElement => el.querySelector(`#${id!.split(" ").at(-1)!}`)!;
  const checkbox = (row: FakeElement, name: string): FakeElement => row.querySelectorAll("label").find((l) => words(l) === name)!.querySelector("input")!;

  it("every place in bold is there", () => {
    for (const note of [REFUND_NOTE, UNLINKED_NOTE, AGAIN_NOTE, CLEARED_NOTE]) { expect(inBold(note).length, note).toBeGreaterThan(0); for (const place of inBold(note)) expect(placeOf(place), place).not.toBeNull(); }
  });

  it("the type of an entry: what a refund does to the reward and to the cap, that a fee earns none, and nothing of a purchase", async () => {
    db.cards = [card("one", "Everyday")]; db.transactions = [purchase("one", 5)];
    const el = await open("transactions"), note = at(el, box(el, "txn_type").getAttribute("aria-describedby"));
    expect([note.hidden, words(note)]).toEqual([true, ""]);
    set(el, "txn_type", "REFUND"); await settle(); await settle();
    expect([note.hidden, read(note), bold(note)]).toEqual([false, plain(REFUND_NOTE), ["Rewards → Reward ledger"]]);
    set(el, "txn_type", "FEE");
    expect([note.hidden, words(note)]).toEqual([false, "For card charges such as annual, late-payment or processing fees. Card fees earn 0% rewards / cashback."]);
    set(el, "txn_type", "PURCHASE");
    expect([note.hidden, words(note)]).toEqual([true, ""]);
  });

  it("an import: first of all what becomes of rows that are here already, and with the columns what a reference is for", async () => {
    db.cards = [card("one", "Everyday")];
    const el = await open("transactions");
    button(el, "Import CSV")!.click();
    const panel = el.querySelector(".import-panel")!, about = panel.querySelectorAll("p").find((p) => read(p) === plain(AGAIN_NOTE))!, all = panel.querySelectorAll("p, input");
    expect(bold(about)).toEqual(["Transactions → Transaction history"]);
    expect(all.indexOf(about)).toBeLessThan(all.findIndex((x) => x.type === "file"));
    expect(words(panel.querySelectorAll("details").find((d) => words(d).startsWith("Supported columns"))!)).toContain(REFERENCE_NOTE);
    expect(words(panel)).not.toMatch(/adds nothing/);
  });

  it("“Add anyways”: once it is ticked, what a refund without its purchase takes back", async () => {
    db.cards = [card("one", "Everyday")];
    const el = await open("transactions");
    button(el, "Import CSV")!.click();
    const file = el.querySelectorAll("input").find((x) => x.type === "file")! as FakeElement & { files: File[] };
    file.files = [new File(["Date,Merchant,Debit,Credit\n11/01/2026,Amazon,,300.00"], "a.csv")]; file.fire("change"); for (let i = 0; i < 4; i++) await settle();
    const row = (): FakeElement => el.querySelector(".flag-row")!, tick = (on: boolean): void => { const b = checkbox(row(), "Add anyways"); b.checked = on; b.fire("change"); };
    set(row(), "type", "REFUND");
    expect([row().querySelector(".flag-means"), checkbox(row(), "Add anyways").getAttribute("aria-describedby")]).toEqual([null, null]);
    tick(true);
    const means = at(row(), checkbox(row(), "Add anyways").getAttribute("aria-describedby"));
    expect([read(means), bold(means)]).toEqual([plain(UNLINKED_NOTE), ["Rewards → Reward ledger"]]);
    tick(false);
    expect(row().querySelector(".flag-means")).toBeNull();
  });

  it("“Mark cleared”: before anything is sent, what it adds, where, and how that is undone", async () => {
    db.cards = [card("one", "Everyday")]; db.cycles = cyclesOf("one", 3);
    const el = await open("overview");
    button(el, "Mark cleared")!.click(); await settle();
    const d = dialog()!, about = at(d, d.getAttribute("aria-describedby"));
    expect([words(d.querySelector("h3")!), read(about), bold(about)]).toEqual(["Mark Apr 2018 as cleared?", `Records a payment of ₹5,000.00 today.${plain(CLEARED_NOTE)}`, ["adds a repayment in Transactions → Transaction history"]]);
    button(d, "Cancel")!.click(); await settle();
    expect([dialog(), asked.filter((a) => !a.startsWith("GET"))]).toEqual([undefined, []]);
  });

  it("“Delete…”: that a row of a file comes back with the file, and what was typed in does not", async () => {
    db.cards = [card("one", "Everyday")]; db.transactions = [purchase("one", 1), { ...purchase("one", 2), source_txn_ref: "api-0123456789abcdef" }];
    const said: string[] = [], el = await open("transactions");
    for (const row of [0, 1]) {
      await action(el, row, "Delete…");
      const d = dialog()!; said.push(read(at(d, d.getAttribute("aria-describedby"))));
      button(d, "Cancel")!.click(); await new Promise((go) => { setTimeout(go, 220); });
    }
    expect(said).toEqual(["Changes the balances in Overview and the rewards in Rewards. Importing its file again brings it back.", "Cannot be undone. Changes the balances in Overview and the rewards in Rewards."]);
  });

  it("“View Details” of a purchase that no rule matched: that there is none, not that it was applied, and what to add", async () => {
    db.cards = [card("one", "Everyday")]; db.transactions = [purchase("one", 3)];
    db.ledger = [{ ledger_id: "l", txn_id: "one-3", card_id: "one", txn_date: day(3), entry_type: "ACCRUAL", match_type: "NONE", rule_name: null, cap_status: "APPLIED", signed_reward_paise: 0, signed_reward_units: 0, settlement_status: "UNSETTLED" }];
    await action(await open("transactions"), 0, "View Details");
    const said = read(dialog()!);
    expect(said).toMatch(/Reward statusNo rule matched.*Matched ruleNone.*No active rule of this card covers it, so it earns nothing\. A “Base \/ Default \(everything else\)” rule would: Setup → Reward rules\./);
    expect(said).not.toContain("Applied in full");
    expect(words(await open("rewards"))).toMatch(/No rule matched/); // and so in the ledger
  });
});
