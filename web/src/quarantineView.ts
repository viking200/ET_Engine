// Quarantine (read only): the rows an import left out, and the message for a file refused as a whole. Pure: elements
// are made through the `h` passed in, so all of this renders in tests without a DOM.
import { ApiError, safeText } from "./api";
import { csvCell } from "./csvImport";
import { localDateTime } from "./healthText";
import type { MakeEl } from "./mccFix";
import { formatPaise } from "./money";
import type { QuarantineRow } from "./types";

export const QUARANTINE_ROUTE = "quarantine";
/** Rows shown at first, and added by each "Show more". */
export const QUARANTINE_PAGE = 25;
const PREVIEW_CHARS = 160, DETAIL_CHARS = 300;  // the detail dialog must fit one screen whatever the row holds

const REASONS: Record<string, string> = {
  BAD_DATE: "Invalid date", BAD_AMOUNT: "Invalid amount", BAD_TEXT: "Invalid text", BAD_TXN_TYPE: "Unknown type",
  BAD_EMI: "EMI details do not fit", BAD_MCC: "MCC is not 4 digits", BAD_CATEGORY: "Category is too long",
  BAD_REFUND: "Refund details do not fit", REFUND_WITHOUT_REF: "Refund without its purchase", UNEXPECTED_REF: "Unexpected original reference",
  MISSING_REQUIRED: "Required value is missing", FIELD_COUNT: "Wrong number of columns", DELETED_BY_USER: "Deleted by you earlier",
};
export const reasonTitle = (code: string): string => REASONS[code] ?? "Row could not be read";

const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max)}…` : s);
/** Control characters (a NUL byte is one reason to be here) as their visible symbols. */
const visible = (s: string): string => s.replace(/[\u0000-\u001f]/g, (c) => String.fromCharCode(0x2400 + c.charCodeAt(0)));

/** The row as a CSV line, the way it stands in the file (`raw_record` is a JSON array of its cells, without names). */
export function rawLine(raw: string): string {
  let cells: unknown;
  try { cells = JSON.parse(raw); } catch { cells = null; }
  return visible(Array.isArray(cells) ? cells.map((c) => csvCell(String(c))).join(",") : raw);
}

/** The server's explanation, with amounts in rupees. It quotes the user's own cells, so it is not run through safeText. */
export const reasonText = (detail: string): string =>
  visible(detail).replace(/\b(\d{1,15}) paise\b/g, (_, n: string) => formatPaise(Number(n)));

/** The reason code as a badge; a row the user deleted before is expected, not a problem. */
export const reasonBadge = <N>(h: MakeEl<N>, code: string): N =>
  h("span", { class: `badge ${code === "DELETED_BY_USER" ? "open" : "warn"}` }, code);

// --- list ----------------------------------------------------------------------------------------------------
export interface QuarantineList {
  rows: readonly QuarantineRow[]; more: boolean; less: boolean;
  onMore: (button: HTMLButtonElement) => void; onLess: () => void; onInspect: (row: QuarantineRow) => void;
}

export function quarantineList<N>(h: MakeEl<N>, o: QuarantineList): N {
  if (!o.rows.length)
    return h("div", { class: "empty" }, h("p", null, "Nothing in quarantine. Rows an import cannot read are kept here."));
  return h("div", null,
    h("ul", { class: "items", "aria-label": "Quarantined rows, latest import first" }, o.rows.map((r) => h("li", { class: "item" },
      h("div", { class: "item-main" },
        h("div", { class: "item-title" }, h("strong", null, reasonTitle(r.reason_code)), reasonBadge(h, r.reason_code)),
        h("div", { class: "q-raw" }, clip(rawLine(r.raw_record), PREVIEW_CHARS)),
        h("div", { class: "muted" }, `${r.source_file} · Row ${r.source_row_number}`)),
      h("button", { type: "button", class: "btn sm ghost", "aria-label": `Details of row ${r.source_row_number}, ${reasonTitle(r.reason_code)}`,
        onclick: () => o.onInspect(r) }, "Details")))),
    o.more || o.less ? h("div", { class: "row end q-foot" },
      o.less ? h("button", { type: "button", class: "btn sm ghost", onclick: o.onLess }, "Show less") : null,
      o.more ? h("button", { type: "button", class: "btn sm", onclick: (e: Event) => o.onMore(e.currentTarget as HTMLButtonElement) }, "Show more") : null) : null);
}

/** One row, for the dialog: long cells are shortened so that it never needs to scroll. */
export function quarantineDetail<N>(h: MakeEl<N>, r: QuarantineRow): N {
  return h("div", { class: "q-detail" },
    h("div", null, reasonBadge(h, r.reason_code)),
    h("p", null, clip(reasonText(r.reason_detail), DETAIL_CHARS)),
    h("dl", { class: "dl" },
      h("dt", null, "File"), h("dd", null, r.source_file),
      h("dt", null, "Row"), h("dd", null, `${r.source_row_number} (not counting the header or empty lines)`),
      h("dt", null, "Imported"), h("dd", null, localDateTime(r.ingested_at))),
    h("p", { class: "note" }, clip(rawLine(r.raw_record), DETAIL_CHARS)));
}

/** Loads rows a page at a time, always one ahead of what is shown: that one tells whether there are more. */
export function createPager<T>(load: (offset: number, limit: number) => Promise<T[]>, size = QUARANTINE_PAGE) {
  const rows: T[] = [];
  let shown = size;
  const fill = async (upTo: number) => {
    if (rows.length <= upTo) rows.push(...await load(rows.length, upTo + 1 - rows.length));
    shown = upTo;  // only once loaded: a failed request leaves the list as it was
  };
  return {
    start: () => fill(size),
    showMore: () => fill(shown + size),
    showLess: () => { shown = size; },
    view: () => ({ rows: rows.slice(0, shown), more: rows.length > shown, less: shown > size }),
  };
}

// --- a file refused as a whole ----------------------------------------------------------------------------------
/** Why the server refused the whole file (BronzeFileError: a 422 whose detail is the text "<file>: <reason>"), or null
 *  for any other failure (refund problems and invalid requests are 422s with a list). `sentAs`: the uploaded name. */
export function fileProblem(e: unknown, sentAs: string): string | null {
  if (!(e instanceof ApiError) || e.status !== 422 || typeof e.detail !== "string" || /^database constraint/i.test(e.detail)) return null;
  const why = e.detail.startsWith(`${sentAs}: `) ? e.detail.slice(sentAs.length + 2) : e.detail;
  const text = clip(safeText(why), DETAIL_CHARS);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Nothing of a refused file is stored, so the link is for rows left out of other imports, and says so. */
export function fileProblemView<N>(h: MakeEl<N>, fileName: string, why: string, onOpen: () => void): N {
  return h("div", { class: "banner error", role: "alert" },
    h("strong", null, `“${fileName}” was not imported`),
    h("p", null, why),
    h("p", null, "Nothing from this file was saved. Rows left out of earlier imports are in Quarantine."),
    h("button", { type: "button", class: "btn sm", onclick: onOpen }, "Open Quarantine"));
}
