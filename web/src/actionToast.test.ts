import { describe, expect, it } from "vitest";
import { done, lintToast, looksTechnical, runToast, SEE_HEALTH } from "./actionToast";
import { formatPaise } from "./money";

const dqWarn = {
  status: "WARN",
  dq_results: [{ check_name: "UNMAPPED_MERCHANT_RATE", passed: false, severity: "WARN", metric_bps: 5000, threshold_bps: 2000,
    failed_rows: 3, checked_rows: 6, detail: "3 of 6 rows unmapped (5000 bps > 2000 bps)" }],
} as const;
const text = (t: { title: string; lines: string[] }) => [t.title, ...t.lines].join("\n");

describe("plain action acknowledgements", () => {
  it("reads as a sentence", () => {
    expect(done(`The purchase of ${formatPaise(100_000)}`, "deleted")).toBe("The purchase of ₹1,000.00 is deleted successfully.");
    expect(done(`The refund of ${formatPaise(25_050)}`, "recorded")).toBe("The refund of ₹250.50 is recorded successfully.");
    expect(done(`The payment of ${formatPaise(5_000)}`, "recorded")).toBe("The payment of ₹50.00 is recorded successfully.");
    expect(done("Card “Travel”", "saved")).toBe("Card “Travel” is saved successfully.");
  });

  // DQ_FAILED too: the page banner carries that warning, so the pop-up must not be a second one
  it.each(["SUCCESS", "WARN", "DQ_FAILED", undefined])("run %s -> just the acknowledgement", (status) => {
    const what = done(`The purchase of ${formatPaise(100_000)}`, "added");
    const t = runToast(status ? { ...dqWarn, status } as never : null, what);
    expect(t).toEqual({ kind: "ok", title: what, lines: [] });
  });

  it("a removal is marked as one, and nothing else is, whatever a name says", () => {
    const kind = (subject: string, verb: string, status = "SUCCESS") => runToast({ status } as never, done(subject, verb)).kind;
    expect([kind("The purchase of ₹1.00", "deleted"), kind("MCC 5411", "removed from the rule")]).toEqual(["removed", "removed"]);
    for (const verb of ["added", "recorded", "imported", "saved", "created", "deactivated"]) expect(kind("Card “Travel”", verb), verb).toBe("ok");
    expect(kind("Rule “X is deleted”", "saved")).toBe("ok");
    expect(kind("The purchase of ₹1.00", "deleted", "FAILED")).toBe("error");
  });

  it("FAILED is plain too", () => {
    const t = runToast({ status: "FAILED" } as never, "x");
    expect(t.kind).toBe("error");
    expect(looksTechnical(text(t))).toBe(false);
  });

  it("no raw UNMAPPED_MERCHANT_RATE / bps / counts in any run toast", () => {
    for (const status of ["SUCCESS", "WARN", "DQ_FAILED", "FAILED"]) {
      const s = text(runToast({ ...dqWarn, status } as never, "The purchase of ₹1,000.00 is added successfully."));
      expect(s).not.toMatch(/UNMAPPED_MERCHANT_RATE|bps|5000|2000|3 of 6/);
    }
  });

  it("lint warnings become one plain line (detail is in System Health)", () => {
    expect(lintToast(0)).toBeNull();
    const t = lintToast(2)!;
    expect(text(t)).toContain(SEE_HEALTH);
    expect(text(t)).not.toMatch(/LABEL_RATE|reward_rate_bps|bps|rule_/);
  });

  it("the guard itself recognises diagnostics", () => {
    for (const s of ["UNMAPPED_MERCHANT_RATE: 3 rows", "rate 5000 bps", "[WARN] LABEL_RATE rule r1", "reward_rate_bps is 150", "card_id x"])
      expect(looksTechnical(s)).toBe(true);
    expect(looksTechnical("The purchase of ₹1,000.00 is deleted successfully.")).toBe(false);
  });
});

describe("audit: pages never put diagnostics into toasts", () => {
  // source text of every page plus the shared shells (Vite raw import; no Node APIs needed)
  const sources = import.meta.glob<string>(["./pages/*.ts", "./main.ts", "./ui.ts", "!./**/*.test.ts"], { query: "?raw", import: "default", eager: true });
  // every toast(...) / toastRun(...) call, up to the end of its statement
  const calls = Object.entries(sources).flatMap(([f, src]) => [...src.matchAll(/\btoast(?:Run)?\([^;]*;/g)].map((m) => ({ f, call: m[0] })));
  it("found toast calls to audit", () => expect(calls.length).toBeGreaterThan(10));
  it.each(["dq_results", "check_name", "metric_bps", "threshold_bps", "failed_rows", "lint_warnings", "e.detail", "run.error", "_id"])(
    "no toast references %s", (needle) => {
      expect(calls.filter((c) => c.call.includes(needle)).map((c) => `${c.f}: ${c.call.slice(0, 120)}`)).toEqual([]);
    });
});
