import { describe, expect, it } from "vitest";
import names from "./contracts/names.json";
import { mccSuggestions, parseMcc, ruleMcc, txnMcc } from "./mcc";
import type { KnownMerchant } from "./types";

describe("optional MCC input", () => {
  it("treats blank as omitted and keeps a 4-digit code as a string", () => {
    expect(parseMcc("")).toBeNull();
    expect(parseMcc("   ")).toBeNull();
    expect(parseMcc(" 5411 ")).toBe("5411");
    expect(parseMcc("0742")).toBe("0742");
  });

  it.each(["541", "54111", "54a1", "5 411", "-541", "54.1"])("rejects %s", (raw) => {
    expect(() => parseMcc(raw)).toThrow("4-digit");
  });

  it("is sent for merchant and category rules, never for a default rule", () => {
    expect(ruleMcc("MERCHANT", "5411")).toBe("5411");
    expect(ruleMcc("CATEGORY", "")).toBeNull();
    expect(ruleMcc("DEFAULT", "junk")).toBeNull();
  });

  it("is sent for purchases only", () => {
    expect(txnMcc("PURCHASE", "5814")).toBe("5814");
    expect(txnMcc("PURCHASE", "")).toBeNull();
    expect(txnMcc("REFUND", "5814")).toBeNull();
    expect(txnMcc("FEE", "junk")).toBeNull();
    expect(() => txnMcc("PURCHASE", "58110")).toThrow("“58110”");
  });
});

describe("the merchant that is typed", () => {
  // The rows of contracts/names.json, which tests/test_contracts.py runs on the server's own rule for names.
  const known = (name: string) => [{ name, entry_text: name, mcc_codes: ["5814"] }] as unknown as KnownMerchant[];

  it.each(names.stored)("%j is looked up as %j, as the server stores it (%s)", (typed, stored) => {
    expect(mccSuggestions(known(stored), typed)).toEqual(["5814"]);
  });

  it("is never taken for one that is only like it", () => {
    for (const [a, b] of [...names.alike, ...names.different]) {
      expect(mccSuggestions(known(a), b), `${a} / ${b}`).toEqual([]);
      expect(mccSuggestions(known(b), a), `${b} / ${a}`).toEqual([]);
    }
  });
});
