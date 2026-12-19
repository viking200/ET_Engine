import { describe, expect, it } from "vitest";
import { all, h, press, tags, text } from "./fakeEl";
import css from "./style.css?raw";
import pageSrc from "./pages/transactions.ts?raw";
import detailSrc from "./txnDetail.ts?raw";
import { type LedgerEntry, ledgerByTxn, mccBadge, mccBadgeText, READ_MORE, SHOW_LESS, slipFor, slipView, type TxnRow, wireReadMore } from "./txnDetail";

const txn = (o: Partial<TxnRow> = {}): TxnRow => ({
  txn_id: "txn_9f3a1c7e2b4d5a6f8c0d1e2f", card_id: "f-axis", txn_date: "2026-12-10", posted_date: "2026-12-11", billing_cycle: "2026-12",
  merchant_raw: "BigBasket", merchant_key: "BIGBASKET", category: "GROCERIES", description: "weekly", txn_type: "PURCHASE", amount_paise: 123_450,
  source_txn_ref: "REF-1", ref_txn_id: null, is_unlinked_refund: false, is_emi_converted: false, emi_tenure_months: null, is_settled: false,
  emi_id: null, emi_status: null, emi_installments_posted: null, refund_count: 0, refunded_paise: 0, refundable_paise: 123_450,
  txn_mcc_code: "5311", mcc_code: null, ...o,
});
const entry = (o: Partial<LedgerEntry> = {}): LedgerEntry => ({
  txn_id: "txn_9f3a1c7e2b4d5a6f8c0d1e2f", entry_type: "ACCRUAL", rule_name: "Grocery 5%", cap_status: "APPLIED", signed_reward_paise: 6_172,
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
    const el = mccBadge(h, txn());
    expect(text(el)).toBe("MCC 5311");
    expect(tags(el, "button")).toHaveLength(0);
    expect(all(el, () => true)).toHaveLength(1);
    expect(String(mccBadge(h, txn({ txn_mcc_code: null })).attrs.class)).toContain("none");
  });
});

describe("history rows stay minimal", () => {
  it("no correlation IDs, highlight state, listeners or CSS remain", () => {
    for (const [file, s] of [["transactions.ts", pageSrc], ["txnDetail.ts", detailSrc], ["style.css", css]]) {
      expect(s, file).not.toMatch(/corr-on|corr-id|HIGHLIGHT|relatedTxnIds|applyHighlight|txnCorrId|ledgerCorrId|rule-label|data-txn/);
    }
  });
  it("a row shows merchant, date, card, MCC and amount: no category, EMI badges or posted count", () => {
    const row = pageSrc.slice(pageSrc.indexOf("function txnItem"), pageSrc.indexOf("// Fix 3A"));
    expect(row).toContain("cardName(t.card_id)");
    expect(row).toContain("mccBadge");
    expect(row).not.toMatch(/t\.category|emi_installments_posted|badge\(`EMI|badge\(t\.emi_status/);
  });
  it("View Details is the first menu item and Delete… is unchanged", () => {
    const view = pageSrc.indexOf('{ label: "View Details"');
    const del = pageSrc.indexOf('{ label: "Delete…", danger: true, run: () => deleteTxn(t) }');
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
  it("header: title and date; top strip: amount, category, MCC; band: rule, reward, cap, settlement; footer: card, cycle, description", () => {
    const s = slip();
    expect(s).toMatchObject({ title: "BigBasket", date: "10 Dec 2026", category: "GROCERIES", mcc: "MCC 5311", card: "F_AXIS", cycle: "2026-12", description: "weekly" });
    expect(s.amount).toContain("1,234.50");
    expect(Object.fromEntries(s.rewards.map((l) => [l.label, l.value]))).toEqual({
      "Matched rule": "Grocery 5%", "Reward earned": "₹61.72", "Cap status": "Applied in full", "Settlement": "Not settled yet",
    });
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
  });
  it("notes when there is no reward, or it could not be loaded", () => {
    expect(slip(txn(), []).rewardNote).toBe("No reward for this transaction");
    expect(slipFor(txn(), opts, undefined, false).rewardNote).toBe("The rewards could not be loaded");
    expect(text(view(slip(txn(), [])))).toContain("No reward for this transaction");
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
  it("fades and settles with 150-200ms ease-out in / ease-in out, backdrop included", () => {
    expect(css).toMatch(/--slip-ms:\s*180ms/);
    const closed = rule("dialog.slip {");
    expect(closed).toMatch(/opacity:\s*0/);
    expect(closed).toMatch(/transform:\s*translateY\(8px\) scale\(\.98\)/);
    expect(closed).toContain("ease-in");
    expect(rule("dialog.slip.open {")).toContain("ease-out");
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
    const fn = pageSrc.slice(pageSrc.indexOf("function showDetails"), pageSrc.indexOf("function txnItem"));
    expect(fn).toMatch(/if \(closing\) return;\s*closing = true;/);
    expect(fn).toMatch(/"cancel", \(e\) => \{ e\.preventDefault\(\); close\(\); \}/);
    expect(fn).toMatch(/e\.target === dlg\) close\(\)/);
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

describe("slip: category / MCC split strip", () => {
  const strip = () => all(view(), (x) => x.attrs.class === "slip-sub")[0]!;
  it("category on the left, the MCC badge on the right, as separate elements", () => {
    const kids = strip().kids as { tag: string; attrs: Record<string, unknown>; kids: unknown[] }[];
    expect(kids).toHaveLength(2);
    expect(String(kids[0]!.attrs.class)).toBe("slip-cat");
    expect(text(kids[0] as never)).toBe("GROCERIES");
    expect(String(kids[1]!.attrs.class)).toContain("slip-mcc");
    expect(text(kids[1] as never)).toBe("MCC 5311");
    expect(text(strip())).not.toContain("GROCERIES MCC");
  });
  it("shows No MCC on the right when there is no code", () => {
    const s = slipView(h, slip(txn({ txn_mcc_code: null })), () => {});
    const sub = all(s, (x) => x.attrs.class === "slip-sub")[0]!;
    expect(String((sub.kids[1] as unknown as { attrs: Record<string, unknown> }).attrs.class)).toContain("none");
    expect(text(sub)).toContain("No MCC");
  });
  it("the strip is pulled apart in CSS: space-between with a divider", () => {
    const r = css.slice(css.indexOf(".slip-sub {"), css.indexOf("}", css.indexOf(".slip-sub {")));
    expect(r).toContain("justify-content: space-between");
    expect(r).toContain("border-top");
    expect(css).toMatch(/\.slip-mcc \{[^}]*margin-left: auto/);
  });
});

describe("slip: description placement, 2-line clamp and Read more", () => {
  const order = (n: ReturnType<typeof view>) => (n.kids as { attrs: Record<string, unknown> }[]).map((k) => String(k.attrs.class));
  it("sits in the upper region (after the header, before the amount strip), not in the footer", () => {
    expect(order(view())).toEqual(["slip-head", "slip-note", "slip-top", "slip-band", "slip-foot muted"]);
    const foot = all(view(), (x) => String(x.attrs.class).startsWith("slip-foot"))[0]!;
    expect(text(foot)).toBe("F_AXIS · 2026-12");
    expect(text(foot)).not.toContain("weekly");
  });
  it("is omitted completely when empty or blank", () => {
    for (const d of [null, ""]) {
      const v = slipView(h, slip(txn({ description: d })), () => {});
      expect(order(v)).toEqual(["slip-head", "slip-top", "slip-band", "slip-foot muted"]);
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
    const fn = pageSrc.slice(pageSrc.indexOf("function showDetails"), pageSrc.indexOf("function txnItem"));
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
