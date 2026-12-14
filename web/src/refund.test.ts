import { describe, expect, it } from "vitest";
import {
  AMOUNT_PLACEHOLDER, amountPlaceholder, autofillRefund, dropPrefills, linkedFields, lockFields, NO_FIELDS, overrideNotes, prefillRefundAmount, refundableHint, refundAmountError,
  refundLock, remainingRefundable,
} from "./refund";

const purchase = (amount: number, refunded = 0) => ({ amount_paise: amount, refunded_paise: refunded, refundable_paise: amount - refunded });

describe("refund amount bounds: 0 < amount <= remaining refundable", () => {
  const remaining = 70_000; // ₹700.00
  it.each([
    ["0", "The refund amount must be greater than ₹0.00"],
    ["0.00", "The refund amount must be greater than ₹0.00"],
    ["-5", "The refund amount must be greater than ₹0.00"],
    ["-0.01", "The refund amount must be greater than ₹0.00"],
    ["700.01", "At most ₹700.00 can still be refunded on this purchase"],   // remaining + 1 paise
    ["", "Enter the refund amount"],
    ["1.234", "The amount in ₹ allows at most 2 decimal places"],
    ["abc", "Enter the amount in ₹ as a plain number, e.g. 1250 or 1250.50"],
  ])("%s -> error", (text, msg) => expect(refundAmountError(text, remaining)).toBe(msg));

  it.each(["0.01", "350", "700", "700.00", "₹700.00", " 700 "])("%s is accepted", (text) =>
    expect(refundAmountError(text, remaining)).toBeNull());

  it("a fully refunded purchase accepts nothing", () => {
    expect(refundAmountError("0.01", 0)).toBe("This purchase is already fully refunded");
  });
});

describe("multiple partial refunds", () => {
  it("each refund is bounded by what earlier ones left", () => {
    const p = purchase(100_000);                                   // ₹1,000.00
    expect(remainingRefundable(p)).toBe(100_000);
    const after1 = purchase(100_000, 30_000);
    expect(remainingRefundable(after1)).toBe(70_000);
    expect(refundAmountError("700.01", remainingRefundable(after1))).not.toBeNull();
    expect(refundAmountError("700", remainingRefundable(after1))).toBeNull();
    const after2 = purchase(100_000, 100_000);
    expect(remainingRefundable(after2)).toBe(0);
    expect(refundableHint(after2)).toBe("Already fully refunded");
    expect(refundableHint(after1)).toBe("Up to ₹700.00 refundable (₹300.00 already refunded)");
    expect(refundableHint(p)).toBe("Up to ₹1,000.00 refundable");
  });

  it("falls back to amount - refunded when refundable is missing, never negative", () => {
    expect(remainingRefundable({ amount_paise: 500, refunded_paise: 200, refundable_paise: null })).toBe(300);
    expect(remainingRefundable({ amount_paise: 500, refunded_paise: 900, refundable_paise: null })).toBe(0);
  });
});

describe("pre-fill keeps the field editable", () => {
  it("pre-fills an empty field with the remaining refundable amount", () => {
    expect(prefillRefundAmount("", "", 70_000)).toEqual({ text: "700", prefilled: true });
    expect(prefillRefundAmount("  ", "", 12_345)).toEqual({ text: "123.45", prefilled: true });
  });
  it("replaces its own previous pre-fill when another purchase is picked", () => {
    expect(prefillRefundAmount("700", "700", 2_500)).toEqual({ text: "25", prefilled: true });
  });
  it("never overwrites an amount the user typed", () => {
    expect(prefillRefundAmount("150", "700", 2_500)).toEqual({ text: "150", prefilled: false });
    expect(prefillRefundAmount("699.99", "700", 70_000)).toEqual({ text: "699.99", prefilled: false });
    expect(prefillRefundAmount("150", "", 2_500)).toEqual({ text: "150", prefilled: false });
  });
  it("a kept user amount survives any number of re-picks (the caller forgets the last pre-fill)", () => {
    let text = "", last = "";
    const pick = (remaining: number) => { const n = prefillRefundAmount(text, last, remaining); text = n.text; last = n.prefilled ? n.text : ""; };
    pick(70_000); expect(text).toBe("700");      // pre-filled
    text = "150";                                 // user edits
    pick(5_000); pick(70_000); pick(5_000);
    expect(text).toBe("150");
  });
});

const linked = (o: { amount?: number; refunded?: number; merchant?: string | null; key?: string; description?: string | null } = {}) => {
  const amount = o.amount ?? 100_000, refunded = o.refunded ?? 0;
  return { amount_paise: amount, refunded_paise: refunded, refundable_paise: amount - refunded,
    merchant_raw: o.merchant === undefined ? "Swiggy" : o.merchant, merchant_key: o.key ?? "SWIGGY",
    description: o.description === undefined ? "Order 4411" : o.description };
};

describe("autofill from the linked original purchase", () => {
  it("fills merchant, description and the remaining refundable amount into empty fields", () => {
    const l = linkedFields(linked({ refunded: 30_000 }));
    expect(l).toEqual({ merchant: "Swiggy", description: "Order 4411", amount: "700" });
    expect(autofillRefund(NO_FIELDS, NO_FIELDS, l)).toEqual({ values: l, prefill: l });
  });
  it("falls back to the merchant key and leaves description empty when the purchase has none", () => {
    expect(linkedFields(linked({ merchant: null, description: null }))).toEqual({ merchant: "SWIGGY", description: "", amount: "1000" });
    expect(linkedFields(linked({ merchant: "  ", description: "   " })).description).toBe("");
  });
  it("re-picking replaces its own pre-fills (a purchase without description clears the old one)", () => {
    const a = autofillRefund(NO_FIELDS, NO_FIELDS, linkedFields(linked()));
    const b = autofillRefund(a.values, a.prefill, linkedFields(linked({ amount: 2_500, merchant: "Myntra", description: null })));
    expect(b.values).toEqual({ merchant: "Myntra", description: "", amount: "25" });
  });
  it("keeps every field the user edited; those edits survive later picks", () => {
    const a = autofillRefund(NO_FIELDS, NO_FIELDS, linkedFields(linked()));
    const edited = { merchant: "Swiggy Instamart", description: "Partial: 1 item", amount: "150" };
    const b = autofillRefund(edited, a.prefill, linkedFields(linked({ amount: 2_500, merchant: "Myntra" })));
    expect(b.values).toEqual(edited);
    expect(b.prefill).toEqual(NO_FIELDS);
    const c = autofillRefund(b.values, b.prefill, linkedFields(linked()));
    expect(c.values).toEqual(edited);
  });
  it("dropPrefills empties only fields still holding the pre-fill", () => {
    const a = autofillRefund(NO_FIELDS, NO_FIELDS, linkedFields(linked()));
    expect(dropPrefills({ ...a.values, amount: "150" }, a.prefill)).toEqual({ merchant: "", description: "", amount: "150" });
  });
});

describe("muted override notes", () => {
  const l = linkedFields(linked({ refunded: 30_000 }));
  it("no note for untouched fields, or for the same amount written differently", () => {
    expect(overrideNotes(l, l)).toEqual({ merchant: null, description: null, amount: null });
    expect(overrideNotes({ ...l, amount: "700.00", merchant: " swiggy " }, l)).toEqual({ merchant: null, description: null, amount: null });
  });
  it("a note only on the edited field", () => {
    expect(overrideNotes({ ...l, merchant: "Zomato" }, l)).toEqual({ merchant: "Edited · linked purchase: Swiggy", description: null, amount: null });
    expect(overrideNotes({ ...l, description: "Late delivery" }, l).description).toBe("Edited · linked purchase: Order 4411");
    expect(overrideNotes({ ...l, amount: "150" }, l)).toEqual({ merchant: null, description: null, amount: "Edited · pre-filled ₹700.00" });
  });
  it("no note for a cleared field, nor for a description the purchase never had", () => {
    expect(overrideNotes({ ...l, merchant: "" }, l).merchant).toBeNull();
    const noDesc = linkedFields(linked({ description: null }));
    expect(overrideNotes({ ...noDesc, description: "my note" }, noDesc).description).toBeNull();
  });
  it("an unparseable amount still counts as edited (the error line explains it)", () => {
    expect(overrideNotes({ ...l, amount: "abc" }, l).amount).toBe("Edited · pre-filled ₹700.00");
  });
});

describe("lock when no refundable purchase exists", () => {
  it("everything open -> unlocked", () => expect(refundLock(2, 3)).toEqual({ locked: false, dateLocked: false }));
  it("every purchase up to the date fully refunded, none later -> fields, submit and date locked", () =>
    expect(refundLock(0, 0)).toEqual({ locked: true, dateLocked: true }));
  it("only a later-dated purchase is refundable -> fields locked, date stays usable", () =>
    expect(refundLock(0, 1)).toEqual({ locked: true, dateLocked: false }));
  it("locking empties stale values, typed or pre-filled (e.g. a leftover 1250.50); unlocked keeps them", () => {
    const stale = { merchant: "Swiggy", description: "x", amount: "1250.50" };
    expect(lockFields(stale, refundLock(0, 0))).toEqual(NO_FIELDS);
    expect(lockFields(stale, refundLock(0, 2))).toEqual(NO_FIELDS);
    expect(lockFields(stale, refundLock(1, 2))).toBe(stale);
  });
});

describe("boundary: 0 < refund <= remaining refundable after autofill", () => {
  it("the pre-filled amount is exactly the bound and valid; one paise more is not", () => {
    const l = linkedFields(linked({ amount: 12_345, refunded: 45 }));
    expect(l.amount).toBe("123");
    expect(refundAmountError(l.amount, 12_300)).toBeNull();
    expect(refundAmountError("123.01", 12_300)).toBe("At most ₹123.00 can still be refunded on this purchase");
    expect(refundAmountError("0.01", 12_300)).toBeNull();
    expect(refundAmountError("0", 12_300)).toBe("The refund amount must be greater than ₹0.00");
  });
});

describe("Amount ₹ placeholder", () => {
  it("is instructional copy, not a sample amount", () => {
    expect(AMOUNT_PLACEHOLDER).toBe("Enter the amount here");
    expect(AMOUNT_PLACEHOLDER).not.toMatch(/\d/);
  });
  it("shows the copy when unlocked and nothing while locked (no stale-looking text)", () => {
    expect(amountPlaceholder(refundLock(1, 1))).toBe("Enter the amount here");
    expect(amountPlaceholder(refundLock(0, 0))).toBe("");
    expect(amountPlaceholder({ locked: false })).not.toBe("1250.50");
  });
  it("the Transactions page uses it, starts the amount empty, and never sets 1250.50 as a placeholder", () => {
    const src = Object.values(import.meta.glob<string>("./pages/transactions.ts", { query: "?raw", import: "default", eager: true }))[0]!;
    expect(src).toContain('textInput("amount", "", { inputmode: "decimal", required: true, placeholder: AMOUNT_PLACEHOLDER })');
    expect(src).toContain("amountIn.placeholder = amountPlaceholder(lock)");
    expect(src).not.toMatch(/placeholder[^\n]*1250\.50|1250\.50[^\n]*placeholder|"1250\.50"/);
  });
});