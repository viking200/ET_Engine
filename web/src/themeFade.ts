// Light <-> Dark cross-fade. While a theme switch happens, <html> carries `theme-transitioning` so style.css fades
// surface colours over THEME_FADE_MS; the class is cleared after THEME_FADE_CLEAR_MS so ordinary hover/focus
// transitions stay snappy the rest of the time. Pure (root, timers and the reduced-motion flag are injected).

export const THEME_FADE_CLASS = "theme-transitioning";
/** Length of the colour/surface cross-fade (must match style.css). */
export const THEME_FADE_MS = 220;
/** When the class is removed again: just after the fade has finished. */
export const THEME_FADE_CLEAR_MS = 240;

export interface FadeRoot { classList: { add(c: string): void; remove(c: string): void } }
export interface FadeTimers { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void }

export function createThemeFader(root: () => FadeRoot, timers: FadeTimers, reducedMotion: () => boolean) {
  let handle: unknown = null;
  return {
    /** Run `apply` (which flips the theme) inside a fade window. Under reduced motion it just applies. */
    run(apply: () => void): void {
      if (handle !== null) { timers.clear(handle); handle = null; } // a quick second toggle restarts the window
      if (reducedMotion()) { root().classList.remove(THEME_FADE_CLASS); apply(); return; }
      root().classList.add(THEME_FADE_CLASS); // before the change, so the new colours transition rather than jump
      apply();
      handle = timers.set(() => { handle = null; root().classList.remove(THEME_FADE_CLASS); }, THEME_FADE_CLEAR_MS);
    },
  };
}
