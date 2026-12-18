import { describe, expect, it, vi } from "vitest";
import { canDismissAll, createDismissals, dismissAllConfirmed, dismissAllCopy, visibleItems } from "./dismissals";
import { all, h, press, tags, text } from "./fakeEl";
import { dismissalControls, findingRow } from "./healthView";
import { RUN_STATUS_LABEL } from "./healthText";
import {
  activeWarningCount, canDismiss, configFingerprint, type DqWarning, dqFingerprint, dqWarnings, LATEST_UPDATE_LABEL, latestUpdate,
  runBadge, setupChecks, setupHeading,
} from "./healthWarnings";
import { applyMccFix, receiptsFor } from "./mccFix";
import type { ConfigCheck, DqResult, MccChange, MccMismatch } from "./types";

const check = (name: string, detail: string, o: Partial<DqResult> = {}): DqResult => ({
  run_id: "run1", check_name: name, layer: "SILVER", severity: "WARN", passed: false, checked_rows: 5, failed_rows: 1,
  metric_bps: null, threshold_bps: null, detail, checked_at: "2026-03-05T10:00:00", ...o,
});
const mismatch = (rule: string, code: string, ...txns: string[]): MccMismatch => ({
  rule_id: rule, rule_name: "Dining", card_id: "c1", card_name: "My Card", merchant: "CAFE", mcc_code: code, rule_mcc_code: "5311",
  purchases: txns.map((id) => ({ txn_id: id, txn_date: "2026-03-05", amount_paise: 100, merchant: "Cafe" })),
});
const setup = (code: string, subject: string, detail: string): ConfigCheck => ({ severity: "WARN", code, subject, detail });
const warn = (name: string, detail: string, found: MccMismatch[] = []): DqWarning => dqWarnings([check(name, detail)], found)[0]!;

describe("one dismissal engine, one instance per section", () => {
  it("hides a dismissed warning, logs it once, and only for that profile", () => {
    const d = createDismissals<string>("s", (s) => s);
    expect(d.active("u", ["a", "b", "c"])).toEqual(["a", "b", "c"]);
    d.dismiss("u", "b");
    d.dismiss("u", "b");
    expect(d.active("u", ["a", "b", "c"])).toEqual(["a", "c"]);
    expect(d.log("u")).toEqual(["b"]);
    expect(d.isDismissed("other", "b")).toBe(false);
    expect(d.active("other", ["a", "b"])).toEqual(["a", "b"]);
  });

  it("dismissing in one section never hides, or logs, anything in another", () => {
    const a = createDismissals<string>("latest-update", (s) => s), b = createDismissals<string>("setup-checks", (s) => s);
    a.dismiss("u", "same condition");
    expect(b.isDismissed("u", "same condition")).toBe(false);
    expect(b.active("u", ["same condition"])).toEqual(["same condition"]);
    expect(b.log("u")).toEqual([]);
  });

  it("the page's two sections are two instances of it, with their own keys", () => {
    expect(latestUpdate.section).not.toBe(setupChecks.section);
    latestUpdate.dismiss("u-two-sections", warn("REFUND_EXCEEDS_PURCHASE", "over_refunded_purchases=1"));
    expect(latestUpdate.log("u-two-sections")).toHaveLength(1);
    expect(setupChecks.log("u-two-sections")).toEqual([]);
    const c = setup("DEAD_RULE", "Rule “A”", "None of your merchant mappings uses the merchant “A”.");
    expect(setupChecks.active("u-two-sections", [c])).toEqual([c]);
  });

  it("an error is never hidden, whatever was dismissed", () => {
    const items = [{ id: "e", sev: "ERROR" }, { id: "w1", sev: "WARN" }, { id: "w2", sev: "WARN" }];
    const d = createDismissals<{ id: string; sev: string }>("s", (i) => i.id);
    const dismissible = (i: { sev: string }) => canDismiss(i.sev);
    d.dismissAll("u", items);
    expect(visibleItems(d, "u", items, dismissible)).toEqual({ shown: [items[0]], warnings: [] });
    expect(visibleItems(d, "other", items, dismissible).warnings).toEqual([items[1], items[2]]);
  });
});

describe("what a dismissal is keyed by", () => {
  const found = [mismatch("r1", "5999", "t1", "t2"), mismatch("r1", "5814", "t9")];
  const mcc = (m: MccMismatch[], detail = "txn_mcc_contradicts_rule=3") => warn("UNMAPPED_MERCHANT_RATE", detail, m);

  it("is the same for the same findings in any order, run or example text", () => {
    expect(dqFingerprint(mcc(found))).toBe(dqFingerprint(mcc([...found].reverse())));
    const other = { ...mcc(found), check: check("UNMAPPED_MERCHANT_RATE", "txn_mcc_contradicts_rule=3; mcc_mismatch=5999|5311|CAFE", { run_id: "run2" }) };
    expect(dqFingerprint(other)).toBe(dqFingerprint(mcc(found)));
  });

  it("changes with a new purchase, rule, code or count, so the warning is shown again", () => {
    const dismissed = mcc(found);
    latestUpdate.dismiss("u-scope", dismissed);
    expect(latestUpdate.active("u-scope", [mcc(found)])).toEqual([]);
    const more = [mismatch("r1", "5999", "t1", "t2", "t3"), found[1]!];                          // one more purchase
    const another = [...found, mismatch("r2", "5999", "t7")];                                     // another rule
    const code = [mismatch("r1", "6000", "t1", "t2"), found[1]!];                                 // another code
    for (const next of [mcc(more, "txn_mcc_contradicts_rule=4"), mcc(another, "txn_mcc_contradicts_rule=4"), mcc(code)]) {
      expect(dqFingerprint(next)).not.toBe(dqFingerprint(dismissed));
      expect(latestUpdate.active("u-scope", [next])).toEqual([next]);
    }
  });

  it("changes when another check's count changes", () => {
    expect(dqFingerprint(warn("DUPLICATE_TXN", "duplicate_txn_id=1"))).not.toBe(dqFingerprint(warn("DUPLICATE_TXN", "duplicate_txn_id=2")));
    expect(dqFingerprint(warn("DUPLICATE_TXN", "duplicate_txn_id=1"))).not.toBe(dqFingerprint(warn("BRONZE_QUARANTINE", "duplicate_txn_id=1")));
  });

  it("a setup check is keyed by its kind, its target and what it says", () => {
    const base = setup("LABEL_RATE", "Rule “Dining 5%”", "The name says 5%, but the reward rate is 1.5%.");
    expect(configFingerprint({ ...base })).toBe(configFingerprint(base));
    setupChecks.dismiss("u-setup", base);
    expect(setupChecks.active("u-setup", [{ ...base }])).toEqual([]);
    for (const next of [{ ...base, subject: "Rule “Travel 5%”" }, { ...base, detail: "The name says 5%, but the reward rate is 2%." }, { ...base, code: "LABEL_WINDOW" }]) {
      expect(setupChecks.active("u-setup", [next])).toEqual([next]);
    }
  });
});

describe("Dismiss and Dismiss all", () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`);
  const controls = (activeCount: number, log: string[] = []) => dismissalControls(h, {
    activeCount, log, describe: (s: string) => ({ heading: s, text: `${s} says something.` }), onDismissAll: vi.fn(),
  });

  it("Dismiss all is offered only with two or more active warnings", () => {
    for (const n of [0, 1]) expect(controls(n).dismissAll).toBeNull();
    for (const n of [2, 5]) expect(text(controls(n).dismissAll!)).toBe("Dismiss all");
    expect([0, 1, 2].map(canDismissAll)).toEqual([false, false, true]);
  });

  it("asks first, naming the section and the exact count; Cancel dismisses nothing", async () => {
    const d = createDismissals<string>("latest-update", (s) => s);
    const ask = vi.fn(async () => false);
    await expect(dismissAllConfirmed(d, "u", rows(3), LATEST_UPDATE_LABEL, ask)).resolves.toBe(false);
    expect(ask).toHaveBeenCalledTimes(1);
    const copy = (ask.mock.calls[0] as unknown as [ReturnType<typeof dismissAllCopy>])[0];
    expect(copy.title).toBe("Dismiss all 3 warnings in Latest update?");
    expect(copy.body).toContain("all 3 warnings under Latest update");
    expect(copy.confirm).toBe("Dismiss all");
    expect(d.active("u", rows(3))).toHaveLength(3);
  });

  it("confirming dismisses every one of them", async () => {
    const d = createDismissals<string>("setup-checks", (s) => s);
    await expect(dismissAllConfirmed(d, "u", rows(4), "Setup checks", async () => true)).resolves.toBe(true);
    expect(d.active("u", rows(4))).toEqual([]);
    expect(d.log("u")).toEqual(rows(4));
  });

  it("with fewer than two it neither asks nor dismisses", async () => {
    const d = createDismissals<string>("s", (s) => s), ask = vi.fn(async () => true);
    for (const n of [0, 1]) await expect(dismissAllConfirmed(d, "u", rows(n), "S", ask)).resolves.toBe(false);
    expect(ask).not.toHaveBeenCalled();
    expect(d.log("u")).toEqual([]);
  });

  it("one warning is dismissed by its own button, with nothing asked", () => {
    const onDismiss = vi.fn();
    const row = findingRow(h, { title: "Refund amounts", problems: ["1 purchase was refunded for more than it cost."], fixes: ["Delete the extra refund."] },
      "WARN", { onDismiss });
    press(row, "Dismiss");
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("an error row has no Dismiss button", () => {
    const row = findingRow(h, { title: "Statement totals", problems: ["x"], fixes: ["y"] }, "ERROR", {});
    expect(tags(row, "button")).toHaveLength(0);
    expect(text(tags(row, "span")[0]!)).toBe("Error");
  });
});

describe("the count follows what is dismissed", () => {
  const warnings = [warn("DUPLICATE_TXN", "duplicate_txn_id=1"), warn("REFUND_EXCEEDS_PURCHASE", "over_refunded_purchases=1"), warn("BRONZE_QUARANTINE", "quarantined_rows=2")];
  const dismissible = (w: DqWarning) => canDismiss(w.check.severity);

  it("reads <N> Warnings, then All good, and never Worth a look", () => {
    expect(runBadge("WARN", 3)).toEqual({ label: "3 Warnings", kind: "warn" });
    expect(runBadge("WARN", 1)).toEqual({ label: "1 Warning", kind: "warn" });
    expect(runBadge("WARN", 0)).toEqual({ label: "All good", kind: "success" });
    expect(runBadge("SUCCESS", 0).label).toBe("All good");
    expect(runBadge("DQ_FAILED", 2)).toEqual({ label: "Needs attention", kind: "dq-failed" });
    expect(runBadge("FAILED", 0).label).toBe("Update failed");
    expect(JSON.stringify(RUN_STATUS_LABEL)).not.toContain("Worth a look");
  });

  it("counts only what is not dismissed, and showing the log changes nothing", () => {
    const d = createDismissals<DqWarning>("latest-update", dqFingerprint);
    const count = () => visibleItems(d, "u", warnings, dismissible).warnings.length;
    expect(runBadge("WARN", count()).label).toBe("3 Warnings");
    d.dismiss("u", warnings[0]!);
    expect(runBadge("WARN", count()).label).toBe("2 Warnings");
    const log = dismissalControls(h, { activeCount: count(), log: d.log("u"), describe: (w: DqWarning) => ({ heading: w.check.check_name, text: "x" }), onDismissAll: vi.fn() }).log!;
    expect(text(tags(log, "summary")[0]!)).toBe("Dismissed warnings (1)");
    expect(count()).toBe(2);
    d.dismissAll("u", visibleItems(d, "u", warnings, dismissible).warnings);
    expect(runBadge("WARN", count()).label).toBe("All good");
  });

  it("Setup checks (N) is the active count, down to (0)", () => {
    const d = createDismissals<ConfigCheck>("setup-checks", configFingerprint);
    const checks = [setup("DEAD_RULE", "Rule “A”", "a"), setup("DEAD_RULE", "Rule “B”", "b")];
    const shown = () => visibleItems(d, "u", checks, (c) => canDismiss(c.severity)).shown.length;
    expect([setupHeading(shown())]).toEqual(["Setup checks (2)"]);
    d.dismiss("u", checks[0]!);
    expect(setupHeading(shown())).toBe("Setup checks (1)");
    d.dismissAll("u", checks);
    expect(setupHeading(shown())).toBe("Setup checks (0)");
    expect(d.log("u")).toHaveLength(2);
  });

  it("the footer counts the same warnings, asking for purchases only for the MCC check", async () => {
    const some = [check("DUPLICATE_TXN", "duplicate_txn_id=1"), check("REFUND_EXCEEDS_PURCHASE", "over_refunded_purchases=1")];
    const fetchMismatches = vi.fn(async () => [] as MccMismatch[]);
    await expect(activeWarningCount("u-footer", some, fetchMismatches)).resolves.toBe(2);
    latestUpdate.dismiss("u-footer", dqWarnings(some, [])[0]!);
    await expect(activeWarningCount("u-footer", some, fetchMismatches)).resolves.toBe(1);
    await expect(activeWarningCount("u-footer", [], fetchMismatches)).resolves.toBe(0);
    expect(fetchMismatches).not.toHaveBeenCalled();
    await activeWarningCount("u-footer", [check("UNMAPPED_MERCHANT_RATE", "txn_mcc_contradicts_rule=1")], fetchMismatches);
    expect(fetchMismatches).toHaveBeenCalledTimes(1);
  });
});

describe("the dismissed log", () => {
  const entries = [warn("DUPLICATE_TXN", "duplicate_txn_id=1"), warn("BRONZE_QUARANTINE", "quarantined_rows=2")];

  it("is shown only once something was dismissed, as a count and a list with no buttons", () => {
    const make = (log: DqWarning[]) => dismissalControls(h, { activeCount: 0, log, describe: (w: DqWarning) => ({ heading: w.check.check_name, text: w.check.detail }), onDismissAll: vi.fn() }).log;
    expect(make([])).toBeNull();
    const view = make(entries)!;
    expect(text(tags(view, "summary")[0]!)).toBe("Dismissed warnings (2)");
    expect(tags(view, "li").map(text)).toEqual(["DUPLICATE_TXN duplicate_txn_id=1", "BRONZE_QUARANTINE quarantined_rows=2"]);
    expect(tags(view, "button")).toHaveLength(0);
    expect(all(view, (x) => typeof x.attrs.onclick === "function")).toHaveLength(0);
  });

  it("is a copy: changing it changes nothing", () => {
    const d = createDismissals<DqWarning>("latest-update", dqFingerprint);
    d.dismissAll("u", entries);
    d.log("u").length = 0;
    expect(d.log("u")).toHaveLength(2);
  });

  it("keeps what was dismissed even after the condition is gone", () => {
    const d = createDismissals<DqWarning>("latest-update", dqFingerprint);
    d.dismiss("u", entries[0]!);
    expect(d.active("u", [])).toEqual([]);
    expect(d.log("u")).toEqual([entries[0]]);
  });
});

describe("dismissed warnings and applied fixes stay apart", () => {
  const change = { rule: { rule_id: "r1", rule_name: "Dining", mcc_code: "5311, 5999" }, previous_mcc_code: "5311", added: ["5999"], removed: [], purchases: [], pipeline: null } as unknown as MccChange;
  const offer = { ...mismatch("r1", "5999", "t1"), purchases: mismatch("r1", "5999", "t1").purchases };

  it("dismissing a warning makes no receipt, and applying a fix logs no dismissal", async () => {
    const user = "u-apart";
    latestUpdate.dismiss(user, warn("UNMAPPED_MERCHANT_RATE", "txn_mcc_contradicts_rule=1", [offer]));
    setupChecks.dismiss(user, setup("DEAD_RULE", "Rule “A”", "a"));
    expect(receiptsFor(user)).toEqual([]);
    const logged = [latestUpdate.log(user).length, setupChecks.log(user).length];
    await applyMccFix({ changeRuleMccs: async () => change }, user, offer);
    expect(receiptsFor(user)).toHaveLength(1);
    expect([latestUpdate.log(user).length, setupChecks.log(user).length]).toEqual(logged);
  });
});
