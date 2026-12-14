import { describe, expect, it } from "vitest";
import { showDqBanner } from "./dqBanner";

const env = (run_id: string, dq_failed: boolean) => ({ run: { run_id, status: dq_failed ? "DQ_FAILED" : "SUCCESS", started_at: "", finished_at: null, error_message: null }, dq_failed });

describe("Data-quality FAILED banner", () => {
  it("shows for a DQ_FAILED latest run, hides once the user dismisses that run", () => {
    expect(showDqBanner(env("r1", true), null)).toBe(true);
    expect(showDqBanner(env("r1", true), "r1")).toBe(false);
  });
  it("re-evaluates on the next run: a passing run clears it, a run that fails again shows it again", () => {
    expect(showDqBanner(env("r2", false), "r1")).toBe(false);  // re-import / delete fixed the data
    expect(showDqBanner(env("r2", false), null)).toBe(false);
    expect(showDqBanner(env("r3", true), "r1")).toBe(true);    // a dismissal never hides a newer failure
  });
  it("shows nothing without a run", () => {
    expect(showDqBanner(null, null)).toBe(false);
    expect(showDqBanner({ run: null, dq_failed: false }, null)).toBe(false);
  });
});