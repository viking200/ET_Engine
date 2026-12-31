// Refund amount rules for the entry form. Pure functions (no DOM), integer paise only.
// The API enforces the same bound (0 < refund <= remaining refundable); this gives immediate inline feedback.
import { formatPaise, ParseError, paiseToInput, parseRupeesToPaise } from "./money";

/** A purchase as the transactions read returns it (refunded/refundable are set for purchases). */
export interface RefundTarget { amount_paise: number; refunded_paise: number | null; refundable_paise: number | null }

/** What can still be refunded on the purchase: its amount minus refunds already recorded against it. */
export function remainingRefundable(p: RefundTarget): number {
  return p.refundable_paise ?? Math.max(p.amount_paise - (p.refunded_paise ?? 0), 0);
}

/** Inline error for a refund amount typed as ₹ text, or null when 0 < amount <= remaining. */
export function refundAmountError(text: string, remainingPaise: number): string | null {
  const t = text.trim();
  if (!t) return "Enter the refund amount";
  if (t.startsWith("-")) return "The refund amount must be greater than ₹0.00";
  let paise: number;
  try { paise = parseRupeesToPaise(t); } catch (e) { if (e instanceof ParseError) return e.message; throw e; }
  if (paise <= 0) return "The refund amount must be greater than ₹0.00";
  if (remainingPaise <= 0) return "This purchase is already fully refunded";
  if (paise > remainingPaise) return `At most ${formatPaise(remainingPaise)} can still be refunded on this purchase`;
  return null;
}

/** Field text after a purchase is picked: replaced with `next` when the field is empty or still holds our previous
 *  pre-fill; anything the user typed is kept as entered. `prefilled` says whether the text is ours: only then may
 *  the caller remember it as the last pre-fill (remembering a kept user value would let the next pick overwrite it). */
export function prefillText(current: string, lastPrefill: string, next: string): { text: string; prefilled: boolean } {
  const ours = current.trim() === "" || (lastPrefill !== "" && current === lastPrefill);
  return ours ? { text: next, prefilled: next !== "" } : { text: current, prefilled: false };
}

/** Amount text after a purchase is picked: pre-filled with what remains refundable (see prefillText). */
export function prefillRefundAmount(current: string, lastPrefill: string, remainingPaise: number): { text: string; prefilled: boolean } {
  return prefillText(current, lastPrefill, paiseToInput(remainingPaise));
}

// --- what a refund does to the reward (gold.py works it out) -----------------------------------------
/** Under the type of an entry, while it is a refund. */
export const REFUND_NOTE = "Takes the reward of the purchase back in proportion, on the date of the refund: **Rewards → Reward ledger**. Its cap gets that room back, for later purchases only.";
/** On a row of a file whose refund is added without its purchase ("Add anyways"). */
export const UNLINKED_NOTE = "Without its purchase it takes back the usual reward for this merchant, in **Rewards → Reward ledger**. No cap gets room back.";

// --- linked original purchase: autofill, override signalling, lock ---------------------------------

/** The editable fields a refund copies from its original purchase. */
export interface RefundFields { merchant: string; description: string; amount: string }
export const NO_FIELDS: RefundFields = { merchant: "", description: "", amount: "" };
const KEYS = ["merchant", "description", "amount"] as const;

/** A purchase as the refund picker sees it (merchant + description as the read returns them). */
export interface LinkedPurchase extends RefundTarget { merchant_raw: string | null; merchant_key: string; description?: string | null }

/** What a refund of `p` pre-fills: its merchant, its description (empty when it has none) and the remaining refundable. */
export function linkedFields(p: LinkedPurchase): RefundFields {
  return {
    merchant: (p.merchant_raw ?? "").trim() || p.merchant_key,
    description: (p.description ?? "").trim(),
    amount: paiseToInput(remainingRefundable(p)),
  };
}

/** Applies a pick: each field takes the linked value unless the user typed their own (kept). Returns the new
 *  values and what to remember as our pre-fills (empty for a kept user value). */
export function autofillRefund(current: RefundFields, lastPrefill: RefundFields, linked: RefundFields): { values: RefundFields; prefill: RefundFields } {
  const values = { ...NO_FIELDS }, prefill = { ...NO_FIELDS };
  for (const k of KEYS) {
    const n = prefillText(current[k], lastPrefill[k], linked[k]);
    values[k] = n.text;
    prefill[k] = n.prefilled ? n.text : "";
  }
  return { values, prefill };
}

/** Fields that still hold our pre-fill are emptied (leaving Refund, or the pick cleared); typed values stay. */
export function dropPrefills(current: RefundFields, lastPrefill: RefundFields): RefundFields {
  const out = { ...current };
  for (const k of KEYS) if (lastPrefill[k] !== "" && current[k] === lastPrefill[k]) out[k] = "";
  return out;
}

const samePaise = (a: string, b: string): boolean => {
  try { return parseRupeesToPaise(a) === parseRupeesToPaise(b); } catch { return false; }
};

/** Muted per-field note when a value differs from the linked purchase's; null when untouched, empty, or when the
 *  purchase has nothing to compare against (e.g. no description). Amounts compare as paise (700 = 700.00). */
export function overrideNotes(values: RefundFields, linked: RefundFields): Record<keyof RefundFields, string | null> {
  const differs = (k: keyof RefundFields) => {
    const v = values[k].trim(), l = linked[k];
    if (!v || !l) return false;
    return k === "amount" ? !samePaise(v, l) : v.toLowerCase() !== l.toLowerCase();
  };
  return {
    merchant: differs("merchant") ? `Edited · linked purchase: ${linked.merchant}` : null,
    description: differs("description") ? `Edited · linked purchase: ${linked.description}` : null,
    amount: differs("amount") ? `Edited · pre-filled ${formatPaise(parseRupeesToPaise(linked.amount))}` : null,
  };
}

/** Refund entry is locked when no purchase on or before the refund date has anything left to refund: the
 *  amount/merchant/description fields and submit are disabled and emptied. The date stays usable only while a
 *  later-dated purchase on the card is still refundable (moving the date is then the way out). */
export function refundLock(openOnOrBeforeDate: number, openOnCard: number): { locked: boolean; dateLocked: boolean } {
  const locked = openOnOrBeforeDate === 0;
  return { locked, dateLocked: locked && openOnCard === 0 };
}

/** Placeholder of the Add-a-transaction `Amount ₹` input (never a sample number that could pass for a value). */
export const AMOUNT_PLACEHOLDER = "Enter the amount here";

/** Amount placeholder for the lock state: none while locked, so a disabled field shows nothing that looks stale. */
export function amountPlaceholder(lock: { locked: boolean }): string {
  return lock.locked ? "" : AMOUNT_PLACEHOLDER;
}

/** Field values under a lock: emptied when locked (typed or pre-filled alike: nothing can be submitted), as-is otherwise. */
export function lockFields(values: RefundFields, lock: { locked: boolean }): RefundFields {
  return lock.locked ? { ...NO_FIELDS } : values;
}

/** Hint under the amount field for the picked purchase. */
export function refundableHint(p: RefundTarget): string {
  const left = remainingRefundable(p), done = p.refunded_paise ?? 0;
  if (left === 0) return "Already fully refunded";
  return `Up to ${formatPaise(left)} refundable${done > 0 ? ` (${formatPaise(done)} already refunded)` : ""}`;
}
