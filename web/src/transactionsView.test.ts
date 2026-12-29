/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { contrast, css, hex, media, rule, THEME_RULES } from "./cssTestUtil";
import { categoryOf, type HistoryRow, txnTone } from "./historyView";
import pageSrc from "./pages/transactions.ts?raw";
import type { SilverTxn } from "./types";

const TYPES: SilverTxn["txn_type"][] = ["PURCHASE", "REFUND", "FEE", "PAYMENT"];

describe("history rows by type", () => {
  it("money back to the card is teal, a card fee amber, plain spend has the accent rail only", () => {
    expect(TYPES.map((txn_type) => txnTone({ txn_type }))).toEqual(["now", "clear", "due", "clear"]);
  });

  it("only purchases and refunds carry a category pill", () => {
    expect(TYPES.map((txn_type) => categoryOf({ txn_type, category: "DINING" } as HistoryRow))).toEqual(["DINING", "DINING", "", ""]);
  });

  it("every type but a purchase is also named in words, not by colour alone", () => {
    expect(pageSrc).toContain('t.txn_type !== "PURCHASE" ? badge(t.is_unlinked_refund ? "Refund · unlinked" : TYPE_LABEL[t.txn_type], "tone-badge") : null');
  });
});

describe("warnings under the number boxes (page source)", () => {
  it("both amounts and the MCC ask for the right keyboard, and the MCC stops at 4", () => {
    expect(pageSrc.match(/textInput\("amount", "", \{ inputmode: "decimal", required: true/g)).toHaveLength(2);
    expect(pageSrc).toMatch(/combobox\("mcc_code", \[\], \{[^\n]*inputMode: "numeric", maxLength: MCC_LENGTH/);
    expect(pageSrc).toContain("limitMccLength(mcc.input,");
  });

  it("a wrong amount or code is shown under its box, takes the focus and sends nothing", () => {
    const add = pageSrc.slice(pageSrc.indexOf("wire(f,"), pageSrc.indexOf("Record a card payment"));
    expect(add.indexOf("if (amountProblem || mccProblem) { (amountProblem ? amountIn : mcc.input).focus(); return; }")).toBeGreaterThan(0);
    expect(add.indexOf("if (amountProblem || mccProblem)")).toBeLessThan(add.indexOf("api.addTransaction"));
    const pay = pageSrc.slice(pageSrc.indexOf("wire(pf,"), pageSrc.indexOf("Import CSV (secondary"));
    expect(pay.indexOf("if (problem) { payAmount.focus(); return; }")).toBeLessThan(pay.indexOf("api.recordPayment"));
  });

  it("each warning is announced and tied to its box", () => {
    expect(pageSrc).toContain('slideRoom({ id, role: "alert" })');
    for (const id of ["txn-amount-error", "txn-mcc-error", "pay-amount-error"]) {
      expect(pageSrc).toMatch(new RegExp(`inputWarning\\([\\w.]+, "${id}"\\)`));
      expect(pageSrc).toMatch(new RegExp(`"aria-describedby", "[^"]*${id}`));
    }
  });
});

describe("Convert to EMI", () => {
  it("says why it is not available, naming the card and where to change it", () => {
    expect(pageSrc).toContain("has no EMI tenures, so there is no number of months to choose. Add them to the card in Setup.");
    expect(pageSrc).toContain('emiInput.setAttribute("aria-describedby", "txn-emi-why")');
  });
});

describe("focus cue", () => {
  const block = css.slice(css.indexOf("/* FOCUS CUE, start."), css.indexOf("/* FOCUS CUE, end */"));

  it("comes out in one go: one block of CSS and one class on the page", () => {
    expect(block.length).toBeGreaterThan(200);
    expect(css.replace(block, "")).not.toMatch(/focus-cue|--cue/);
    expect(pageSrc.match(/focus-cue/g)).toHaveLength(1);
  });

  it("leaves amounts and warnings alone, and changes nothing but colour and shadow", () => {
    expect(block.match(/\[name="amount"\]/g)).toHaveLength(2);
    expect(block).toContain('[aria-invalid="true"]');
    const rules = block.replace(/\/\*[\s\S]*?\*\//g, "");
    const set = new Set([...rules.matchAll(/[{;]\s*([a-z-]+):/g)].map((m) => m[1]));
    expect([...set].sort()).toEqual(["--cue", "--cue-text", "box-shadow", "color", "transition"]);
  });
});

describe("the delete question's colours", () => {
  it("is coral whatever is deleted, with Delete filled and Cancel outlined", () => {
    expect(pageSrc).toContain('slipDialog(t, { class: "slip txn-page tone-late", role: "alertdialog"');
    expect(css).toMatch(/\.txn-page\.tone-late \{ --tone: var\(--late\)/);
    expect(css).toMatch(/\.row\.end \.del-btn \{[^}]*background: var\(--danger-cta\)/);
  });
});

describe("what opens in place", () => {
  it("Filter, the tenure, its explanation and an EMI schedule all use slide.ts", () => {
    for (const room of ["filterRoom = slideRoom(", "tenureRoom = slideRoom(", "emiWhy = slideRoom(", "slideRoom({ id: detailId })"]) expect(pageSrc).toContain(room);
  });

  it("only clips while it moves, so a list dropping out of a box in it is not cut off", () => {
    expect(rule(".layered .slide")).not.toContain("overflow");
    expect(rule('.layered .slide[style*="grid-template-rows"]')).toContain("overflow: hidden");
  });

  it("a filter stays in force while its panel is closed", () => {
    expect(pageSrc).toContain("filterRoom.replaceChildren(...(open ? [filterForm] : []))");
    expect(pageSrc).toContain('filterBtn.classList.toggle("on", n > 0)'); // and shows on the button, with the count
  });
});

describe("the history on a phone", () => {
  it("has its two dropdowns side by side, equally wide, with Filter under them", () => {
    const phone = media("(max-width: 480px)", css.indexOf("/* nine columns do not fit on a tablet"));
    expect(phone).toContain(".txn-page .history-controls { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); width: 100%; }");
    expect(phone).toContain(".txn-page .filter-select { width: 100%; min-width: 0; }");
  });
});

describe("Transactions colours", () => {
  it.each(THEME_RULES)("%s: words reach 4.5:1 on their tints, both buttons too", (_, block) => {
    for (const name of ["spend", "tag"]) expect(contrast(hex(block, `${name}-text`), hex(block, `${name}-bg`)), name).toBeGreaterThanOrEqual(4.5);
    expect(contrast(hex(block, "clear-cta"), hex(block, "clear-cta-text")), "Record payment").toBeGreaterThanOrEqual(4.5);
    expect(contrast(hex(block, "accent"), hex(block, "accent-text")), "Add transaction").toBeGreaterThanOrEqual(4.5);
    for (const name of ["clear-text", "due-text", "late-text"]) expect(contrast(hex(block, name), hex(block, "panel")), name).toBeGreaterThanOrEqual(4.5);
    expect(contrast(hex(block, "accent"), hex(block, "spend-bg")), "rail").toBeGreaterThanOrEqual(3);
    expect(contrast(hex(block, "off"), hex(block, "off-bg")), "MCC pill").toBeGreaterThanOrEqual(4.5);
  });

  it("the entry panels are blue and teal", () => {
    expect(pageSrc).toContain('class: "panel band tone-spend" }, bandHead("Add a transaction"');
    expect(pageSrc).toContain('class: "panel band tone-clear" }, bandHead("Record a card payment"');
    expect(css).toMatch(/\.layered \.tone-spend, [^{]*\{ --tone: var\(--accent\);/);
  });
});
