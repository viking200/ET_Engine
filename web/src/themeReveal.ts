// From one theme to another as a circle anchored on the button pressed (View Transitions API), one direction each way:
// "contract" (to a darker theme) puts the outgoing theme on top and closes it into the button, uncovering the new one;
// "expand" (to a brighter one) puts the incoming theme on top and opens it out of the button across the viewport. The
// animations are in style.css. Without the API (or without a button position) the colour cross-fade of themeFade.ts
// is used; under reduced motion the theme just changes. While the circle moves, the page under it takes no clicks: one
// that comes then, or begins then, ends the animation and goes on to what it was meant for, so that quick presses all count. Pure
// (document, fallback and the motion flag are injected).

export const THEME_REVEAL_CLASS = "theme-revealing";
export const THEME_EXPAND_CLASS = "theme-expanding";

export type RevealDirection = "contract" | "expand";

export interface Box { left: number; top: number; width: number; height: number }

export interface RevealDoc {
  startViewTransition?(update: () => void): { finished: Promise<unknown>; ready: Promise<unknown>; skipTransition(): void };
  documentElement: { classList: { add(c: string): void; remove(c: string): void }; style: { setProperty(name: string, value: string): void } };
  viewport(): { w: number; h: number };
  /** Hands each click that the animation took on to what it was meant for, after `skip`, until the function returned is called. */
  handOn?(skip: () => void): () => void;
}

/** Centre of the toggle, and the radius that reaches the farthest corner of the viewport from there. */
export function revealCircle(box: Box, vw: number, vh: number): { x: number; y: number; r: number } {
  const x = box.left + box.width / 2, y = box.top + box.height / 2;
  return { x, y, r: Math.ceil(Math.hypot(Math.max(x, vw - x), Math.max(y, vh - y))) };
}

export function createThemeRevealer(doc: () => RevealDoc, fallback: (apply: () => void) => void, reducedMotion: () => boolean) {
  let latest = 0, newest: { skipTransition(): void } | null = null;
  return {
    /** Run `apply` (which changes the theme), animated from `anchor` in `direction` when the browser can. */
    run(apply: () => void, anchor?: Box, direction: RevealDirection = "contract"): void {
      const d = doc();
      if (!anchor || !d.startViewTransition || reducedMotion()) { fallback(apply); return; }
      const root = d.documentElement, { w, h } = d.viewport(), c = revealCircle(anchor, w, h);
      root.style.setProperty("--theme-x", `${c.x}px`);
      root.style.setProperty("--theme-y", `${c.y}px`);
      root.style.setProperty("--theme-r", `${c.r}px`);
      root.classList.add(THEME_REVEAL_CLASS);
      if (direction === "expand") root.classList.add(THEME_EXPAND_CLASS); else root.classList.remove(THEME_EXPAND_CLASS);
      const seq = ++latest;
      const vt = newest = d.startViewTransition(apply);
      const stop = d.handOn?.(() => newest!.skipTransition()); // not `vt`: a slow browser may still be done with this one when a click comes to the next
      const done = () => {
        stop?.();
        if (seq === latest) { root.classList.remove(THEME_REVEAL_CLASS); root.classList.remove(THEME_EXPAND_CLASS); } // else a newer switch owns them
      };
      vt.ready.catch(() => undefined);  // skipped (hidden tab, a newer switch): the theme has still changed
      vt.finished.then(done, done);
    },
  };
}
