/// <reference types="vite/client" />
import { describe, expect, it, vi } from "vitest";
import { contrast, css, media, mix, onStrongPage, rule, THEME_RULES } from "./cssTestUtil";
import { all, type El, h, press, tags, text } from "./fakeEl";
import { type Callout, calloutFor, calloutView, openCount, openWords, WARNINGS_NAMED } from "./healthCallout";
import type { HealthReading } from "./healthCard";
import mainSrc from "./main.ts?raw";
import { NO_BASE_CHECK } from "./setupView";
import type { ConfigCheck, DqResult, Envelope } from "./types";

const check = (check_name: string, detail: string, severity: DqResult["severity"] = "WARN") => ({ check_name, detail, severity, passed: false, failed_rows: 1 }) as DqResult;
const mcc = check("UNMAPPED_MERCHANT_RATE", "txn_mcc_contradicts_rule=1; mcc_mismatch=5999|5311|MYNTRA"), rejects = check("SILVER_REJECTS", "PARSE_ERROR=2");
const dupes = check("DUPLICATE_TXN", "duplicate_row_hash=1", "ERROR"), refunds = check("REFUND_EXCEEDS_PURCHASE", "over_refunded_purchases=1", "ERROR");
const setup = (subject: string, code = "DEAD_RULE"): ConfigCheck => ({ severity: "WARN", code, subject, detail: "x" }) as ConfigCheck;

/** What `createHealthFeed` gives for an update that ended as `status`, with these errors and these warnings still open. */
function reading(status: string | null, o: { failing?: DqResult[]; warnings?: DqResult[]; id?: string } = {}): HealthReading {
  const run = status ? { run_id: o.id ?? "r1", status, started_at: "2026-12-28T08:00:00", finished_at: "2026-12-28T08:00:05", error_message: null } : null, { failing = [], warnings = [] } = o;
  const env = { run, data: [], warnings, failing_checks: failing, dq_failed: status === "DQ_FAILED" } as unknown as Envelope<DqResult>;
  return { env, error: null, health: { run, failing, warnings: warnings.map((w) => ({ check: w, mismatches: [] })) }, checks: [] };
}
const DOWN: HealthReading = { env: null, error: new Error("offline"), health: null, checks: [] };
const show = (c: Callout, on = { open: vi.fn(), hide: vi.fn(), retry: vi.fn() }) => calloutView<El>(h, c, on);
const cls = (n: El, name: string): El[] => all(n, (x) => String(x.attrs.class ?? "").split(" ").includes(name));

describe("when there is a callout", () => {
  it("none while nothing is open: all checks passed, all dismissed, no update yet, or no answer from the server", () => {
    for (const r of [reading("SUCCESS"), reading("WARN"), reading(null), DOWN]) expect([calloutFor(r, []), openCount(r, [])]).toEqual([null, 0]);
  });

  it("warnings: amber, counted, two of them named in plain words, the rest as a number", () => {
    const one = calloutFor(reading("WARN", { warnings: [mcc] }), [])!;
    expect([one.tone, one.title, one.rest, one.action]).toEqual(["due", "1 warning to review", "", "Review warnings"]);
    expect(one.findings).toEqual([{ title: "Merchant category codes (MCC)", text: "1 purchase has an MCC that is not on the merchant's reward rule.", fix: "" }]);
    const many = calloutFor(reading("WARN", { warnings: [mcc, rejects] }), [setup("Rule “A”"), setup("Rule “B”")])!;
    expect([many.title, many.findings.length, many.rest]).toEqual(["4 warnings to review", WARNINGS_NAMED, "And 2 more."]);
  });

  it("a setup check counts as a warning, and says which card or rule it is about; also before the first update", () => {
    const c = calloutFor(reading(null), [setup("Rule “A”")])!;
    expect([c.tone, c.title, c.findings[0]!.title.startsWith("Rule “A”: ")]).toEqual(["due", "1 warning to review", true]);
  });

  it("figures that may be wrong: coral, every error named with how to fix it, the warnings as a number", () => {
    const c = calloutFor(reading("DQ_FAILED", { failing: [dupes, refunds], warnings: [mcc] }), [setup("Rule “A”")])!;
    expect([c.tone, c.title, c.rest, c.action]).toEqual(["late", "Some figures may be wrong. Check them before relying on them.", "Also 2 warnings to review.", "See all checks"]);
    expect(c.findings.map((f) => f.title)).toEqual(["Duplicate entries", "Refund amounts"]);
    for (const f of c.findings) expect(f.fix, f.title).not.toBe("");
  });

  it("an update that failed: coral, and it cannot be hidden. It may have left the figures old or gone, so it does not say which", () => {
    const c = calloutFor(reading("FAILED", { warnings: [mcc] }), [setup("Rule “A”")])!;
    expect([c.tone, c.title, c.key, c.findings]).toEqual(["late", "Your figures could not be updated.", null, []]);
    expect(c.lead).toBe("Statements and rewards may be missing or out of date until an update works. Nothing you saved before is lost.");
  });

  it("only that one offers to try again: for errors and warnings in the data another update changes nothing", () => {
    const all = [reading("FAILED"), reading("DQ_FAILED", { failing: [dupes] }), reading("WARN", { warnings: [mcc] })];
    expect(all.map((r) => calloutFor(r, [])!.retry)).toEqual([true, false, false]);
  });

  it("the count on the panel's link is everything open", () => {
    expect([openCount(reading("DQ_FAILED", { failing: [dupes], warnings: [mcc, rejects] }), [setup("a")]), openCount(reading("FAILED"), []), openCount(DOWN, [setup("a")])]).toEqual([4, 1, 1]);
  });

  it("in words it tells errors from warnings, which the number does only by its colour and shape, and says that an update failed", () => {
    const said = (r: HealthReading, checks: ConfigCheck[] = []): string => openWords(r, checks);
    expect([said(reading("DQ_FAILED", { failing: [dupes], warnings: [mcc] }), [setup("a")]), said(reading("DQ_FAILED", { failing: [dupes, refunds] })), said(reading("WARN", { warnings: [mcc] })), said(reading(null), [setup("a"), setup("b")]), said(DOWN, [setup("a")])])
      .toEqual(["1 error, 2 warnings open", "2 errors open", "1 warning open", "2 warnings open", "1 warning open"]);
    expect([said(reading("FAILED")), said(reading("FAILED"), [setup("a")])]).toEqual(["update failed", "update failed, 1 warning open"]);
    for (const r of [reading("SUCCESS"), reading(null), DOWN]) expect([said(r), openCount(r, [])]).toEqual(["", 0]); // nothing is said where there is no number
  });
});

describe("hiding it", () => {
  const key = (r: HealthReading, checks: ConfigCheck[] = []) => calloutFor(r, checks)!.key;

  it("errors: for that update only. The next one that finds errors shows it again, one that passes clears it", () => {
    expect(key(reading("DQ_FAILED", { failing: [dupes], id: "r1" }))).toBe("run:r1");
    expect(key(reading("DQ_FAILED", { failing: [dupes], id: "r2" }))).toBe("run:r2");
    expect(calloutFor(reading("SUCCESS", { id: "r3" }), [])).toBeNull();
  });

  it("warnings: while they are the same, also after another update and in another order; anything new shows it again", () => {
    const same = key(reading("WARN", { warnings: [mcc, rejects] }), [setup("a")]);
    expect(key(reading("WARN", { warnings: [rejects, mcc], id: "r2" }), [setup("a")])).toBe(same);
    expect(key(reading("WARN", { warnings: [mcc, rejects] }), [setup("a"), setup("b")])).not.toBe(same);
    expect(key(reading("WARN", { warnings: [mcc, check("SILVER_REJECTS", "PARSE_ERROR=3")] }), [setup("a")])).not.toBe(same);
  });

  it("errors are not hidden along with warnings", () => {
    expect(key(reading("DQ_FAILED", { failing: [dupes], warnings: [mcc] }))).not.toBe(key(reading("WARN", { warnings: [mcc] })));
  });
});

describe("what it looks like on the page", () => {
  it("a named region: its title, what was found, one way on, and a way to hide it", () => {
    const on = { open: vi.fn(), hide: vi.fn(), retry: vi.fn() }, view = show(calloutFor(reading("WARN", { warnings: [mcc, rejects] }), [setup("Rule “A”")])!, on);
    expect(view.attrs).toMatchObject({ class: "callout tone-due", "aria-label": "System warnings" });
    expect(view.attrs.role).toBeUndefined(); // a warning does not interrupt what is being read out
    expect([text(cls(view, "callout-title")[0]!), tags(view, "li").length]).toEqual(["3 warnings to review", 2]);
    expect(tags(view, "button").map((b) => b.attrs["aria-label"] ?? text(b))).toEqual(["Review warnings", "Hide until something changes"]);
    press(view, "Review warnings"); press(view, "×");
    expect([on.open.mock.calls.length, on.hide.mock.calls.length]).toEqual([1, 1]);
    expect(tags(view, "a")).toEqual([]);
  });

  it("errors are announced; one that cannot be hidden has no ×", () => {
    const view = show(calloutFor(reading("FAILED"), [])!);
    expect([view.attrs.role, view.attrs.class, tags(view, "button").map(text)]).toEqual(["alert", "callout tone-late", ["Try again", "See what happened"]]);
    expect(text(show(calloutFor(reading("DQ_FAILED", { failing: [refunds] }), [])!))).toContain("How to fix: On Transactions, delete the extra refund.");
  });

  it("Try again is the solid button, and is handed on, so that it can be switched off while it works; what explains it is outlined beside it", () => {
    const on = { open: vi.fn(), hide: vi.fn(), retry: vi.fn() }, view = show(calloutFor(reading("FAILED"), [])!, on), [again, why] = tags(view, "button");
    expect([again!.attrs.class, why!.attrs.class]).toEqual(["btn sm callout-go", "btn sm callout-go callout-more"]);
    press(view, "Try again");
    expect([on.retry.mock.calls, on.open.mock.calls.length]).toEqual([[[again]], 0]);
    press(view, "See what happened");
    expect([on.retry.mock.calls.length, on.open.mock.calls.length]).toEqual([1, 1]);
    expect(rule(".layered .callout-more")).toBe(" background: none; color: var(--tone-text); ");
    expect(css.indexOf(".layered .callout-more {")).toBeGreaterThan(css.indexOf(".layered .callout-go {")); // as strong as that rule, so it has to come later
    expect(media("(max-width: 640px)")).toContain(".callout:has(.callout-more) .callout-go { flex-basis: auto; }"); // on a phone they share a row
  });

  it("is a filled box with a full edge and a heavy rail in its tone, and a solid button: not one more card", () => {
    expect(rule(".callout")).toMatch(/border: 1px solid var\(--tone\);.*background: var\(--tone-bg\); box-shadow: inset 5px 0 0 var\(--tone\)/);
    expect(rule(".layered .callout-go")).toContain("background: var(--tone-text); color: var(--tone-bg);");
    expect(rule(".callout")).not.toMatch(/animation|transition/); // it is there with the page, and does not fade in over it
    expect(mainSrc).toContain('const calloutHost = h("div", { class: "callout-host layered" });'); // the look of the pages
    expect(css).toContain(".callout-host::before { content: none; } .callout-host:empty { display: none; }"); // the washes are the page's, and no gap where there is nothing
  });

  it("on a phone the button is a row of its own, and no target is under 44px", () => {
    expect(media("(max-width: 640px)")).toMatch(/\.callout \{ flex-wrap: wrap;.*\.layered \.callout-go \{ order: 2; flex: 1 0 100%;/);
    const touch = css.slice(css.lastIndexOf("@media (max-width: 720px), (pointer: coarse) {"));
    expect(touch).toContain(".level-pick, .layered .callout-go, .layered .disclosure > summary { min-height: 44px; }");
    expect(touch).toContain(".callout .callout-hide { width: 44px; height: 44px; }");
  });

  it("on a phone a warning is its title: what it means is a tap away, and does not push the page down; an error is said in full there too", () => {
    const phone = media("(max-width: 640px)");
    expect(phone).toContain(".layered .tone-due .callout-text { display: none; }");
    expect(phone).not.toMatch(/tone-late|callout-fix/);
    const [first] = tags(show(calloutFor(reading("WARN", { warnings: [mcc] }), [])!), "li");
    expect([text(tags(first!, "strong")[0]!), cls(first!, "callout-text").map(text)]).toEqual(["Merchant category codes (MCC).", [" 1 purchase has an MCC that is not on the merchant's reward rule."]]);
  });

  it.each(THEME_RULES)("%s: every word on it reaches 4.5:1, and its edge 3:1 on the canvas and on its own tint", (look, tokens) => {
    const c = onStrongPage(look, tokens), canvases = look === "light" ? [c("bg"), c("canvas")] : [c("bg")];
    for (const tone of ["due", "late"]) {
      for (const ink of ["text", `${tone}-text`]) expect(contrast(c(ink), c(`${tone}-bg`)), `${ink} on ${tone}`).toBeGreaterThanOrEqual(4.5); // and the button, which is the same two the other way round
      for (const on of [...canvases, c(`${tone}-bg`)]) expect(contrast(c(tone), on), `edge of ${tone}`).toBeGreaterThanOrEqual(3);
      expect(contrast(c(`${tone}-text`), mix(c(tone), 22, c(`${tone}-bg`))), `× of ${tone}, pointed at`).toBeGreaterThanOrEqual(3);
      expect(contrast(c("panel"), c(`${tone}-text`)), `the count in the panel, ${tone}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("where it stands (main.ts)", () => {
  const body = (name: string): string => { const at = mainSrc.indexOf(`function ${name}(`); return mainSrc.slice(at, mainSrc.indexOf("\n  }\n", at)); }, warnings = body("showWarnings");

  it("above every page but System Health, which is the full list; the card stays under the page, and there is no other link to it", () => {
    expect(mainSrc).toContain('h("div", { class: "work" }, calloutHost, content, cardHost)');
    expect(warnings).toContain("showCallout(route === HEALTH ? null : calloutFor(reading,");
    expect(mainSrc.match(/calloutView<HTMLElement>\(/g)).toHaveLength(1);
    expect(mainSrc).not.toMatch(/bannerNodes|dqBanner|"footer"/);
  });

  it("goes by what is not dismissed, from the one reading", () => {
    expect(warnings).toContain("setupChecks.active(uid, reading.checks)");
    expect(warnings).toContain("route === SETUP ? checks.filter((c) => c.code !== NO_BASE_CHECK) : checks"); // Setup says that one itself
    expect(NO_BASE_CHECK).toBeTruthy();
  });

  it("stays as it is from page to page while it says the same, is there at once on a page opened from System Health, and what was hidden is forgotten with the profile", () => {
    expect(body("frame")).toContain("if (lastReading) showWarnings(lastReading, route); else expectWarnings(route);");
    expect(body("put")).toContain("const warn = (): void => { if (lastReading) showWarnings(lastReading, route); };");
    expect(mainSrc).toContain("if (now === calloutShown) return;");
    expect(mainSrc).toContain("sessionStorage.removeItem(HIDDEN_CALLOUT_KEY)");
  });

  it("as the app opens, the room it took the last time is kept free, so that the page does not move when it comes", () => {
    const room = body("expectWarnings");
    expect(room).toContain("shape.blocks(`above ${route}`)[0] ?? 0");
    expect(room).toContain('height > 0 ? [h("div", { class: "callout-room", style: `height: ${height}px` })] : []');
    expect(body("whole")).toContain("shape.measured(`above ${route}`, [high(calloutHost)]);");
  });

  it("Try again asks first whether what is typed on the page may go, works everything out again, and hands the focus on when it went with the callout", () => {
    const at = mainSrc.indexOf("const retry = (button: HTMLButtonElement)"), retry = mainSrc.slice(at, mainSrc.indexOf("\n  });\n", at));
    const steps = ["void busy(button,", "if (dirty.isDirty() && !(await confirmDialog(retryDiscards.title, retryDiscards.body, retryDiscards.confirm, true))) return;",
      "await tryAgain(api, uid, { toast, refresh: shared.refresh });", "if (!button.isConnected && document.activeElement === document.body) content.focus({ preventScroll: true });"];
    const places = steps.map((s) => retry.indexOf(s));
    expect(places.every((i, n) => i > (places[n - 1] ?? 0)), `all of them, in this order: ${places.join()}`).toBe(true);
    expect(mainSrc).toMatch(/calloutView<HTMLElement>\(h, seen, \{.*, retry \}\)/);
  });

  it("hidden from its ×, which goes with it, the page has the focus", () => {
    expect(mainSrc).toContain("hideCallout(seen.key!); showCallout(null); if (document.activeElement === document.body) content.focus({ preventScroll: true });");
  });
});
