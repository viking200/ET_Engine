/// <reference types="vite/client" />
// What the pages say of data that is not the usual: lists longer than one answer, an update that failed and left its tables empty, cap
// periods that are over, a file that is too long. Drawn for real, on a stand-in for a page (fakeDom.ts), from a stand-in for the server
// that answers as the real one does: 1,000 rows at most from an offset on, its run in every envelope, and not a word when there are more.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import bronzeSrc from "../../src/cc_engine/bronze.py?raw";
import { type FakeElement, type FakePage, fakePage } from "./fakeDom";
import { createHealthFeed } from "./healthCard";
import { createReads, READS } from "./pageReads";
import { createShape } from "./pageShape";
import type { Ctx } from "./state";

type Row = Record<string, unknown>;
interface Db { status: string | null; cards: Row[]; cycles: Row[]; emi: Row[]; transactions: Row[]; ledger: Row[]; caps: Row[]; merchants: Row[] }

const settle = (): Promise<void> => new Promise((go) => { setTimeout(go, 0); });
let page: FakePage, db: Db, asked: string[], hold: ((path: string, answer: () => void) => boolean) | null, onRun: () => void;

/** GET /users/u1/… and the one write a page makes here, POST /pipeline/run. */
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
  switch (path) {
    case "/cards": return Response.json(db.cards);
    case "/merchants": return Response.json(db.merchants);
    case "/config-checks": case "/mcc-mismatches": return Response.json([]);
    case "/gold/cycle-summary": return list(db.cycles);
    case "/silver/emi-schedules": return list(db.emi);
    case "/silver/transactions": return list(db.transactions);
    case "/gold/reward-ledger": return list(db.ledger);
    case "/gold/cap-usage": return list(db.caps);
    case "/gold/dq-results": return list([]);
    default: throw new Error(`nobody answers ${path}`);
  }
}

beforeEach(() => {
  page = fakePage();
  db = { status: "SUCCESS", cards: [], cycles: [], emi: [], transactions: [], ledger: [], caps: [], merchants: [] };
  asked = []; hold = null; onRun = () => undefined;
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-28T10:00:00") });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal("MutationObserver", class { observe(): void { /* a notice stays where it is put */ } });
  vi.stubGlobal("fetch", vi.fn(answer));
});
afterEach(async () => { // what a page still has on its way comes while there is a page
  for (let i = 0; i < 6; i++) await settle();
  vi.useRealTimers(); vi.unstubAllGlobals();
});

type Route = "overview" | "transactions" | "rewards" | "health";
/** The page of this route, whole, drawn from what the server says now. `refresh` draws it once more. */
async function open(route: Route): Promise<FakeElement> {
  const [o, t, r, d] = await Promise.all([import("./pages/overview"), import("./pages/transactions"), import("./pages/rewards"), import("./pages/dq")]);
  const render = { overview: o.renderOverview, transactions: t.renderTransactions, rewards: r.renderRewards, health: d.renderDq }[route], parts: Promise<unknown>[] = [];
  const now = createReads("u1", READS).drawing(true, () => undefined), feed = createHealthFeed({ dqResults: () => now.read("update"), mccMismatches: () => now.read("mcc"), configChecks: () => now.read("checks") });
  const ctx = { user: { user_id: "u1", display_name: "U" }, desk: new Map(), shape: createShape("u1", () => 1280, { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }), read: now.read, confirmed: now.confirmed,
    health: () => feed.read("u1"), later: (p: Promise<unknown>) => { parts.push(p); }, go: () => undefined, refresh: async () => { await open(route); }, afterWrite: async () => undefined } as unknown as Ctx;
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

describe("the category a purchase will have (Transactions)", () => {
  const merchant = (name: string, category: string, source: string): Row => ({ name, category, entry_text: name, uses: 1, last_used: null, source, mcc_codes: [] });
  const said = async (text: string): Promise<string> => {
    db.cards = [card("one", "Everyday")];
    db.merchants = [merchant("Swiggy", "DINING", "HISTORY"), merchant("Corner Shop", "OTHER", "HISTORY"), merchant("Zomato", "DINING", "MAPPING"), merchant("Amazon", "", "RULE")];
    const el = await open("transactions"), input = box(el, "merchant");
    input.value = text; input.fire("input");
    return input.closest(".field")!.querySelectorAll(".hint")[0]!.textContent;
  };

  it("is promised only where the server is sure to give it: a mapping sets it, a reward rule and an earlier import do not", async () => {
    expect(await said("Somewhere New")).toBe("New merchant · category OTHER unless a merchant mapping sets one");
    expect(await said("Swiggy")).toBe("Known merchant · DINING so far, but OTHER when entered here unless a merchant mapping sets one");
    expect(await said("Corner Shop")).toBe("Known merchant · category OTHER");
    expect(await said("Zomato")).toBe("Known merchant · category DINING");
    expect(await said("Amazon")).toBe("In your reward rules · no transactions yet");
    expect(await said("  ")).toBe("");
  });

  it("is not spoken of for a card fee, which has none", async () => {
    await said("Swiggy");
    const el = page.body.children[0]!, hint = box(el, "merchant").closest(".field")!.querySelectorAll(".hint")[0]!, shown = (type: string): boolean => { set(el, "txn_type", type); return !hint.hidden; };
    expect([shown("FEE"), shown("PURCHASE"), shown("REFUND")]).toEqual([false, true, true]);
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
