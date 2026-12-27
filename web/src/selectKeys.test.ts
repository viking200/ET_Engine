// A list near the bottom of the window: the page makes room for it (selectKeys.ts keepListWhole). No DOM here: the few parts
// of it that are used are stood in for.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepListWhole } from "./selectKeys";

type Listener = (e: { target: unknown }) => void;
let onRoot: Map<string, Listener>, onWindow: { type: string; fn: () => void; once: boolean }[], scrollBy: ReturnType<typeof vi.fn>, still: boolean;
const rect = (top: number, bottom: number) => () => ({ top, bottom });

/** A box at `top` whose list of four opens under it (or above). */
function box(top: number, o: { open?: boolean; above?: boolean } = {}) {
  const from = o.above ? top - 190 : top + 53, options = [0, 1, 2, 3].map((i) => ({ getBoundingClientRect: rect(from + i * 44, from + (i + 1) * 44) }));
  const el = { isConnected: true, open: o.open ?? true, options, getBoundingClientRect: rect(top, top + 44), matches: (s: string) => s === ":open" && el.open, closest: (s: string) => (s === ".rows select" ? el : null) };
  return el;
}
const release = () => { for (const l of onWindow.splice(0)) l.fn(); };

beforeEach(() => {
  onRoot = new Map(); onWindow = []; scrollBy = vi.fn(); still = false;
  vi.stubGlobal("CSS", { supports: () => true });
  vi.stubGlobal("requestAnimationFrame", (fn: () => void) => { fn(); return 0; });
  vi.stubGlobal("window", { innerHeight: 667, scrollBy, matchMedia: () => ({ matches: still }), addEventListener: (type: string, fn: () => void, o?: { once?: boolean }) => { onWindow.push({ type, fn, once: !!o?.once }); } });
  keepListWhole({ addEventListener: (type: string, fn: Listener) => { onRoot.set(type, fn); } } as unknown as HTMLElement, ".rows select");
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("room for a list at the bottom of the window", () => {
  it("is made once the button is released, by what is missing", () => {
    onRoot.get("mousedown")!({ target: box(600) });
    expect(scrollBy).not.toHaveBeenCalled(); // still held
    expect(onWindow.map(({ type, once }) => [type, once])).toEqual([["mouseup", true]]);
    release();
    expect(scrollBy.mock.calls).toEqual([[{ top: 644 + 176 + 20 - 667, behavior: "smooth" }]]);
  });
  it("goes by the box that was pressed, though the page moved and the button came up over something else", () => {
    expect([...onRoot.keys()].sort()).toEqual(["keydown", "mousedown"]); // nothing asks where a click ended
    const el = box(600);
    onRoot.get("mousedown")!({ target: el });
    el.getBoundingClientRect = rect(570, 614); // the browser's own 30 px
    release();
    expect(scrollBy.mock.calls[0]![0].top).toBe(614 + 176 + 20 - 667);
  });
  it("is made for the keyboard too, and in one step with reduced motion", () => {
    still = true;
    onRoot.get("keydown")!({ target: box(600) });
    expect(scrollBy.mock.calls).toEqual([[{ top: 173, behavior: "auto" }]]);
  });
  it("is left alone when the list fits, opened above, is not open, or is another one", () => {
    for (const target of [box(300), box(600, { above: true }), box(600, { open: false }), { closest: () => null }]) { onRoot.get("mousedown")!({ target }); release(); onRoot.get("keydown")!({ target }); }
    expect(scrollBy).not.toHaveBeenCalled();
  });
});
