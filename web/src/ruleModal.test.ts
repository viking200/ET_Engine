import { describe, expect, it } from "vitest";
import { plainCheck } from "./healthText";
import {
  mccChoices, mccDraft, merchantsSharingMcc, parseMccList, pickMcc, ruleMcc, splitMccs, toggleMultiple, undoMccClear,
} from "./mcc";
import { DEFAULT_RULE_NAMES, RULE_NAME_POOL, ruleNameSuggestions } from "./ruleNames";
import type { Rule } from "./types";

describe("multi-MCC entry", () => {
  it("splits on commas, trims and removes repeats, keeping the order", () => {
    expect(parseMccList(" 5311 ,5411,  5311 , 5811,")).toBe("5311, 5411, 5811");
    expect(parseMccList("5411,0742")).toBe("5411, 0742");
    for (const blank of ["", "   ", " , "]) expect(parseMccList(blank)).toBeNull();
  });

  it("refuses the whole list and names every bad entry", () => {
    expect(() => parseMccList("5311, 58110, 5811")).toThrow("“58110” is not a 4-digit MCC");
    expect(() => parseMccList("58110, abcd")).toThrow("“58110”, “abcd” are not 4-digit MCCs");
    expect(() => parseMccList("5311; 5411")).toThrow("“5311; 5411”");
  });

  it("single mode takes one code; a too-long one or a list is refused, never cut short", () => {
    expect(ruleMcc("MERCHANT", " 5411 ")).toBe("5411");
    expect(ruleMcc("CATEGORY", "")).toBeNull();
    expect(() => ruleMcc("MERCHANT", "58110")).toThrow("“58110”");
    expect(() => ruleMcc("MERCHANT", "5311, 5411")).toThrow("Multiple MCC");
    expect(ruleMcc("MERCHANT", "5311,5411", true)).toBe("5311, 5411");
    expect(ruleMcc("DEFAULT", "58110", true)).toBeNull();
  });
});

describe("Multiple MCC toggle and Undo", () => {
  it("opens in the mode of the saved rule", () => {
    expect(mccDraft("5311, 5411")).toEqual({ multiple: true, text: "5311, 5411", cleared: null });
    expect(mccDraft("5411")).toMatchObject({ multiple: false, text: "5411" });
    expect(mccDraft(null)).toMatchObject({ multiple: false, text: "" });
  });

  it("ticking keeps what is typed", () => {
    expect(toggleMultiple(mccDraft("5411"), true)).toEqual({ multiple: true, text: "5411", cleared: null });
  });

  it("unticking clears the box and Undo brings the list and the mode back", () => {
    const off = toggleMultiple(mccDraft("5311, 5411"), false);
    expect(off).toEqual({ multiple: false, text: "", cleared: "5311, 5411" });
    expect(undoMccClear(off)).toEqual({ multiple: true, text: "5311, 5411", cleared: null });
  });

  it("keeps the Undo through ticking again with an empty box, and offers none when nothing was lost", () => {
    const off = toggleMultiple(mccDraft("5311, 5411"), false);
    expect(toggleMultiple(toggleMultiple(off, true), false).cleared).toBe("5311, 5411");
    const empty = toggleMultiple(toggleMultiple(mccDraft(null), true), false);
    expect(empty.cleared).toBeNull();
    expect(undoMccClear(empty)).toBe(empty);
  });

  it("is a local draft: the saved rule is untouched, so reopening after Cancel shows it", () => {
    const saved = Object.freeze({ rule_id: "r1", mcc_code: "5311, 5411" }) as unknown as Rule;
    const opened = Object.freeze(mccDraft(saved.mcc_code));
    const edited = toggleMultiple({ ...opened, text: "5311, 9999" }, false);  // edit, then untick
    expect(edited.text).toBe("");
    expect(opened).toEqual({ multiple: true, text: "5311, 5411", cleared: null });
    expect(saved.mcc_code).toBe("5311, 5411");
    expect(mccDraft(saved.mcc_code)).toEqual(opened);
  });
});

describe("MCC quick-picks in a list", () => {
  const codes = ["5311", "5411", "5811"];

  it("a click leaves out codes already entered; an unfinished entry narrows the rest", () => {
    expect(mccChoices(codes, "5311", true, false)).toEqual(["5411", "5811"]);
    expect(mccChoices(codes, "5311, 58", true, true)).toEqual(["5811"]);
    expect(mccChoices(codes, "5311, ", true, true)).toEqual(["5411", "5811"]);
    expect(mccChoices(codes, "5311", false, false)).toEqual(codes);  // single mode: a click lists all
    expect(mccChoices(codes, "54", false, true)).toEqual(["5411"]);
  });

  it("a pick joins the list in multi mode and replaces the box in single mode", () => {
    expect(pickMcc("", "5411", true)).toBe("5411");
    expect(pickMcc("5311", "5411", true)).toBe("5311, 5411");
    expect(pickMcc("5311, 54", "5411", true)).toBe("5311, 5411");
    expect(pickMcc("5311, ", "5411", true)).toBe("5311, 5411");
    expect(pickMcc("5311, 5411", "5411", true)).toBe("5311, 5411");
    expect(pickMcc("58110", "5411", true)).toBe("58110, 5411");  // a bad entry stays, to be refused on save
    expect(pickMcc("5311", "5411", false)).toBe("5411");
  });

  it("the shared-code notice reads lists on both sides", () => {
    const rules = [{ rule_id: "r1", match_type: "MERCHANT", match_value: "SWIGGY", is_active: true, mcc_code: "5812, 5814" }] as Rule[];
    expect(splitMccs(rules[0]!.mcc_code)).toEqual(["5812", "5814"]);
    expect(merchantsSharingMcc(rules, "5311, 5814", "Dominos")).toEqual(["SWIGGY"]);
    expect(merchantsSharingMcc(rules, "5311", "Dominos")).toEqual([]);
  });
});

describe("rule name suggestions", () => {
  const asked = ["Online Shopping", "Dining", "Travel", "Fuel", "Utilities & Bills", "Rent", "Shopping", "In-Store Shopping",
    "Fashion & Apparel", "Electronics & Gadgets", "Groceries & Supermarkets", "Quick Commerce", "Beauty & Personal Care",
    "Home & Furniture", "Jewellery & Gold", "Books & Stationery", "Pharmacy & Healthcare", "Pet Supplies", "Baby & Kids",
    "Food Delivery", "Cafes & Bakeries", "Movies & Events", "Gaming & Apps", "Streaming & Media", "Online Travel Booking",
    "Flights", "Hotels & Stays", "Rail & Bus", "Cabs & Commute", "Metro & Public Transit", "Tolls & FASTag",
    "International Spend", "Airport Lounge & Forex", "Bills & Recharges", "Broadband & Mobile", "Insurance",
    "Subscriptions & Memberships", "Education & Courses", "Government & Taxes", "Wallet Loads", "Bank Transfers",
    "Base / Default Spend"];

  it("an empty box lists exactly the six defaults", () => {
    for (const blank of ["", "   "]) {
      expect(ruleNameSuggestions(blank)).toEqual(["Online Shopping", "Dining", "Travel", "Fuel", "Utilities & Bills", "Rent"]);
    }
    expect(DEFAULT_RULE_NAMES).toHaveLength(6);
  });

  it("typing matches any part of any pool name, whatever the case", () => {
    expect(ruleNameSuggestions("shop")).toEqual(["Online Shopping", "Shopping", "In-Store Shopping"]);
    expect(ruleNameSuggestions("  FASTAG ")).toEqual(["Tolls & FASTag"]);
    expect(ruleNameSuggestions("gym")).toEqual(["Fitness & Gym"]);
  });

  it("leaves any other text alone: nothing is offered in its place", () => {
    expect(ruleNameSuggestions("Swiggy 10% weekends")).toEqual([]);
  });

  it("holds every requested name once, plus the additions", () => {
    expect(RULE_NAME_POOL).toEqual(expect.arrayContaining(asked));
    expect(new Set(RULE_NAME_POOL.map((n) => n.toLowerCase())).size).toBe(RULE_NAME_POOL.length);
    expect(RULE_NAME_POOL.filter((n) => !asked.includes(n)))
      .toEqual(["Fitness & Gym", "Home Repair & Services", "Vehicle Service & Repairs", "Donations & Charity"]);
  });
});

describe("MCC mismatch in System Health", () => {
  it("says which merchant, which code and what the rule allows, then how to fix it", () => {
    const p = plainCheck({ check_name: "UNMAPPED_MERCHANT_RATE", passed: false, failed_rows: 1,
      detail: "txn_mcc_contradicts_rule=1; mcc_mismatch=5814|5311, 5411|CORNER CAFE" });
    expect(p.problems).toEqual(["1 purchase has an MCC that is not on the merchant's reward rule.",
      "CORNER CAFE: a purchase has MCC 5814, but its reward rule allows 5311, 5411."]);
    expect(p.fixes).toHaveLength(1);
    expect(p.fixes[0]).toMatch(/edit the rule.*add it/);
  });
});
