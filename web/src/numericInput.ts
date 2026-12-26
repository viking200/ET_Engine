// What to say under the Amount and MCC boxes while they hold something that is not a number, and the one edit that is
// stopped: an MCC of more than 4 digits. Feedback only: money.ts and mcc.ts still decide what is sent, the API what is
// stored. The text functions are pure; `limitMccLength` takes the box as an interface, so it is tested without a DOM.
import { ParseError, parseRupeesToPaise } from "./money";

export const AMOUNT_NUMBERS_ONLY = "Enter a valid amount using numbers only, e.g. 1250 or 1250.50";
export const AMOUNT_ZERO = "The amount must be greater than ₹0";
export const MCC_LENGTH = 4;
export const MCC_DIGITS_ONLY = "MCC must be up to 4 digits (0-9)";
export const MCC_INCOMPLETE = "An MCC has 4 digits. Add the missing ones, or leave it empty.";

/** The digits of an amount, as money.ts reads it: a pasted "₹1,234.50" is a number too. */
const bareAmount = (text: string): string => text.trim().replace(/^(₹|rs\.?|inr)\s*/i, "").replace(/[,\s_]/g, "");

/** While typing. Null for a number and for one only just begun ("", "₹", "."). */
export function amountTextError(text: string): string | null {
  const bare = bareAmount(text);
  if (bare === "" || bare === ".") return null;
  if (!/^\d*(\.\d*)?$/.test(bare)) return AMOUNT_NUMBERS_ONLY;
  try { parseRupeesToPaise(text); return null; } catch (e) {
    if (e instanceof ParseError) return e.message; // too many decimals, or too large
    throw e;
  }
}

/** On save: the amount has to be there, and above zero. */
export const amountSaveError = (text: string): string | null =>
  amountTextError(text) ?? (!/\d/.test(text) ? AMOUNT_NUMBERS_ONLY : parseRupeesToPaise(text) === 0 ? AMOUNT_ZERO : null);

/** While typing. Null for a blank box and for 1 to 4 digits: a code is not wrong for being unfinished. */
export const mccTextError = (text: string): string | null => (/^\d{0,4}$/.test(text.trim()) ? null : MCC_DIGITS_ONLY);

/** On save, or on leaving the box: a code is 4 digits or not given. */
export const mccSaveError = (text: string): string | null =>
  mccTextError(text) ?? (text.trim() === "" || text.trim().length === MCC_LENGTH ? null : MCC_INCOMPLETE);

export interface MccBox {
  value: string; selectionStart: number | null; selectionEnd: number | null;
  addEventListener(type: "beforeinput", fn: (e: { data: string | null; preventDefault(): void }) => void): void;
}

/** `maxlength` alone would cut a pasted 54112 down to 5411, which is another code. So an edit that would make the box too
 *  long is refused as a whole and `refused` says why. Spaces copied along with a code do not count. */
export function limitMccLength(box: MccBox, refused: () => void, accepted: () => void): void {
  box.addEventListener("beforeinput", (e) => {
    if (!e.data) return;
    const end = box.value.length;
    const next = box.value.slice(0, box.selectionStart ?? end) + e.data + box.value.slice(box.selectionEnd ?? end);
    if (next.length <= MCC_LENGTH) return;
    e.preventDefault();
    if (next.trim().length > MCC_LENGTH) { refused(); return; }
    box.value = next.trim();
    accepted();
  });
}
