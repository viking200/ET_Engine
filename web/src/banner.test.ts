// Toasts that take turns (Budget Plotter): one place, one toast in it, and the old one gone before the new one comes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BANNER_LEAVE_MS, createBannerSlot } from "./banner";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** A slot whose toasts can be seen from `mount` until `exit` ms after `retire`. `most`: how many ever were at once. */
function setup(exit = BANNER_LEAVE_MS) {
  const seen: string[] = [], log: string[] = [], dismissers = new Map<string, () => void>();
  let most = 0;
  const gone = (el: string) => { seen.splice(seen.indexOf(el), 1); };
  const slot = createBannerSlot<string>({
    mount: (spec, dismiss, inTurn) => { seen.push(spec.title); most = Math.max(most, seen.length); log.push(`${spec.title}${inTurn ? " in turn" : ""}`); dismissers.set(spec.title, () => dismiss(spec.title)); return spec.title; },
    retire: (el) => { log.push(`${el} leaves`); if (exit) setTimeout(() => gone(el), exit); else gone(el); },
    exitMs: () => exit,
  }, { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) });
  const show = (title: string, o: { inTurn?: boolean; ms?: number } = {}) => slot.show({ kind: "ok", title, lines: [], ms: o.ms ?? 4500 }, o.inTurn ?? true);
  return { seen, log, show, dismiss: (title: string) => dismissers.get(title)!(), most: () => most };
}

describe("toasts in turn", () => {
  it("deleted, then saved: the first one leaves, and only then the second comes", () => {
    const { seen, log, show, most } = setup();
    show("Draft deleted");
    vi.advanceTimersByTime(400);
    show("Draft saved");
    expect(seen).toEqual(["Draft deleted"]); // on its way out
    vi.advanceTimersByTime(BANNER_LEAVE_MS - 1);
    expect(seen).toEqual(["Draft deleted"]);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(["Draft saved"]);
    expect(log).toEqual(["Draft deleted in turn", "Draft deleted leaves", "Draft saved in turn"]);
    expect(most()).toBe(1);
  });

  it("the first one comes at once, and each stays its full time from when it came", () => {
    const { seen, show } = setup();
    show("Draft saved", { ms: 1000 });
    expect(seen).toEqual(["Draft saved"]);
    show("Draft deleted", { ms: 1000 });
    vi.advanceTimersByTime(BANNER_LEAVE_MS + 999);
    expect(seen).toEqual(["Draft deleted"]);
    vi.advanceTimersByTime(1 + BANNER_LEAVE_MS);
    expect(seen).toEqual([]);
  });

  it("many in a row never pile up, and the last one is the one that stays", () => {
    const { seen, log, show, most } = setup();
    for (let i = 0; i < 12; i++) { show(`toast ${i}`); vi.advanceTimersByTime(35); }
    vi.advanceTimersByTime(BANNER_LEAVE_MS);
    expect(seen).toEqual(["toast 11"]);
    expect(most()).toBe(1);
    expect(log.length).toBeLessThan(12); // those overtaken while waiting were never put up
    vi.advanceTimersByTime(60_000);
    expect(seen).toEqual([]);
  });

  it("also waits for one that was closed by hand or ran out just before", () => {
    const { seen, show, dismiss, most } = setup();
    show("by hand"); dismiss("by hand");
    vi.advanceTimersByTime(60);
    show("next", { ms: 500 });
    expect(seen).toEqual(["by hand"]);
    vi.advanceTimersByTime(BANNER_LEAVE_MS - 60);
    expect(seen).toEqual(["next"]);
    vi.advanceTimersByTime(500 + 10); // ran out, 10 ms into leaving
    show("last");
    expect(seen).toEqual(["next"]);
    vi.advanceTimersByTime(BANNER_LEAVE_MS - 10);
    expect(seen).toEqual(["last"]);
    expect(most()).toBe(1);
  });

  it("with reduced motion there is no exit to wait for: one takes the place of the other at once", () => {
    const { seen, show, most } = setup(0);
    show("Draft deleted"); show("Draft saved");
    expect(seen).toEqual(["Draft saved"]);
    expect(most()).toBe(1);
  });

  it("a toast that does not take turns, as on every other page, comes at once and drops one that waits", () => {
    const { log, show } = setup();
    show("Draft deleted"); show("Draft saved"); show("Purchase saved", { inTurn: false });
    vi.advanceTimersByTime(1000);
    expect(log).toEqual(["Draft deleted in turn", "Draft deleted leaves", "Purchase saved"]);
    show("Purchase deleted", { inTurn: false });
    expect(log.slice(3)).toEqual(["Purchase saved leaves", "Purchase deleted"]); // no waiting
  });
});
