// The frame of a page while what it is about is on its way: its own headings, labels and panels, with bars where the figures will
// stand, so that no page starts blank, nothing jumps and no "Loading…" flashes by. The bars show only when it takes a moment
// (style.css). Pure: elements are made through the `h` passed in.
import type { MakeEl } from "./mccFix";

/** A bar in the place of words that are still to come: as wide and as high as `text` would be. */
export const bone = <N>(h: MakeEl<N>, text: string): N => h("span", { class: "bone", "aria-hidden": "true" }, text);

/** Rows of bars, for a list. */
export const skeleton = <N>(h: MakeEl<N>, rows: number): N => h("div", { class: "skeleton", role: "status", "aria-label": "Loading" },
  Array.from({ length: rows }, () => h("div", { class: "skeleton-row" }, h("span", null), h("span", null), h("span", null))));

/** `cls`: the class of the page, whose canvas and panels it takes. */
export const pageFrame = <N>(h: MakeEl<N>, cls: string, ...blocks: N[]): N => h("div", { class: `stack ${cls} layered`, "aria-busy": "true" }, ...blocks);

/** Gives each block of a frame at least the height it had on the page when that was last drawn (pageShape.ts), adds one for each that is
 *  missing, and takes away what the page did not have. */
export function fitFrame<E extends { style: { minHeight: string }; remove(): void }>(blocks: readonly E[], heights: readonly number[], add: () => E): void {
  if (!heights.length) return;
  blocks.slice(heights.length).forEach((b) => b.remove());
  heights.forEach((height, i) => { (blocks[i] ?? add()).style.minHeight = `${height}px`; });
}

/** From when the bars of a frame show, in ms (style.css has the same). */
export const BARS_AFTER_MS = 150;
/** Bars that take the place of others go on where those were, instead of waiting anew: `since` is how long the page has been awaited. */
export const barDelay = (since: number): string => `${Math.round(BARS_AFTER_MS - since)}ms`;
