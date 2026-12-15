// The entry screen's opening: the CardLedger wordmark first appears large at the centre of the viewport, then glides
// up into its hero spot above the showcase while the showcase fades in. Pure helpers (geometry and the "once" rule);
// the animation itself is the `brand-settle` keyframes in style.css (transform and opacity only, ~2.1s, one
// cubic-bezier(0.16, 1, 0.3, 1) ease-out). It never blocks input.

/** Total length of the settle (must match style.css): calm enough that the motion is clearly readable. */
export const INTRO_MS = 2100;
/** The wordmark starts at most this much larger than its final size. */
export const INTRO_MAX_SCALE = 1.45;
/** Side margin kept free when the scaled wordmark is fitted to a narrow viewport. */
export const INTRO_SIDE_MARGIN = 16;

export interface Box { left: number; top: number; width: number; height: number }

/** Offset and scale that put the wordmark's centre at the viewport's centre (its start pose). The scale never makes
 *  it wider than the viewport minus the side margins, so nothing overflows at 375px. */
export function introStart(box: Box, viewport: { w: number; h: number }): { dx: number; dy: number; scale: number } {
  const fit = (viewport.w - 2 * INTRO_SIDE_MARGIN) / Math.max(box.width, 1);
  return {
    dx: viewport.w / 2 - (box.left + box.width / 2),
    dy: viewport.h / 2 - (box.top + box.height / 2),
    scale: Math.max(1, Math.min(INTRO_MAX_SCALE, fit)),
  };
}

/** The opening plays once: on the first screen shown after the page loads, and only when that screen is the
 *  profile entry screen and the user has not asked for reduced motion. Later entry renders (after Forget or Delete,
 *  a Retry, a name check) never replay it. */
export function createIntroGate() {
  let first = true;
  return {
    /** Call for every screen that is about to render; `isEntry` says whether it is the entry screen. */
    take(isEntry: boolean, reducedMotion: boolean): boolean {
      const play = first && isEntry && !reducedMotion;
      first = false;
      return play;
    },
  };
}
