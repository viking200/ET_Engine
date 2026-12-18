import { describe, expect, it } from "vitest";
import { parseMcc, ruleMcc, txnMcc } from "./mcc";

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
