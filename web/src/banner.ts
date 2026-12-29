// The single foreground banner: at most one validation / warning / acknowledgement shows at a time, and a new one
// replaces whatever is up. Pure (the DOM work and the timers are injected); ui.ts supplies them.
import type { ToastSpec } from "./actionToast";

/** How long a dismissed banner takes to slide out before it is removed (must match .toast in style.css). */
export const BANNER_LEAVE_MS = 180;

export interface BannerView<E> {
  /** Build and show the banner; its own dismiss button calls `dismiss` with the element returned here. */
  mount(spec: ToastSpec, dismiss: (el: E) => void, inTurn: boolean): E;
  /** Take the element out of view and remove it. */
  retire(el: E): void;
  /** How long one on its way out can still be seen; 0 when nothing moves (reduced motion). */
  exitMs?(): number;
}
export interface BannerTimers { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void }

export function createBannerSlot<E>(view: BannerView<E>, timers: BannerTimers) {
  let current: E | null = null;
  let timer: unknown = null;
  let leaving: unknown = null; // set while one is on its way out
  let next: (() => void) | null = null; // what comes up when it is gone
  const drop = (): void => {
    if (timer !== null) { timers.clear(timer); timer = null; }
    if (current === null) return;
    view.retire(current);
    current = null;
    if (leaving !== null) timers.clear(leaving);
    const ms = view.exitMs?.() ?? 0;
    leaving = ms > 0 ? timers.set(() => { leaving = null; const up = next; next = null; up?.(); }, ms) : null;
  };
  const dismiss = (el: E): void => { if (el === current) drop(); };  // a banner already replaced is gone already
  return {
    /** Replaces what is up: at once, or `inTurn`, when the old one has finished leaving. Of several that come while it
     *  leaves, only the last is shown: there is one place, and no queue. */
    show(spec: ToastSpec, inTurn = false): void {
      drop();
      const up = (): void => {
        const el = view.mount(spec, dismiss, inTurn);
        current = el;
        if (spec.ms && spec.ms > 0) timer = timers.set(() => { timer = null; dismiss(el); }, spec.ms);
      };
      next = inTurn && leaving !== null ? up : null;
      if (!next) up();
    },
  };
}
