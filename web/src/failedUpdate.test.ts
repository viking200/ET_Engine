/// <reference types="vite/client" />
import { describe, expect, it, vi } from "vitest";
import { looksTechnical } from "./actionToast";
import { ApiError, TimeoutError } from "./api";
import { FAILED_CARD, FAILED_LEAD, FAILED_TITLE, isFailedRun, NO_PURCHASES, NO_REWARDS, NO_STATEMENTS, NO_TRANSACTIONS, retryDiscards, TRY_AGAIN, tryAgain, updateFailed } from "./failedUpdate";

const run = (status: string | null) => ({ status });

describe("whether the last update failed", () => {
  it("it did, or it was cut off half way: the server answers between updates only, so one that is still open will never end", () => {
    expect(["FAILED", "RUNNING"].map((s) => updateFailed(run(s)))).toEqual([true, true]);
    expect(["SUCCESS", "WARN", "DQ_FAILED", null].map((s) => updateFailed(run(s)))).toEqual([false, false, false, false]); // DQ_FAILED: the figures are there, and may be wrong
    expect([updateFailed(null), updateFailed(undefined)]).toEqual([false, false]); // none yet
  });

  it("a request that set one off comes back as HTTP 500 with the run in it; a failure of the server or the line is another thing", () => {
    expect(isFailedRun(new ApiError(500, null, { status: "FAILED", error: "x" }))).toBe(true);
    for (const e of [new ApiError(500, "Internal Server Error", "Internal Server Error"), new ApiError(500, null, null), new ApiError(409, "x", { status: "FAILED" }), new ApiError(0, "offline", null), new TimeoutError(true), new Error("x"), null])
      expect(isFailedRun(e), String(e)).toBe(false);
  });
});

describe("what is said meanwhile", () => {
  const said = [FAILED_TITLE, FAILED_LEAD, FAILED_CARD, NO_STATEMENTS, NO_REWARDS, NO_TRANSACTIONS, NO_PURCHASES, ...Object.values(retryDiscards)];

  it("is in plain words, names the way out where the button is not beside it, and never says that there is nothing yet", () => {
    for (const s of said) { expect(looksTechnical(s), s).toBe(false); expect(s, s).not.toMatch(/\byet\b|₹0/); }
    for (const s of [NO_STATEMENTS, NO_REWARDS, NO_TRANSACTIONS]) expect(s).toMatch(new RegExp(`because the last update failed\\. Press “${TRY_AGAIN}” above\\.$`));
    expect(retryDiscards.body).toMatch(/not saved.*throws them away.*Saving them tries again as well/); // every save works all figures out
  });

  it("nowhere in the app is it said that the figures are from the last update that worked: that one is cleared before the next is made", () => {
    const sources = import.meta.glob<string>(["./**/*.ts", "!./**/*.test.ts"], { query: "?raw", import: "default", eager: true });
    expect(Object.keys(sources).length).toBeGreaterThan(50);
    for (const [file, text] of Object.entries(sources)) expect(text, file).not.toMatch(/last update that worked/i);
  });
});

describe("Try again", () => {
  /** What it does, in order, against a server that answers like this. */
  async function press(answer: () => Promise<{ status: string | null }>) {
    const log: string[] = [], api = { runPipeline: vi.fn(answer) };
    const over = tryAgain(api, "u1", { toast: (kind, title, lines = []) => { log.push([kind, title, ...lines].join(" | ")); }, refresh: async () => { log.push("drawn anew"); } });
    return { api, log, failed: await over.then(() => null, (e: unknown) => e) };
  }

  it("works everything out again, says so, and draws the page anew", async () => {
    for (const status of ["SUCCESS", "WARN", "DQ_FAILED"]) {
      const { api, log, failed } = await press(async () => run(status));
      expect([api.runPipeline.mock.calls, log, failed]).toEqual([[["u1"]], ["ok | Your figures are up to date again.", "drawn anew"], null]);
    }
  });

  it("one that fails again says so and where to look, whichever way the server says it; the page is drawn anew too, for the time and the reason", async () => {
    for (const answer of [async () => { throw new ApiError(500, null, run("FAILED")); }, async () => run("FAILED")]) {
      const { log, failed } = await press(answer);
      expect([log, failed]).toEqual([["error | The update failed again. | Details are in System Health.", "drawn anew"], null]);
    }
  });

  it("without an answer nothing is known, so nothing is claimed: the caller says what is wrong with the line", async () => {
    for (const e of [new ApiError(0, "Failed to fetch", null), new TimeoutError(true), new ApiError(500, "Internal Server Error", "Internal Server Error")]) {
      const { log, failed } = await press(async () => { throw e; });
      expect([log, failed]).toEqual([[], e]);
    }
  });
});
