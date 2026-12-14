import { describe, expect, it } from "vitest";
import { attribution, capStatusLabel, cardName, filterCaps, remainingText, windowPeriod, windowValue } from "./rewardsView";
import type { CapUsage, Card, LedgerRow } from "./types";

const cap = (o: Partial<CapUsage> = {}): CapUsage => ({
  card_id: "C1", cap_group: "c1-online", cap_window_type: "CYCLE", cap_window_key: "2026-03", cap_amount_paise: 400_000,
  accrued_paise: 18_995, clawed_back_paise: 0, used_paise: 18_995, remaining_paise: 381_005,
  rule_names: ["Online 5%"], merchants: ["AMAZON"], categories: ["ECOM"], ...o,
});
const entry = (o: Partial<LedgerRow> = {}) => ({
  ledger_id: "ACCRUAL:t-123", txn_id: "t-123", card_id: "C1", txn_date: "2026-03-05", entry_type: "ACCRUAL",
  merchant: "AMAZON", txn_amount_paise: 120_000, ...o,
}) as LedgerRow;
const NONE = { card_id: "", merchant: "", category: "", window: "" };

describe("cap usage", () => {
  it("shows the remaining cap against the cap amount", () => {
    expect(remainingText(cap())).toBe("₹3,810.05 of ₹4,000.00 cap");
  });
  it("filters by card, merchant, category and window together", () => {
    const rows = [cap(), cap({ card_id: "C2", merchants: ["SWIGGY"], categories: ["DINING"], cap_window_type: "MONTH" })];
    expect(filterCaps(rows, NONE)).toHaveLength(2);
    expect(filterCaps(rows, { ...NONE, card_id: "C2" })).toEqual([rows[1]]);
    expect(filterCaps(rows, { ...NONE, merchant: "AMAZON" })).toEqual([rows[0]]);
    expect(filterCaps(rows, { ...NONE, category: "DINING" })).toEqual([rows[1]]);
    expect(filterCaps(rows, { ...NONE, window: windowValue(rows[1]!) })).toEqual([rows[1]]);
    expect(filterCaps(rows, { ...NONE, card_id: "C1", category: "DINING" })).toEqual([]);
  });
  it("names every window key form", () => {
    expect(windowPeriod("2026-03")).toBe("Mar 2026");
    expect(windowPeriod("2026-Q1")).toBe("Q1 2026");
    expect(windowPeriod("2026")).toBe("2026");
    expect(windowPeriod("2026-01-01..2026-03-31")).toBe("1 Jan 2026 – 31 Mar 2026");
  });
});

describe("attribution", () => {
  it("is merchant, date and amount, with no internal id", () => {
    expect(attribution(entry())).toBe("AMAZON · 5 Mar 2026 · ₹1,200.00");
    expect(attribution(entry({ entry_type: "CLAWBACK" }))).toBe("Refund from AMAZON · 5 Mar 2026 · ₹1,200.00");
    expect(attribution(entry({ merchant: null, txn_amount_paise: null }))).toBe("Unknown merchant · 5 Mar 2026");
  });
  it("never falls back to a card id", () => {
    expect(cardName([{ card_id: "C1", display_name: "My Card" } as Card], "C1")).toBe("My Card");
    expect(cardName([], "FK_001")).toBe("Unknown card");
  });
  it("words the cap status", () => {
    expect(capStatusLabel("PARTIAL_CAP")).toBe("Partial cap");
  });
});
