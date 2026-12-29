/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import mainSrc from "./main.ts?raw";
import { createStage, DONE_MS, type How, SOON_MS } from "./pageStage";

const settle = (): Promise<void> => new Promise((go) => { setTimeout(go); });
function deferred<T>() { let ok!: (value: T) => void; const promise = new Promise<T>((go) => { ok = go; }); return { promise, ok: async (value: T): Promise<void> => { ok(value); await settle(); } }; }

/** A workspace that says what goes up on it, and a server, a clock and a screen that move when they are told to. */
function theatre(o: { known?: boolean; started?: boolean } = {}) {
  const s = { route: "overview", inUse: false, known: o.known ?? false, clock: 0 }, log: string[] = [], paints: (() => void)[] = [], waits: { ms: number; go: () => void }[] = [];
  const made: { waiting: boolean; page: ReturnType<typeof deferred<string>>; parts: ReturnType<typeof deferred<void>>; reading: ReturnType<typeof deferred<string>>; differs: (found: "changed" | "unknown") => void }[] = [];
  const stage = createStage<string, string>({
    route: () => s.route,
    make(route, how: How, differs) {
      const m = { waiting: true, page: deferred<string>(), parts: deferred<void>(), reading: deferred<string>(), differs };
      made.push(m); log.push(`make ${route} ${how}`);
      return { page: m.page.promise, parts: () => m.parts.promise, reading: m.reading.promise, waiting: () => m.waiting };
    },
    inUse: () => s.inUse, known: () => s.known,
    enter: (route) => { log.push(`enter ${route}`); }, frame: (route) => { log.push(`frame ${route}`); },
    put: (route, page, how, reading) => { log.push(`put ${route} ${page} ${how} ${reading ?? "-"}`); }, whole: (route, page, reading) => { log.push(`whole ${route} ${page} ${reading}`); },
    nextPaint: (then) => { paints.push(then); }, now: () => s.clock, wait: (ms) => new Promise((go) => { waits.push({ ms, go }); }),
  });
  const seen = (): string[] => log.splice(0);
  return { s, stage, made, seen, waits,
    /** The screen is painted, after so many ms. */
    paint: async (ms = 16): Promise<void> => { s.clock += ms; for (const then of paints.splice(0)) then(); await settle(); },
    async open(): Promise<void> { void stage.start(); await settle(); seen(); } };
}

describe("as the app opens", () => {
  it("the frame of the page is there at once, and nothing is asked for before the profile is confirmed", async () => {
    const { stage, seen, s } = theatre();
    await stage.draw();
    expect(seen()).toEqual(["enter overview", "frame overview"]);
    s.route = "rewards";
    await stage.draw(); // another page is picked meanwhile
    expect(seen()).toEqual(["enter rewards", "frame rewards"]);
    void stage.start(); await settle();
    expect(seen()).toEqual(["enter rewards", "make rewards visit"]);
  });
});

describe("coming to a page", () => {
  it("one that can be drawn at once takes the place of the one before: no frame in between", async () => {
    const t = theatre({ known: true });
    await t.open();
    t.made[0]!.waiting = false;
    await t.paint();
    await t.made[0]!.page.ok("page");
    expect(t.seen()).toEqual(["put overview page visit -"]);
    await t.paint();
    expect(t.seen()).toEqual([]); // nor after it
  });

  it("one that has to ask the server first shows its frame with the next painting, then the page, then what stands under it", async () => {
    const t = theatre({ known: true });
    await t.open();
    expect(t.seen()).toEqual([]); // until then the page before is what is seen
    await t.paint();
    expect(t.seen()).toEqual(["frame overview"]);
    await t.made[0]!.page.ok("page");
    expect(t.seen()).toEqual(["put overview page visit -"]);
    await t.made[0]!.reading.ok("fine");
    expect(t.seen()).toEqual([]); // a part of the page is still to come
    await t.made[0]!.parts.ok();
    expect(t.seen()).toEqual(["whole overview page fine"]);
  });

  it("one that has all it needs and still takes a while shows it too, after a quarter of a second", async () => {
    const t = theatre({ known: true });
    await t.open();
    t.made[0]!.waiting = false;
    await t.paint(SOON_MS); await t.paint(0);
    expect(t.seen()).toEqual([]);
    await t.paint(1);
    expect(t.seen()).toEqual(["frame overview"]);
  });

  it("waits a moment for the warnings that stand above it, so that they do not push it down; not for long, and not when earlier ones stand in", async () => {
    const t = theatre();
    await t.open();
    await t.made[0]!.page.ok("page");
    expect([t.seen(), t.waits.map((w) => w.ms)]).toEqual([[], [SOON_MS]]);
    await t.made[0]!.reading.ok("2 warnings");
    expect(t.seen()).toEqual(["put overview page visit 2 warnings"]);

    const late = theatre();
    await late.open();
    await late.made[0]!.page.ok("page");
    late.waits[0]!.go(); await settle();
    expect(late.seen()).toEqual(["put overview page visit -"]);
    await late.made[0]!.parts.ok(); await late.made[0]!.reading.ok("2 warnings");
    expect(late.seen()).toEqual(["whole overview page 2 warnings"]);

    const known = theatre({ known: true });
    await known.open();
    await known.made[0]!.page.ok("page");
    expect([known.seen(), known.waits]).toEqual([["put overview page visit -"], []]);
  });

  it("a page that was overtaken never goes up, nor does its frame", async () => {
    const t = theatre({ known: true });
    await t.open();
    t.s.route = "setup"; void t.stage.draw(); await settle();
    expect(t.seen()).toEqual(["enter setup", "make setup visit"]);
    await t.made[0]!.page.ok("the first"); await t.paint();
    expect(t.seen()).toEqual(["frame setup"]);
    await t.made[1]!.page.ok("the second"); await t.made[0]!.reading.ok("old"); await t.made[0]!.parts.ok();
    expect(t.seen()).toEqual(["put setup the second visit -"]);
  });
});

describe("a page that is there and changes", () => {
  async function there() {
    const t = theatre({ known: true });
    await t.open();
    await t.made[0]!.page.ok("page"); await t.made[0]!.parts.ok(); await t.made[0]!.reading.ok("fine");
    t.seen();
    return t;
  }

  it("after a save it stays until the new one is whole, with its parts and its warnings: no frame, no gap", async () => {
    const t = await there();
    void t.stage.draw("save"); await settle();
    expect(t.seen()).toEqual(["make overview save"]); // not come to anew
    await t.paint(SOON_MS * 4);
    await t.made[1]!.page.ok("saved"); await t.made[1]!.reading.ok("1 warning");
    expect(t.seen()).toEqual([]);
    await t.made[1]!.parts.ok();
    expect(t.seen()).toEqual(["put overview saved save 1 warning", "whole overview saved 1 warning"]);
  });

  it("is drawn anew when the server says something else than it was drawn from, and asks for itself when the server did not say", async () => {
    const t = await there();
    t.made[0]!.differs("changed"); await settle();
    expect(t.seen()).toEqual(["make overview again"]);
    t.made[1]!.differs("unknown"); await settle();
    expect(t.seen()).toEqual(["make overview save"]);
  });

  it("but not under the hands of someone who is in the middle of something: it waits until they are done, and then it does come", async () => {
    const t = await there();
    t.s.inUse = true;
    t.made[0]!.differs("changed"); await settle();
    for (let i = 0; i < 3; i++) { t.waits.shift()!.go(); await settle(); }
    expect([t.seen(), t.waits.map((w) => w.ms)]).toEqual([[], [DONE_MS]]);
    t.s.inUse = false; t.waits.shift()!.go(); await settle();
    expect([t.seen(), t.waits]).toEqual([["make overview again"], []]);
  });

  it("nor for a page that has gone, or goes while it waits", async () => {
    const t = await there();
    t.s.inUse = true; t.made[0]!.differs("changed"); await settle();
    t.s.inUse = false; t.s.route = "setup"; void t.stage.draw(); await settle(); t.seen();
    t.waits.shift()!.go(); await settle();
    t.made[0]!.differs("changed"); await settle();
    expect([t.seen(), t.waits]).toEqual([[], []]);
  });

  it("nothing goes up any more once the workspace has gone", async () => {
    const t = await there();
    void t.stage.draw(); await settle();
    t.stage.end(); t.seen();
    await t.made[1]!.page.ok("late"); await t.paint(SOON_MS * 2);
    expect(t.seen()).toEqual([]);
  });
});

describe("how main.ts stages it", () => {
  const body = (start: string, end = "\n  }\n"): string => { const at = mainSrc.indexOf(start); return mainSrc.slice(at, mainSrc.indexOf(end, at)); };

  it("a workspace goes up with the frame of its page in one step, before the server is asked for anything", () => {
    const whole = body("function workspace(", "\n}\n"), up = whole.indexOf('app.replaceChildren(top, scrim, h("div", { class: "shell" }, rail, work));');
    expect(up).toBeGreaterThan(0);
    expect(whole.indexOf("void stage.draw();", up)).toBeGreaterThan(up);
    expect(whole.slice(0, whole.indexOf("return async (confirmed) =>"))).not.toMatch(/await api\./);
    const caught = whole.indexOf("await day.open();");
    expect(caught).toBeGreaterThan(0);
    expect(whole.indexOf("await stage.start();")).toBeGreaterThan(caught); // no figure from before today is shown
  });

  it("on a reload that is the workspace open last, while the server is asked whether the profile is still there; another view takes its place if not", () => {
    const boot = body("async function boot(", "\n}\n");
    expect(boot.indexOf("workspace(last)")).toBeLessThan(boot.indexOf("await"));
    expect(boot).toContain("app.firstChild ? undefined :"); // only as the page loads: a profile that is switched to is welcomed first
    expect(boot).toContain("if (turn !== boots) return;");
    expect(boot).toContain("if (!active) { welcome(known); return; }");
    expect(boot).toContain("const start = early && last!.user_id === active.user_id ? early : workspace(active);");
  });

  it("is in use while something is typed or chosen, or a dialog, the menu of a row, the calendar or the CSV panel is open", () => {
    expect(mainSrc).toContain('inUse: () => dirty.isDirty() || !!document.querySelector("dialog[open], .kebab-list:not([hidden]), .import-panel:not([hidden])") || !!document.activeElement?.closest("[popover]") || !!content.querySelector(\':is(input:not([type="checkbox"]), select, textarea):focus\'),'); // a switch that was flipped is done with
  });

  it("names the page in the top bar, in the window's title and on its link as soon as it is picked", () => {
    const enter = body("function enter(");
    expect(enter).toContain('pageName.textContent = PAGE_NAMES[route] ?? "";');
    expect(enter).toContain("document.title = `${PAGE_NAMES[route]} · ${BRAND}`;");
    expect(enter).not.toContain("await");
    expect(body("function welcome(", "\n}\n")).toContain("document.title = BRAND;");
  });

  it("starts another page at its top, and leaves a page that is drawn anew where it was, with the control someone was on", () => {
    expect(mainSrc).toContain("window.onhashchange = () => { nav.close(false); addressChanged(); };");
    expect(mainSrc).toContain("leave: () => { dirty.reset(); toTop = true; void stage.draw(); },");
    expect(body("function arrive(")).toContain("if (toTop) window.scrollTo(0, 0);");
    const put = body("function put(");
    expect(put.indexOf("keepFolds(content, page);")).toBeLessThan(put.indexOf("content.replaceChildren(page);"));
    expect(put).toContain("window.scrollTo(0, y);\n      if (inside) focusQuietly(same ?? content);");
    expect(put).toContain("menu?.click();"); // a row menu that was open is open again
  });
});
