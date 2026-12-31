import { describe, expect, it } from "vitest";
import sampleTransactions from "../../tests/fixtures/sampleTransactionsTesting.csv?raw";
import {
  AGAIN_NOTE, batchOf, batchPurchasesFor, buildRows, canAddUnlinked, cardsRewritten, detectMapping, detectRole, editorColumns, exportRefs,
  type ImportRow, linkValue, parseCsv, parseStatementAmount, parseStatementDate, pickLink, pinnedColumns, purchaseDatesOf,
  type RecordedPurchases, REFERENCE_NOTE, refKey, resolveCard, SAMPLE_CSV, setSkip, setUnlinked, toEngineCsv, validateAll, validateRow, withRole,
} from "./csvImport";

const CARDS = ["C1", "C2"];
const rowsOf = (text: string, card = "C1") => {
  const grid = parseCsv(text);
  const mapping = detectMapping(grid);
  return { mapping, rows: buildRows(grid, mapping, card, CARDS) };
};

describe("parseCsv", () => {
  it("handles quotes, doubled quotes, CRLF, BOM and blank lines", () => {
    expect(parseCsv('﻿a,b\r\n"x, y","he said ""hi"""\r\n\r\n1,2')).toEqual([["a", "b"], ["x, y", 'he said "hi"'], ["1", "2"]]);
  });
  it("detects semicolon and tab delimiters", () => {
    expect(parseCsv("a;b\n1;2")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv("a\tb\n1\t2")).toEqual([["a", "b"], ["1", "2"]]);
  });
});

describe("header detection", () => {
  it.each([
    ["Date", "txn_date"], ["Txn Date", "txn_date"], ["Transaction Date", "txn_date"], ["Merchant", "merchant"],
    ["Description", "description"], ["Narration", "description"], ["Amount", "amount"], ["Amount (INR)", "amount"],
    ["Debit", "debit"], ["Withdrawal Amount", "debit"], ["Credit", "credit"], ["Dr/Cr", "direction"],
    ["card_id", "card_id"], ["txn_type", "txn_type"], ["Opening balance", null],
  ])("%s -> %s", (h, role) => expect(detectRole(h)).toBe(role));

  it("skips a statement preamble to find the header row", () => {
    const m = detectMapping(parseCsv("Statement for XXXX1234\nPeriod,Jan 2026\nTxn Date,Details,Amount\n01/01/2026,A,10"));
    expect(m.headerRow).toBe(2);
    expect(m.missing).toEqual([]);
  });

  it("reports what is missing and keeps unknown columns unmapped", () => {
    const m = detectMapping(parseCsv("When,What,Value\n01/01/2026,A,10"));
    expect(m.columns.map((c) => c.role)).toEqual([null, null, null]);
    expect(m.missing).toHaveLength(2);
    const fixed = detectMapping(parseCsv("When,What,Value\n01/01/2026,A,10"), { 0: "txn_date", 2: "amount" });
    expect(fixed.missing).toEqual([]);
  });

  it("recognises the engine's own format", () => {
    expect(detectMapping(parseCsv("card_id,txn_date,amount,txn_type,merchant\nC1,2026-01-01,10,PURCHASE,A")).isEngineFormat).toBe(true);
    expect(detectMapping(parseCsv("Date,Amount\n01/01/2026,10")).isEngineFormat).toBe(false);
  });
});

describe("values", () => {
  it.each([
    ["2026-01-05", "2026-01-05"], ["05/01/2026", "2026-01-05"], ["5-1-26", "2026-01-05"], ["05.01.2026", "2026-01-05"],
    ["05 Jan 2026", "2026-01-05"], ["05-Jan-2026", "2026-01-05"], ["Jan 5, 2026", "2026-01-05"],
    ["05/01/2026 14:32:10", "2026-01-05"], ["29/02/2024", "2024-02-29"],
    ["29/02/2026", null], ["31/04/2026", null], ["13/13/2026", null], ["yesterday", null],
  ])("date %s -> %s", (s, iso) => expect(parseStatementDate(s)).toBe(iso));

  it.each([
    ["1,234.50", 123450, null], ["₹ 450", 45000, null], ["500.00 Dr", 50000, "DEBIT"], ["500.00 CR", 50000, "CREDIT"],
    ["-250", 25000, "CREDIT"], ["(99.90)", 9990, "CREDIT"], ["Rs. 1,00,000.10", 10000010, null],
  ])("amount %s -> %d %s", (s, paise, dir) => expect(parseStatementAmount(s)).toEqual({ paise, dir }));

  it("rejects amounts with more than 2 decimals", () => expect(() => parseStatementAmount("1.234")).toThrow());
});

describe("buildRows", () => {
  it("passes the sample statement straight through except the ambiguous credit", () => {
    const { rows } = rowsOf(SAMPLE_CSV);
    expect(rows.map((r) => [r.txn_date, r.amount_paise, r.txn_type, r.issues.length])).toEqual([
      ["2026-01-05", 45000, "PURCHASE", 0],
      ["2026-01-07", 249900, "PURCHASE", 0],
      ["2026-01-09", 49900, "FEE", 0],
      ["2026-01-15", 300000, "PAYMENT", 0],
    ]);
    expect(rows[0]!.merchant).toBe("Swiggy");
    expect(rows[2]!.merchant).toBe("Annual fee"); // description stands in when there is no merchant
  });

  it("flags only the invalid rows", () => {
    const { rows } = rowsOf("Date,Description,Amount\n01/01/2026,Shop,10\nsoon,Shop,10\n02/01/2026,Shop,abc\n03/01/2026,Refund from Shop,-20\n04/01/2026,Shop,0");
    expect(rows.map((r) => r.issues)).toEqual([
      [], ["Unreadable date “soon”"], ["Unreadable amount “abc”"], ["Credit: choose Refund or Repayment"], ["Amount is zero"],
    ]);
    expect(rows[0]!.line).toBe(2);
  });

  it("reads explicit types, Dr/Cr columns and card ids", () => {
    const { rows } = rowsOf("card_id,txn_date,amount,txn_type,ref_txn_id\nC2,2026-01-01,10,purchase,\nC9,2026-01-02,10,REFUND,P1\nC1,2026-01-03,10,REFUND,");
    expect(rows.map((r) => [r.card_id, r.txn_type, r.issues])).toEqual([
      ["C2", "PURCHASE", []], ["C9", "REFUND", ["Unknown card “C9”. Expected the name or ID of one of your cards: “C1”, “C2”"]],
      ["C1", "REFUND", ["Pick the original purchase"]],
    ]);
    const dc = rowsOf("Date,Narration,Amount,Dr/Cr\n01/01/2026,UPI payment received,100,CR\n01/01/2026,Store,100,DR").rows;
    expect(dc.map((r) => r.txn_type)).toEqual(["PAYMENT", "PURCHASE"]);
  });

  it("flags a refund dated before its purchase, recorded or in the same file", () => {
    const grid = parseCsv("card_id,txn_date,amount,txn_type,txn_ref,ref_txn_id\nC1,2026-01-10,10,PURCHASE,X1,\nC1,2026-01-09,5,REFUND,,X1\nC1,2026-01-01,5,REFUND,,P1\nC1,2026-01-12,5,REFUND,,X1");
    const rows = buildRows(grid, detectMapping(grid), "C1", CARDS, new Map([[refKey("C1", "P1"), { date: "2026-01-05", refundable: 500 }]]));
    expect(rows.map((r) => r.issues)).toEqual([
      [], ["Refund is dated before its purchase (2026-01-10)"], ["Refund is dated before its purchase (2026-01-05)"], [],
    ]);
    // fixing the date in the editor clears it
    const dates = purchaseDatesOf(rows, new Map([[refKey("C1", "P1"), "2026-01-05"]]));
    expect(validateRow({ ...rows[2]!, txn_date: "2026-01-05" }, CARDS, dates).issues).toEqual([]);
    expect(dates.get(refKey("C1", "X1"))).toBe("2026-01-10");
  });

  it("fixing a flagged row clears its issues; skipped rows are never flagged", () => {
    const { rows } = rowsOf("Date,Description,Amount\n03/01/2026,Refund from Shop,-20");
    const r = rows[0]!;
    expect(validateRow({ ...r, txn_type: "REFUND", ref_txn_id: "P1" }, CARDS).issues).toEqual([]);
    expect(validateRow({ ...r, skip: true }, CARDS).issues).toEqual([]);
  });
});

describe("toEngineCsv", () => {
  it("writes ready rows only, deterministically, with stable refs per occurrence", () => {
    const text = "Date,Description,Amount\n01/01/2026,\"Shop, Inc\",10\n01/01/2026,\"Shop, Inc\",10\nbad,X,1";
    const a = toEngineCsv(rowsOf(text).rows);
    expect(a).toBe(toEngineCsv(rowsOf(text).rows));
    const lines = a.trim().split("\n");
    expect(lines[0]).toBe("card_id,txn_date,amount,txn_type,posted_date,merchant,description,txn_ref,ref_txn_id,is_emi_converted,emi_tenure_months,category,is_unlinked_refund,mcc_code");
    expect(lines).toHaveLength(3); // the bad row is left out
    expect(lines[1]).toMatch(/^C1,2026-01-01,10,PURCHASE,,"Shop, Inc",,csv-[0-9a-f]{16},,,,,,$/);
    expect(lines[1]).not.toBe(lines[2]); // identical rows keep distinct references
  });

  it("keeps a refund's original reference and drops skipped rows", () => {
    const { rows } = rowsOf("Date,Description,Amount\n03/01/2026,Refund,-20\n04/01/2026,Shop,5");
    const out = toEngineCsv([validateRow({ ...rows[0]!, txn_type: "REFUND", ref_txn_id: "P1" }, CARDS), { ...rows[1]!, skip: true }]);
    expect(out.trim().split("\n")[1]).toMatch(/^C1,2026-01-03,20,REFUND,,Refund,,csv-[0-9a-f]{16},P1,,,,,$/);
    expect(out.trim().split("\n")).toHaveLength(2);
  });
});

describe("a row that is imported again (AGAIN_NOTE, REFERENCE_NOTE)", () => {
  /** What the server knows a row by, of the columns that are sent (`business_key`, bronze.py). */
  const known = (line: string, head = "Date,Merchant,Description,Amount,Category,MCC"): string => { const [names, row] = csvOf(rowsOf(`${head}\n${line}`).rows); return ["card_id", "txn_date", "merchant", "amount", "txn_type", "txn_ref"].map((c) => row![names!.indexOf(c)]).join("|"); };

  it("is another one once its date, merchant, description, amount or type is, and the old one with nothing but another category or MCC", () => {
    const same = known("01/01/2026,Shop,Shoes,10,Shopping,5661");
    expect(same).toMatch(/^C1\|2026-01-01\|Shop\|10\|PURCHASE\|csv-[0-9a-f]{16}$/);
    for (const [what, line] of [["date", "02/01/2026,Shop,Shoes,10,Shopping,5661"], ["merchant", "01/01/2026,Shoe Shop,Shoes,10,Shopping,5661"], ["description", "01/01/2026,Shop,Blue shoes,10,Shopping,5661"], ["amount", "01/01/2026,Shop,Shoes,11,Shopping,5661"]] as const) {
      expect(known(line), what).not.toBe(same);
      expect(AGAIN_NOTE.split(" counts as new")[0], what).toContain(what);
    }
    for (const line of ["01/01/2026,Shop,Shoes,10,Clothes,5661", "01/01/2026,Shop,Shoes,10,Shopping,5812", "01/01/2026,Shop,Shoes,10,,"]) expect(known(line), line).toBe(same);
    expect(AGAIN_NOTE).toMatch(/A new category or MCC alone is ignored\.$/);
    const typed = (type: string): string => known(`01/01/2026,Shop,Shoes,10,${type}`, "Date,Merchant,Description,Amount,Type");
    expect(typed("Fee")).not.toBe(typed("Purchase"));
    expect(AGAIN_NOTE).toContain("amount or type you have changed counts as new");
  });

  it("with a reference of its own is known by that, and its description may change", () => {
    const own = (line: string): string => known(line, "Date,Merchant,Description,Amount,Reference");
    expect(own("01/01/2026,Shop,Shoes,10,B-1")).toBe(own("01/01/2026,Shop,Blue shoes,10,B-1"));
    expect(own("01/01/2026,Shop,Shoes,10,B-1")).not.toBe(own("01/01/2026,Shop,Shoes,10,B-2"));
    expect(REFERENCE_NOTE).toBe("A row with a Reference is known by that instead of its description.");
  });
});

describe("MCC column", () => {
  const lastCell = (rows: ImportRow[]) => toEngineCsv(rows).trim().split("\n").slice(1).map((l) => l.split(",").at(-1));

  it.each(["mcc_code", "MCC", "MCC Code", "Merchant Category Code"])("recognises %s", (h) => expect(detectRole(h)).toBe("mcc_code"));

  it("keeps the code through to the upload, and leaves it empty when a row or file has none", () => {
    expect(lastCell(rowsOf("Date,Merchant,Amount,MCC\n01/01/2026,A,10,0742\n02/01/2026,B,10,").rows)).toEqual(["0742", ""]);
    expect(lastCell(rowsOf("Date,Merchant,Amount\n01/01/2026,A,10").rows)).toEqual([""]);
  });

  it("is kept for an engine-format file and does not change the generated reference", () => {
    const { mapping, rows } = rowsOf("card_id,txn_date,amount,txn_type,mcc_code\nC1,2026-01-01,10,PURCHASE,5411");
    expect(mapping.isEngineFormat).toBe(true);
    expect(lastCell(rows)).toEqual(["5411"]);
    expect(exportRefs(rows)).toEqual(exportRefs([{ ...rows[0]!, mcc_code: "" }]));
  });

  it("flags a malformed code until it is corrected or cleared", () => {
    const { rows } = rowsOf("Date,Merchant,Amount,MCC\n01/01/2026,A,10,54");
    expect(rows[0]!.issues).toEqual(["MCC “54” is not a 4-digit code"]);
    expect(lastCell(rows)).toEqual([]);
    expect(validateRow({ ...rows[0]!, mcc_code: "" }, CARDS).issues).toEqual([]);
    expect(validateRow({ ...rows[0]!, mcc_code: "5411" }, CARDS).issues).toEqual([]);
  });
});

// --- column mapping editor (the unrecognised-column <select>) ----------------------------------------
/** What the editor does on a select change: new overrides, re-analysed mapping, the columns still listed. */
const pick = (grid: string[][], overrides: Record<number, string | null>, pinned: Set<number>, index: number, role: string | null) => {
  const next = withRole(overrides as never, index, role as never);
  const mapping = detectMapping(grid, next, detectMapping(grid).headerRow);
  return { overrides: next, mapping, listed: editorColumns(mapping, pinned).map((c) => [c.header, c.role]) };
};
const csvOf = (rows: ImportRow[]) => toEngineCsv(rows).trim().split("\n").map((l) => l.split(","));
const COL = (name: string) => ["card_id", "txn_date", "amount", "txn_type", "posted_date", "merchant", "description", "txn_ref",
  "ref_txn_id", "is_emi_converted", "emi_tenure_months", "category", "is_unlinked_refund"].indexOf(name);

describe("column mapping editor", () => {
  it.each([["Category", "category"], ["Merchant Category", "category"], ["Transaction Category", "category"], ["categories", "category"]])(
    "recognises %s as %s", (h, role) => expect(detectRole(h)).toBe(role));

  it("lists unrecognised columns; a pick sticks across re-renders (never snaps back to Ignore)", () => {
    const grid = parseCsv("Date,Vendor,Spend Type,Amount\n02/12/2026,Shop A,Shopping,1000");
    const first = detectMapping(grid);
    const pinned = pinnedColumns(first);
    expect(editorColumns(first, pinned).map((c) => [c.header, c.role])).toEqual([["Vendor", null], ["Spend Type", null]]);

    const a = pick(grid, {}, pinned, 1, "merchant");
    expect(a.listed).toEqual([["Vendor", "merchant"], ["Spend Type", null]]); // still listed, showing the pick
    const b = pick(grid, a.overrides, pinned, 2, "category");
    expect(b.listed).toEqual([["Vendor", "merchant"], ["Spend Type", "category"]]);
    // re-analysing the same overrides again (any later re-render) keeps both picks
    expect(editorColumns(detectMapping(grid, b.overrides, 0), pinned).map((c) => c.role)).toEqual(["merchant", "category"]);

    const rows = buildRows(grid, b.mapping, "C1", CARDS);
    expect(rows[0]).toMatchObject({ merchant: "Shop A", category: "Shopping", issues: [] });
    expect(csvOf(rows)[1]![COL("category")]).toBe("Shopping"); // sent to the pipeline, not dropped to OTHER
  });

  it("a role picked by the user wins over an auto-detected column, which falls back to unmatched and is listed", () => {
    const grid = parseCsv("Date,Narration,Notes,Amount\n02/12/2026,Shop A,gift,10");
    const pinned = pinnedColumns(detectMapping(grid));
    const a = pick(grid, {}, pinned, 2, "description");
    expect(a.mapping.columns.map((c) => c.role)).toEqual(["txn_date", null, "description", "amount"]);
    expect(a.listed).toEqual([["Narration", null], ["Notes", "description"]]);
    // the latest pick wins between two hand-picked columns: the earlier one goes back to Ignore
    const b = pick(grid, a.overrides, pinned, 1, "description");
    expect(b.overrides).toEqual({ 1: "description", 2: null });
    expect(b.listed).toEqual([["Narration", "description"], ["Notes", null]]);
    // choosing Ignore on a column is kept as Ignore
    const c = pick(grid, b.overrides, pinned, 1, null);
    expect(c.mapping.columns[1]!.role).toBeNull();
  });

  it("maps a native Category header without the editor; rows keep their category", () => {
    const grid = parseCsv("Date,Merchant,Category,Amount\n02/12/2026,Shop A,\"Food,  Dining\",250");
    const m = detectMapping(grid);
    expect(m.columns[2]!.role).toBe("category");
    expect(editorColumns(m, pinnedColumns(m))).toEqual([]);
    const rows = buildRows(grid, m, "C1", CARDS);
    expect(rows[0]!.category).toBe("Food, Dining");
    expect(toEngineCsv(rows)).toContain(",\"Food, Dining\",,\n");
  });
});

// --- refunds against purchases of the same CSV ------------------------------------------------------------
describe("refunds matched within the same CSV", () => {
  const DEC = "Date,Merchant,Amount\n02/12/2026,Shop A,1000\n06/12/2026,Shop A refund,-400\n01/12/2026,Shop B,500\n08/12/2026,Shop C,3000\n06/12/2026,Shop D,200";
  const asRefund = (rows: ImportRow[], line: number, patch: Partial<ImportRow> = {}) =>
    validateAll(rows.map((r) => (r.line === line ? { ...r, txn_type: "REFUND" as const, ...patch } : r)), CARDS);

  it("offers purchases of the file dated on or before the refund, newest first", () => {
    const rows = asRefund(rowsOf(DEC).rows, 3);
    const refund = rows.find((r) => r.line === 3)!;
    expect(refund.issues).toEqual(["Pick the original purchase"]);
    expect(batchPurchasesFor(batchOf(rows), refund).map((p) => [p.row.line, p.row.txn_date, p.refundable])).toEqual([
      [6, "2026-12-06", 20000], [2, "2026-12-02", 100000], [4, "2026-12-01", 50000], // 08 Dec is after the refund
    ]);
  });

  it("02 Dec purchase + 06 Dec refund in one CSV: linked, ready, and exported with the purchase's reference", () => {
    const rows = asRefund(rowsOf(DEC).rows, 3, pickLink("line:2"));
    expect(rows.map((r) => r.issues)).toEqual([[], [], [], [], []]);
    expect(linkValue(rows[1]!)).toBe("line:2");
    const out = csvOf(rows);
    const purchase = out.find((l) => l[COL("txn_date")] === "2026-12-02")!;
    const refund = out.find((l) => l[COL("txn_type")] === "REFUND")!;
    expect(refund[COL("ref_txn_id")]).toBe(purchase[COL("txn_ref")]);
    expect(refund[COL("ref_txn_id")]).toMatch(/^csv-[0-9a-f]{16}$/);
    expect(refund[COL("is_unlinked_refund")]).toBe("");
    expect(toEngineCsv(rows)).toBe(toEngineCsv(asRefund(rowsOf(DEC).rows, 3, pickLink("line:2")))); // deterministic
  });

  it("flags a link that breaks: later purchase, skipped purchase, more than refundable", () => {
    expect(asRefund(rowsOf(DEC).rows, 3, pickLink("line:5"))[1]!.issues).toEqual(["Refund is dated before its purchase (2026-12-08)"]);
    const skipped = asRefund(rowsOf(DEC).rows.map((r) => (r.line === 2 ? setSkip(r, true) : r)), 3, pickLink("line:2"));
    expect(skipped[1]!.issues).toEqual(["Its purchase (line 2) is skipped"]);
    expect(csvOf(skipped).some((l) => l[COL("txn_type")] === "REFUND")).toBe(false);
    // a second refund of the same purchase: 400 + 700 > 1000; the earlier row in the file keeps its room
    const two = rowsOf(`${DEC}\n07/12/2026,Shop A refund 2,-700`).rows;
    const both = validateAll(two.map((r) => (r.line === 3 || r.line === 7 ? { ...r, txn_type: "REFUND" as const, ...pickLink("line:2") } : r)), CARDS);
    expect(both.find((r) => r.line === 3)!.issues).toEqual([]);
    expect(both.find((r) => r.line === 7)!.issues).toEqual(["More than the ₹600.00 still refundable on its purchase"]);
    expect(batchPurchasesFor(batchOf(both), both.find((r) => r.line === 7)!).find((p) => p.row.line === 2)!.refundable).toBe(60000);
  });
});

// --- "Add anyways": unlinked refunds -----------------------------------------------------------------------
describe("Add anyways (unlinked refund)", () => {
  const base = () => validateAll(rowsOf("Date,Merchant,Amount\n02/12/2026,Shop A,1000\n06/12/2026,Unknown credit,-250").rows
    .map((r) => (r.line === 3 ? { ...r, txn_type: "REFUND" as const } : r)), CARDS);

  it("is offered only while no original purchase is picked", () => {
    const refund = base()[1]!;
    expect(canAddUnlinked(refund)).toBe(true);
    expect(canAddUnlinked({ ...refund, ...pickLink("line:2") })).toBe(false);
    expect(canAddUnlinked({ ...refund, ...pickLink("ref:P1") })).toBe(false);
    expect(canAddUnlinked(base()[0]!)).toBe(false); // purchases never
    expect(setUnlinked({ ...refund, ...pickLink("line:2") }, true).unlinked).toBe(false);
  });

  it("is mutually exclusive with Skip this row", () => {
    const refund = base()[1]!;
    const added = setUnlinked(setSkip(refund, true), true);
    expect([added.unlinked, added.skip]).toEqual([true, false]);
    const skipped = setSkip(added, true);
    expect([skipped.unlinked, skipped.skip]).toEqual([false, true]);
    expect(setSkip(added, false).unlinked).toBe(true); // un-ticking skip leaves Add anyways alone
    // picking a purchase afterwards ends the unlinked state
    expect({ ...added, ...pickLink("line:2") }.unlinked).toBe(false);
  });

  it("imports the refund unlinked, leaving every purchase row untouched", () => {
    const rows = base().map((r) => (r.line === 3 ? setUnlinked(r, true) : r));
    const checked = validateAll(rows, CARDS);
    expect(checked.map((r) => r.issues)).toEqual([[], []]);
    const out = csvOf(checked);
    const refund = out.find((l) => l[COL("txn_type")] === "REFUND")!;
    expect([refund[COL("ref_txn_id")], refund[COL("is_unlinked_refund")], refund[COL("amount")]]).toEqual(["", "true", "250"]);
    const purchase = out.find((l) => l[COL("txn_type")] === "PURCHASE")!;
    expect([purchase[COL("ref_txn_id")], purchase[COL("is_unlinked_refund")]]).toEqual(["", ""]);
    expect(batchPurchasesFor(batchOf(checked), checked[1]!)[0]!.refundable).toBe(100000); // the purchase keeps its full refundable
  });

  it("reads the engine's own is_unlinked_refund column", () => {
    const { rows } = rowsOf("card_id,txn_date,amount,txn_type,is_unlinked_refund\nC1,2026-12-06,25,REFUND,true\nC1,2026-12-06,25,REFUND,");
    expect(rows.map((r) => [r.unlinked, r.issues])).toEqual([[true, []], [false, ["Pick the original purchase"]]]);
  });
});

// --- the tester's sample statement (sampleTransactionsTesting_02.csv) ---------------------------------------------
describe("sample statement: refund linking, over-refunds, Add anyways", () => {
  const SAMPLE_02 = [
    "date,merchant,category,type,amount_inr,description",
    "2026-12-01,FLIPKART,Electronics,Purchase,2450.00,Wireless mechanical keyboard",   // line 2
    "2026-12-03,Swiggy,Dining,Purchase,520.00,Evening snacks order",                   // line 3
    "2026-12-04,FLIPKART,Home & Kitchen,Purchase,3180.00,Electric kettle and canisters", // line 4
    "2026-12-06,FLIPKART,Electronics,Refund,2450.00,Return for wireless mechanical keyboard", // line 5: the refund
    "2026-12-07,Ola Cabs,Commute,Purchase,275.50,Office commute ride",
    "2026-12-08,Jio Fiber,Bills,Purchase,1199.00,Monthly fiber plan",
    "2026-12-10,FLIPKART,Accessories,Purchase,1640.00,Laptop sleeve and mouse",
    "2026-12-11,Zomato,Dining,Purchase,785.00,Weekend dinner",
    "2026-12-12,FLIPKART,Books,Purchase,930.00,Technical reference books",
    "2026-12-14,PVR Cinemas,Movies,Purchase,660.00,Two cinema tickets",
  ].join("\n");
  const load = (recorded: RecordedPurchases = new Map()) => {
    const grid = parseCsv(SAMPLE_02);
    return buildRows(grid, detectMapping(grid), "C1", CARDS, recorded);
  };
  const refundTo = (rows: ImportRow[], value: string, recorded: RecordedPurchases = new Map()) =>
    validateAll(rows.map((r) => (r.line === 5 ? { ...r, ...pickLink(value) } : r)), CARDS, recorded);
  const exported = (rows: ImportRow[]) => csvOf(rows).slice(1);
  const refundLine = (rows: ImportRow[]) => exported(rows).find((l) => l[COL("txn_type")] === "REFUND");

  it("reads every column; only the refund needs attention until it is linked", () => {
    const rows = load();
    expect(rows.map((r) => r.issues.length ? r.line : 0).filter(Boolean)).toEqual([5]);
    expect(rows[3]).toMatchObject({ txn_type: "REFUND", amount_paise: 245000, category: "Electronics", issues: ["Pick the original purchase"] });
    expect(batchPurchasesFor(batchOf(rows), rows[3]!).map((p) => [p.row.line, p.refundable])).toEqual([[4, 318000], [3, 52000], [2, 245000]]);
  });

  it("Case 2: refund 2,450 linked to the 3,180 purchase of the same file -> all 10 rows exported, refund carries its reference", () => {
    const rows = refundTo(load(), "line:4");
    expect(rows.every((r) => r.issues.length === 0)).toBe(true);
    const out = exported(rows);
    expect(out).toHaveLength(10);
    const kettle = out.find((l) => l[COL("description")] === "Electric kettle and canisters")!;
    expect(refundLine(rows)![COL("ref_txn_id")]).toBe(kettle[COL("txn_ref")]);
    expect(refundLine(rows)![COL("is_unlinked_refund")]).toBe("");
    // equal amounts are fine too (2,450 purchase)
    expect(refundTo(load(), "line:2")[3]!.issues).toEqual([]);
  });

  it("Case 3: refund 2,450 against the 520 purchase stays NEEDS FIX and is left out of the upload", () => {
    const rows = refundTo(load(), "line:3");
    expect(rows[3]!.issues).toEqual(["More than the ₹520.00 still refundable on its purchase"]);
    const out = exported(rows);
    expect(out).toHaveLength(9); // the 9 purchases only
    expect(refundLine(rows)).toBeUndefined();
  });

  it("Case 3 on a re-import: the purchase is already recorded with less left; its recorded refundable bounds the refund", () => {
    // first import recorded every purchase; the 3,180 one already has 2,450 refunded (730 left)
    const refs = exportRefs(load().filter((r) => r.txn_type === "PURCHASE"));
    const recorded: RecordedPurchases = new Map(load().filter((r) => r.txn_type === "PURCHASE").map((r) =>
      [refKey("C1", refs.get(r.line)!), { date: r.txn_date, refundable: r.line === 4 ? 73000 : r.amount_paise! }]));
    const rows = load(recorded);
    // recorded copies are offered under "Already recorded", not again under "In this file"
    expect(batchPurchasesFor(batchOf(rows, recorded), rows[3]!)).toEqual([]);
    const kettleRef = refs.get(4)!;
    for (const value of [`ref:${kettleRef}`, "line:4"]) {  // picked from either list
      const linked = refundTo(rows, value, recorded);
      expect(linked[3]!.issues).toEqual(["More than the ₹730.00 still refundable on its purchase"]);
      expect(linkValue(linked[3]!, batchOf(linked, recorded))).toBe(`ref:${kettleRef}`);
      expect(refundLine(linked)).toBeUndefined();
    }
    // a recorded purchase with room is fine and exported with its reference
    const ok = refundTo(rows, `ref:${refs.get(2)}`, recorded);
    expect(ok[3]!.issues).toEqual([]);
    expect(refundLine(ok)![COL("ref_txn_id")]).toBe(refs.get(2));
  });

  it("Case 4: Add anyways exports the whole batch: 9 purchases + the unlinked refund", () => {
    const rows = validateAll(load().map((r) => (r.line === 5 ? setUnlinked(r, true) : r)), CARDS);
    expect(rows.every((r) => r.issues.length === 0)).toBe(true);
    const out = exported(rows);
    expect(out).toHaveLength(10);
    expect(out.filter((l) => l[COL("txn_type")] === "PURCHASE")).toHaveLength(9);
    expect([refundLine(rows)![COL("ref_txn_id")], refundLine(rows)![COL("is_unlinked_refund")]]).toEqual(["", "true"]);
  });
});
// --- a row may name its card by ID or by the name Setup shows ---------------------------------------------
describe("which card a row names", () => {
  const AXIS = { card_id: "f-axis", display_name: "F_AXIS" };
  const SLICE = { card_id: "slice", display_name: "Slice  Card" };

  it.each(["f-axis", "F_AXIS", "  F_AXIS ", "f_axis", "F_Axis", "F-AXIS"])("%j is the card with ID f-axis", (cell) => {
    expect(resolveCard([AXIS, SLICE], cell)).toEqual({ id: "f-axis" });
  });

  it("ignores case and runs of spaces in a name, and finds the right card among several", () => {
    expect(resolveCard([AXIS, SLICE], "  slice card")).toEqual({ id: "slice" });
    expect(resolveCard([AXIS, SLICE], "SLICE   CARD")).toEqual({ id: "slice" });
  });

  it("an exact ID wins over another card's name", () => {
    const cards = [{ card_id: "x", display_name: "y" }, { card_id: "y", display_name: "z" }];
    expect(resolveCard(cards, "y")).toEqual({ id: "y" });
    expect(resolveCard(cards, "Z")).toEqual({ id: "y" });
  });

  it("never guesses between cards that fit equally, or when nothing fits", () => {
    const twins = [{ card_id: "a", display_name: "Twin" }, { card_id: "b", display_name: "twin" }];
    expect(resolveCard(twins, "TWIN")).toEqual({ id: null, ambiguous: twins });
    expect(resolveCard([AXIS], "F_AXI")).toEqual({ id: null, ambiguous: [] });
    expect(resolveCard([AXIS], "  ")).toEqual({ id: null, ambiguous: [] });
  });

  it("flags a name that fits several cards and a card that does not exist, saying what was expected", () => {
    const grid = (card: string) => parseCsv(`card_id,txn_date,amount,txn_type\n${card},2026-01-01,10,PURCHASE`);
    const rowFor = (card: string, known: Parameters<typeof buildRows>[3]) => buildRows(grid(card), detectMapping(grid(card)), "a", known)[0]!;
    expect(rowFor("Twin", [{ card_id: "a", display_name: "Twin" }, { card_id: "b", display_name: "TWIN" }]).issues)
      .toEqual(["“Twin” fits more than one card (“Twin” (ID a), “TWIN” (ID b)). Use the card ID."]);
    expect(rowFor("F_AXI", [AXIS]).issues).toEqual(["Unknown card “F_AXI”. Expected the name or ID of one of your cards: “F_AXIS” (ID f-axis)"]);
    expect(rowFor("Nope", []).issues).toEqual(["Unknown card “Nope”. No cards are set up yet."]);
    const many = ["a", "b", "c", "d", "e"].map((id) => ({ card_id: id, display_name: id.toUpperCase() }));
    expect(rowFor("Nope", many).issues[0]).toBe("Unknown card “Nope”. Expected the name or ID of one of your cards: “A” (ID a), “B” (ID b), “C” (ID c), “D” (ID d), …");
  });
});

describe("sampleTransactionsTesting.csv: every row names the card F_AXIS", () => {
  const grid = parseCsv(sampleTransactions);
  const mapping = detectMapping(grid);
  const cards = [{ card_id: "f-axis", display_name: "F_AXIS" }];  // the card Setup made from the name F_AXIS

  it("is a file in the engine's own format, 12 purchases", () => {
    expect(mapping.isEngineFormat).toBe(true);
    expect(mapping.missing).toEqual([]);
    expect(grid).toHaveLength(13);
  });

  it("was rejected row by row when only IDs were matched (the bug)", () => {
    const rows = buildRows(grid, mapping, "f-axis", ["f-axis"]);
    expect(rows).toHaveLength(12);
    expect(rows.every((r) => r.issues.length === 1 && r.issues[0]!.startsWith("Unknown card “F_AXIS”"))).toBe(true);
  });

  it("imports every row without Unknown card once the card's name is matched", () => {
    const rows = buildRows(grid, mapping, "f-axis", cards);
    expect(rows).toHaveLength(12);
    expect(rows.flatMap((r) => r.issues)).toEqual([]);
    expect(new Set(rows.map((r) => r.card_id))).toEqual(new Set(["f-axis"]));
    expect(rows[0]).toMatchObject({ txn_date: "2026-12-01", amount_paise: 129_900, txn_type: "PURCHASE", merchant: "FLIPKART_02",
      mcc_code: "5999", description: "USB-C Hub", cardAsWritten: "F_AXIS" });
    expect(rows.reduce((sum, r) => sum + r.amount_paise!, 0)).toBe(2_159_400);
  });

  it("is uploaded as rows with the card's ID, never as the file written with the name", () => {
    const rows = buildRows(grid, mapping, "f-axis", cards);
    expect(cardsRewritten(rows)).toBe(true);
    const lines = toEngineCsv(rows).trim().split("\n");
    expect(lines).toHaveLength(13);
    const at = lines[0]!.split(",").indexOf("card_id");
    expect(lines.slice(1).map((l) => l.split(",")[at])).toEqual(Array(12).fill("f-axis"));
    expect(lines.join("\n")).not.toContain("F_AXIS");
  });

  it("the same file written with the ID needs no rewriting, and both import the same rows", () => {
    const byId = parseCsv(sampleTransactions.replaceAll("F_AXIS", "f-axis"));
    const rows = buildRows(byId, detectMapping(byId), "f-axis", cards);
    expect(cardsRewritten(rows)).toBe(false);
    expect(toEngineCsv(rows)).toBe(toEngineCsv(buildRows(grid, mapping, "f-axis", cards)));
  });

  it("stays valid after an edit, which revalidates every row by the card's ID", () => {
    const rows = buildRows(grid, mapping, "f-axis", cards);
    const edited = validateAll(rows.map((r, i) => (i === 0 ? { ...r, merchant: "FLIPKART_03" } : r)), cards);
    expect(edited.flatMap((r) => r.issues)).toEqual([]);
    expect(edited[0]!.card_id).toBe("f-axis");
  });

  it("a misspelt card name is flagged on every row with the card that was expected", () => {
    const wrong = parseCsv(sampleTransactions.replaceAll("F_AXIS", "F_AXI"));
    const rows = buildRows(wrong, detectMapping(wrong), "f-axis", cards);
    expect(new Set(rows.map((r) => r.issues[0]))).toEqual(new Set(["Unknown card “F_AXI”. Expected the name or ID of one of your cards: “F_AXIS” (ID f-axis)"]));
  });
});
