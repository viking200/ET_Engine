import { describe, expect, it } from "vitest";
import {
  categoriesIn, cycleForDate, filterCount, filterHistory, type HistoryRow, NO_FILTER, PAID_CYCLE_TEXT, paidCycleText, sortHistory,
} from "./historyView";

const cyc = (card: string, start: string, end: string, net: number, billed = 10_000, paid = 0, credit = 0) =>
  ({ card_id: card, cycle_start_date: start, cycle_end_date: end, net_due_paise: net, billed_paise: billed, payments_applied_paise: paid, credit_applied_paise: credit });
const cycles = [
  cyc("C1", "2026-11-01", "2026-11-30", 0, 50_000, 50_000),     // paid off exactly
  cyc("C1", "2026-12-01", "2026-12-31", 12_000),                // still due
  cyc("C2", "2026-12-01", "2026-12-31", -2_500, 0, 0, 2_500),  // credit
  cyc("C2", "2027-01-01", "2027-01-31", 0, 0, 0, 0),            // empty, nothing happened yet
];

describe("Fix 2B: paid-cycle inline text", () => {
  it("net_due <= 0 -> the note", () => {
    expect(paidCycleText(cycleForDate(cycles, "C1", "2026-11-15"))).toBe(PAID_CYCLE_TEXT);
    expect(paidCycleText(cycleForDate(cycles, "C2", "2026-12-10"))).toBe(PAID_CYCLE_TEXT);
    expect(PAID_CYCLE_TEXT).toBe("selected billing cycle is already paid");
  });
  it("net_due > 0 -> no note", () => expect(paidCycleText(cycleForDate(cycles, "C1", "2026-12-10"))).toBeNull());
  it("card switching re-evaluates for the same date", () => {
    expect(paidCycleText(cycleForDate(cycles, "C1", "2026-12-10"))).toBeNull();
    expect(paidCycleText(cycleForDate(cycles, "C2", "2026-12-10"))).toBe(PAID_CYCLE_TEXT);
    expect(paidCycleText(cycleForDate(cycles, "C1", "2026-12-10"))).toBeNull();
  });
  it("cycle boundaries are inclusive", () => {
    expect(cycleForDate(cycles, "C1", "2026-11-01")?.cycle_start_date).toBe("2026-11-01");
    expect(cycleForDate(cycles, "C1", "2026-11-30")?.cycle_end_date).toBe("2026-11-30");
  });
  it("no cycle, no date, or an empty cycle -> no note", () => {
    expect(paidCycleText(cycleForDate(cycles, "C1", "2025-01-01"))).toBeNull();
    expect(paidCycleText(cycleForDate(cycles, "C1", ""))).toBeNull();
    expect(paidCycleText(cycleForDate(cycles, "C9", "2026-11-15"))).toBeNull();
    expect(paidCycleText(cycleForDate(cycles, "C2", "2027-01-10"))).toBeNull();
  });
});

const row = (id: string, date: string, type: HistoryRow["txn_type"], merchant: string | null, category = "OTHER"): HistoryRow =>
  ({ txn_id: id, txn_date: date, txn_type: type, merchant_raw: merchant, merchant_key: (merchant ?? "").toUpperCase() || "PAYMENT", category });
const rows: HistoryRow[] = [
  row("t5", "2026-12-03", "PURCHASE", "Swiggy", "DINING"),
  row("t1", "2026-12-03", "PURCHASE", "amazon", "SHOPPING"),
  row("t3", "2026-12-01", "REFUND", "Swiggy", "DINING"),
  row("t2", "2026-12-05", "PAYMENT", null),
  row("t4", "2026-12-02", "FEE", "Annual fee", "OTHER"),
  row("t6", "2026-12-03", "PURCHASE", "Swiggy", "DINING"),   // exact tie with t5 on date + merchant
];
const ids = (r: HistoryRow[]) => r.map((t) => t.txn_id);

describe("same-day order: the last to land is the newest", () => {
  const landed = (id: string, date: string, at: string | null, row: number | null = 1): HistoryRow =>
    ({ ...row_(id, date), landed_at: at, landed_row: row });
  const row_ = (id: string, date: string) => row(id, date, "PURCHASE", "Shop", "OTHER");
  const set = [
    landed("a", "2026-12-03", "2026-12-03 09:00:00.000001"),
    landed("b", "2026-12-03", "2026-12-03 09:00:05.000001"),
    landed("z", "2026-12-03", "2026-12-03 09:00:09.000001"),  // an id that would sort last under the old tie-break
    landed("old", "2026-12-01", "2026-12-04 10:00:00.000001"),  // added later, but dated earlier
  ];
  it("Newest first: date, then the later landing first, whatever the ids say", () =>
    expect(ids(sortHistory(set, "date_desc"))).toEqual(["z", "b", "a", "old"]));
  it("Oldest first is its exact mirror", () =>
    expect(ids(sortHistory(set, "date_asc"))).toEqual(["old", "a", "b", "z"]));
  it("one import shares a timestamp: its last row is the newest", () => {
    const file = [1, 2, 3, 4].map((n) => landed(`id${5 - n}`, "2026-12-03", "2026-12-03 09:00:00.000001", n));
    expect(sortHistory(file, "date_desc").map((t) => t.landed_row)).toEqual([4, 3, 2, 1]);
  });
  it("rows without landing data (older payloads) fall back to id, after the ones that have it", () => {
    const mixed = [row_("m2", "2026-12-03"), landed("late", "2026-12-03", "2026-12-03 09:00:00.000001"), row_("m1", "2026-12-03")];
    expect(ids(sortHistory(mixed, "date_desc"))).toEqual(["late", "m1", "m2"]);
  });
  it("other sorts break their ties newest-landed first, and any input order gives one result", () => {
    const same = [landed("p", "2026-12-03", "2026-12-03 09:00:00.000001"), landed("q", "2026-12-03", "2026-12-03 09:00:07.000001")];
    for (const k of ["merchant_asc", "category_asc", "type_asc"] as const) expect(ids(sortHistory(same, k))).toEqual(["q", "p"]);
    for (const k of ["date_desc", "date_asc", "merchant_asc"] as const) expect(ids(sortHistory([...set].reverse(), k))).toEqual(ids(sortHistory(set, k)));
  });
});

describe("Fix 3A: sort", () => {
  it("date both ways, ties by id", () => {
    expect(ids(sortHistory(rows, "date_desc"))).toEqual(["t2", "t1", "t5", "t6", "t4", "t3"]);
    expect(ids(sortHistory(rows, "date_asc"))).toEqual(["t3", "t4", "t1", "t5", "t6", "t2"]);
  });
  it("merchant case-insensitively; repayments read Card payment; ties newest then id", () => {
    expect(ids(sortHistory(rows, "merchant_asc"))).toEqual(["t1", "t4", "t2", "t5", "t6", "t3"]);
    expect(ids(sortHistory(rows, "merchant_desc"))).toEqual(["t5", "t6", "t3", "t2", "t4", "t1"]);
  });
  it("category with blanks (fees, payments) last", () =>
    expect(ids(sortHistory(rows, "category_asc"))).toEqual(["t5", "t6", "t3", "t1", "t2", "t4"]));
  it("type by its shown name", () =>
    expect(ids(sortHistory(rows, "type_asc"))).toEqual(["t4", "t1", "t5", "t6", "t3", "t2"]));
  it("deterministic: any input order gives the same output, input untouched", () => {
    const shuffled = [rows[3]!, rows[5]!, rows[0]!, rows[2]!, rows[4]!, rows[1]!];
    for (const k of ["date_desc", "date_asc", "merchant_asc", "merchant_desc", "category_asc", "type_asc"] as const)
      expect(ids(sortHistory(shuffled, k))).toEqual(ids(sortHistory(rows, k)));
    expect(ids(rows)).toEqual(["t5", "t1", "t3", "t2", "t4", "t6"]);
  });
});

describe("Fix 3A: filter", () => {
  it("none -> everything", () => expect(filterHistory(rows, NO_FILTER)).toHaveLength(6));
  it("type", () => expect(ids(filterHistory(rows, { ...NO_FILTER, type: "REFUND" }))).toEqual(["t3"]));
  it("category (only purchases/refunds carry one)", () => {
    expect(ids(filterHistory(rows, { ...NO_FILTER, category: "DINING" }))).toEqual(["t5", "t3", "t6"]);
    expect(ids(filterHistory(rows, { ...NO_FILTER, category: "OTHER" }))).toEqual([]);
    expect(categoriesIn(rows)).toEqual(["DINING", "SHOPPING"]);
  });
  it("merchant search, case and spacing insensitive", () => {
    expect(ids(filterHistory(rows, { ...NO_FILTER, merchant: "  SWIG " }))).toEqual(["t5", "t3", "t6"]);
    expect(ids(filterHistory(rows, { ...NO_FILTER, merchant: "card pay" }))).toEqual(["t2"]);
  });
  it("date range inclusive, and combined filters", () => {
    expect(ids(filterHistory(rows, { ...NO_FILTER, from: "2026-12-02", to: "2026-12-03" }))).toEqual(["t5", "t1", "t4", "t6"]);
    const f = { ...NO_FILTER, type: "PURCHASE" as const, merchant: "swiggy", from: "2026-12-03" };
    expect(ids(sortHistory(filterHistory(rows, f), "date_desc"))).toEqual(["t5", "t6"]);
    expect(filterCount(f)).toBe(3);
  });
});
