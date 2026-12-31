/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import apiSrc from "../../src/cc_engine/api.py?raw";
import { all, type El, h, press, tags, text } from "./fakeEl";
import css from "./style.css?raw";
import pageSrc from "./pages/transactions.ts?raw";
import { RULE_KINDS } from "./setupForm";
import { inBold, placeOf } from "./sourceTestUtil";
import detailSrc from "./txnDetail.ts?raw";
import {
  deleteLine, deleteView, dialogTone, isFromFile, type LedgerEntry, ledgerByTxn, mccBadge, mccBadgeText, NO_RULE_WHY, READ_MORE, SHOW_LESS, slipFor, slipView, type TxnRow, TYPED_REF,
  wireReadMore,
} from "./txnDetail";

/** As it is read: the arrow of a place is kept on the line of its page. */
const words = (n: El): string => text(n).replaceAll("\u00a0", " ");

const txn = (o: Partial<TxnRow> = {}): TxnRow => ({
  txn_id: "txn_9f3a1c7e2b4d5a6f8c0d1e2f", card_id: "f-axis", txn_date: "2026-12-10", posted_date: "2026-12-11", billing_cycle: "2026-12",
  merchant_raw: "BigBasket", merchant_key: "BIGBASKET", category: "GROCERIES", description: "weekly", txn_type: "PURCHASE", amount_paise: 123_450,
  source_txn_ref: "REF-1", ref_txn_id: null, is_unlinked_refund: false, is_emi_converted: false, emi_tenure_months: null, is_settled: false,
  emi_id: null, emi_status: null, emi_installments_posted: null, refund_count: 0, refunded_paise: 0, refundable_paise: 123_450,
  txn_mcc_code: "5311", mcc_code: null, ...o,
});
const entry = (o: Partial<LedgerEntry> = {}): LedgerEntry => ({
  txn_id: "txn_9f3a1c7e2b4d5a6f8c0d1e2f", entry_type: "ACCRUAL", match_type: "CATEGORY", rule_name: "Grocery 5%", cap_status: "APPLIED", signed_reward_paise: 6_172,
  settlement_status: "UNSETTLED", ...o,
});
const opts = { title: "BigBasket", date: "10 Dec 2026", cardName: "F_AXIS" };
const slip = (t = txn(), e: LedgerEntry[] | undefined = [entry()], loaded = true) => slipFor(t, opts, e, loaded);
const view = (s = slip(), onClose = () => {}) => slipView(h, s, onClose);
const labels = (s = slip()) => [...s.rewards, ...s.extras].map((l) => l.label);

describe("row MCC badge", () => {
  it("reads MCC <code> when the purchase has one", () => expect(mccBadgeText(txn())).toBe("MCC 5311"));
  it("reads No MCC when it has none", () => expect(mccBadgeText(txn({ txn_mcc_code: null, mcc_code: null }))).toBe("No MCC"));
  it("falls back to the merchant mapping's code, as the reward ledger does", () => {
    expect(mccBadgeText(txn({ txn_mcc_code: null, mcc_code: "5411" }))).toBe("MCC 5411");
    expect(mccBadgeText(txn({ txn_mcc_code: "5311", mcc_code: "5411" }))).toBe("MCC 5311");
  });
  it("is one plain badge: nothing to click", () => {
    const el = mccBadge(h, txn())!;
    expect(text(el)).toBe("MCC 5311");
    expect(tags(el, "button")).toHaveLength(0);
    expect(all(el, () => true)).toHaveLength(1);
  });
  it("a purchase without a code has none: the code is optional, so a badge on every row would point out nothing. View Details says it", () => {
    expect([mccBadge(h, txn({ txn_mcc_code: null, mcc_code: null })), mccBadge(h, txn({ txn_mcc_code: "", mcc_code: null }))]).toEqual([null, null]);
    expect(slip(txn({ txn_mcc_code: null, mcc_code: null })).mcc).toBe("No MCC");
  });
});

describe("history rows stay minimal", () => {
  it("no correlation IDs, highlight state, listeners or CSS remain", () => {
    for (const [file, s] of [["transactions.ts", pageSrc], ["txnDetail.ts", detailSrc], ["style.css", css]]) {
      expect(s, file).not.toMatch(/corr-on|corr-id|HIGHLIGHT|relatedTxnIds|applyHighlight|txnCorrId|ledgerCorrId|rule-label|data-txn/);
    }
  });
  it("a row shows merchant, date, card, category, MCC and amount: no EMI badges or posted count", () => {
    const row = pageSrc.slice(pageSrc.indexOf("function txnItem"), pageSrc.indexOf("// Fix 3A"));
    expect(row).toContain("cardName(t.card_id)");
    expect(row).toContain("mccBadge");
    expect(row).toContain('category ? badge(category, "category") : null');
    expect(row).toContain("category = categoryOf(t)"); // none for a fee or a repayment, not the raw column
    expect(row).not.toMatch(/t\.category|emi_installments_posted|badge\(`EMI|badge\(t\.emi_status/);
  });
  it("View Details is the first menu item and Delete… is unchanged", () => {
    const view = pageSrc.indexOf('{ label: "View Details"');
    const del = pageSrc.indexOf('{ label: "Delete…", danger: true, run: () => deleteTxn(t, menu.querySelector<HTMLElement>(".kebab-btn")) }');
    expect(view).toBeGreaterThan(0);
    expect(del).toBeGreaterThan(view);
  });
});

describe("ledger grouping", () => {
  it("groups entries by transaction", () => {
    const m = ledgerByTxn([entry(), entry({ entry_type: "CLAWBACK" }), entry({ txn_id: "other" })]);
    expect(m.get("txn_9f3a1c7e2b4d5a6f8c0d1e2f")).toHaveLength(2);
    expect(m.get("other")).toHaveLength(1);
  });
});

describe("receipt slip content", () => {
  it("title, type, amount and what every transaction has; the reward's rule and amount, its cap and settlement as one status", () => {
    const s = slip();
    expect(s).toMatchObject({ title: "BigBasket", type: "Purchase", tone: "spend", date: "10 Dec 2026", category: "GROCERIES", mcc: "MCC 5311", card: "F_AXIS", cycle: "Dec 2026",
      rewardStatus: "Applied in full · Not settled yet", description: "weekly" });
    expect(s.amount).toContain("1,234.50");
    expect(Object.fromEntries(s.rewards.map((l) => [l.label, l.value]))).toEqual({ "Matched rule": "Grocery 5%", "Reward earned": "₹61.72" });
    expect(s.extras).toEqual([]);
  });
  it("MCC is the badge text only: no MCC source", () => {
    expect(slip(txn({ txn_mcc_code: null, mcc_code: "5411" })).mcc).toBe("MCC 5411");
    expect(slip(txn({ txn_mcc_code: null, mcc_code: null })).mcc).toBe("No MCC");
    expect(JSON.stringify(slip())).not.toMatch(/source|Posted|ledger|Match\b|Settled"/i);
  });
  it("omits posted date, inactive EMI and zero / empty refund lines", () => {
    expect(labels(slip(txn({ refund_count: 0, refunded_paise: 0, refundable_paise: 0 })))).not.toEqual(expect.arrayContaining(["EMI", "Refunds recorded", "Refunded", "Still refundable"]));
    expect(JSON.stringify(slip())).not.toContain("2026-12-11");
    expect(slip(txn({ description: null })).description).toBe("");
  });
  it("shows EMI only when converted, and refund lines only when non-zero", () => {
    const emi = slip(txn({ is_emi_converted: true, emi_tenure_months: 6, emi_status: "OPEN", emi_installments_posted: 2 }));
    expect(emi.extras).toEqual([{ label: "EMI", value: "6 months · Open · 2 of 6 posted" }]);
    const refunded = slip(txn({ refund_count: 1, refunded_paise: 20_000, refundable_paise: 103_450 }));
    expect(refunded.extras.map((l) => l.label)).toEqual(["Refunds recorded", "Refunded", "Still refundable"]);
    const full = slip(txn({ refund_count: 1, refunded_paise: 123_450, refundable_paise: 0 }));
    expect(full.extras.map((l) => l.label)).toEqual(["Refunds recorded", "Refunded"]);
    expect(slip(txn({ txn_type: "REFUND", ref_txn_id: "p", refunded_paise: null, refundable_paise: null })).extras).toEqual([{ label: "Refund of", value: "An earlier purchase" }]);
  });
  it("numbers several reward entries and words a reversal", () => {
    const s = slip(txn(), [entry(), entry({ entry_type: "CLAWBACK", signed_reward_paise: -100, cap_status: "CAPPED", settlement_status: "SETTLED" })]);
    const f = Object.fromEntries(s.rewards.map((l) => [l.label, l.value]));
    expect(f["Reward earned 1"]).toBe("₹61.72");
    expect(f["Reward reversed 2"]).toBe("-₹1.00");
    expect(f["Cap status 2"]).toBe("Capped");
    expect(f["Settlement 2"]).toBe("Settled");
    expect(s.rewardStatus).toBe("2 entries, listed below");
  });
  it("notes when there is no reward, or it could not be loaded", () => {
    expect(slip(txn(), []).rewardStatus).toBe("No reward for this transaction");
    expect(slipFor(txn(), opts, undefined, false).rewardStatus).toBe("The rewards could not be loaded");
    expect(text(view(slip(txn(), [])))).toContain("No reward for this transaction");
  });
  describe("no rule matched", () => {
    /** What the server has for it: an entry of nothing, "applied" in full, and no rule (gold.py). */
    const none = (o: Partial<LedgerEntry> = {}): LedgerEntry => entry({ match_type: "NONE", rule_name: null, cap_status: "APPLIED", signed_reward_paise: 0, ...o });

    it("a purchase says so, instead of “Applied in full”, and which rule would change it and where", () => {
      const s = slip(txn(), [none()]), v = view(s);
      expect([s.rewardStatus, s.rewards]).toEqual(["No rule matched", [{ label: "Matched rule", value: "None" }, { label: "Reward earned", value: "₹0.00" }]]);
      expect(words(v)).not.toMatch(/Applied in full|settled|—/i);
      expect(words(all(v, (x) => x.attrs.class === "slip-why muted")[0]!)).toBe("No active rule of this card covers it, so it earns nothing. A “Base / Default (everything else)” rule would: Setup → Reward rules.");
      expect(NO_RULE_WHY.ACCRUAL).toContain(`“${RULE_KINDS.find(([kind]) => kind === "DEFAULT")![1]}”`);
      expect(inBold(NO_RULE_WHY.ACCRUAL).map((b) => placeOf(b)?.name)).toEqual(["Setup"]);
    });

    it("a refund of such a purchase has nothing to take back, and asks for no rule", () => {
      const s = slip(txn({ txn_type: "REFUND", ref_txn_id: "p" }), [none({ entry_type: "CLAWBACK" })]);
      expect([s.rewardStatus, s.why]).toEqual(["No rule matched", "No rule gave a reward for it, so there is nothing to take back."]);
    });

    it("any other entry has no such line, also one that came to nothing: an exclusion and a used-up cap are rules that matched", () => {
      for (const e of [entry(), entry({ cap_status: "EXCLUDED", rule_name: "Fuel", signed_reward_paise: 0 }), entry({ cap_status: "CAPPED", signed_reward_paise: 0 })]) {
        const s = slip(txn(), [e]);
        expect([s.why, all(view(s), (x) => String(x.attrs.class).includes("slip-why")).length, s.rewards[0]!.value]).toEqual(["", 0, e.rule_name]);
      }
      expect([slip(txn(), []).why, slipFor(txn(), opts, undefined, false).why]).toEqual(["", ""]);
    });
  });
  it("category is left out where it means nothing (a card payment)", () => {
    expect(slip(txn({ txn_type: "PAYMENT" })).category).toBe("");
  });
  it("shows no internal ID, hash, file, run or raw paise", () => {
    const shown = text(view());
    for (const secret of ["txn_9f3a1c7e", "f-axis", "REF-1", "123450", "6172", "led_"]) expect(shown).not.toContain(secret);
    expect(shown).not.toMatch(/Technical|Lineage|Ledger ID|Row hash|Source file|Run ID/i);
  });
});

describe("receipt slip view", () => {
  it("has exactly one close control: the header ×, no bottom Close", () => {
    const body = view();
    const buttons = tags(body, "button").filter((b) => text(b) !== READ_MORE);  // Read more is not a close control
    expect(buttons).toHaveLength(1);
    expect(text(buttons[0]!)).toBe("×");
    expect(buttons[0]!.attrs["aria-label"]).toBe("Close");
    expect(tags(body, "button").some((b) => text(b) === "Close")).toBe(false);
    const head = all(body, (x) => x.attrs.class === "slip-head")[0]!;
    expect(tags(head, "button")).toHaveLength(1);
  });
  it("pressing × calls the close handler once", () => {
    let n = 0;
    press(view(slip(), () => n++), "×");
    expect(n).toBe(1);
  });
  it("is read-only and has no collapsible or scrolling parts", () => {
    const body = view();
    expect(tags(body, "input")).toHaveLength(0);
    expect(tags(body, "details")).toHaveLength(0);
  });
});

describe("slip dialog: transition, dismissal and no scrolling", () => {
  const rule = (sel: string) => css.slice(css.indexOf(sel), css.indexOf("}", css.indexOf(sel)) + 1);
  it("fades and settles for 180ms, ease-out both ways, backdrop included", () => {
    expect(css).toMatch(/--slip-ms:\s*180ms/);
    const closed = rule("dialog.slip {");
    expect(closed).toMatch(/opacity:\s*0/);
    expect(closed).toMatch(/transform:\s*translateY\(8px\) scale\(\.98\)/);
    expect(closed.match(/var\(--slip-ms\) ease-out/g)).toHaveLength(2);
    expect(rule("dialog.slip::backdrop {")).toContain("var(--slip-ms) ease-out");
    expect(css).not.toMatch(/slip[^\n]*ease-in\b/);
    expect(css).toContain("dialog.slip::backdrop");
    expect(css).toContain("dialog.slip.open::backdrop");
  });
  it("reduced motion switches every transition off (the global rule) and the code closes at once", () => {
    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*\*, \*::before, \*::after \{[^}]*transition: none !important/);
    expect(pageSrc).toContain('matchMedia("(prefers-reduced-motion: reduce)")');
  });
  it("the slip does not scroll", () => {
    const closed = rule("dialog.slip {");
    expect(closed).toContain("overflow: visible");
    expect(closed).not.toMatch(/max-height|overflow:\s*(auto|scroll)/);
  });
  it("Esc, backdrop and × share one close() that runs once, then restores focus", () => {
    const fn = pageSrc.slice(pageSrc.indexOf("function slipDialog"), pageSrc.indexOf("function txnItem"));
    expect(fn).toMatch(/if \(closing\) return;\s*closing = true;/);
    expect(fn).toMatch(/"cancel", \(e\) => \{ e\.preventDefault\(\); close\(\); \}/);
    expect(fn).toContain("closeBeside(dlg, close);"); // uiPopups.test.ts
    expect(fn).toContain("slipView<HTMLElement>(h, slip, close)");
    expect(fn).toContain("opener?.focus()");
    expect(fn.indexOf('classList.remove("open")')).toBeLessThan(fn.indexOf("dlg.close()"));  // plays out before it is removed
    expect(fn).not.toContain("openModal");
  });
  it("the JS timing matches the CSS timing", () => expect(pageSrc).toMatch(/SLIP_MS = 180/));
});

describe("Add a transaction: Description (optional)", () => {
  it("is capped at 100 characters with no extra helper text or row", () => {
    expect(pageSrc).toContain('const descIn = textInput("description", "", { maxLength: 100 });');
    expect(pageSrc).toContain('const descField = field("Description (optional)", descIn);');
  });
});

describe("slip: type, tone and the label / value grid", () => {
  const cells = (t = txn(), e?: LedgerEntry[]) => Object.fromEntries(all(view(slip(t, e)), (x) => x.attrs.class === "slip-cell").map((c) => [text(tags(c, "dt")[0]!), tags(c, "dd")[0]!]));
  it("has the same six cells for every transaction, two to a row", () => {
    expect(Object.entries(cells()).map(([k, v]) => [k, text(v)])).toEqual([["Date", "10 Dec 2026"], ["Card", "F_AXIS"], ["Category", "GROCERIES"], ["MCC", "MCC 5311"],
      ["Reward status", "Applied in full · Not settled yet"], ["Cycle", "Dec 2026"]]);
    expect(css).toMatch(/\.slip-grid \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  });
  it("a repayment has no category and no code, and says so", () => {
    const c = cells(txn({ txn_type: "PAYMENT", txn_mcc_code: null }), []);
    expect([text(c.Category!), text(c.MCC!), text(c["Reward status"]!)]).toEqual(["—", "No MCC", "No reward for this transaction"]);
    expect(String(tags(c.MCC!, "span")[0]!.attrs.class)).toContain("none");
  });
  it("the type is a pill in words, and its colour follows it: blue spend, teal money back, amber fee", () => {
    const pill = (o: Partial<TxnRow>) => text(all(view(slip(txn(o))), (x) => x.attrs.class === "badge tone-badge")[0]!);
    expect([pill({}), pill({ txn_type: "PAYMENT" }), pill({ txn_type: "FEE" }), pill({ txn_type: "REFUND" }), pill({ txn_type: "REFUND", is_unlinked_refund: true })])
      .toEqual(["Purchase", "Repayment", "Card fee", "Refund", "Refund · unlinked"]);
    expect((["PURCHASE", "REFUND", "PAYMENT", "FEE"] as const).map((txn_type) => dialogTone({ txn_type }))).toEqual(["spend", "clear", "clear", "due"]);
    for (const tone of ["spend", "clear", "due"]) expect(css).toContain(`.txn-page.tone-${tone} { --tone:`);
    expect(css).toMatch(/dialog\.slip \{[^}]*box-shadow: inset 3px 0 0 var\(--tone\)/);
  });
  it("leaves the lower part out when there is nothing to put in it", () => {
    expect(all(view(slip(txn(), [])), (x) => x.attrs.class === "slip-band")).toHaveLength(0);
  });
});

describe("the question before a delete", () => {
  const row = { type: "Purchase", name: "BigBasket", amount: "₹1,234.50", date: "10 Dec 2026", emiMonths: null as number | null, fromFile: false };
  const ask = (o = {}, log: string[] = []) => deleteView(h, { ...row, ...o }, () => log.push("cancel"), () => log.push("delete"));
  const line = (v: El): string => words(all(v, (x) => x.attrs.id === "delete-line")[0]!);
  it("is a title, the target, one line and two buttons", () => {
    const v = ask();
    expect(text(tags(v, "h3")[0]!)).toBe("Delete this purchase?");
    expect(all(v, (x) => x.attrs.class === "del-target")[0]!.kids.map((k) => text(k))).toEqual(["BigBasket", "₹1,234.50", "10 Dec 2026"]);
    expect(line(v)).toBe("Cannot be undone. Changes the balances in Overview and the rewards in Rewards.");
    expect(tags(v, "p").filter((p) => p.attrs.id === "delete-line")).toHaveLength(1);
    expect(tags(v, "button").map(text)).toEqual(["Cancel", "Delete"]);
  });
  it("a row of a file comes back when the file is imported again, so of that it does not say that it cannot be undone", () => {
    expect(line(ask({ fromFile: true }))).toBe("Changes the balances in Overview and the rewards in Rewards. Importing its file again brings it back.");
    expect(pageSrc).toContain("api.uploadCsv(uid, upload, undefined, true)"); // with the rows that were deleted: restore_deleted, api.py
    for (const fromFile of [true, false]) expect(inBold(deleteLine(fromFile)).map((b) => placeOf(b)?.name)).toEqual(["Overview", "Rewards"]);
  });
  it("what was typed in is told by the reference the server makes for it; a payment and “Mark cleared” go the same way", () => {
    expect(apiSrc).toContain(`txn_ref = t.txn_ref or f"${TYPED_REF}{uuid.uuid4().hex[:16]}"`);
    expect(apiSrc.match(/_record_transaction\(store, con, user_id, /g)).toHaveLength(3); // an entry, a payment, a cycle that is cleared
    expect([`${TYPED_REF}0f3a`, "csv-91c2d4e5f6a7b8c9", "B-0001", null].map((source_txn_ref) => isFromFile({ source_txn_ref }))).toEqual([false, true, true, true]);
    expect(pageSrc).toContain("fromFile: isFromFile(t) };");
    expect(pageSrc).not.toMatch(/\btxn_ref: /); // the form sends none of its own
  });
  it("still names the EMI plan that goes with a purchase", () => {
    expect(text(ask({ emiMonths: 6 }))).toContain("EMI plan · 6 months");
    expect(text(ask())).not.toContain("EMI");
  });
  it("each button does its own thing, and Cancel comes first (it gets the focus)", () => {
    const log: string[] = [], v = ask({}, log);
    press(v, "Cancel"); press(v, "Delete");
    expect(log).toEqual(["cancel", "delete"]);
  });
  it("only Delete goes on to the API; every other way out counts as Cancel", () => {
    expect(pageSrc).toContain("if (!(await askDelete(t, opener))) return;");
    expect(pageSrc).toContain("() => { agreed = true; close(); }), () => { opener?.focus(); resolve(agreed); }");
  });
});

describe("slip: description placement, 2-line clamp and Read more", () => {
  const order = (n: ReturnType<typeof view>) => (n.kids as { attrs: Record<string, unknown> }[]).map((k) => String(k.attrs.class));
  it("sits in the upper region (after the header, before the amount)", () => {
    expect(order(view())).toEqual(["slip-head", "slip-note", "slip-top", "slip-grid", "slip-band"]);
  });
  it("is omitted completely when empty or blank", () => {
    for (const d of [null, ""]) {
      const v = slipView(h, slip(txn({ description: d })), () => {});
      expect(order(v)).toEqual(["slip-head", "slip-top", "slip-grid", "slip-band"]);
      expect(all(v, (x) => String(x.attrs.class ?? "").includes("slip-desc"))).toHaveLength(0);
    }
  });
  it("is clamped to two lines and wraps anywhere", () => {
    const r = css.slice(css.indexOf(".slip-desc {"), css.indexOf("}", css.indexOf(".slip-desc {")));
    expect(r).toContain("-webkit-line-clamp: 2");
    expect(r).toContain("overflow-wrap: anywhere");
    expect(r).toContain("overflow: hidden");
    expect(css).toMatch(/\.slip-desc\.expanded \{[^}]*-webkit-line-clamp: unset/);
  });
  it("renders the Read more button hidden until it is measured", () => {
    const btn = tags(view(), "button").find((b) => text(b) === READ_MORE)!;
    expect(btn.attrs.hidden).toBe(true);
    expect(tags(view(), "button").filter((b) => b.attrs["aria-label"] === "Close")).toHaveLength(1);  // still one close control
  });

  const fakes = (scrollHeight: number, clientHeight: number) => {
    const classes = new Set<string>(), attrs: Record<string, string> = {}, listeners: (() => void)[] = [];
    const textEl = { scrollHeight, clientHeight, classList: { toggle: (c: string, f?: boolean) => { const on = f ?? !classes.has(c); on ? classes.add(c) : classes.delete(c); return on; } } };
    const button = { hidden: true, textContent: READ_MORE as string | null, setAttribute: (k: string, v: string) => { attrs[k] = v; }, addEventListener: (_: "click", fn: () => void) => { listeners.push(fn); } };
    return { classes, attrs, button, textEl, click: () => listeners.forEach((f) => f()) };
  };
  it("a description that fits in 2 lines gets no Read more", () => {
    const f = fakes(40, 40);
    expect(wireReadMore(f.textEl, f.button)).toBe(false);
    expect(f.button.hidden).toBe(true);
  });
  it("a description cut at 2 lines shows Read more, which expands in place and toggles to Show less and back", () => {
    const f = fakes(90, 40);
    expect(wireReadMore(f.textEl, f.button)).toBe(true);
    expect(f.button.hidden).toBe(false);
    f.click();
    expect(f.classes.has("expanded")).toBe(true);
    expect(f.button.textContent).toBe(SHOW_LESS);
    expect(f.attrs["aria-expanded"]).toBe("true");
    f.click();
    expect(f.classes.has("expanded")).toBe(false);
    expect(f.button.textContent).toBe(READ_MORE);
    expect(f.attrs["aria-expanded"]).toBe("false");
  });
  it("is measured once the dialog is on screen, and the slip stays non-scrolling and single-close", () => {
    const fn = pageSrc.slice(pageSrc.indexOf("function slipDialog"), pageSrc.indexOf("function txnItem"));
    expect(fn.indexOf("dlg.showModal()")).toBeLessThan(fn.indexOf("wireReadMore(desc, more)"));
    expect(css.slice(css.indexOf("dialog.slip {"), css.indexOf("}", css.indexOf("dialog.slip {")))).not.toMatch(/max-height|overflow:\s*(auto|scroll)/);
  });
});

describe("Description limit hint", () => {
  const form = () => pageSrc.slice(pageSrc.indexOf("const descIn"), pageSrc.indexOf("const norm = "));
  it("keeps maxLength 100 and words the two states", () => {
    expect(pageSrc).toContain('{ maxLength: 100 }');
    expect(pageSrc).toContain('DESC_MAX = 100, DESC_HINT = "100 characters max allowed", DESC_FULL = "Max character limit reached"');
  });
  it("sits directly under the input as a muted hint, before the refund note, and the input points at it", () => {
    const f = form();
    expect(f).toContain('h("small", { class: "hint", id: "txn-desc-limit"');
    expect(f).toContain("descField.append(descLimit, descNote)");
    expect(f).toContain('"aria-describedby", "txn-desc-limit txn-desc-note"');
  });
  it("switches at exactly 100 characters and updates on every input event", () => {
    const f = form();
    expect(f).toContain("descIn.value.length >= DESC_MAX");
    expect(f).toContain('descLimit.textContent = full ? DESC_FULL : DESC_HINT');
    expect(f).toContain('descLimit.classList.toggle("at-limit", full)');
    expect(f).toContain('descIn.addEventListener("input", syncDescLimit)');
    expect(f).toMatch(/syncDescLimit\(\);\n/);  // correct from the first paint
  });
  it("is re-synced whenever the fields are written (refund prefill, lock, clear)", () => {
    const w = pageSrc.slice(pageSrc.indexOf("const writeFields"), pageSrc.indexOf("showCategory(mOptions.find"));
    expect(w).toContain("syncDescLimit()");
  });
  it("resets with the form: a saved transaction re-renders the page, which builds the default hint", () => {
    const save = pageSrc.slice(pageSrc.indexOf("async function save("), pageSrc.indexOf("export async function renderTransactions"));
    expect(save).toContain("await ctx.refresh()");
  });
  it("the limit text uses the theme error token (light and dark), and the default stays the muted hint", () => {
    expect(css).toMatch(/\.hint\.at-limit \{ color: var\(--err\); \}/);
    expect(css).toMatch(/\.hint \{ color: var\(--muted\); \}/);
    expect(css).toMatch(/\.field-error \{ color: var\(--err\)/);  // the same token the field errors use
  });
});

describe("Read more / Show less sit flush left", () => {
  const rule = css.slice(css.indexOf(".btn.slip-more {"), css.indexOf("}", css.indexOf(".btn.slip-more {")));
  it("one rule outweighs .btn.sm and zeroes padding, margin, text-align and the ghost border on the left", () => {
    expect(rule).toContain("padding-left: 0");
    expect(rule).toContain("margin-left: 0");
    expect(rule).toContain("text-align: left");
    expect(rule).toContain("border-left-width: 0");
    expect(css).not.toMatch(/^\.slip-more \{/m);  // the old one-class rule lost to .btn.sm
  });
  it("is the same single button for both labels, with no inline styles", () => {
    const btn = tags(view(), "button").find((b) => text(b) === READ_MORE)!;
    expect(btn.attrs.style).toBeUndefined();
    expect(String(btn.attrs.class).split(" ")).toContain("slip-more");
    expect(detailSrc).not.toMatch(/style:|\.style\./);
  });
  it("sits in the description's left-aligned grid, and the slip still has no scroll", () => {
    expect(css).toMatch(/\.slip-note \{[^}]*justify-items: start/);
    expect(css.slice(css.indexOf("dialog.slip {"), css.indexOf("}", css.indexOf("dialog.slip {")))).not.toMatch(/max-height|overflow:\s*(auto|scroll)/);
  });
});
