// Light <-> Dark as a circle anchored on the theme toggle (View Transitions API), one direction each way:
// "contract" (Light -> Dark) puts the outgoing theme on top and closes it into the button, uncovering the new one;
// "expand" (Dark -> Light) puts the incoming theme on top and opens it out of the button across the viewport. The
// animations are in style.css. Without the API (or without a button position) the colour cross-fade of themeFade.ts
// is used; under reduced motion the theme just changes. Pure (document, fallback and the motion flag are injected).

export const THEME_REVEAL_CLASS = "theme-revealing";
export const THEME_EXPAND_CLASS = "theme-expanding";

export type RevealDirection = "contract" | "expand";

export interface Box { left: number; top: number; width: number; height: number }

export interface RevealDoc {
  startViewTransition?(update: () => void): { finished: Promise<unknown>; ready: Promise<unknown> };
  documentElement: { classList: { add(c: string): void; remove(c: string): void }; style: { setProperty(name: string, value: string): void } };
  viewport(): { w: number; h: number };
}

/** Centre of the toggle, and the radius that reaches the farthest corner of the viewport from there. */
export function revealCircle(box: Box, vw: number, vh: number): { x: number; y: number; r: number } {
  const x = box.left + box.width / 2, y = box.top + box.height / 2;
  return { x, y, r: Math.ceil(Math.hypot(Math.max(x, vw - x), Math.max(y, vh - y))) };
}

export function createThemeRevealer(doc: () => RevealDoc, fallback: (apply: () => void) => void, reducedMotion: () => boolean) {
  let latest = 0;
  return {
    /** Run `apply` (which flips the theme), animated from `anchor` in `direction` when the browser can. */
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
      const done = () => {
        if (seq === latest) { root.classList.remove(THEME_REVEAL_CLASS); root.classList.remove(THEME_EXPAND_CLASS); } // else a newer switch owns them
      };
      const vt = d.startViewTransition(apply);
      vt.ready.catch(() => undefined);  // skipped (hidden tab, a newer switch): the theme has still changed
      vt.finished.then(done, done);
    },
  };
}
