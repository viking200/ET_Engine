/// <reference types="vite/client" />
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { contrast, css, mix, onStrongPage, rule, THEME_RULES } from "./cssTestUtil";
import { all, type El, h, press, tags, text } from "./fakeEl";
import { createHealthFeed, FOUND_SHOWN, type Health, healthCard, type HealthSource } from "./healthCard";
import { dqWarnings, latestUpdate } from "./healthWarnings";
import mainSrc from "./main.ts?raw";
import dqSrc from "./pages/dq.ts?raw";
import type { ConfigCheck, DqResult, Envelope, MccMismatch } from "./types";

const cls = (n: El, name: string): El[] => all(n, (x) => String(x.attrs.class ?? "").split(" ").includes(name));
const run = (status: string): Health["run"] => ({ run_id: "r", status, started_at: "2026-12-27T08:00:00", finished_at: "2026-12-27T08:00:05", error_message: null });
const check = (check_name: string, detail: string, severity: DqResult["severity"] = "WARN") => ({ check_name, detail, severity, passed: false, failed_rows: 1 }) as DqResult;
const mcc = check("UNMAPPED_MERCHANT_RATE", "txn_mcc_contradicts_rule=1; mcc_mismatch=5999|5311|MYNTRA"), rejects = check("SILVER_REJECTS", "PARSE_ERROR=2"), dupes = check("DUPLICATE_TXN", "duplicate_row_hash=1", "ERROR");
const health = (o: Partial<Health>): Health => ({ run: run("SUCCESS"), failing: [], warnings: [], ...o }), warn = (...checks: DqResult[]) => checks.map((c) => ({ check: c, mismatches: [] }));
const show = (x: Health | null, others = 0) => healthCard<El>(h, x, others, () => {});

describe("the System Health card", () => {
  /** Its tone, its badge, and what it says. */
  const look = (x: Health | null, others = 0) => { const p = show(x, others); return [String(p.attrs.class).replace("panel health-card", "").trim(), cls(p, "tone-badge").map(text).join(), tags(p, "p").filter((q) => q.attrs.class !== "muted").map(text).join(" | ")]; };

  it("says how the last update went, in the colour of it, and when that was", () => {
    expect(look(health({}))).toEqual(["tone-clear", "All good", "Every check on your data passed."]);
    expect(look(health({ run: run("WARN") }))).toEqual(["tone-clear", "All good", "No active warnings."]); // all dismissed
    expect(look(health({ run: run("FAILED") }))).toEqual(["tone-late", "Update failed", "Your figures could not be updated. They may be missing or out of date."]);
    expect(look(health({ run: null }))).toEqual(["", "", "Nothing to check yet. Add a transaction and the checks run by themselves."]);
    expect(look(null)).toEqual(["", "", "The latest checks could not be read. Open System Health to try again."]);
    expect(text(show(health({})))).toMatch(/Updated 27 Dec 2026, \d\d:\d\d/);
    expect(text(show(health({ run: run("FAILED") })))).toMatch(/Last tried 27 Dec 2026, \d\d:\d\d/); // one that failed has updated nothing
    expect(text(show(health({ run: run("FAILED") })))).not.toContain("Updated");
  });

  it("names what was found, two at most, in plain words, errors first", () => {
    const found = (x: Health) => cls(show(x), "health-found").flatMap((ul) => tags(ul, "li").map(text));
    expect(look(health({ run: run("WARN"), warnings: warn(mcc) }))).toEqual(["tone-due", "1 Warning", ""]);
    expect(found(health({ run: run("WARN"), warnings: warn(mcc) }))).toEqual(["Merchant category codes (MCC)1 purchase has an MCC that is not on the merchant's reward rule."]);
    const bad = health({ run: run("DQ_FAILED"), failing: [dupes], warnings: warn(mcc, rejects) });
    expect(look(bad)).toEqual(["tone-late", "Needs attention", "And 1 more."]);
    expect([found(bad).length, found(bad)[0]!.startsWith("Duplicate entries")]).toEqual([FOUND_SHOWN, true]);
  });

  it("counts the setup checks to review, and has one way on", () => {
    expect([look(health({}), 1)[2], look(health({}), 3)[2]]).toEqual(["Every check on your data passed. | 1 setup check to review.", "Every check on your data passed. | 3 setup checks to review."]);
    const open = vi.fn(), card = healthCard<El>(h, null, 0, open);
    expect(tags(card, "button").map(text)).toEqual(["Open System Health"]);
    press(card, "Open System Health");
    expect(open).toHaveBeenCalledOnce();
  });
});

describe("one reading of the checks for everything drawn together", () => {
  const env = (...warnings: DqResult[]): Envelope<DqResult> => ({ run: run("WARN"), data: warnings, warnings, failing_checks: [], dq_failed: false }) as unknown as Envelope<DqResult>;
  const setup = [{ severity: "WARN", code: "DEAD_RULE", subject: "Rule “A”", detail: "x" }] as ConfigCheck[];
  const source = (o: Partial<HealthSource> = {}) => ({
    dqResults: vi.fn(o.dqResults ?? (async () => env(dupes))), mccMismatches: vi.fn(o.mccMismatches ?? (async () => [] as MccMismatch[])), configChecks: vi.fn(o.configChecks ?? (async () => setup)),
  });

  it("asks the server once however many want it, also while the answer is on its way; the next drawing has a feed of its own", async () => {
    const from = source(), feed = createHealthFeed(from);
    const [a, b] = await Promise.all([feed.read("u1"), feed.read("u1")]);
    expect(b).toBe(a);
    expect(await feed.read("u1")).toBe(a);
    expect([from.dqResults, from.configChecks, from.mccMismatches].map((f) => f.mock.calls.length)).toEqual([1, 1, 0]);
    expect(await createHealthFeed(from).read("u1")).not.toBe(a);
    expect(from.dqResults).toHaveBeenCalledTimes(2);
  });

  it("never hands one profile's reading to another", async () => {
    const from = source(), feed = createHealthFeed(from);
    await feed.read("u1"); await feed.read("u2");
    expect(from.dqResults.mock.calls).toEqual([["u1"], ["u2"]]);
  });

  it("has the update, its warnings without the dismissed ones, and the setup checks with them (Setup needs to know both)", async () => {
    const from = source({ dqResults: vi.fn(async () => env(rejects, dupes)) });
    latestUpdate.dismiss("u-feed", dqWarnings([rejects], [])[0]!);
    const r = await createHealthFeed(from).read("u-feed");
    expect(r.health!.warnings.map((w) => w.check.check_name)).toEqual(["DUPLICATE_TXN"]);
    expect([r.health!.run, r.checks, r.error]).toEqual([r.env!.run, setup, null]);
  });

  it("an update that is still open was cut off (the server answers between updates only): for the callout, the card and the page it has failed like any other", async () => {
    const open = { ...env(), run: { ...run("RUNNING")!, finished_at: null } }, r = await createHealthFeed(source({ dqResults: vi.fn(async () => open) })).read("u1");
    expect([r.env!.run!.status, r.health!.run!.status, open.run.status]).toEqual(["FAILED", "FAILED", "RUNNING"]);
    expect(text(show(r.health))).toMatch(/^System HealthUpdate failedYour figures could not be updated\. They may be missing or out of date\..*Last tried 27 Dec 2026/);
    for (const status of ["SUCCESS", "WARN", "DQ_FAILED"]) expect((await createHealthFeed(source({ dqResults: vi.fn(async () => ({ ...env(), run: run(status) })) })).read("u1")).env!.run!.status).toBe(status);
  });

  it("asks for the purchases behind the MCC warning only when something was dismissed that they could tell from a new one", async () => {
    const from = source({ dqResults: vi.fn(async () => env(mcc)) });
    await createHealthFeed(from).read("u-plain");
    expect(from.mccMismatches).not.toHaveBeenCalled();
    latestUpdate.dismiss("u-mcc", dqWarnings([mcc], [])[0]!);
    expect((await createHealthFeed(from).read("u-mcc")).health!.warnings).toEqual([]);
    expect(from.mccMismatches).toHaveBeenCalledTimes(1);
  });

  it("a request that fails leaves the page standing: the reading says so instead of throwing", async () => {
    const down = new ApiError(0, "offline", null), feed = createHealthFeed(source({ dqResults: vi.fn(async () => { throw down; }), configChecks: vi.fn(async () => { throw down; }) }));
    expect(await feed.read("u1")).toEqual({ env: null, error: down, health: null, checks: [] });
    const some = createHealthFeed(source({ configChecks: vi.fn(async () => { throw down; }) }));
    expect((await some.read("u1")).health!.warnings).toHaveLength(1);
  });
});

describe("where it stands (main.ts)", () => {
  const body = (name: string): string => { const at = mainSrc.indexOf(`function ${name}(`); return mainSrc.slice(at, mainSrc.indexOf("\n  }\n", at)); };

  it("under every page, but not on System Health itself nor twice on a page that has it among its own panels", () => {
    expect(mainSrc).toContain('const cardHost = h("div", { class: "health-host layered" });');
    expect(mainSrc).toContain('h("div", { class: "work" }, calloutHost, content, cardHost)');
    expect(body("showCard")).toContain('cardHost.replaceChildren(...(route === HEALTH || content.querySelector(".health-card") ? []');
    expect(mainSrc.match(/healthCard<HTMLElement>\(/g)).toHaveLength(1);
  });

  it("comes once the page is whole (pageStage.test.ts), also a page that failed, and goes with the page it was about", () => {
    expect(body("whole")).toContain("showWarnings(reading, route);\n    showCard(reading, route);");
    expect(mainSrc).toContain("page: ROUTES[route]!(ctx).catch(problem)"); // one that failed is a page that says so
    expect(body("frame")).toContain("cardHost.replaceChildren(); });"); // not the old one under the frame of the next page
    expect(body("put")).toContain("arrive(page, () => { warn(); cardHost.replaceChildren(); });"); // nor under the next page itself
  });

  it("the callout, the card, Setup and System Health share the reading, and each drawing has its own", () => {
    const make = mainSrc.slice(mainSrc.indexOf("    make(route, how, differs) {"), mainSrc.indexOf("\n    },\n", mainSrc.indexOf("    make(route, how, differs) {")));
    expect(make).toContain('const feed = createHealthFeed({ dqResults: () => now.read("update"), mccMismatches: () => now.read("mcc"), configChecks: () => now.read("checks") });');
    expect(make).toContain("health: () => feed.read(uid),");
    expect(make).toContain("return { reading: ctx.health(), page:");
    expect(mainSrc).not.toMatch(/api\.(dqResults|configChecks|mccMismatches)/);
    expect(dqSrc).toContain("const [{ env, error, checks }, mismatches] = await Promise.all([ctx.health(),");
    expect(dqSrc).toContain("if (!env) throw error;"); // that page is about nothing else: it says why
    expect(dqSrc).not.toMatch(/api\.(dqResults|configChecks|mccMismatches)/);
  });

  it("the bare link at the foot of the page is gone, and its styles with it", () => {
    expect(mainSrc).not.toMatch(/"footer"|healthLink|healthNote/);
    expect(css).not.toMatch(/\.foot\b|\.health-link/);
  });
});

describe("how it looks (style.css)", () => {
  it("is the card Setup had: a rail and an edge in its tone, lifted, in the stronger light look also under pages without it", () => {
    expect(rule(".layered .health-card")).toContain("border-color: var(--tone-line); box-shadow: inset 3px 0 0 var(--tone), var(--lift);");
    expect(css).toContain(".health-host::before { content: none; }"); // the washes are the page's
  });

  it("is as wide as the page above it, with its button beside the words, and under them on a phone", () => {
    expect(rule(".health-host")).toContain("max-width: 1280px");
    expect(rule(".health-host .health-card")).toContain("flex-direction: row");
    expect(css).toContain("@media (max-width: 640px) { .health-host .health-card { flex-direction: column; align-items: stretch; }");
  });

  it.each(THEME_RULES)("%s: its words reach 4.5:1 and the edge of its button 3:1", (theme, tokens) => {
    const c = onStrongPage(theme, tokens), panel = c("panel");
    for (const ink of ["text", "muted", "clear-text", "due-text", "late-text"]) expect(contrast(c(ink), panel), ink).toBeGreaterThanOrEqual(4.5);
    for (const tone of ["clear", "due", "late"]) expect(contrast(c(`${tone}-text`), c(`${tone}-bg`)), `${tone} badge`).toBeGreaterThanOrEqual(4.5);
    expect(rule(".btn.outlined")).toContain("border-color: color-mix(in srgb, var(--muted) 65%, var(--panel))");
    expect(contrast(mix(c("muted"), 65, panel), panel)).toBeGreaterThanOrEqual(3);
  });
});
