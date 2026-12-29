import { describe, expect, it } from "vitest";
import { mccSuggestions, parseMcc } from "./mcc";
import { parseRupeesToPaise } from "./money";
import {
  AMOUNT_NUMBERS_ONLY, AMOUNT_ZERO, amountSaveError, amountTextError, limitMccLength, MCC_DIGITS_ONLY, MCC_INCOMPLETE, type MccBox,
  mccSaveError, mccTextError,
} from "./numericInput";
import type { KnownMerchant } from "./types";

const refused = (parse: () => unknown): boolean => { try { parse(); return false; } catch { return true; } };

describe("amount: numbers only", () => {
  it.each(["abc", "12abc", "1250 only", "-50", "+50", "1.2.3", "1e3", "12/5", "₹ten", "१२"])("%s gets the warning", (text) => {
    expect(amountTextError(text)).toBe(AMOUNT_NUMBERS_ONLY);
    expect(amountSaveError(text)).toBe(AMOUNT_NUMBERS_ONLY);
  });

  it.each(["1250", "1250.5", "1250.50", ".5", "12.", "₹1,234.50", "Rs. 1,00,000", "  42 "])("%s is a number", (text) => {
    expect([amountTextError(text), amountSaveError(text)]).toEqual([null, null]);
  });

  it("does not complain about an amount only just begun, but does not save it either", () => {
    for (const text of ["", " ", ".", "₹"]) expect([amountTextError(text), amountSaveError(text)]).toEqual([null, AMOUNT_NUMBERS_ONLY]);
    for (const text of ["0", "0.0", "0.00"]) expect([amountTextError(text), amountSaveError(text)]).toEqual([null, AMOUNT_ZERO]);
  });

  it("names the other two reasons an amount is refused", () => {
    expect(amountTextError("12.345")).toMatch(/at most 2 decimal places/);
    expect(amountTextError("9".repeat(20))).toMatch(/too large/);
  });

  it("never passes what money.ts would refuse, nor stops what it would take", () => {
    const parts = ["1", "0", "25", ".", ",", " ", "₹", "Rs", "a", "-", "_"];
    let seed = 7;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let i = 0; i < 3000; i++) {
      const text = Array.from({ length: 1 + next(6) }, () => parts[next(parts.length)]!).join("");
      const bad = refused(() => parseRupeesToPaise(text));
      if (amountTextError(text) !== null) expect(bad, text).toBe(true);
      expect(amountSaveError(text) === null, text).toBe(!bad && parseRupeesToPaise(text) > 0);
    }
  });
});

describe("MCC: up to 4 digits", () => {
  it.each(["a", "54a1", "food", "54-1", "5 41", "54111"])("%s gets the warning", (text) => {
    expect([mccTextError(text), mccSaveError(text)]).toEqual([MCC_DIGITS_ONLY, MCC_DIGITS_ONLY]);
  });

  it("an unfinished code is only a problem on leaving the box or saving", () => {
    for (const text of ["5", "54", "541"]) expect([mccTextError(text), mccSaveError(text)]).toEqual([null, MCC_INCOMPLETE]);
    for (const text of ["", "  ", "5411", " 5411 "]) expect([mccTextError(text), mccSaveError(text)]).toEqual([null, null]);
  });

  it("agrees with what is sent", () => {
    for (const text of ["", "5411", "541", "54111", "abcd", " 0742 "]) expect(mccSaveError(text) === null, text).toBe(!refused(() => parseMcc(text)));
  });

  it("the codes offered for a merchant are never warned about", () => {
    const known = [{ name: "SWIGGY", entry_text: "Swiggy", mcc_codes: ["5814", "5499"] }] as unknown as KnownMerchant[];
    expect(mccSuggestions(known, "swiggy").map(mccSaveError)).toEqual([null, null]);
  });
});

describe("an MCC that is too long is refused, never cut short to another code", () => {
  /** A stand-in box; `edit` does what the browser would unless the edit was prevented. */
  function box(value = "", start = value.length, end = start) {
    let guard: ((e: { data: string | null; preventDefault(): void }) => void) | null = null;
    const said: string[] = [];
    const el: MccBox = { value, selectionStart: start, selectionEnd: end, addEventListener: (_, fn) => { guard = fn; } };
    limitMccLength(el, () => said.push("refused"), () => said.push("accepted"));
    return { el, said, edit(data: string | null) {
      let stopped = false;
      guard!({ data, preventDefault: () => { stopped = true; } });
      if (!stopped && data) el.value = el.value.slice(0, start) + data + el.value.slice(end);
      return el.value;
    } };
  }

  it("a pasted 54112 leaves the box as it was, and says so", () => {
    const empty = box(), full = box("5814");
    expect([empty.edit("54112"), empty.said]).toEqual(["", ["refused"]]);
    expect([full.edit("9"), full.said]).toEqual(["5814", ["refused"]]);
  });

  it("four digits, a replaced selection and a deletion go through untouched", () => {
    expect(box().edit("5411")).toBe("5411");
    expect(box("5814", 0, 4).edit("5411")).toBe("5411");
    const t = box("5814");
    t.edit(null);
    expect([t.el.value, t.said]).toEqual(["5814", []]);
  });

  it("spaces or a line break copied along with a code do not count", () => {
    const t = box();
    expect([t.edit(" 5411\n"), t.said]).toEqual(["5411", ["accepted"]]);
  });
});
