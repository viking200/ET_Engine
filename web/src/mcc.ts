// Optional merchant category code (MCC) inputs. Pure functions, no DOM. The API enforces the same 4-digit rule.
import { ParseError } from "./money";
import type { KnownMerchant, MatchType, Rule, TxnType } from "./types";

const merchantKey = (s: string): string => s.toUpperCase().replace(/\s+/g, " ").trim();

/** Codes to offer as quick-picks for the merchant named by `text` (its name or its statement text, any case or
 *  spacing). Only that merchant's own codes, in the server's order; typing another code stays allowed. */
export function mccSuggestions(merchants: KnownMerchant[], text: string): string[] {
  const t = merchantKey(text);
  if (!t) return [];
  const found = merchants.filter((m) => merchantKey(m.name) === t || merchantKey(m.entry_text) === t);
  return [...new Set(found.flatMap((m) => m.mcc_codes ?? []))];
}

/** The hint under an MCC box: says the list is there only when there is one. */
export const mccHelp = (base: string, codes: string[]): string =>
  (codes.length ? `${base} Click the box to pick a code used for this merchant.` : base);

const isMcc = (s: string): boolean => /^[0-9]{4}$/.test(s);
/** The entries of a comma list, trimmed, empty ones left out. A rule's saved list reads "5311, 5411". */
export const splitMccs = (text: string | null | undefined): string[] => (text ?? "").split(",").map((s) => s.trim()).filter(Boolean);

/** Blank -> null (omitted); otherwise exactly 4 digits, kept as a string. */
export function parseMcc(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  if (!isMcc(s)) throw new ParseError(`MCC “${s}” is not a 4-digit number. Use 4 digits, or leave it empty.`);
  return s;
}

/** A comma list -> the form that is stored: duplicates removed, order kept; blank -> null. Every entry must be 4
 *  digits: nothing is dropped, a bad entry refuses the whole list and is named. */
export function parseMccList(raw: string): string | null {
  const codes = splitMccs(raw);
  const bad = codes.filter((c) => !isMcc(c));
  if (bad.length) {
    throw new ParseError(`${bad.map((c) => `“${c}”`).join(", ")} ${bad.length === 1 ? "is not a 4-digit MCC" : "are not 4-digit MCCs"}. Separate codes with commas, e.g. 5311, 5411.`);
  }
  return codes.length ? [...new Set(codes)].join(", ") : null;
}

/** Other merchants whose active rules already carry any of these MCCs. Informational only: several merchants normally
 *  share a code, so it never blocks a save. `merchant` is the one being edited, `ruleId` its own rule. */
export function merchantsSharingMcc(rules: Rule[], mcc: string, merchant: string, ruleId?: string): string[] {
  const codes = splitMccs(mcc).filter(isMcc);
  const names = rules.filter((r) => r.is_active && r.match_type === "MERCHANT" && r.rule_id !== ruleId
    && splitMccs(r.mcc_code).some((c) => codes.includes(c)))
    .map((r) => r.match_value ?? "").filter((name) => name && merchantKey(name) !== merchantKey(merchant));
  return [...new Set(names)].sort();
}

/** A Base / Default rule names no merchant or category, so it carries no MCC (the hidden field is ignored). */
export function ruleMcc(target: MatchType, raw: string, multiple = false): string | null {
  if (target === "DEFAULT") return null;
  if (multiple) return parseMccList(raw);
  if (raw.includes(",")) throw new ParseError(`“${raw.trim()}” has a comma. Tick “Multiple MCC” to enter more than one code.`);
  return parseMcc(raw);
}

// --- the rule modal's MCC box while it is open: a draft only, saved by "Save rule", dropped with the dialog ------
export interface MccDraft { multiple: boolean; text: string; cleared: string | null }

export const mccDraft = (saved?: string | null): MccDraft => ({ multiple: splitMccs(saved).length > 1, text: saved ?? "", cleared: null });

/** Ticking keeps what is typed; unticking empties the box and remembers what was there, for Undo. */
export const toggleMultiple = (d: MccDraft, multiple: boolean): MccDraft =>
  (multiple ? { ...d, multiple } : { multiple, text: "", cleared: d.text.trim() ? d.text : d.cleared });

export const undoMccClear = (d: MccDraft): MccDraft => (d.cleared === null ? d : { multiple: true, text: d.cleared, cleared: null });

/** Codes to list under the box. In multi mode, those already entered are left out and only an unfinished last
 *  entry narrows the list; in single mode typing narrows it and a click shows all. */
export function mccChoices(codes: string[], text: string, multiple: boolean, typing: boolean): string[] {
  if (!multiple) return typing ? codes.filter((c) => c.includes(text.trim())) : codes;
  const parts = text.split(",").map((s) => s.trim());
  const last = parts[parts.length - 1]!;
  return codes.filter((c) => !parts.includes(c) && c.includes(last.length < 4 ? last : ""));
}

/** The box after a code is picked: it replaces the box, or in multi mode joins the list (finishing a part-typed entry). */
export function pickMcc(text: string, code: string, multiple: boolean): string {
  if (!multiple) return code;
  const parts = text.split(",").map((s) => s.trim());
  const last = parts[parts.length - 1]!;
  if (last.length < 4 && code.includes(last)) parts.pop();  // the entry being typed (an empty one included)
  const kept = parts.filter(Boolean);
  return (kept.includes(code) ? kept : [...kept, code]).join(", ");
}

/** The form asks for an MCC on purchases only; on other types the hidden field is ignored. */
export const txnMcc = (type: TxnType, raw: string): string | null => (type === "PURCHASE" ? parseMcc(raw) : null);
