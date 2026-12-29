import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError, api, describeError, MAX_ERROR_LINES, READ_TIMEOUT_MS, TimeoutError, WRITE_TIMEOUT_MS,
} from "./api";
import { buildRows, detectMapping, parseCsv, toEngineCsv, uploadedRows } from "./csvImport";
import { loadError, loadInto, placeIn, PROBLEMS_SHOWN, uploadProblems, uploadProblemsView } from "./errorView";
import { type El, h, press, tags, text } from "./fakeEl";
import { fileProblem } from "./quarantineView";

const shown = (e: unknown): string => { const d = describeError(e); return [d.title, ...d.lines].join(" | "); };
const caught = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);

/** A fetch that only ever ends when its request is aborted, as a server that stopped answering. */
const hanging = () => vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_, reject) => {
  init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
}));
const answering = (status: number, body: unknown) =>
  vi.fn(async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status }));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("a server that does not answer", () => {
  it("a read gives up after READ_TIMEOUT_MS and says to retry", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", hanging());
    const pending = caught(api.dqResults("u1"));
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
    const e = await pending;
    expect(e).toBeInstanceOf(TimeoutError);
    expect(shown(e)).toBe("CardLedger is taking too long to answer | Check your connection, then retry.");
  });

  it("a write waits longer, then warns that it may still have gone through", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", hanging());
    let done = false;
    const pending = caught(api.recordPayment("u1", "C1", 100)).finally(() => { done = true; });
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS - READ_TIMEOUT_MS);
    const e = await pending;
    expect(e).toMatchObject({ write: true });
    expect(shown(e)).toMatch(/may still have been saved\. Reload the page and check before trying it again/);
  });

  it("an answer in time leaves no timer behind", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", answering(200, { data: [] }));
    await api.dqResults("u1");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("failures other than a refused file", () => {
  it("no connection", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    expect(shown(await caught(api.dqResults("u1")))).toBe("Cannot reach CardLedger | Check your connection, then retry.");
  });

  it("a server failure is not mistaken for a failed update of the figures", async () => {
    vi.stubGlobal("fetch", answering(500, "Internal Server Error"));
    expect(shown(await caught(api.dqResults("u1")))).toBe("Something went wrong on our side | Try again in a moment. If it keeps happening, reload the page.");
  });

  it("a failed update says why and what to do", async () => {
    vi.stubGlobal("fetch", answering(500, { run_id: "r1", status: "FAILED", error: "card limit reached in rebuild" }));
    expect(shown(await caught(api.runPipeline("u1"))))
      .toBe("Your figures could not be updated | card limit reached in rebuild | Try your last change again. If it keeps failing, open System Health.");
  });

  it.each([502, 504])("a gateway with no answer (%i)", async (status) => {
    vi.stubGlobal("fetch", answering(status, "<html>Bad gateway</html>"));
    expect(shown(await caught(api.dqResults("u1")))).toBe("CardLedger did not answer | Wait a moment, then retry.");
  });

  it("a long list of problems is cut, and says how many more there are", () => {
    const e = new ApiError(422, Array.from({ length: 20 }, (_, i) => `row ${i + 1}: too much`), null);
    const { lines } = describeError(e);
    expect(lines).toHaveLength(MAX_ERROR_LINES);
    expect(lines.at(-1)).toBe(`…and ${20 - MAX_ERROR_LINES + 1} more.`);
  });
});

describe("a part of a page that could not load", () => {
  it("says what, why, and offers Retry", () => {
    const retry = vi.fn();
    const view = loadError<El>(h, "The reward ledger", new ApiError(0, "Failed to fetch", null), retry);
    expect(view.attrs.role).toBe("alert");
    expect(text(view)).toBe("The reward ledger could not be loaded. Cannot reach CardLedger.Check your connection, then retry.Retry");
    press(view, "Retry");
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("waits, then says the reason with Retry, then has the content once Retry works: it never stays waiting", async () => {
    const seen: (El | "waits")[] = [], said = (n: El | "waits"): string => (n === "waits" ? n : text(n));
    const load = vi.fn<() => Promise<string[]>>()
      .mockRejectedValueOnce(new ApiError(500, "Internal Server Error", "Internal Server Error"))
      .mockResolvedValueOnce(["a", "b"]);
    await loadInto<El, string[]>(h, { wait: () => { seen.push("waits"); }, show: (n) => { seen.push(n); } }, "Transactions", load, (rows) => h("ul", null, rows.map((r) => h("li", null, r))));
    expect(seen.map(said)).toEqual(["waits", expect.stringContaining("Transactions could not be loaded. Something went wrong on our side.")]);
    press(seen[1] as El, "Retry");
    await vi.waitFor(() => expect(seen).toHaveLength(4));
    expect(seen.slice(2).map(said)).toEqual(["waits", "ab"]);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("while it waits, what is there stays, marked as out of date; where nothing is yet, rows of bars stand", () => {
    const attrs = new Map<string, string>(), host = { kids: [] as El[], get firstChild() { return this.kids[0] ?? null; }, replaceChildren(...n: El[]) { this.kids = n; }, setAttribute: (k: string, v: string) => { attrs.set(k, v); }, removeAttribute: (k: string) => { attrs.delete(k); } };
    const place = placeIn<El>(h, host, 2);
    place.wait();
    expect([tags(host.kids[0]!, "span").length, attrs.size]).toEqual([6, 0]);
    place.show(h("ul", null, "the rows"));
    place.wait();
    expect([text(host.kids[0]!), attrs.get("aria-busy")]).toEqual(["the rows", "true"]);
    place.show(h("ul", null, "other rows"));
    expect([text(host.kids[0]!), attrs.size]).toEqual(["other rows", 0]);
  });
});

describe("an upload refused for its refund rows (HTTP 422 with a list)", () => {
  const refused = (problems: string[]) => new ApiError(422, problems, { detail: problems });

  it("names the line of the user's file, not the row of the file that was sent", () => {
    const lines = [7, 9, 12];
    expect(uploadProblems(refused(["row 2: a refund of ₹10.00 is more than the ₹5.00 still refundable", "row 9: the original purchase is gone"]),
      (n) => lines[n - 1])).toEqual(["Line 9: A refund of ₹10.00 is more than the ₹5.00 still refundable", "Row 9: The original purchase is gone"]);
  });

  it("is told apart from a refused file and from other failures, which keep their own handling", () => {
    const whole = new ApiError(422, "jan.csv: more than 1000 rows; split it into smaller files", null);
    expect(uploadProblems(whole, () => 1)).toBeNull();
    expect(fileProblem(whole, "jan.csv")).toBe("More than 1000 rows; split it into smaller files");
    expect(fileProblem(refused(["row 1: x"]), "jan.csv")).toBeNull();
    expect(uploadProblems(new ApiError(422, [{ loc: ["body", "file"], msg: "Field required" }], null), () => 1)).toBeNull();
    expect(uploadProblems(new ApiError(500, ["row 1: x"], null), () => 1)).toBeNull();
  });

  it("lists every problem, the first few at once and the rest behind Show more / Show less", () => {
    const problems = Array.from({ length: PROBLEMS_SHOWN + 2 }, (_, i) => `Line ${i + 2}: Its purchase is already fully refunded`);
    const view = uploadProblemsView<El>(h, "jan.csv", problems);
    expect(view.attrs.role).toBe("alert");
    expect(text(view)).toContain("“jan.csv” was not imported");
    expect(text(view)).toContain(`Nothing from this file was saved. Fix the ${problems.length} refunds below`);
    const [first, rest] = tags(view, "ul");
    expect([tags(first!, "li").length, tags(rest!, "li").length]).toEqual([PROBLEMS_SHOWN, 2]);
    expect(tags(tags(view, "summary")[0]!, "span").map(text)).toEqual(["Show 2 more problems", "Show less"]);
  });

  it("the rows counted are exactly the rows written to the upload", () => {
    const grid = parseCsv([
      "Date,Merchant,Amount,Type,Reference,Ref Txn ID",
      "01/01/2026,Shop,100.00,PURCHASE,P1,",
      "02/01/2026,Shop,abc,PURCHASE,P2,",
      "03/01/2026,Shop,50.00,REFUND,R1,P1",
      "03/01/2026,Shop,5.00,REFUND,R2,",
      "04/01/2026,Cafe,20.00,PURCHASE,,",
    ].join("\n"));
    const rows = buildRows(grid, detectMapping(grid), "C1", ["C1"]);
    const sent = uploadedRows(rows);
    expect(sent.map((r) => r.line)).toEqual([2, 4, 6]);  // line 3 unreadable, line 5 a refund without its purchase
    expect(toEngineCsv(rows).trim().split("\n")).toHaveLength(1 + sent.length);
  });
});
