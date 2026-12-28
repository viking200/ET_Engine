/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "./api";
import { contrast, css, mix, onStrongPage, rule, THEME_RULES } from "./cssTestUtil";
import { all, type El, h, press, tags, text } from "./fakeEl";
import pageSrc from "./pages/quarantine.ts?raw";
import {
  createPager, DETAIL_TITLE, fileProblem, fileProblemView, QUARANTINE_PAGE, type QuarantineList, quarantineDetail, quarantineList, rawLine, reasonText, reasonTone,
} from "./quarantineView";
import type { QuarantineRow } from "./types";

const aRow = (o: Partial<QuarantineRow> = {}): QuarantineRow => ({
  user_id: "u1", file_hash: "h1", source_file: "upload-0123456789abcdef.csv", source_row_number: 3,
  raw_record: JSON.stringify(["C1", "2150-01-01", "450.00", "PURCHASE", "Cafe, Pune"]),
  reason_code: "BAD_DATE", reason_detail: "txn_date '2150-01-01' is outside 1970-01-01..2099-12-31",
  run_id: "r1", ingested_at: "2026-12-21T10:00:00", ...o,
});

const list = (o: Partial<QuarantineList> = {}): El =>
  quarantineList<El>(h, { rows: [aRow()], more: false, less: false, onMore: vi.fn(), onLess: vi.fn(), onInspect: vi.fn(), ...o });
const badges = (n: El): El[] => all(n, (x) => String(x.attrs.class ?? "").split(" ").includes("badge"));

/** The next request answers with this. Returns the spy, for the URL asked. */
function answer(status: number, body: unknown) {
  const spy = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", spy);
  return spy;
}
afterEach(() => { vi.unstubAllGlobals(); });

describe("quarantine list", () => {
  it("empty: says so, with no list and no buttons", () => {
    const view = list({ rows: [] });
    expect(text(view)).toMatch(/^Nothing in quarantine/);
    expect(tags(view, "li")).toEqual([]);
    expect(tags(view, "button")).toEqual([]);
    expect(view.attrs.class).toBe("q-none tone-clear"); // good news, in the colour of it
  });

  it("each row has its reason badge, source file and row number, and the row as uploaded", () => {
    const view = list({ rows: [aRow(), aRow({ source_row_number: 4, reason_code: "BAD_AMOUNT" }), aRow({ source_row_number: 9, reason_code: "BAD_TEXT" })] });
    expect(badges(view).map(text)).toEqual(["BAD_DATE", "BAD_AMOUNT", "BAD_TEXT"]);
    const [first, second] = tags(view, "li").map(text);
    expect(first).toContain("upload-0123456789abcdef.csv · Row 3");
    expect(first).toContain('C1,2150-01-01,450.00,PURCHASE,"Cafe, Pune"');
    expect(second).toContain("Row 4");
  });

  it("is read only: the only buttons are Details, Show more and Show less", () => {
    const labels = tags(list({ more: true, less: true }), "button").map(text);
    expect(labels).toEqual(["Details", "Show less", "Show more"]);
  });

  it("a row the user deleted, or a reason this app does not know, still reads plainly", () => {
    const view = list({ rows: [aRow({ reason_code: "DELETED_BY_USER" }), aRow({ reason_code: "NEW_REASON" })] });
    expect(badges(view).map((b) => b.attrs.class)).toEqual(["badge tone-badge", "badge tone-badge tone-due"]);
    expect(tags(view, "li").map((li) => li.attrs.class)).toEqual(["item q-row", "item q-row tone-due"]); // the rail says the same
    expect(tags(view, "strong").map(text)).toEqual(["Deleted by you earlier", "Row could not be read"]);
  });

  it("Details opens that row; Show more and Show less are offered only when they do something", () => {
    const onInspect = vi.fn(), row = aRow();
    const view = list({ rows: [row], onInspect });
    press(view, "Details");
    expect(onInspect).toHaveBeenCalledWith(row);
    expect(() => press(view, "Show more")).toThrow();
    expect(() => press(view, "Show less")).toThrow();
  });
});

describe("quarantine row details", () => {
  it("shows why, where and what, without internal ids", () => {
    const shown = text(quarantineDetail<El>(h, aRow(), () => {}));
    expect(shown).toContain("is outside 1970-01-01..2099-12-31");
    expect(shown).toContain("upload-0123456789abcdef.csv");
    expect(shown).not.toMatch(/h1|r1|u1/);
  });

  it("stays short however long the row is, so the dialog needs no scrolling", () => {
    const long = "x".repeat(100_000);
    const shown = text(quarantineDetail<El>(h, aRow({ raw_record: JSON.stringify([long]), reason_detail: long }), () => {}));
    expect(shown.length).toBeLessThan(900);
  });

  it("is a dialog like those of the other pages: named by its heading, in the tone of the row, with one way out of its own", () => {
    const close = vi.fn(), view = quarantineDetail<El>(h, aRow(), close), heading = tags(view, "h3")[0]!;
    expect([heading.attrs.id, text(heading)]).toEqual([DETAIL_TITLE, "Invalid date"]);
    expect(tags(view, "button").map((b) => b.attrs["aria-label"])).toEqual(["Close"]);
    press(view, "×");
    expect(close).toHaveBeenCalledOnce();
    expect([reasonTone("BAD_DATE"), reasonTone("DELETED_BY_USER")]).toEqual(["due", ""]);
    expect(pageSrc).toContain('openSlip({ class: `slip quarantine-page layered${tone ? ` tone-${tone}` : ""}`, "aria-labelledby": DETAIL_TITLE }');
    expect(pageSrc).not.toMatch(/openModal/);
  });

  it("makes NUL bytes visible, survives an unreadable record and shows amounts in rupees", () => {
    expect(rawLine(JSON.stringify(["C1", "a\u0000b"]))).toBe("C1,a␀b");
    expect(rawLine("not json")).toBe("not json");
    expect(reasonText("amount is above the limit of 1000000000000 paise per transaction")).toBe("amount is above the limit of ₹10,00,00,00,000.00 per transaction");
  });
});

describe("how the page looks (style.css)", () => {
  it("has the shared look of the other pages: washes, lifted panels, the stronger light mode", () => {
    expect(pageSrc).toContain('h("div", { class: "stack quarantine-page layered" }, head(), host)');
    expect(css).toContain("dialog.layered::before { content: none; }"); // the washes are the page's, not a dialog's
    expect(rule(".layered .panel")).toContain("box-shadow: var(--lift)");
  });

  it.each(THEME_RULES)("%s: every word on it reaches 4.5:1, every rail 3:1, and the hairlines show", (theme, tokens) => {
    const c = onStrongPage(theme, tokens), panel = c("panel"), strip = mix(c("off-bg"), 55, panel), canvas = theme === "light" ? c("canvas") : c("bg");
    const words: [string, string, string][] = [["the heading", c("text"), canvas], ["what the page is for", c("muted"), canvas], ["a row's name", c("text"), panel], ["file and row", c("muted"), panel], ["the row as in the file", c("text"), strip],
      ["nothing there, in bold", c("text"), c("clear-bg")], ["nothing there", c("clear-text"), c("clear-bg")], ["its tick", c("clear-bg"), c("clear-text")], ["a reason", c("due-text"), c("due-bg")], ["deleted by the user", c("off"), c("off-bg")]];
    for (const [what, ink, on] of words) expect(contrast(ink, on), what).toBeGreaterThanOrEqual(4.5);
    for (const [what, rail] of [["amber", c("due")], ["teal", c("clear")]] as const) expect(contrast(rail, panel), what).toBeGreaterThanOrEqual(3);
    expect(contrast(mix(c("muted"), 65, panel), panel), "the edge of Details").toBeGreaterThanOrEqual(3);
    for (const [what, on] of [["on a card", panel], ["on the canvas", canvas]] as const) expect(contrast(c("border"), on), `hairline ${what}`).toBeGreaterThanOrEqual(1.3);
  });

  it("keeps its rules to itself", () => {
    for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/[^{};]*\.q-(?!detail)[a-z]+\b[^{};]*(?=\{)/g))
      for (const part of m[0].split(/,(?![^(]*\))/)) expect(part.trim()).toMatch(/^\.quarantine-page\b/);
  });
});

describe("quarantine pages", () => {
  const server = (n: number) => vi.fn(async (offset: number, limit: number) => Array.from({ length: n }, (_, i) => i).slice(offset, offset + limit));

  it("asks for one row more than it shows, and only fetches what it does not have", async () => {
    const load = server(60), pager = createPager(load, 25);
    await pager.start();
    expect(pager.view()).toMatchObject({ more: true, less: false });
    expect(pager.view().rows).toHaveLength(25);
    await pager.showMore();
    await pager.showMore();
    expect(pager.view()).toMatchObject({ more: false, less: true });
    expect(pager.view().rows).toEqual(Array.from({ length: 60 }, (_, i) => i));
    expect(load.mock.calls).toEqual([[0, 26], [26, 25], [51, 25]]);
    pager.showLess();
    expect(pager.view()).toMatchObject({ more: true, less: false });
    await pager.showMore();
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("exactly one page has nothing more to show", async () => {
    const pager = createPager(server(QUARANTINE_PAGE));
    await pager.start();
    expect(pager.view()).toMatchObject({ more: false, less: false });
  });

  it("a failed request leaves the list as it was", async () => {
    const load = server(60), pager = createPager(load, 25);
    await pager.start();
    load.mockRejectedValueOnce(new ApiError(0, "offline", null));
    await expect(pager.showMore()).rejects.toThrow("offline");
    expect(pager.view().rows).toHaveLength(25);
  });

  it("reads the active profile's rows only", async () => {
    const spy = answer(200, { data: [aRow()] });
    expect((await api.quarantine("my user", { limit: 26, offset: 0 })).data).toEqual([aRow()]);
    expect(spy.mock.calls[0]![0]).toMatch(/\/users\/my%20user\/quarantine\?limit=26&offset=0$/);
  });
});

describe("upload refused as a whole (HTTP 422)", () => {
  const upload = () => api.uploadCsv("u1", new File(["x"], "jan-import.csv"), undefined, true).catch((e: unknown) => e);

  it("says why inline and opens Quarantine", async () => {
    answer(422, { detail: "jan-import.csv: more than 1000 rows; split it into smaller files" });
    const why = fileProblem(await upload(), "jan-import.csv");
    expect(why).toBe("More than 1000 rows; split it into smaller files");
    const onOpen = vi.fn(), view = fileProblemView<El>(h, "jan.csv", why!, onOpen);
    expect(view.attrs.role).toBe("alert");
    expect(text(view)).toContain("“jan.csv” was not imported");
    expect(text(view)).toContain(why);
    expect(text(view)).toContain("Nothing from this file was saved.");
    expect(onOpen).not.toHaveBeenCalled();
    press(view, "Open Quarantine");
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["refund problems (a list)", 422, ["row 2: the original purchase is already fully refunded"]],
    ["an invalid request (a list)", 422, [{ loc: ["body", "file"], msg: "Field required" }]],
    ["a database constraint", 422, "database constraint rejected the change: CHECK failed"],
    ["a file over the size limit", 413, "file larger than 5242880 bytes"],
    ["a missing profile", 404, "user 'u1' not found"],
  ])("leaves %s to the usual message", async (_, status, detail) => {
    answer(status, { detail });
    expect(fileProblem(await upload(), "jan-import.csv")).toBeNull();
  });

  it("ignores errors that are not from the server", () => {
    expect(fileProblem(new Error("boom"), "jan-import.csv")).toBeNull();
  });
});
