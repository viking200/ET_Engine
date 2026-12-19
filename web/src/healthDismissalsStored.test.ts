import { afterEach, describe, expect, it, vi } from "vitest";
import {
  browserStore, createDismissals, dismissAllCopy, dismissalsKey, DISMISSED_LOG_LABEL, type KeyValueStore, MAX_DISMISSED, parseDismissed,
} from "./dismissals";
import { h, tags, text } from "./fakeEl";
import { dismissalControls } from "./healthView";
import { configFingerprint, type DqWarning, dqFingerprint, dqWarnings } from "./healthWarnings";
import type { ConfigCheck, DqResult, MccChange, MccMismatch } from "./types";

/** A stand-in for localStorage: what a reload keeps. */
function memoryStore(init: Record<string, string> = {}) {
  const data = new Map(Object.entries(init));
  const writes = { count: 0 };
  const store: KeyValueStore & { data: Map<string, string>; writes: { count: number } } = {
    data, writes,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => { writes.count++; data.set(k, v); },
    removeItem: (k) => { data.delete(k); },
  };
  return store;
}

/** The page after a reload: every module is loaded afresh and only the browser's storage is carried over. */
async function reload(store: KeyValueStore) {
  vi.resetModules();
  vi.stubGlobal("localStorage", store);
  const [warnings, fixes] = await Promise.all([import("./healthWarnings"), import("./mccFix")]);
  return { ...warnings, ...fixes };
}
afterEach(() => { vi.unstubAllGlobals(); });

const check = (name: string, detail: string): DqResult => ({
  run_id: "run1", check_name: name, layer: "SILVER", severity: "WARN", passed: false, checked_rows: 5, failed_rows: 1,
  metric_bps: null, threshold_bps: null, detail, checked_at: "2026-03-05T10:00:00",
});
const mismatch = (rule: string, code: string, ...txns: string[]): MccMismatch => ({
  rule_id: rule, rule_name: "Dining", card_id: "c1", card_name: "My Card", merchant: "CAFE", mcc_code: code, rule_mcc_code: "5311",
  purchases: txns.map((id) => ({ txn_id: id, txn_date: "2026-03-05", amount_paise: 100, merchant: "Cafe" })),
});
const dupes: DqWarning = dqWarnings([check("DUPLICATE_TXN", "duplicate_txn_id=1")], [])[0]!;
const mccWarning = (found: MccMismatch[]): DqWarning =>
  dqWarnings([check("UNMAPPED_MERCHANT_RATE", `txn_mcc_contradicts_rule=${found.reduce((n, m) => n + m.purchases.length, 0)}`)], found)[0]!;
const setup = (code: string, subject: string, detail: string): ConfigCheck => ({ severity: "WARN", code, subject, detail });
const NO_BASE = setup("NO_DEFAULT_RULE", "Card “Test Card”", "This card has reward rules but no Base / Default rule, so any other spending earns nothing.");

describe("dismissals are kept across reloads", () => {
  it("a dismissed warning is still dismissed, and still in the log, after a reload", async () => {
    const store = memoryStore();
    const before = await reload(store);
    before.latestUpdate.dismiss("u1", dupes);
    before.setupChecks.dismiss("u1", NO_BASE);
    const after = await reload(store);
    expect(after.latestUpdate.active("u1", [dupes])).toEqual([]);
    expect(after.latestUpdate.log("u1").map((w) => w.check.check_name)).toEqual(["DUPLICATE_TXN"]);
    expect(after.setupChecks.active("u1", [NO_BASE])).toEqual([]);
    expect(after.setupChecks.log("u1")).toEqual([NO_BASE]);
  });

  it("is also kept when the engine is created again over the same storage", () => {
    const store = memoryStore();
    const make = () => createDismissals<{ n: string }>("s", (i) => i.n, { store });
    make().dismiss("u", { n: "a" });
    const again = make();
    expect(again.isDismissed("u", { n: "a" })).toBe(true);
    expect(again.log("u")).toEqual([{ n: "a" }]);
  });

  it("is kept under one key per profile and section, and nothing else", async () => {
    const store = memoryStore();
    const page = await reload(store);
    page.latestUpdate.dismiss("u1", dupes);
    page.latestUpdate.dismiss("u2", dupes);
    page.setupChecks.dismiss("u1", NO_BASE);
    expect([...store.data.keys()].sort()).toEqual(["cc.dismissed.latest-update.u1", "cc.dismissed.latest-update.u2", "cc.dismissed.setup-checks.u1"]);
  });

  it("keeps profiles apart: one profile's dismissals never reach another's", async () => {
    const store = memoryStore();
    const page = await reload(store);
    page.latestUpdate.dismiss("alice", dupes);
    const after = await reload(store);
    expect(after.latestUpdate.active("alice", [dupes])).toEqual([]);
    expect(after.latestUpdate.active("bob", [dupes])).toEqual([dupes]);
    expect(after.latestUpdate.log("bob")).toEqual([]);
  });

  it("keeps the two sections apart, even for the same fingerprint, through a reload", () => {
    const store = memoryStore();
    const make = (section: string) => createDismissals<{ n: string }>(section, (i) => i.n, { store });
    make("latest-update").dismiss("u", { n: "same" });
    expect(make("setup-checks").isDismissed("u", { n: "same" })).toBe(false);
    expect(make("setup-checks").log("u")).toEqual([]);
    expect(make("latest-update").isDismissed("u", { n: "same" })).toBe(true);
  });

  it("forgets a deleted profile everywhere, and only that profile", async () => {
    const store = memoryStore();
    const page = await reload(store);
    for (const user of ["gone", "stays"]) { page.latestUpdate.dismiss(user, dupes); page.setupChecks.dismiss(user, NO_BASE); }
    page.forgetDismissals("gone");
    expect([...store.data.keys()].sort()).toEqual(["cc.dismissed.latest-update.stays", "cc.dismissed.setup-checks.stays"]);
    expect(page.latestUpdate.log("gone")).toEqual([]);
    expect((await reload(store)).setupChecks.log("stays")).toEqual([NO_BASE]);
  });

  it("applied rule fixes are another store: applying writes no dismissal, dismissing makes no receipt", async () => {
    const store = memoryStore();
    const page = await reload(store);
    const change = { rule: { rule_id: "r1", rule_name: "Dining", mcc_code: "5311, 5999" }, previous_mcc_code: "5311", added: ["5999"], removed: [],
      purchases: [], pipeline: null } as unknown as MccChange;
    const offer = mismatch("r1", "5999", "t1");
    page.latestUpdate.dismiss("u", dupes);
    expect(page.receiptsFor("u")).toEqual([]);
    const writes = store.writes.count;
    await page.applyMccFix({ changeRuleMccs: async () => change }, "u", offer);
    expect(page.receiptsFor("u")).toHaveLength(1);
    expect(store.writes.count).toBe(writes);
    expect([...store.data.keys()]).toEqual(["cc.dismissed.latest-update.u"]);
    expect(page.latestUpdate.log("u")).toHaveLength(1);
  });
});

describe("what is stored is read back safely", () => {
  const key = dismissalsKey("latest-update", "u");
  const readBack = (raw: string) => createDismissals<{ n: number }>("latest-update", (i) => String(i.n), { store: memoryStore({ [key]: raw }) });

  it.each(["not json", "{", "null", "[]", '"x"', "7", '{"entries":"no"}', '{"entries":{}}',
    '{"entries":[1,null,"a",{"key":5,"item":{}},{"key":"k"},{"key":"k","item":null},{"item":{}}]}'])("%s gives no dismissals and does not throw", (raw) => {
    const d = readBack(raw);
    expect(d.log("u")).toEqual([]);
    expect(d.active("u", [{ n: 1 }])).toEqual([{ n: 1 }]);
    expect(() => d.dismiss("u", { n: 1 })).not.toThrow();
  });

  it("keeps the usable entries of a damaged list, each fingerprint once", () => {
    const raw = JSON.stringify({ v: 1, entries: [{ key: "a", item: { n: 1 } }, { key: "a", item: { n: 2 } }, { key: 3, item: {} }, "junk", { key: "b", item: { n: 3 } }] });
    expect(parseDismissed(raw).map((e) => [e.key, e.item])).toEqual([["a", { n: 1 }], ["b", { n: 3 }]]);
  });

  it("drops an entry that is not the shape this section stores (checked by the section's own test)", async () => {
    const stored = { v: 1, entries: [{ key: "x", item: { check: {} } }, { key: "y", item: { check: { check_name: "DUPLICATE_TXN", detail: "d", severity: "WARN" }, mismatches: [] } }] };
    const page = await reload(memoryStore({ "cc.dismissed.latest-update.u": JSON.stringify(stored) }));
    expect(page.latestUpdate.log("u").map((w) => w.check.check_name)).toEqual(["DUPLICATE_TXN"]);
    const config = { v: 1, entries: [{ key: "x", item: { code: "A" } }, { key: "y", item: NO_BASE }] };
    expect((await reload(memoryStore({ "cc.dismissed.setup-checks.u": JSON.stringify(config) }))).setupChecks.log("u")).toEqual([NO_BASE]);
  });

  it("works for this page when storage is missing, blocked or full", () => {
    const blocked: KeyValueStore = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("full"); }, removeItem() { throw new Error("blocked"); } };
    for (const store of [undefined, blocked]) {
      const d = createDismissals<{ n: number }>("s", (i) => String(i.n), { store });
      d.dismiss("u", { n: 1 });
      expect(d.isDismissed("u", { n: 1 })).toBe(true);
      expect(d.log("u")).toEqual([{ n: 1 }]);
      expect(() => d.forget("u")).not.toThrow();
    }
  });

  it("the browser store does nothing, quietly, where there is no localStorage", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(browserStore.getItem("k")).toBeNull();
    expect(() => { browserStore.setItem("k", "v"); browserStore.removeItem("k"); }).not.toThrow();
  });

  it("keeps what is stored small: no purchases, and the oldest go past the limit", async () => {
    const store = memoryStore();
    const page = await reload(store);
    const many = Array.from({ length: 500 }, (_, i) => `txn-${i}-abcdefghijklmnop`);
    page.latestUpdate.dismiss("u", mccWarning([mismatch("r1", "5999", ...many)]));
    const raw = store.data.get("cc.dismissed.latest-update.u")!;
    expect(raw.length).toBeLessThan(1500);
    expect(raw).not.toContain("txn-");
    const d = createDismissals<{ n: number }>("s", (i) => String(i.n), { store });
    for (let n = 0; n < MAX_DISMISSED + 5; n++) d.dismiss("u", { n });
    expect(d.log("u")).toHaveLength(MAX_DISMISSED);
    expect(d.log("u")[0]).toEqual({ n: 5 });
    expect(createDismissals<{ n: number }>("s", (i) => String(i.n), { store }).log("u")).toHaveLength(MAX_DISMISSED);
  });
});

describe("the cap is FIFO and never loses the newest dismissal", () => {
  type Item = { n: number };
  const make = (store: KeyValueStore) => createDismissals<Item>("s", (i) => String(i.n), { store });
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => ({ n: from + i }));

  it("at 201 entries the oldest goes, the newest stays, and a reload keeps exactly that set and order", () => {
    const store = memoryStore(), d = make(store);
    for (const item of range(0, MAX_DISMISSED + 1)) d.dismiss("u", item);
    const kept = range(1, MAX_DISMISSED + 1);
    expect(d.log("u")).toEqual(kept);
    expect(d.isDismissed("u", { n: 0 })).toBe(false);
    expect(d.isDismissed("u", { n: MAX_DISMISSED })).toBe(true);
    const stored = JSON.parse(store.data.get(dismissalsKey("s", "u"))!).entries.map((e: { item: Item }) => e.item);
    expect(stored).toEqual(kept);                                  // the stored list is the log, N never differs
    expect(make(store).log("u")).toEqual(kept);                    // and a reload gives the same set in the same order
  });

  it("a batch over the cap keeps its newest entries, in order", () => {
    const store = memoryStore(), d = make(store);
    d.dismissAll("u", range(0, MAX_DISMISSED + 50));
    expect(d.log("u")).toEqual(range(50, MAX_DISMISSED + 50));
    expect(make(store).log("u")).toEqual(range(50, MAX_DISMISSED + 50));
  });

  it("an over-full stored list is trimmed to its newest on reading, and dismissing again does not reorder it", () => {
    const entries = range(0, MAX_DISMISSED + 10).map((item) => ({ key: String(item.n), item }));
    const store = memoryStore({ [dismissalsKey("s", "u")]: JSON.stringify({ v: 1, entries }) });
    const d = make(store);
    expect(d.log("u")).toEqual(range(10, MAX_DISMISSED + 10));
    d.dismiss("u", { n: 100 });                                    // already there: no new entry, no move
    expect(d.log("u")).toEqual(range(10, MAX_DISMISSED + 10));
    d.dismiss("u", { n: 999 });
    expect(d.log("u").at(-1)).toEqual({ n: 999 });
    expect(d.log("u")).toHaveLength(MAX_DISMISSED);
    expect(d.log("u")[0]).toEqual({ n: 11 });
  });

  it("a refused write is retried without the oldest entries, and memory matches what was stored", () => {
    const store = memoryStore();
    const d = make(store);
    for (const item of range(0, 10)) d.dismiss("u", item);
    const limit = JSON.stringify({ v: 1, entries: range(4, 11).map((item) => ({ key: String(item.n), item })) }).length;
    const tight: KeyValueStore = { ...store, setItem: (k, v) => { if (v.length > limit) throw new Error("quota"); store.setItem(k, v); } };
    const small = make(tight);
    small.dismissAll("u", range(10, 11));
    expect(small.log("u")).toEqual(range(4, 11));                  // the newest is kept; the oldest made room
    expect(make(store).log("u")).toEqual(range(4, 11));
  });

  it("when nothing can be stored the page still keeps every dismissal", () => {
    const blocked: KeyValueStore = { getItem: () => null, setItem() { throw new Error("blocked"); }, removeItem() {} };
    const d = make(blocked);
    for (const item of range(0, 5)) d.dismiss("u", item);
    expect(d.log("u")).toEqual(range(0, 5));
  });

  it("keeps another tab's dismissals when this one saves", () => {
    const store = memoryStore(), a = make(store), b = make(store);
    a.dismiss("u", { n: 1 });
    b.log("u");                                                    // b has read the store: it holds {1}
    a.dismiss("u", { n: 2 });                                      // another tab adds {2}
    b.dismiss("u", { n: 3 });                                      // this tab must not overwrite it
    expect(make(store).log("u")).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
  });

  it("an entry another tab evicted is not brought back as the newest", () => {
    const store = memoryStore(), a = make(store), b = make(store);
    a.dismissAll("u", range(0, MAX_DISMISSED));
    b.dismiss("u", { n: MAX_DISMISSED });                          // evicts 0; tab a still holds it
    a.dismiss("u", { n: MAX_DISMISSED + 1 });                      // evicts 1, the oldest left
    expect(a.log("u")).toEqual(range(2, MAX_DISMISSED + 2));
    expect(make(store).log("u")).toEqual(range(2, MAX_DISMISSED + 2));
  });

  it("the browser store reports a full localStorage, so the oldest make room and the newest survives a reload", () => {
    const store = memoryStore();
    make(store).dismissAll("u", range(0, 10));
    const limit = store.data.get(dismissalsKey("s", "u"))!.length;
    vi.stubGlobal("localStorage", { ...store, setItem: (k: string, v: string) => { if (v.length > limit) throw new Error("quota"); store.setItem(k, v); } });
    const d = make(browserStore);
    d.dismiss("u", { n: 10 });
    expect(d.isDismissed("u", { n: 10 })).toBe(true);
    expect(make(browserStore).log("u")).toEqual(d.log("u"));
    expect(make(browserStore).isDismissed("u", { n: 10 })).toBe(true);
  });
});

describe("a kept dismissal never hides something new", () => {
  it("a new mismatch, or a changed set of purchases, shows the warning again after a reload", async () => {
    const store = memoryStore();
    const once = mccWarning([mismatch("r1", "5999", "t1", "t2")]);
    (await reload(store)).latestUpdate.dismiss("u", once);
    const page = await reload(store);
    expect(page.latestUpdate.active("u", [mccWarning([mismatch("r1", "5999", "t2", "t1")])])).toEqual([]);  // the same purchases
    const grown = mccWarning([mismatch("r1", "5999", "t1", "t2", "t3")]);
    const swapped = mccWarning([mismatch("r1", "5999", "t1", "t9")]);
    const another = mccWarning([mismatch("r1", "5999", "t1", "t2"), mismatch("r2", "5999", "t7")]);
    const code = mccWarning([mismatch("r1", "6000", "t1", "t2")]);
    for (const next of [grown, swapped, another, code]) {
      expect(dqFingerprint(next)).not.toBe(dqFingerprint(once));
      expect(page.latestUpdate.active("u", [next])).toEqual([next]);
    }
  });

  it("a count that changes in another check shows it again too", async () => {
    const store = memoryStore();
    (await reload(store)).latestUpdate.dismiss("u", dupes);
    const next = dqWarnings([check("DUPLICATE_TXN", "duplicate_txn_id=2")], [])[0]!;
    expect((await reload(store)).latestUpdate.active("u", [next])).toEqual([next]);
  });
});

describe("a dismissed “Card has no base rule” warning stays dismissed through unrelated rule edits", () => {
  // What the server says about the card does not mention its other rules: an MCC added to a rule, a rate changed or
  // another merchant rule added gives the same finding (checked against the real checks in tests/test_mcc.py).
  const afterEdit = (): ConfigCheck[] => [
    setup("LABEL_RATE", "Rule “Dining 5%”", "The name says 5%, but the reward rate is 1.5%."),
    { ...NO_BASE },
  ];

  it("has the same fingerprint when the check is recomputed, and none that depends on a rule's MCC", () => {
    expect(configFingerprint({ ...NO_BASE })).toBe(configFingerprint(NO_BASE));
    expect(configFingerprint(NO_BASE)).toBe("config|NO_DEFAULT_RULE|Card “Test Card”|" + NO_BASE.detail);
  });

  it("stays dismissed after the edit and a reload, while another finding is still shown", async () => {
    const store = memoryStore();
    (await reload(store)).setupChecks.dismiss("u", NO_BASE);
    const page = await reload(store);
    const shown = page.setupChecks.active("u", afterEdit());
    expect(shown.map((c) => c.code)).toEqual(["LABEL_RATE"]);
    expect(page.setupChecks.log("u")).toEqual([NO_BASE]);
  });

  it("is a new warning for another card, or when its wording changes", async () => {
    const store = memoryStore();
    (await reload(store)).setupChecks.dismiss("u", NO_BASE);
    const page = await reload(store);
    const other = { ...NO_BASE, subject: "Card “Other”" }, reworded = { ...NO_BASE, detail: `${NO_BASE.detail} (changed)` };
    expect(page.setupChecks.active("u", [other, reworded])).toEqual([other, reworded]);
  });
});

describe("the log and the dialog speak of dismissals that are kept", () => {
  const log = (n: number) => dismissalControls(h, {
    activeCount: 0, log: Array.from({ length: n }, (_, i) => `w${i}`), describe: (s: string) => ({ heading: s, text: "x" }), onDismissAll: vi.fn(),
  }).log;

  it("calls the log “Dismissed warnings (N)”, read only", () => {
    const view = log(3)!;
    expect(DISMISSED_LOG_LABEL).toBe("Dismissed warnings");
    expect(text(tags(view, "summary")[0]!)).toBe("Dismissed warnings (3)");
    expect(tags(view, "button")).toHaveLength(0);
    expect(log(0)).toBeNull();
  });

  it("never calls them session-only", () => {
    const copy = dismissAllCopy("Latest update", 3);
    expect(text(tags(log(2)!, "summary")[0]!)).not.toMatch(/session/i);
    expect(copy.body).not.toMatch(/session/i);
    expect(copy.body).toContain("also after you reload the page");
    expect(copy.body).toContain("“Dismissed warnings”");
    expect(copy.title).toBe("Dismiss all 3 warnings in Latest update?");
  });
});
