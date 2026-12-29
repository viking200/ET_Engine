/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KeyValueStore } from "./dismissals";
import mainSrc from "./main.ts?raw";
import { createShape, forgetShape, shapeKey } from "./pageShape";
import type { TextSize } from "./textSize";

const memory = (start: Record<string, string> = {}): KeyValueStore & { kept: Map<string, string> } => {
  const kept = new Map(Object.entries(start));
  return { kept, getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, v); }, removeItem: (k) => { kept.delete(k); } };
};

describe("how large the pages were", () => {
  it("knows how long a list was, up to what a frame has room for; a guess until then", () => {
    const store = memory(), shape = createShape("u1", () => 1280, store);
    expect([shape.count("cards", 2), shape.count("ledger", 4, 3)]).toEqual([2, 3]);
    shape.counted("cards", 0); shape.counted("ledger", 412);
    expect([shape.count("cards", 2), shape.count("ledger", 4, 8)]).toEqual([0, 8]);
    expect(createShape("u1", () => 1280, store).count("ledger", 4)).toBe(412); // after a reload too
    expect(createShape("u2", () => 1280, store).count("ledger", 4)).toBe(4); // and of nobody else
  });

  it("knows how high the blocks of a page were, in a window as wide as it is now", () => {
    let width = 1280;
    const store = memory(), shape = createShape("u1", () => width, store);
    expect(shape.blocks("overview")).toEqual([]);
    shape.measured("overview", [120.5, 80]); shape.measured("setup", [300]);
    expect([shape.blocks("overview"), createShape("u1", () => width, store).blocks("setup")]).toEqual([[120.5, 80], [300]]);
    width = 375;
    expect([shape.blocks("overview"), shape.blocks("setup")]).toEqual([[], []]); // as high as they were there, they would leave a hole here
    shape.measured("setup", [900]);
    width = 1280;
    expect([shape.blocks("setup"), shape.blocks("overview")]).toEqual([[], []]);
  });

  it("and with text as large as it is now: after a change of size no page is given the heights of the other", () => {
    let size: TextSize = "default";
    const store = memory(), shape = createShape("u1", () => 1280, store, () => size), again = () => createShape("u1", () => 1280, store, () => size);
    shape.measured("overview", [120]); shape.measured("setup", [300]);
    size = "larger";
    expect([shape.blocks("overview"), again().blocks("setup")]).toEqual([[], []]); // too low there, so the page would jump
    shape.measured("overview", [144]);
    expect([shape.blocks("overview"), again().blocks("overview"), again().blocks("setup")]).toEqual([[144], [144], []]); // after a reload too
    expect(JSON.parse(store.kept.get(shapeKey("u1"))!)).toEqual({ width: 1280, text: "larger", counts: {}, heights: { overview: [144] } });
    size = "default";
    expect([shape.blocks("overview"), again().blocks("overview")]).toEqual([[], []]);
    shape.measured("overview", [120]);
    expect(JSON.parse(store.kept.get(shapeKey("u1"))!)).toEqual({ width: 1280, counts: {}, heights: { overview: [120] } }); // as it was kept before there were sizes
    expect(mainSrc).toContain("createShape(uid, () => window.innerWidth, undefined, () => textSizeOf(document.documentElement))");
  });

  it("what was kept before there were text sizes is of the default one", () => {
    const old = memory({ [shapeKey("u1")]: '{"width":1280,"counts":{"cards":2},"heights":{"overview":[120]}}' });
    expect([createShape("u1", () => 1280, old).blocks("overview"), createShape("u1", () => 1280, old, () => "large").blocks("overview"), createShape("u1", () => 1280, old, () => "large").count("cards", 0)]).toEqual([[120], [], 2]);
  });

  it("keeps numbers only: no name and no amount", () => {
    const store = memory(), shape = createShape("u1", () => 1280, store);
    shape.counted("cards", 2); shape.measured("overview", [10]);
    expect(JSON.parse(store.kept.get(shapeKey("u1"))!)).toEqual({ width: 1280, counts: { cards: 2 }, heights: { overview: [10] } });
  });

  it("writes only when something changed", () => {
    const store = memory(), set = vi.spyOn(store, "setItem"), shape = createShape("u1", () => 1280, store);
    for (let i = 0; i < 3; i++) { shape.counted("cards", 2); shape.measured("overview", [10, 20]); }
    expect(set).toHaveBeenCalledTimes(2);
  });

  it.each(["not json", "null", "[]", '{"width":"1280","counts":{"cards":"2","rules":-1},"heights":{"overview":["10"],"setup":7}}'])("starts over from what is damaged: %s", (junk) => {
    const shape = createShape("u1", () => 1280, memory({ [shapeKey("u1")]: junk }));
    expect([shape.count("cards", 3), shape.count("rules", 5), shape.blocks("overview"), shape.blocks("setup")]).toEqual([3, 5, [], []]);
    shape.counted("cards", 1);
    expect(shape.count("cards", 3)).toBe(1);
  });

  it("a browser that keeps nothing still has it for this visit", () => {
    const shape = createShape("u1", () => 1280, { ...memory(), setItem: () => { throw new Error("full"); } });
    shape.measured("overview", [10]);
    expect(shape.blocks("overview")).toEqual([10]);
  });
});

describe("a deleted profile", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it("takes it with it, and no other", async () => {
    const store = memory({ [shapeKey("u1")]: "{}", [shapeKey("u2")]: "{}" });
    vi.stubGlobal("localStorage", store);
    const { users } = await import("./state");
    users.save([{ user_id: "u1", display_name: "A" }, { user_id: "u2", display_name: "B" }]);
    users.remove("u1");
    expect([store.kept.has(shapeKey("u1")), store.kept.has(shapeKey("u2"))]).toEqual([false, true]);
    expect(mainSrc).toContain("forgetShape(id); }"); // also for a profile the database no longer has
    forgetShape("u2");
    expect(store.kept.has(shapeKey("u2"))).toBe(false);
  });
});
