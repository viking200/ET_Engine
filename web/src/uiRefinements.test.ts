import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { done, lintToast, runToast, type ToastSpec, withNote } from "./actionToast";
import { createBannerSlot } from "./banner";
import { comboMatches, displayCase, entryOptions, entryText, RULE_ONLY, ruleTargetOptions } from "./combo";
import { css, keyframes, rule } from "./cssTestUtil";
import { futureDateNote } from "./futureDate";
import { localDateTime, plainCheck, plainConfigCheck } from "./healthText";
import { mccHelp, mccSuggestions, merchantsSharingMcc } from "./mcc";
import { ledgerMeta } from "./rewardsView";
import { createThemeRevealer, revealCircle, type RevealDoc, THEME_EXPAND_CLASS, THEME_REVEAL_CLASS } from "./themeReveal";
import type { Card, KnownMerchant, LedgerRow, Rule } from "./types";

const aRule = (o: Partial<Rule> = {}) => ({
  rule_id: "r1", card_id: "C1", match_type: "MERCHANT", match_value: "SWIGGY", is_active: true, mcc_code: "5814", ...o,
}) as Rule;
const aMerchant = (name: string, category: string) => ({ name, category, entry_text: name }) as KnownMerchant;

describe("merchant / category suggestions", () => {
  const merchants = [aMerchant("ZOMATO", "DINING"), aMerchant("AMAZON", "ECOM"), aMerchant("SWIGGY", "DINING")];

  it("offers known and ruled names once each, A to Z", () => {
    const names = ruleTargetOptions("MERCHANT", merchants, [aRule(), aRule({ rule_id: "r2", match_value: "CROMA" })]);
    expect(names.map((o) => o.value)).toEqual(["AMAZON", "CROMA", "SWIGGY", "ZOMATO"]);
    const categories = ruleTargetOptions("CATEGORY", merchants, [aRule({ match_type: "CATEGORY", match_value: "FUEL" })]);
    expect(categories.map((o) => o.value)).toEqual(["DINING", "ECOM", "FUEL"]);
    expect(ruleTargetOptions("DEFAULT", merchants, [])).toEqual([]);
  });

  it("an empty query lists everything (no eight-item cut); typing narrows it", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ value: `M${i}`, label: `M${i}` }));
    expect(comboMatches(many, "")).toHaveLength(20);
    expect(comboMatches(many, "m1").map((o) => o.value)).toContain("M19");
    expect(comboMatches(many, "zzz")).toEqual([]);
  });
});

describe("add-a-transaction merchant options", () => {
  const known = [
    { name: "SWIGGY", entry_text: "Swiggy Bangalore", category: "DINING" },
    { name: "BIGBASKET", entry_text: "BIGBASKET", category: "" },
  ] as KnownMerchant[];

  it("offers a rule-only merchant without any typing, and says it comes from a rule", () => {
    const options = entryOptions(known);
    expect(comboMatches(options, "").map((o) => o.label)).toEqual(["Swiggy Bangalore", "Bigbasket"]);
    expect(options[0]).toMatchObject({ value: "Swiggy Bangalore", meta: "DINING" });
    expect(options[1]).toMatchObject({ value: "Bigbasket", meta: RULE_ONLY });
  });

  it("lists a merchant as it is then entered, finds it as before, and sends the same text as before", () => {
    const options = entryOptions([...known, { name: "ZOMATO", entry_text: "ZOMATO LTD MUMBAI", category: "DINING" } as KnownMerchant]);
    for (const o of options) expect(o.label).toBe(o.value);
    expect(options.map((o) => entryText(options, o.value))).toEqual(["Swiggy Bangalore", "BIGBASKET", "ZOMATO LTD MUMBAI"]);
    expect(entryText(options, "Somewhere New")).toBe("Somewhere New");
    for (const typed of ["SWIGGY", "swiggy bang", "bigb", "ltd mumbai"]) expect(comboMatches(options, typed), typed).toHaveLength(1);
  });

  it("changes letter case only, and only of names all in capitals", () => {
    expect(["CORNER SHOP", "AMAZON.IN", "7-ELEVEN", "Swiggy", "iPhone Store", "KFC", "BIG  BAZAAR"].map(displayCase))
      .toEqual(["Corner Shop", "Amazon.in", "7-Eleven", "Swiggy", "iPhone Store", "KFC", "Big  Bazaar"]);
    for (const name of ["CAFÉ ÉTOILE", "İSTANBUL KEBAP", "A_B/C & D"]) expect(displayCase(name).toUpperCase(), name).toBe(name);
  });
});

describe("merchant-scoped MCC quick-picks", () => {
  const known = [
    { name: "SWIGGY", entry_text: "Swiggy Bangalore", mcc_codes: ["5814", "5499"] },
    { name: "BIGBASKET", entry_text: "BIGBASKET", mcc_codes: ["5411"] },
    { name: "CROMA", entry_text: "CROMA", mcc_codes: [] },
  ] as unknown as KnownMerchant[];

  it("lists only the codes of the merchant entered, by name or statement text", () => {
    expect(mccSuggestions(known, "swiggy")).toEqual(["5814", "5499"]);
    expect(mccSuggestions(known, "  Swiggy   BANGALORE ")).toEqual(["5814", "5499"]);
    expect(mccSuggestions(known, "BigBasket")).toEqual(["5411"]);
  });

  it("offers nothing for a blank, unknown or half-typed merchant, or one with no codes", () => {
    for (const text of ["", "   ", "Dominos", "Swig", "CROMA"]) expect(mccSuggestions(known, text)).toEqual([]);
  });

  it("mentions the list only when there is one", () => {
    expect(mccHelp("Base.", [])).toBe("Base.");
    expect(mccHelp("Base.", ["5411"])).toMatch(/^Base\. Click the box/);
  });
});

describe("shared MCC notice", () => {
  const rules = [aRule(), aRule({ rule_id: "r2", match_value: "ZOMATO" }), aRule({ rule_id: "r3", match_value: "OLD", is_active: false }),
    aRule({ rule_id: "r4", match_type: "CATEGORY", match_value: "DINING" })];

  it("names the other merchants using the code, never the one being edited", () => {
    expect(merchantsSharingMcc(rules, "5814", "Dominos")).toEqual(["SWIGGY", "ZOMATO"]);
    expect(merchantsSharingMcc(rules, "5814", "swiggy")).toEqual(["ZOMATO"]);
    expect(merchantsSharingMcc(rules, "5814", "ZOMATO", "r2")).toEqual(["SWIGGY"]);
  });

  it("says nothing for an unused or incomplete code", () => {
    expect(merchantsSharingMcc(rules, "5411", "Dominos")).toEqual([]);
    expect(merchantsSharingMcc(rules, "58", "Dominos")).toEqual([]);
  });
});

describe("future date warning", () => {
  it("only for dates after today", () => {
    expect(futureDateNote("2026-03-11", "2026-03-10")).toMatch(/in the future.*still save/);
    expect(futureDateNote("2026-03-10", "2026-03-10")).toBeNull();
    expect(futureDateNote("2025-12-31", "2026-03-10")).toBeNull();
    expect(futureDateNote("", "2026-03-10")).toBeNull();
  });
});

describe("reward ledger MCC", () => {
  const cards = [{ card_id: "C1", display_name: "My Card" } as Card];
  const row = (mcc_code: string | null) => ({ card_id: "C1", rule_name: "Dining 5%", mcc_code }) as LedgerRow;

  it("is shown when the purchase has one and omitted when it has none", () => {
    expect(ledgerMeta(cards, row("5814"))).toBe("My Card · Dining 5% · MCC 5814");
    expect(ledgerMeta(cards, row(null))).toBe("My Card · Dining 5%");
  });
});

describe("plain-English checks", () => {
  const JARGON = /bronze|silver|gold|\bbps\b|[A-Z]{2,}_[A-Z_]+|[a-z]+_[a-z_]+|pipeline|ledger/;
  const failing: [string, string][] = [
    ["STATEMENT_RECONCILIATION", "totals_vs_silver=1; balance_formula=1; opening_chain=2; missing_cycle=1"],
    ["ORPHAN_REFUND", "rejected_unlinked_refunds=2; refund_without_purchase=1; refund_without_clawback_entry=1"],
    ["REWARD_BOUNDS", "negative_or_overgranted=1; over_cap_windows=1; over_cap_rolling_windows=1"],
    ["DUPLICATE_TXN", "duplicate_txn_id=1; duplicate_row_hash=1; duplicate_source_txn_ref=1; duplicate_ledger_entry=1"],
    ["UNMAPPED_MERCHANT_RATE", "conflicting_rule_mccs=1; txn_mcc_contradicts_rule=2"],
    ["REFUND_EXCEEDS_PURCHASE", "over_refunded_purchases=1"],
    ["BRONZE_QUARANTINE", "quarantined_rows=3"],
    ["SILVER_REJECTS", "PARSE_ERROR=1; UNKNOWN_CARD=1; EMI_TENURE_NOT_ALLOWED=1; EMI_PRINCIPAL_TOO_SMALL=1"],
    ["UNMAPPED_MERCHANT_RATE", "3/6 purchases lack a merchant mapping or MCC (5000 bps, threshold 2000 bps)"],
    ["SOME_NEW_CHECK", "silver_rows=4"],
  ];

  it.each(failing)("%s has a title, what is wrong and how to fix it, without internal wording", (check_name, detail) => {
    const p = plainCheck({ check_name, detail, passed: false, failed_rows: 3 });
    expect(p.problems.length).toBeGreaterThan(0);
    expect(p.fixes.length).toBeGreaterThan(0);
    expect([p.title, ...p.problems, ...p.fixes].join(" ")).not.toMatch(JARGON);
  });

  it("agrees in number and lists a shared fix once", () => {
    const p = plainCheck({ check_name: "STATEMENT_RECONCILIATION", passed: false, failed_rows: 3, detail: "balance_formula=1; opening_chain=2" });
    expect(p.problems).toEqual(["1 statement has a closing balance that does not match its own figures.",
      "2 statements do not start where the previous one ended."]);
    expect(p.fixes).toHaveLength(1);
  });

  it("a passed check is just its title", () => {
    expect(plainCheck({ check_name: "BRONZE_QUARANTINE", passed: true, detail: "ok", failed_rows: 0 }))
      .toEqual({ title: "Unreadable import rows", problems: [], fixes: [] });
  });

  it.each(["LABEL_RATE", "LABEL_WINDOW", "LABEL_EXCLUDED", "LABEL_SHARED_CAP", "DEAD_RULE", "NO_DEFAULT_RULE", "NEW_CODE"])(
    "setup check %s has a plain title and a fix", (code) => {
      const p = plainConfigCheck({ code, detail: "Something looks off." });
      expect(p.problems).toEqual(["Something looks off."]);
      expect([p.title, ...p.fixes].join(" ")).not.toMatch(JARGON);
    });

  it("reads a server time (UTC, no zone) as local time", () => {
    expect(localDateTime("2026-03-05T12:00:00")).toBe(localDateTime("2026-03-05T12:00:00Z"));
    expect(localDateTime("not a date")).toBe("not a date");
  });
});

describe("single banner", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function setup() {
    const up: string[] = [], dismissers = new Map<string, (el: string) => void>();
    const slot = createBannerSlot<string>({
      mount: (spec, dismiss) => { up.push(spec.title); dismissers.set(spec.title, dismiss); return spec.title; },
      retire: (el) => { up.splice(up.indexOf(el), 1); },
    }, { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) });
    const show = (title: string, ms: number) => slot.show({ kind: "warn", title, lines: [], ms });
    return { up, show, dismiss: (title: string) => dismissers.get(title)!(title) };
  }

  it("a new banner replaces the one that is up", () => {
    const { up, show } = setup();
    show("first", 4000); show("second", 4000); show("third", 4000);
    expect(up).toEqual(["third"]);
  });

  it("the replaced banner's timer and dismiss button cannot take the new one down", () => {
    const { up, show, dismiss } = setup();
    show("first", 1000);
    vi.advanceTimersByTime(900);
    show("second", 5000);
    vi.advanceTimersByTime(200);
    dismiss("first");
    expect(up).toEqual(["second"]);
    vi.advanceTimersByTime(4800);
    expect(up).toEqual([]);
  });

  it("its own dismiss button removes it", () => {
    const { up, show, dismiss } = setup();
    show("only", 0);
    dismiss("only");
    expect(up).toEqual([]);
  });

  it("a remark about a write travels with its acknowledgement, losing neither", () => {
    const what = done("Rule “A”", "saved");
    const merged = withNote(runToast(null, what), lintToast(1));
    expect(merged).toMatchObject({ kind: "info", title: what, ms: 7000 });
    expect(merged.lines).toEqual(lintToast(1)!.lines);
    const failed: ToastSpec = withNote(runToast({ status: "FAILED" }, what), lintToast(1));
    expect(failed.kind).toBe("error");
    expect(failed.lines).toHaveLength(2);
    expect(withNote(runToast(null, what), null)).toEqual(runToast(null, what));
  });
});

describe("theme reveal", () => {
  const button = { left: 1180, top: 9, width: 80, height: 38 };

  function setup(o: { api?: boolean; reduced?: boolean } = {}) {
    const log: string[] = [], classes = new Set<string>(), vars = new Map<string, string>();
    const finishers: (() => void)[] = [], waiting = new Set<() => void>();
    const doc: RevealDoc = {
      handOn: (skip) => { waiting.add(skip); return () => { waiting.delete(skip); }; },
      documentElement: {
        classList: { add: (c) => { classes.add(c); }, remove: (c) => { classes.delete(c); } },
        style: { setProperty: (n, v) => { vars.set(n, v); } },
      },
      viewport: () => ({ w: 1280, h: 800 }),
      ...(o.api === false ? {} : {
        startViewTransition: (update: () => void) => {
          log.push("transition"); update();
          const n = finishers.length;
          return { ready: Promise.resolve(), finished: new Promise<void>((res) => { finishers.push(res); }), skipTransition: () => { log.push("skip"); finishers[n]!(); } };
        },
      }),
    };
    const revealer = createThemeRevealer(() => doc, (apply) => { log.push("fade"); apply(); }, () => o.reduced === true);
    return { revealer, log, classes, vars, waiting, finish: async (i: number) => { finishers[i]!(); await Promise.resolve(); await Promise.resolve(); } };
  }

  it("is anchored at the toggle and reaches the farthest corner", () => {
    expect(revealCircle(button, 1280, 800)).toEqual({ x: 1220, y: 28, r: Math.ceil(Math.hypot(1220, 772)) });
  });

  it("runs a view transition from the button and tidies up afterwards", async () => {
    const t = setup();
    t.revealer.run(() => t.log.push("apply"), button);
    expect(t.log).toEqual(["transition", "apply"]);
    expect(t.vars.get("--theme-x")).toBe("1220px");
    expect(t.vars.get("--theme-y")).toBe("28px");
    expect(t.classes.has(THEME_REVEAL_CLASS)).toBe(true);
    await t.finish(0);
    expect(t.classes.has(THEME_REVEAL_CLASS)).toBe(false);
  });

  it("an earlier switch finishing does not cut off a newer one", async () => {
    const t = setup();
    t.revealer.run(() => undefined, button);
    t.revealer.run(() => undefined, button);
    await t.finish(0);
    expect(t.classes.has(THEME_REVEAL_CLASS)).toBe(true);
    await t.finish(1);
    expect(t.classes.has(THEME_REVEAL_CLASS)).toBe(false);
  });

  it("clicks are handed on while it moves, which ends it, and no longer once it is over", async () => {
    const t = setup();
    t.revealer.run(() => undefined, button);
    expect(t.waiting.size).toBe(1);
    [...t.waiting][0]!();
    expect(t.log).toEqual(["transition", "skip"]);
    await Promise.resolve(); await Promise.resolve();
    expect([t.waiting.size, t.classes.size]).toEqual([0, 0]);
    const fallback = setup({ api: false });
    fallback.revealer.run(() => undefined, button);
    expect(fallback.waiting.size).toBe(0); // a cross-fade takes no clicks away
  });

  it.each([["no View Transitions", { api: false }], ["reduced motion", { reduced: true }]])("%s -> the fallback applies it", (_, o) => {
    const t = setup(o);
    t.revealer.run(() => t.log.push("apply"), button);
    expect(t.log).toEqual(["fade", "apply"]);
    expect(t.classes.size).toBe(0);
  });

  it("only an expanding switch carries the expand class, and it is removed when done", async () => {
    const t = setup();
    t.revealer.run(() => undefined, button, "expand");
    expect(t.classes.has(THEME_EXPAND_CLASS)).toBe(true);
    t.revealer.run(() => undefined, button, "contract");  // switched back before the first one finished
    expect(t.classes.has(THEME_EXPAND_CLASS)).toBe(false);
    t.revealer.run(() => undefined, button, "expand");
    await t.finish(1);
    expect(t.classes.has(THEME_EXPAND_CLASS)).toBe(true);
    await t.finish(2);
    expect(t.classes.size).toBe(0);
  });

  it("to Dark: the outgoing theme is the one on top, closing on the toggle", () => {
    expect(rule("html.theme-revealing::view-transition-old(root)")).toContain("z-index: 2");
    expect(rule("html.theme-revealing::view-transition-old(root)")).toContain("theme-collapse");
    expect(keyframes("theme-collapse")).toMatch(/from \{[^}]*circle\(var\(--theme-r\)[^}]*\}\s*to \{[^}]*circle\(0 at/);
    expect(css).toContain("html.theme-revealing::view-transition-new(root) { z-index: 1; }");
  });

  it("to Light: the incoming theme is on top, opening out of the toggle", () => {
    const incoming = rule("html.theme-revealing.theme-expanding::view-transition-new(root)");
    expect(incoming).toContain("z-index: 2");
    expect(incoming).toContain("theme-expand");
    expect(rule("html.theme-revealing.theme-expanding::view-transition-old(root)")).toContain("animation: none");
    expect(keyframes("theme-expand")).toMatch(/from \{[^}]*circle\(0 at[^}]*\}\s*to \{[^}]*circle\(var\(--theme-r\)/);
  });
});
