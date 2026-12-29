// Two modes, Light and Dark, and how dark Dark is: three levels of one family, from the lightest to a canvas of true black. The
// button in the top bar is the only thing that changes the mode; the profile menu picks the level, in Dark, where it can be seen.
// Each level has a darker canvas and darker cards than the one before (themes.test.ts holds style.css to that). Pure (no DOM);
// state.ts puts the look on the page and keeps it.
export type Mode = "light" | "dark";
export type DarkLevel = "soft" | "slate" | "pitch";
/** What the page looks like. In Light the level is what Dark will have. */
export interface Look { mode: Mode; level: DarkLevel }

export interface LevelOption {
  id: DarkLevel; label: string;
  /** Its canvas and its text (`--bg` and `--text` in style.css): the picker shows each level in them, and the browser's own bar
   *  takes the canvas. index.html has the canvases once more, to set the look before the first paint. */
  canvas: string; ink: string;
}

export const DARK_LEVELS: readonly LevelOption[] = [
  { id: "soft", label: "Soft", canvas: "#171d2a", ink: "#e8edf4" },
  { id: "slate", label: "Slate", canvas: "#0b0f19", ink: "#f1f5f9" },
  { id: "pitch", label: "Pitch", canvas: "#000000", ink: "#f7f9fc" },
];
export const LIGHT_CANVAS = "#f4f6f9";
/** What Dark is until a level is picked. */
export const DEFAULT_LEVEL: DarkLevel = "slate";

const place = (id: DarkLevel): number => DARK_LEVELS.findIndex((l) => l.id === id);
export const isMode = (x: unknown): x is Mode => x === "light" || x === "dark";
export const isDarkLevel = (x: unknown): x is DarkLevel => DARK_LEVELS.some((l) => l.id === x);
export const canvasOf = (look: Look): string => (look.mode === "light" ? LIGHT_CANVAS : DARK_LEVELS[place(look.level)]!.canvas);
export const otherMode = (mode: Mode): Mode => (mode === "light" ? "dark" : "light");
const depth = (look: Look): number => (look.mode === "light" ? -1 : place(look.level));
export const isDarker = (a: Look, than: Look): boolean => depth(a) > depth(than);

const icon = (body: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
export const MODE_ICONS: Record<Mode, string> = {
  light: icon('<circle cx="12" cy="12" r="4"/><path d="M12 3.2v1.9M12 18.9v1.9M3.2 12h1.9M18.9 12h1.9M5.8 5.8l1.3 1.3M16.9 16.9l1.3 1.3M18.2 5.8l-1.3 1.3M7.1 16.9l-1.3 1.3"/>'),
  dark: icon('<path d="M20.2 14.4A8.6 8.6 0 0 1 9.6 3.8a8.6 8.6 0 1 0 10.6 10.6z"/>'),
};

/** The button in the top bar: what a press gives, by sign, word and name. */
export function modeButtonText(on: Mode): { art: string; word: string; label: string } {
  const to = otherMode(on), word = to === "dark" ? "Dark" : "Light";
  return { art: MODE_ICONS[to], word, label: `Switch to ${word} mode` };
}

// accepts ui.h (whose child type is DOM-specific) and the plain test double alike
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Make = (tag: "button" | "div", attrs: Record<string, unknown> | null, ...kids: any[]) => unknown;

/** What the profile menu has about the dark level. In Dark, the three side by side, from the lightest to the blackest, each in its own
 *  colours, the picked one checked (`from` is the button pressed). In Light, where a pick could not be seen, nothing at all; the level
 *  is still kept and comes back with Dark. */
export function levelChoice<N>(mk: Make, look: Look, onPick: (id: DarkLevel, from: Element) => void): N[] {
  if (look.mode === "light") return [];
  return [mk("div", { class: "menu-group" }, mk("div", { class: "menu-label", "aria-hidden": "true" }, "Dark level"), // the group has the name
    mk("div", { class: "level-row", role: "group", "aria-label": "Dark level" }, ...DARK_LEVELS.map((l) =>
      mk("button", { type: "button", class: "level-pick", role: "menuitemradio", "aria-checked": String(l.id === look.level), dataset: { level: l.id },
        style: `--own-canvas: ${l.canvas}; --own-ink: ${l.ink}`, onclick: (e: { currentTarget: Element }) => onPick(l.id, e.currentTarget) }, l.label)))) as N];
}
