import { describe, expect, it } from "vitest";
import { bpsToInput, formatBps, formatPaise, paiseToInput, parsePercentToBps, parseRupeesToPaise, parseWholeNumber } from "./money";

describe("parseRupeesToPaise", () => {
  it.each([
    ["0", 0], ["1", 100], ["1.5", 150], ["1.05", 105], ["0.07", 7], [".5", 50], ["₹1,234.50", 123450],
    ["  ₹ 10 ", 1000], ["Rs. 2,50,000", 25000000], ["4000.00", 400000], ["0001.10", 110],
    // would be 1.1 * 100 = 110.00000000000001 with float math
    ["1.1", 110], ["19.99", 1999], ["0.29", 29], ["1.15", 115],
  ])("%s -> %d", (s, p) => expect(parseRupeesToPaise(s)).toBe(p));

  it.each(["", ".", "abc", "1.234", "-5", "1e3", "1..2", "1.2.3", "₹", "99999999999999999999"])("rejects %j", (s) =>
    expect(() => parseRupeesToPaise(s)).toThrow());
});

describe("parsePercentToBps", () => {
  it.each([["1", 100], ["1.5%", 150], ["0.25", 25], ["5%", 500], ["100", 10000], ["0", 0], ["2.05", 205], ["0.07", 7]])(
    "%s -> %d", (s, b) => expect(parsePercentToBps(s)).toBe(b));
  it.each(["100.01", "101", "-1", "1.234", "x", ""])("rejects %j", (s) => expect(() => parsePercentToBps(s)).toThrow());
});

describe("parseWholeNumber", () => {
  it("accepts digits only", () => {
    expect(parseWholeNumber("007", "x")).toBe(7);
    for (const bad of ["1.0", "-1", "1e3", "", " "]) expect(() => parseWholeNumber(bad, "x")).toThrow();
  });
});

describe("format / round trip", () => {
  it("formats paise with Indian grouping", () => {
    expect(formatPaise(0)).toBe("₹0.00");
    expect(formatPaise(5)).toBe("₹0.05");
    expect(formatPaise(123450)).toBe("₹1,234.50");
    expect(formatPaise(10000000)).toBe("₹1,00,000.00");
    expect(formatPaise(123456789012)).toBe("₹1,23,45,67,890.12");
    expect(formatPaise(-250)).toBe("-₹2.50");
    expect(formatPaise(null)).toBe("—");
  });
  it("formats bps", () => {
    expect(formatBps(150)).toBe("1.5%");
    expect(formatBps(100)).toBe("1%");
    expect(formatBps(25)).toBe("0.25%");
    expect(formatBps(0)).toBe("0%");
    expect(formatBps(10000)).toBe("100%");
  });
  it("round-trips through input text", () => {
    for (const p of [0, 1, 99, 100, 101, 123450, 400000, 987654321]) expect(parseRupeesToPaise(paiseToInput(p))).toBe(p);
    for (const b of [0, 1, 25, 100, 150, 205, 10000]) expect(parsePercentToBps(bpsToInput(b))).toBe(b);
  });
});
