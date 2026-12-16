import { describe, expect, it } from "vitest";
import { ApiError, describeError, safeText } from "./api";

const shown = (e: unknown): string => { const d = describeError(e); return [d.title, ...d.lines].join(" | "); };
const LEAKS = /https?:|127\.0\.0\.1|10\.0\.2\.2|localhost|uvicorn|duckdb|[a-z]:\\|paise|rupee/i;

describe("error copy", () => {
  it.each([
    new ApiError(0, "Failed to fetch http://10.0.2.2:8000/health", null),
    new ApiError(503, "database unavailable: IO Error: Cannot open file D:\\data\\warehouse\\cc.duckdb", null),
    new ApiError(422, "database constraint rejected the change: CHECK failed", null),
    new ApiError(502, "<html><body>Bad gateway at localhost:8000</body></html>", null),
    new ApiError(500, "Internal Server Error", { error: "Binder Error in /srv/app/gold.py" }),
    new Error("connect ECONNREFUSED 127.0.0.1:8000"),
  ])("hides host, path and server details (%#)", (e) => {
    expect(shown(e)).not.toMatch(LEAKS);
  });

  it("keeps ordinary validation messages, without unit names", () => {
    expect(shown(new ApiError(422, [{ loc: ["body", "amount_paise"], msg: "Input should be greater than 0" }], null)))
      .toBe("Validation failed — please fix and retry | amount: Input should be greater than 0");
    expect(safeText("a refund of ₹10.00 is more than the ₹5.00 still refundable"))
      .toBe("a refund of ₹10.00 is more than the ₹5.00 still refundable");
    expect(safeText("500 paise cannot be split")).toBe("500 units cannot be split");
  });
});
