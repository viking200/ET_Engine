/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { createDayCatchUp } from "./dayCatchUp";
import mainSrc from "./main.ts?raw";

/** A tab on 28 December. `answer` says how the request that is on its way ends. */
function tab() {
  const s = { today: "2026-12-28", visible: true, asked: 0, renewed: 0, waiting: [] as { ok(): void; no(e: unknown): void }[] };
  const day = createDayCatchUp({
    today: () => s.today, visible: () => s.visible,
    catchUp: () => { s.asked++; return new Promise<void>((ok, no) => { s.waiting.push({ ok, no }); }); },
    ranAndFailed: (e) => e === "the run failed",
    renew: () => { s.renewed++; },
  });
  const answer = async (e?: unknown): Promise<void> => { const w = s.waiting.shift()!; if (e === undefined) w.ok(); else w.no(e); await new Promise((go) => { setTimeout(go); }); };
  /** The tab is hidden and seen again. */
  const back = (): void => { s.visible = false; void day.seen(); s.visible = true; void day.seen(); };
  return { s, day, answer, back };
}

describe("catching up with a new day", () => {
  it("as the app opens; coming back on the same day asks nobody, however often", async () => {
    const t = tab(), opened = t.day.open();
    await t.answer(); await opened;
    for (let i = 0; i < 5; i++) t.back();
    expect([t.s.asked, t.s.renewed]).toEqual([1, 0]); // the first page is drawn after it anyway
  });

  it("on the next day once, as the tab is seen again, and then the page is drawn anew", async () => {
    const t = tab(); void t.day.open(); await t.answer();
    t.s.today = "2026-12-29";
    t.s.visible = false; void t.day.seen();
    expect(t.s.asked).toBe(1); // hidden: nobody is looking
    t.s.visible = true; void t.day.seen();
    expect([t.s.asked, t.s.renewed]).toEqual([2, 0]); // not before the figures are there
    await t.answer();
    t.back(); t.back();
    expect([t.s.asked, t.s.renewed]).toEqual([2, 1]);
  });

  it("asks once, also when the tab is gone to and fro while the answer is on its way", async () => {
    const t = tab(); void t.day.open(); t.back();
    expect(t.s.asked).toBe(1);
    await t.answer();
    t.s.today = "2026-12-29"; t.back(); t.back();
    expect(t.s.asked).toBe(2);
  });

  it("a server that cannot be reached is asked again on the next return, and the page stays as it is meanwhile", async () => {
    const t = tab(); void t.day.open(); await t.answer();
    t.s.today = "2026-12-29"; t.back(); await t.answer(new TypeError("Failed to fetch"));
    expect(t.s.renewed).toBe(0);
    t.back(); await t.answer();
    expect([t.s.asked, t.s.renewed]).toEqual([3, 1]);
  });

  it("one that could not be reached as the app opened, too: also on that same day", async () => {
    const t = tab(), opened = t.day.open();
    await t.answer(new TypeError("Failed to fetch")); await opened; // and does not keep the app from opening
    t.back(); await t.answer();
    expect([t.s.asked, t.s.renewed]).toEqual([2, 1]);
  });

  it("an update that failed is shown, and not tried again on every return", async () => {
    const t = tab(); void t.day.open(); await t.answer();
    t.s.today = "2026-12-29"; t.back(); await t.answer("the run failed");
    t.back(); t.back();
    expect([t.s.asked, t.s.renewed]).toEqual([2, 1]);
  });

  it("midnight before the answer comes: that day is caught up with on the next return", async () => {
    const t = tab(); void t.day.open(); await t.answer();
    t.s.today = "2026-12-29"; t.back();
    t.s.today = "2026-12-30"; await t.answer();
    t.back(); await t.answer();
    expect([t.s.asked, t.s.renewed]).toEqual([3, 2]);
  });
});

describe("how main.ts does it", () => {
  const whole = mainSrc.slice(mainSrc.indexOf("function workspace("), mainSrc.indexOf("\n}\n", mainSrc.indexOf("function workspace(")));

  it("looks whenever the tab is hidden or seen again, and lets go with the workspace", () => {
    expect(whole).toContain('document.addEventListener("visibilitychange", onSeen);');
    expect(whole.slice(whole.indexOf("endShell = () => {"))).toContain('document.removeEventListener("visibilitychange", onSeen);');
    expect(whole).toContain('visible: () => document.visibilityState === "visible",');
    expect(mainSrc.match(/api\.catchUp\(/g)).toHaveLength(1);
  });

  it("forgets the figures of the day before at once, and draws the page anew by the way that waits for whoever is typing", () => {
    expect(whole).toContain('renew: () => { reads.forget(); outOfDate("unknown"); },');
    expect(whole).toContain("outOfDate = differs;"); // pageStage.test.ts: “not under the hands of someone who is in the middle of something”
  });
});
