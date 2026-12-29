// How large the pages of a profile were when they were last drawn: how long its lists, how high each block of a page. The frame of a
// page (skeleton.ts) takes that room, so that the page that comes moves nothing, also right after the app is opened. Numbers only,
// never a name or an amount; per profile, in this browser. Out of date it does no harm: a frame is a row too long for a moment. No DOM.
import { browserStore, type KeyValueStore } from "./dismissals";
import { DEFAULT_TEXT, isTextSize, type TextSize } from "./textSize";

export const shapeKey = (userId: string): string => `cc.shape.${userId}`;

export interface Shape {
  /** How many `name` there were, up to `most`; `otherwise` when that is not known. */
  count(name: string, otherwise: number, most?: number): number;
  /** How high the blocks of a page were, from the top, in a window as wide as this one and with text as large. Empty when that is not known. */
  blocks(page: string): readonly number[];
}

const isSize = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;

/** `width`: of the window; `text`: the size picked for the text. Heights hold for one of each only; those of another are dropped when a page is
 *  measured, or every page would jump once after a change. */
export function createShape(userId: string, width: () => number, store: KeyValueStore = browserStore, text: () => TextSize = () => DEFAULT_TEXT) {
  const counts = new Map<string, number>(), heights = new Map<string, number[]>();
  let measuredAt = 0, measuredIn: TextSize = DEFAULT_TEXT;
  const holds = (): boolean => measuredAt === width() && measuredIn === text();
  try {
    const kept = JSON.parse(store.getItem(shapeKey(userId)) ?? "{}") as { width?: unknown; text?: unknown; counts?: object; heights?: object };
    if (isSize(kept.width)) measuredAt = kept.width;
    if (isTextSize(kept.text)) measuredIn = kept.text; // left out at the default size, as before there were others
    for (const [name, n] of Object.entries(kept.counts ?? {})) if (isSize(n)) counts.set(name, n);
    for (const [page, list] of Object.entries(kept.heights ?? {})) if (Array.isArray(list) && list.every(isSize)) heights.set(page, list);
  } catch { /* damaged: started over */ }
  const keep = (): void => {
    const all = { width: measuredAt, ...(measuredIn === DEFAULT_TEXT ? {} : { text: measuredIn }), counts: Object.fromEntries(counts), heights: Object.fromEntries(heights) };
    try { store.setItem(shapeKey(userId), JSON.stringify(all)); } catch { /* for this visit only */ }
  };
  return {
    count: (name: string, otherwise: number, most = Infinity): number => Math.min(counts.get(name) ?? otherwise, most),
    blocks: (page: string): readonly number[] => (holds() ? heights.get(page) ?? [] : []),
    counted(name: string, n: number): void {
      if (counts.get(name) === n) return;
      counts.set(name, n);
      keep();
    },
    measured(page: string, blocks: number[]): void {
      if (!holds()) { heights.clear(); measuredAt = width(); measuredIn = text(); }
      if (heights.get(page)?.join() === blocks.join()) return;
      heights.set(page, blocks);
      keep();
    },
  } satisfies Shape & Record<string, unknown>;
}

/** A deleted profile leaves nothing behind. */
export const forgetShape = (userId: string, store: KeyValueStore = browserStore): void => { store.removeItem(shapeKey(userId)); };
