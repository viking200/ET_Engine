import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, describeError, isPublicDemo, normalizeApiBase, safeText } from "./api";

describe("hosted page without a usable API address", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });

  it.each([undefined, "", "  ", "/", "api.example.com"])("is not configured (%j)", (raw) => {
    expect(normalizeApiBase(raw, "app.vercel.app")).toBeNull();
  });

  it.each(["https://api.example.com/", "/backend"])("keeps an explicit address (%j)", (raw) => {
    expect(normalizeApiBase(raw, "app.vercel.app")).toBe(raw.replace(/\/$/, ""));
  });

  it.each(["localhost", "127.0.0.1"])("still defaults to the on-device API on %s", (host) => {
    expect(normalizeApiBase("", host)).toBe("http://127.0.0.1:8000");
  });

  it("sends no request and says what is wrong", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubGlobal("window", { location: { hostname: "app.vercel.app" } });
    vi.stubEnv("VITE_API_BASE", "");
    vi.resetModules();
    const fresh = await import("./api");
    const error = await fresh.api.health().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(fresh.ConfigurationError);
    expect(fresh.describeError(error).title).toBe("CardLedger is not configured");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("API base", () => {
  it.each(["https://api.example.com", "https://api.example.com/", "  https://api.example.com//  "])(
    "strips whitespace and trailing slashes (%j)", (raw) => {
      expect(`${normalizeApiBase(raw)}/health`).toBe("https://api.example.com/health");
    });

  it.each([undefined, "", "   "])("falls back to the on-device API (%j)", (raw) => {
    expect(normalizeApiBase(raw)).toBe("http://127.0.0.1:8000");
  });
});

describe("public demo notice", () => {
  it.each([undefined, "http://127.0.0.1:8000/", " http://localhost:8000 "])("is hidden on this device (%j)", (raw) => {
    expect(isPublicDemo(normalizeApiBase(raw)!)).toBe(false);
  });

  it.each(["https://api.example.com", "https://localhost.example.com", "/backend"])("is shown for a hosted API (%j)", (raw) => {
    expect(isPublicDemo(normalizeApiBase(raw)!)).toBe(true);
  });
});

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
