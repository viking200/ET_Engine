// The single foreground banner: at most one validation / warning / acknowledgement shows at a time, and a new one
// replaces whatever is up. Pure (the DOM work and the timers are injected); ui.ts supplies them.
import type { ToastSpec } from "./actionToast";

/** How long a dismissed banner takes to slide out before it is removed (must match .toast in style.css). */
export const BANNER_LEAVE_MS = 180;

export interface BannerView<E> {
  /** Build and show the banner; its own dismiss button calls `dismiss` with the element returned here. */
  mount(spec: ToastSpec, dismiss: (el: E) => void): E;
  /** Take the element out of view and remove it. */
  retire(el: E): void;
}
export interface BannerTimers { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void }

export function createBannerSlot<E>(view: BannerView<E>, timers: BannerTimers) {
  let current: E | null = null;
  let timer: unknown = null;
  const drop = (): void => {
    if (timer !== null) { timers.clear(timer); timer = null; }
    if (current !== null) { view.retire(current); current = null; }
  };
  const dismiss = (el: E): void => { if (el === current) drop(); };  // a banner already replaced is gone already
  return {
    show(spec: ToastSpec): void {
      drop();
      const el = view.mount(spec, dismiss);
      current = el;
      if (spec.ms && spec.ms > 0) timer = timers.set(() => { timer = null; dismiss(el); }, spec.ms);
    },
  };
}
