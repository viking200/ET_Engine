// Bank-statement CSV -> the engine's upload format (card_id, txn_date, amount, txn_type, ...).
// Pure functions, no DOM: header auto-detection, per-row validation and canonical CSV output.
// Money stays integer paise via money.ts (string handling only); no reward/cycle logic lives here.
import { formatPaise, ParseError, paiseToInput, parseRupeesToPaise } from "./money";

/** Engine upload columns, in the order bronze documents them. */
export const ENGINE_COLUMNS = ["card_id", "txn_date", "amount", "txn_type", "posted_date", "merchant", "description",
  "txn_ref", "ref_txn_id", "is_emi_converted", "emi_tenure_months", "category", "is_unlinked_refund", "mcc_code"] as const;
const ENGINE_REQUIRED = ["card_id", "txn_date", "amount", "txn_type"];

/** What a statement column can mean. */
export type ColRole = "txn_date" | "posted_date" | "merchant" | "description" | "category" | "amount" | "debit" | "credit"
  | "direction" | "txn_type" | "txn_ref" | "ref_txn_id" | "card_id" | "is_emi_converted" | "emi_tenure_months"
  | "is_unlinked_refund" | "mcc_code";

export const ROLE_LABELS: Record<ColRole, string> = {
  txn_date: "Date", posted_date: "Posted date", merchant: "Merchant", description: "Description", category: "Category",
  amount: "Amount", debit: "Debit amount", credit: "Credit amount", direction: "Dr / Cr flag",
  txn_type: "Type", txn_ref: "Reference", ref_txn_id: "Original reference", card_id: "Card ID",
  is_emi_converted: "EMI flag", emi_tenure_months: "EMI tenure", is_unlinked_refund: "Unlinked refund flag", mcc_code: "MCC",
};

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Normalized header text -> role. Covers the engine's own names and common Indian bank exports. */
const ALIASES: Record<string, ColRole> = Object.fromEntries(([
  ["txn_date", ["txndate", "date", "transactiondate", "trandate", "trxndate", "dateoftransaction", "txnsdate", "purchasedate"]],
  ["posted_date", ["posteddate", "postingdate", "postdate", "valuedate", "settlementdate"]],
  ["merchant", ["merchant", "merchantname", "payee", "store", "shop"]],
  ["description", ["description", "details", "narration", "particulars", "remarks", "transactiondetails", "transactiondescription", "txndetails"]],
  ["category", ["category", "categories", "categoryname", "merchantcategory", "spendcategory", "spendscategory", "txncategory", "transactioncategory", "expensecategory"]],
  ["amount", ["amount", "amt", "transactionamount", "txnamount", "amountinr", "amountrs", "inramount", "billingamount", "amountin"]],
  ["debit", ["debit", "debitamount", "debitamt", "withdrawal", "withdrawalamount", "dramount"]],
  ["credit", ["credit", "creditamount", "creditamt", "deposit", "depositamount", "cramount"]],
  ["direction", ["drcr", "crdr", "debitcredit", "creditdebit", "drorcr", "crordr"]],
  ["txn_type", ["txntype", "type", "transactiontype"]],
  ["txn_ref", ["txnref", "reference", "referenceno", "refno", "referencenumber", "transactionid", "txnid"]],
  ["ref_txn_id", ["reftxnid", "originalref", "originaltxnref"]],
  ["card_id", ["cardid"]],
  ["is_emi_converted", ["isemiconverted", "emi"]],
  ["emi_tenure_months", ["emitenuremonths", "tenure", "emitenure"]],
  ["is_unlinked_refund", ["isunlinkedrefund", "unlinkedrefund"]],
  ["mcc_code", ["mcccode", "mcc", "merchantcategorycode"]],
] as [ColRole, string[]][]).flatMap(([role, names]) => names.map((n) => [n, role])));

export function detectRole(header: string): ColRole | null {
  return ALIASES[key(header)] ?? null;
}

// --- CSV text parsing ------------------------------------------------------------------------------
/** RFC 4180 style: quoted fields, doubled quotes, CRLF/LF, a leading BOM; delimiter , ; or tab. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const first = src.split(/\r?\n/, 1)[0] ?? "";
  const delim = [",", ";", "\t"].reduce((best, d) => (first.split(d).length > first.split(best).length ? d : best), ",");
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (q) {
      if (ch === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"' && cell === "") q = true;
    else if (ch === delim) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

// --- column mapping --------------------------------------------------------------------------------
export interface ColumnInfo { index: number; header: string; role: ColRole | null; auto: boolean }
export interface Mapping { headerRow: number; columns: ColumnInfo[]; missing: string[]; isEngineFormat: boolean }

/** Each role goes to one column. A role the user picked wins over a column that only auto-detected it (that
 *  column falls back to unmatched); otherwise the first column wins. */
function assign(headers: string[], overrides: Record<number, ColRole | null>): ColumnInfo[] {
  const forced = (i: number) => Object.prototype.hasOwnProperty.call(overrides, i);
  const picked = new Set(headers.map((_, i) => (forced(i) ? overrides[i] : null)).filter((r): r is ColRole => !!r));
  const used = new Set<ColRole>();
  return headers.map((h, index) => {
    let role = forced(index) ? overrides[index] ?? null : detectRole(h);
    if (role && !forced(index) && picked.has(role)) role = null;
    if (role && used.has(role)) role = null;
    if (role) used.add(role);
    return { index, header: h.trim(), role, auto: !forced(index) };
  });
}

/** Overrides after the user picks `role` (null = Ignore) for column `index`. The latest pick wins: another column
 *  the user had given the same role goes back to Ignore (auto-detected ones yield in `assign`). */
export function withRole(overrides: Record<number, ColRole | null>, index: number, role: ColRole | null): Record<number, ColRole | null> {
  const out: Record<number, ColRole | null> = {};
  for (const [k, v] of Object.entries(overrides)) out[Number(k)] = role !== null && v === role ? null : v;
  out[index] = role;
  return out;
}

/** Columns offered for matching when a file is opened: every named column while a required one is missing,
 *  otherwise the unrecognised ones. */
export function pinnedColumns(m: Mapping): Set<number> {
  return new Set(m.columns.filter((c) => c.header && (m.missing.length > 0 || !c.role)).map((c) => c.index));
}

/** What the column editor lists: the pinned columns, every column the user matched by hand and any column left
 *  unmatched. A column therefore never disappears once the user picks a role for it: its select keeps the pick. */
export function editorColumns(m: Mapping, pinned: ReadonlySet<number>): ColumnInfo[] {
  return m.columns.filter((c) => c.header && (pinned.has(c.index) || !c.auto || !c.role));
}

function missingRoles(cols: ColumnInfo[]): string[] {
  const has = (r: ColRole) => cols.some((c) => c.role === r);
  const out: string[] = [];
  if (!has("txn_date")) out.push("a Date column");
  if (!has("amount") && !has("debit") && !has("credit")) out.push("an Amount (or Debit / Credit) column");
  return out;
}

/** Statements often carry a preamble (account name, period…): the header is the first of the leading rows
 *  that yields a date and an amount column. */
export function detectMapping(rows: string[][], overrides: Record<number, ColRole | null> = {}, headerRow?: number): Mapping {
  let hr = headerRow ?? 0;
  if (headerRow === undefined) {
    const found = rows.slice(0, 30).findIndex((r) => missingRoles(assign(r, {})).length === 0);
    hr = found < 0 ? 0 : found;
  }
  const headers = rows[hr] ?? [];
  const columns = assign(headers, overrides);
  const names = headers.map((h) => h.trim());
  const isEngineFormat = ENGINE_REQUIRED.every((c) => names.includes(c)) && names.every((n) => (ENGINE_COLUMNS as readonly string[]).includes(n));
  return { headerRow: hr, columns, missing: missingRoles(columns), isEngineFormat };
}

// --- values ----------------------------------------------------------------------------------------
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

function iso(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1) return null;
  const dim = [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;
  if (d > dim) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Statement date -> ISO YYYY-MM-DD. Numeric day/month order is read as DD/MM (Indian statements). */
export function parseStatementDate(input: string): string | null {
  const s = input.trim().replace(/[T ]\d{1,2}:\d{2}(:\d{2})?(\s*[ap]m)?.*$/i, "").trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) return iso(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(s);
  if (m) return iso(+m[3]!, +m[2]!, +m[1]!);
  m = /^(\d{1,2})[-/. ]([a-z]{3,4})[a-z]*[-/., ]+(\d{2}|\d{4})$/i.exec(s);
  if (m && MONTHS[m[2]!.toLowerCase()]) return iso(+m[3]!, MONTHS[m[2]!.toLowerCase()]!, +m[1]!);
  m = /^([a-z]{3,4})[a-z]*[ -](\d{1,2}),?[ -](\d{4})$/i.exec(s);
  if (m && MONTHS[m[1]!.toLowerCase()]) return iso(+m[3]!, MONTHS[m[1]!.toLowerCase()]!, +m[2]!);
  return null;
}

export type Direction = "DEBIT" | "CREDIT";

/** "₹1,234.50 Dr" / "-500" / "(500.00)" -> paise + direction found in the text itself (null if none). */
export function parseStatementAmount(input: string): { paise: number; dir: Direction | null } {
  let s = input.trim();
  let dir: Direction | null = null;
  const suffix = /\s*\b(dr|cr|debit|credit)\.?$/i.exec(s);
  if (suffix) { dir = /^(cr|credit)/i.test(suffix[1]!) ? "CREDIT" : "DEBIT"; s = s.slice(0, suffix.index); }
  s = s.replace(/^(₹|rs\.?|inr)\s*/i, "").trim();
  if (/^\(.*\)$/.test(s)) { s = s.slice(1, -1); dir = "CREDIT"; }
  if (s.startsWith("-")) { s = s.slice(1); dir = "CREDIT"; } else if (s.startsWith("+")) s = s.slice(1);
  return { paise: parseRupeesToPaise(s), dir };
}

function directionWord(v: string): Direction | null {
  const k = key(v);
  if (["dr", "d", "debit", "db"].includes(k)) return "DEBIT";
  if (["cr", "c", "credit"].includes(k)) return "CREDIT";
  return null;
}

/** Types the import can write; PAYMENT (repayment) is allowed for statement uploads only. */
export type ImportType = "PURCHASE" | "REFUND" | "FEE" | "PAYMENT";
export const IMPORT_TYPE_LABELS: Record<ImportType, string> = { PURCHASE: "Purchase", REFUND: "Refund", FEE: "Card fee", PAYMENT: "Repayment" };

const FEE_TEXT = /\b(annual fee|joining fee|renewal fee|late (payment )?(fee|charges?)|finance charges?|processing fee|over ?limit fee|fuel surcharge|membership fee|card fee)\b/i;
const PAYMENT_TEXT = /\b(payment received|thank you|repayment|bill ?pay(ment)?|autopay|auto debit|bbps|card payment|payment - |neft|imps|rtgs)\b/i;

// --- which card a row names ------------------------------------------------------------------------
/** A card as the importer knows it: its internal ID and the name Setup shows. */
export interface CardRef { card_id: string; display_name: string }
/** The cards a row may name. A bare string is an ID with no other name. */
export type KnownCards = readonly (string | CardRef)[];

const asRefs = (known: KnownCards): CardRef[] => known.map((k) => (typeof k === "string" ? { card_id: k, display_name: k } : k));
/** How a card cell is compared with names and IDs: trimmed, runs of spaces collapsed, case ignored. */
const nameKey = (s: string): string => s.trim().replace(/\s+/g, " ").toLowerCase();

export type CardMatch = { id: string } | { id: null; ambiguous: CardRef[] };

/** The card a file's card cell names. An exact card ID wins; otherwise the cell may be a card's display name or ID
 *  in any case. Several cards fitting is never guessed at (`ambiguous` lists them); none fitting has none listed. */
export function resolveCard(known: KnownCards, text: string): CardMatch {
  const cards = asRefs(known);
  const ref = text.trim();
  const exact = cards.find((c) => c.card_id === ref);
  if (exact) return { id: exact.card_id };
  const key = nameKey(ref);
  const hits = key ? cards.filter((c) => nameKey(c.card_id) === key || nameKey(c.display_name) === key) : [];
  return hits.length === 1 ? { id: hits[0]!.card_id } : { id: null, ambiguous: hits };
}

const cardLabel = (c: CardRef): string => (c.display_name === c.card_id ? `“${c.card_id}”` : `“${c.display_name}” (ID ${c.card_id})`);
const cardList = (cards: CardRef[]): string => cards.slice(0, 4).map(cardLabel).join(", ") + (cards.length > 4 ? ", …" : "");

/** The issue for a card cell that names no single card; it says what would have matched. */
export function unknownCardIssue(known: KnownCards, text: string, ambiguous: CardRef[] = []): string {
  if (ambiguous.length) return `“${text}” fits more than one card (${cardList(ambiguous)}). Use the card ID.`;
  const cards = asRefs(known);
  return cards.length ? `Unknown card “${text}”. Expected the name or ID of one of your cards: ${cardList(cards)}`
    : `Unknown card “${text}”. No cards are set up yet.`;
}

/** The row with its card cell turned into the card's ID, when it names a card some other way (display name,
 *  another case or spacing). Rows that name no single card are left as written, for validation to report. */
function withCard(r: ImportRow, known: KnownCards): ImportRow {
  const m = resolveCard(known, r.card_id);
  return m.id !== null && m.id !== r.card_id ? { ...r, card_id: m.id } : r;
}

/** True when a row's card cell was not the card's ID as written: the file itself would not import as it is, so
 *  what is uploaded must be the rows with their IDs (`toEngineCsv`). */
export const cardsRewritten = (rows: readonly ImportRow[]): boolean => rows.some((r) => r.cardAsWritten !== "" && r.cardAsWritten !== r.card_id);

// --- rows ------------------------------------------------------------------------------------------
export interface ImportRow {
  line: number;          // 1-based line in the file (for messages)
  /** The card's ID: what the file's card cell named (an ID or a display name), else the card chosen for the file. */
  card_id: string;
  /** The card cell exactly as the file wrote it ("" when the file has no card column or the cell is empty). */
  cardAsWritten: string;
  txn_date: string;      // ISO, or "" when unreadable
  merchant: string;
  description: string;
  /** The statement's own category text ("" when none); the pipeline uses it when no merchant mapping applies. */
  category: string;
  amount_paise: number | null;
  txn_type: ImportType | "";
  txn_ref: string;
  /** Refund: reference of the original purchase (recorded, or named by the file). */
  ref_txn_id: string;
  /** Refund: `line` of the original purchase when it is a row of this same file (its reference is only known
   *  at export, when rows without one get theirs). Takes precedence over `ref_txn_id`. */
  ref_line: number | null;
  /** Refund the user chose to add without an original purchase ("Add anyways"); never together with `skip`. */
  unlinked: boolean;
  is_emi_converted: boolean;
  emi_tenure_months: string;
  /** Optional 4-digit merchant category code ("" when the row has none). */
  mcc_code: string;
  skip: boolean;
  issues: string[];
  /** Raw cells that failed to parse, so the editor can show what the file said. */
  rawDate: string;
  rawAmount: string;
}

/** `card|reference` -> ISO date of the purchase carrying that reference (what a refund row names). */
export type PurchaseDates = ReadonlyMap<string, string>;
export const refKey = (card: string, ref: string): string => `${card}|${ref}`;

/** `known` (already recorded purchases) plus the purchases in these rows; the earliest date wins per reference. */
export function purchaseDatesOf(rows: readonly ImportRow[], known: PurchaseDates = new Map()): PurchaseDates {
  const out = new Map(known);
  for (const r of rows) {
    if (r.skip || r.txn_type !== "PURCHASE" || !r.txn_ref || !r.txn_date) continue;
    const k = refKey(r.card_id, r.txn_ref), cur = out.get(k);
    if (!cur || r.txn_date < cur) out.set(k, r.txn_date);
  }
  return out;
}

/** A purchase already recorded for the user (what the "Already recorded" refund picker lists). */
export interface RecordedPurchase { date: string; refundable: number }
/** `card|reference` -> recorded purchase. */
export type RecordedPurchases = ReadonlyMap<string, RecordedPurchase>;
const datesOf = (recorded: RecordedPurchases): PurchaseDates => new Map([...recorded].map(([k, v]) => [k, v.date]));

// --- the same row again ----------------------------------------------------------------------------------
/** What becomes of a file that is imported again, at the top of the import. The server knows a row by its card, date, merchant, amount, type and
 *  reference (`business_key`, bronze.py), and `exportRefs` makes the reference of a row that has none out of its description as well. So with one
 *  of these changed it is another row, and with nothing but another category or MCC it is the one that is here, as it is. */
export const AGAIN_NOTE = "Rows that are here already are not added twice. One whose date, merchant, description, amount or type you have changed counts as new: delete the old one first, in **Transactions → Transaction history**. A new category or MCC alone is ignored.";
/** The exception to it, beside the columns a file can have. */
export const REFERENCE_NOTE = "A row with a Reference is known by that instead of its description.";

// --- refunds against purchases of the same file or recorded ones ----------------------------------------
const isReady = (r: ImportRow): boolean => !r.skip && !r.issues.length;
const exportable = (r: ImportRow): boolean => isReady(r) && r.amount_paise !== null && !!r.txn_type;

/** References `toEngineCsv` writes for the ready rows (line -> reference): the file's own, else `csv-<hash of the
 *  row and its occurrence>`. Deterministic, so the same statement imported again gets the same references. */
export function exportRefs(rows: readonly ImportRow[]): Map<number, string> {
  const seen = new Map<string, number>();
  const out = new Map<number, string>();
  for (const r of rows) {
    if (!exportable(r)) continue;
    let ref = r.txn_ref;
    if (!ref) {
      const base = [r.card_id, r.txn_date, r.txn_type, r.amount_paise, r.merchant, r.description].join("|");
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      ref = `csv-${stableRef(`${base}|${n}`)}`;
    }
    out.set(r.line, ref);
  }
  return out;
}

/** The file's rows plus what refund checks look up in them. */
export interface Batch {
  rows: readonly ImportRow[];
  recorded: RecordedPurchases;
  refOf: ReadonlyMap<number, string>;
  byLine: ReadonlyMap<number, ImportRow>;
}
export function batchOf(rows: readonly ImportRow[], recorded: RecordedPurchases = new Map()): Batch {
  return { rows, recorded, refOf: exportRefs(rows), byLine: new Map(rows.map((r) => [r.line, r])) };
}

/** Does refund row `r` name purchase row `p` (by line, or by the reference the file gives `p`)? */
const namesPurchase = (r: ImportRow, p: ImportRow): boolean =>
  r.ref_line !== null ? r.ref_line === p.line : !!p.txn_ref && r.ref_txn_id === p.txn_ref && r.card_id === p.card_id;

/** What a refund reverses. `room` = refundable before this file's refunds; `value` = its picker value. */
export interface Original { key: string; value: string; date: string; room: number }

/** A purchase row of the file as an original: the recorded purchase when it is one already (same statement
 *  imported again: its recorded refunds count), else the row itself. */
function asOriginal(b: Batch, p: ImportRow): Original {
  const ref = b.refOf.get(p.line);
  const rec = ref ? b.recorded.get(refKey(p.card_id, ref)) : undefined;
  return rec && ref ? { key: `ref:${refKey(p.card_id, ref)}`, value: `ref:${ref}`, date: rec.date, room: rec.refundable }
    : { key: `line:${p.line}`, value: `line:${p.line}`, date: p.txn_date, room: p.amount_paise ?? 0 };
}

/** The original a refund row names, when it is a ready purchase of the file or a recorded purchase (null otherwise). */
export function originalOf(b: Batch, r: ImportRow): Original | null {
  if (r.ref_line !== null) {
    const p = b.byLine.get(r.ref_line);
    return p && p.txn_type === "PURCHASE" && p.card_id === r.card_id && isReady(p) ? asOriginal(b, p) : null;
  }
  if (!r.ref_txn_id) return null;
  const p = b.rows.find((x) => x.txn_type === "PURCHASE" && isReady(x) && namesPurchase(r, x));
  if (p) return asOriginal(b, p);
  const k = refKey(r.card_id, r.ref_txn_id);
  const rec = b.recorded.get(k);
  return rec ? { key: `ref:${k}`, value: `ref:${r.ref_txn_id}`, date: rec.date, room: rec.refundable } : null;
}

/** Original key -> amount the ready refund rows before line `line` take from it (file order, as the upload check). */
export function claimsBefore(b: Batch, line: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of b.rows) {
    if (r.line >= line || r.txn_type !== "REFUND" || !isReady(r) || !r.amount_paise) continue;
    const o = originalOf(b, r);
    if (o) out.set(o.key, (out.get(o.key) ?? 0) + r.amount_paise);
  }
  return out;
}
export const recordedKey = (card: string, ref: string): string => `ref:${refKey(card, ref)}`;

export interface BatchPurchase { row: ImportRow; refundable: number }

/** Purchases of this file refund row `refund` can reverse: same card, ready (not skipped, no issues), dated on or
 *  before the refund (earlier or same day), not recorded already (those are listed with the recorded purchases).
 *  Newest first, like the recorded purchases. */
export function batchPurchasesFor(b: Batch, refund: ImportRow): BatchPurchase[] {
  const claims = claimsBefore(b, refund.line);
  return b.rows
    .filter((p) => p.line !== refund.line && p.txn_type === "PURCHASE" && isReady(p) && p.card_id === refund.card_id
      && p.amount_paise !== null && !!p.txn_date && (!refund.txn_date || p.txn_date <= refund.txn_date)
      && asOriginal(b, p).key === `line:${p.line}`)
    .sort((x, y) => (x.txn_date === y.txn_date ? x.line - y.line : x.txn_date < y.txn_date ? 1 : -1))
    .map((row) => ({ row, refundable: Math.max((row.amount_paise ?? 0) - (claims.get(`line:${row.line}`) ?? 0), 0) }));
}

/** Picker value of a refund row's link: `line:<n>` (this file), `ref:<reference>` (recorded), "" (none). */
export function linkValue(r: ImportRow, b?: Batch): string {
  const o = b ? originalOf(b, r) : null;
  if (o) return o.value;
  return r.ref_line !== null ? `line:${r.ref_line}` : r.ref_txn_id ? `ref:${r.ref_txn_id}` : "";
}

/** Row patch for a picker value (see `linkValue`). Picking a purchase ends "Add anyways". */
export function pickLink(value: string): Pick<ImportRow, "ref_line" | "ref_txn_id"> & { unlinked?: false } {
  if (value.startsWith("line:")) return { ref_line: Number(value.slice(5)), ref_txn_id: "", unlinked: false };
  if (value.startsWith("ref:")) return { ref_line: null, ref_txn_id: value.slice(4), unlinked: false };
  return { ref_line: null, ref_txn_id: "" };
}

/** "Add anyways" is offered on a refund row that has no original purchase picked. */
export const canAddUnlinked = (r: ImportRow): boolean => r.txn_type === "REFUND" && r.ref_line === null && !r.ref_txn_id;

/** "Skip this row" and "Add anyways" are mutually exclusive: turning one on turns the other off. */
export function setSkip(r: ImportRow, on: boolean): ImportRow {
  return { ...r, skip: on, unlinked: on ? false : r.unlinked };
}
export function setUnlinked(r: ImportRow, on: boolean): ImportRow {
  return { ...r, unlinked: on && canAddUnlinked(r), skip: on ? false : r.skip };
}

/** Recomputes `issues` for a row (also used after inline edits). For a refund, `batch` (the file with its
 *  purchases validated) and `claims` (what earlier refund rows took, see `claimsBefore`) bound the amount by what
 *  its original still has refundable: 0 < amount <= remaining refundable, as the API enforces. */
export function validateRow(row: ImportRow, knownCards: KnownCards, purchaseDates: PurchaseDates = new Map(),
                            batch?: Batch, claims: ReadonlyMap<string, number> = new Map()): ImportRow {
  const issues: string[] = [];
  const r = withCard(row, knownCards);  // a card named by its display name carries its ID from here on
  if (!r.skip) {
    const card = resolveCard(knownCards, r.card_id);
    if (!r.card_id) issues.push("No card");
    else if (card.id === null) issues.push(unknownCardIssue(knownCards, r.card_id, card.ambiguous));
    if (!r.txn_date) issues.push(r.rawDate ? `Unreadable date “${r.rawDate}”` : "Missing date");
    if (r.amount_paise === null) issues.push(r.rawAmount ? `Unreadable amount “${r.rawAmount}”` : "Missing amount");
    else if (r.amount_paise === 0) issues.push("Amount is zero");
    if (!r.txn_type) issues.push("Credit: choose Refund or Repayment");
    if (r.txn_type === "REFUND") {
      const p = r.ref_line !== null ? batch?.byLine.get(r.ref_line) : undefined;
      if (r.ref_line !== null && (!p || p.txn_type !== "PURCHASE" || p.card_id !== r.card_id)) issues.push("Pick the original purchase");
      else if (p?.skip) issues.push(`Its purchase (line ${p.line}) is skipped`);
      else if (p?.issues.length) issues.push(`Fix its purchase (line ${p.line}) first`);
      else if (r.ref_line !== null || r.ref_txn_id) {
        const o = batch ? originalOf(batch, r) : null;
        const bought = o?.date ?? purchaseDates.get(refKey(r.card_id, r.ref_txn_id));
        if (bought && r.txn_date && r.txn_date < bought) issues.push(`Refund is dated before its purchase (${bought})`);
        if (o && r.amount_paise) {
          const left = Math.max(o.room - (claims.get(o.key) ?? 0), 0);
          if (r.amount_paise > left)
            issues.push(left ? `More than the ${formatPaise(left)} still refundable on its purchase` : "Its purchase is already fully refunded");
        }
      } else if (!r.unlinked) issues.push("Pick the original purchase");
    }
    if (r.is_emi_converted && (r.txn_type !== "PURCHASE" || !/^\d+$/.test(r.emi_tenure_months))) issues.push("EMI needs a purchase and a tenure");
    if (r.mcc_code && !/^[0-9]{4}$/.test(r.mcc_code)) issues.push(`MCC “${r.mcc_code}” is not a 4-digit code`);
  }
  return { ...r, issues };
}

/** Validates every row: other rows first, then refunds in file order, each against what its original (a purchase
 *  of the file or a `recorded` one) has left after the earlier ready refund rows. */
export function validateAll(input: readonly ImportRow[], knownCards: KnownCards, recorded: RecordedPurchases = new Map()): ImportRow[] {
  const rows = input.map((r) => withCard(r, knownCards));  // cards by ID first: references and dates are keyed by it
  const dates = purchaseDatesOf(rows, datesOf(recorded));
  const first = rows.map((r) => (r.txn_type === "REFUND" ? r : validateRow(r, knownCards, dates)));
  const batch = batchOf(first, recorded);  // purchases final: refund rows never change purchase references
  const claims = new Map<string, number>();
  const out = [...first];
  const refunds = first.map((_, i) => i).filter((i) => first[i]!.txn_type === "REFUND").sort((x, y) => first[x]!.line - first[y]!.line);
  for (const i of refunds) {
    const v = validateRow(first[i]!, knownCards, dates, batch, claims);
    out[i] = v;
    const o = isReady(v) && v.amount_paise ? originalOf(batch, v) : null;
    if (o) claims.set(o.key, (claims.get(o.key) ?? 0) + v.amount_paise!);
  }
  return out;
}

function cell(row: string[], cols: ColumnInfo[], role: ColRole): string {
  const c = cols.find((x) => x.role === role);
  return c ? (row[c.index] ?? "").trim() : "";
}

function tryAmount(text: string): { paise: number; dir: Direction | null } | null {
  if (!text) return null;
  try { return parseStatementAmount(text); } catch (e) { if (e instanceof ParseError) return null; throw e; }
}

/** Builds one editable row per data line. `defaultCard` is used when the file has no card column; `recorded` holds
 *  already recorded purchases so a refund row naming one is checked against its date and remaining refundable. */
export function buildRows(rows: string[][], mapping: Mapping, defaultCard: string, knownCards: KnownCards,
                          recorded: RecordedPurchases = new Map()): ImportRow[] {
  const cols = mapping.columns;
  const out: ImportRow[] = [];
  rows.slice(mapping.headerRow + 1).forEach((row, i) => {
    const rawDate = cell(row, cols, "txn_date");
    const debit = cell(row, cols, "debit"), credit = cell(row, cols, "credit");
    const amountText = cell(row, cols, "amount");
    let amount: { paise: number; dir: Direction | null } | null = null;
    let rawAmount = amountText;
    const d = tryAmount(debit), c = tryAmount(credit);
    if (d && d.paise > 0) { amount = { paise: d.paise, dir: "DEBIT" }; rawAmount = debit; }
    else if (c && c.paise > 0) { amount = { paise: c.paise, dir: "CREDIT" }; rawAmount = credit; }
    else if (amountText) amount = tryAmount(amountText);
    else if (debit || credit) { rawAmount = debit || credit; amount = tryAmount(rawAmount); }

    const typeText = cell(row, cols, "txn_type");
    const explicit = (["PURCHASE", "REFUND", "FEE", "PAYMENT"] as const).find((t) => t === typeText.toUpperCase());
    const dir = directionWord(cell(row, cols, "direction")) ?? directionWord(typeText) ?? amount?.dir ?? "DEBIT";
    const merchantCol = cell(row, cols, "merchant");
    const description = cell(row, cols, "description");
    const text = `${merchantCol} ${description}`;
    const txn_type: ImportType | "" = explicit
      ?? (dir === "DEBIT" ? (FEE_TEXT.test(text) ? "FEE" : "PURCHASE") : (PAYMENT_TEXT.test(text) ? "PAYMENT" : ""));
    const flag = (role: ColRole) => /^(true|yes|y|1)$/i.test(cell(row, cols, role));
    const cardAsWritten = cell(row, cols, "card_id");
    out.push({
      line: mapping.headerRow + i + 2,
      card_id: cardAsWritten || defaultCard, cardAsWritten,
      txn_date: rawDate ? parseStatementDate(rawDate) ?? "" : "",
      merchant: merchantCol || description,
      description: merchantCol ? description : "",
      category: cell(row, cols, "category").replace(/\s+/g, " "),
      amount_paise: amount ? amount.paise : null,
      txn_type,
      txn_ref: cell(row, cols, "txn_ref"),
      ref_txn_id: cell(row, cols, "ref_txn_id"),
      ref_line: null,
      unlinked: txn_type === "REFUND" && !cell(row, cols, "ref_txn_id") && flag("is_unlinked_refund"),
      is_emi_converted: flag("is_emi_converted"),
      emi_tenure_months: cell(row, cols, "emi_tenure_months"),
      mcc_code: cell(row, cols, "mcc_code"),
      skip: false, issues: [], rawDate, rawAmount,
    });
  });
  return validateAll(out, knownCards, recorded);
}

// --- output ----------------------------------------------------------------------------------------
/** 64-bit FNV-1a as 16 hex chars: a stable reference for rows the statement gave none. */
export function stableRef(text: string): string {
  let h = 0xcbf29ce484222325n;
  for (const b of new TextEncoder().encode(text)) { h ^= BigInt(b); h = (h * 0x100000001b3n) & 0xffffffffffffffffn; }
  return h.toString(16).padStart(16, "0");
}

export const csvCell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** The reference of the purchase a refund row reverses, as it is written ("" for other rows and unlinked refunds). */
const originalRef = (r: ImportRow, refOf: ReadonlyMap<number, string>): string =>
  r.txn_type !== "REFUND" ? "" : r.ref_line !== null ? refOf.get(r.ref_line) ?? "" : r.ref_txn_id;

/** The rows `toEngineCsv` writes, in its order: the server's "row N" of that file is `uploadedRows(rows)[N - 1]`. */
export function uploadedRows(rows: readonly ImportRow[]): ImportRow[] {
  const refOf = exportRefs(rows);
  // a refund whose purchase is not in this upload is left out (validation flags it), unless added as unlinked
  return rows.filter((r) => exportable(r) && (r.txn_type !== "REFUND" || !!originalRef(r, refOf) || r.unlinked));
}

/** Engine-format CSV for the rows that are ready (skipped rows left out). Deterministic: the same statement
 *  always produces the same bytes, so a re-import is de-duplicated by the pipeline. Rows without a reference
 *  get `csv-<hash of the row and its occurrence>` so they can later be picked as a refund's original purchase;
 *  a refund naming a purchase of this file by line gets that purchase's reference. A refund added with
 *  "Add anyways" is written with no original and `is_unlinked_refund` = true. Rows with issues (NEEDS FIX, e.g. a
 *  refund over its purchase's remaining refundable) are never written. */
export function toEngineCsv(rows: ImportRow[]): string {
  const refOf = exportRefs(rows);
  const lines = [ENGINE_COLUMNS.join(",")];
  for (const r of uploadedRows(rows)) {
    const refund = r.txn_type === "REFUND";
    const original = originalRef(r, refOf);
    const unlinked = refund && !original && r.unlinked;
    const emi = r.is_emi_converted && r.txn_type === "PURCHASE";
    const byCol: Record<(typeof ENGINE_COLUMNS)[number], string> = {
      card_id: r.card_id, txn_date: r.txn_date, amount: paiseToInput(r.amount_paise!), txn_type: r.txn_type,
      posted_date: "", merchant: r.merchant, description: r.description, txn_ref: refOf.get(r.line)!,
      ref_txn_id: original, is_emi_converted: emi ? "true" : "", emi_tenure_months: emi ? r.emi_tenure_months : "",
      category: r.category, is_unlinked_refund: unlinked ? "true" : "", mcc_code: r.mcc_code,
    };
    lines.push(ENGINE_COLUMNS.map((c) => csvCell(byCol[c])).join(","));
  }
  return `${lines.join("\n")}\n`;
}

/** A small statement-shaped example users can download as a starting point. */
export const SAMPLE_CSV = [
  "Date,Merchant,Description,Debit,Credit",
  "05/01/2026,Swiggy,Food order,450.00,",
  "07/01/2026,Amazon,Headphones,2499.00,",
  "09/01/2026,,Annual fee,499.00,",
  "15/01/2026,,Payment received - thank you,,3000.00",
].join("\n") + "\n";
