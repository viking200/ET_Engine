// How large the words are in the installed app: as large as the browser is set to, a tenth larger, or a fifth. In a tab there is no choice of it, and
// one made in the installed app does not count there: the browser's own zoom and font size do the same, and the pages always follow those. An app
// window has neither at hand. Kept in this browser, like the look (themes.ts), so for every profile. style.css goes by `data-text` on <html>, which
// index.html sets before the first paint; the default size has none. Pure (no DOM): <html> and the store are handed in.
import { browserStore, type KeyValueStore } from "./dismissals";

/** The app in a window of its own. main.ts offers the choice by it, and style.css lets it count by the same words. */
export const INSTALLED = "(display-mode: standalone)";

export type TextSize = "default" | "large" | "larger";
export const TEXT_SIZES: readonly { id: TextSize; label: string }[] = [
  { id: "default", label: "Default" }, { id: "large", label: "Large" }, { id: "larger", label: "Larger" },
];
export const DEFAULT_TEXT: TextSize = "default";
export const TEXT_SIZE_KEY = "cc.textSize";

export const isTextSize = (x: unknown): x is TextSize => TEXT_SIZES.some((s) => s.id === x);

/** The part of <html> that is used. */
export interface TextRoot { dataset: { [name: string]: string | undefined } }

export const textSizeOf = ({ dataset }: TextRoot): TextSize => (isTextSize(dataset.text) ? dataset.text : DEFAULT_TEXT);

export function setTextSize(size: TextSize, root: TextRoot, store: KeyValueStore = browserStore): void {
  if (size === DEFAULT_TEXT) delete root.dataset.text; else root.dataset.text = size;
  try { if (size === DEFAULT_TEXT) store.removeItem(TEXT_SIZE_KEY); else store.setItem(TEXT_SIZE_KEY, size); } catch { /* storage unavailable: it still applies for this visit */ }
}

// accepts ui.h (whose child type is DOM-specific) and the plain test double alike
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Make = (tag: "button" | "div", attrs: Record<string, unknown> | null, ...kids: any[]) => unknown;

/** The row of the installed app's profile menu, in Light as in Dark: the three side by side, the one that is on checked. */
export function textSizeChoice<N>(mk: Make, now: TextSize, onPick: (id: TextSize) => void): N {
  return mk("div", { class: "menu-group" }, mk("div", { class: "menu-label", "aria-hidden": "true" }, "Text size"), // the group has the name
    mk("div", { class: "level-row", role: "group", "aria-label": "Text size" }, ...TEXT_SIZES.map((s) =>
      mk("button", { type: "button", class: "size-pick", role: "menuitemradio", "aria-checked": String(s.id === now), dataset: { size: s.id }, onclick: () => onPick(s.id) }, s.label)))) as N;
}
