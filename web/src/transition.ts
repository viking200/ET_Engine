// Full-screen transition greetings (floating text on an opaque canvas, no box): "Welcome, <name>" (login / create /
// switch), "Closed <name>" (Forget: the session is closed, the data kept) and "<name> removed forever" (Delete: a
// permanent wipe, styled with more weight). Pure and DOM-free: the view and the timers are injected, so the supersede
// / no-collision rules are unit-tested. There is ONE message slot: showing a new transition replaces the current one
// and cancels its timer, so two messages can never be visible (or share a timer) at once. No internal ids are shown.

/** Closed set of transitions; the message text is chosen only through `transitionMessage`. */
export type TransitionKind = "welcome" | "forget" | "delete";
export const TRANSITION_KINDS: readonly TransitionKind[] = ["welcome", "forget", "delete"];

/** How long a transition stays up unless dismissed first (click anywhere / Escape): long enough to read and to
 *  skip deliberately. Nothing waits for it: the app keeps loading behind the message. */
export const TRANSITION_MS = 2400;

/** The quiet prompt shown under every greeting. */
export const TRANSITION_HINT = "Click or press Esc to skip";

/** Keys that skip a greeting (a click anywhere does too). Deliberately only Escape: Enter / Space / Tab keep their
 *  normal meaning. */
export const isSkipKey = (key: string): boolean => key === "Escape";

export function transitionMessage(kind: TransitionKind, name: string): string {
  const n = name.trim();
  switch (kind) {
    case "welcome": return `Welcome, ${n}`;
    case "forget": return `Closed ${n}`;
    case "delete": return `${n} removed forever`;
  }
}

export interface TransitionView {
  /** Show (or replace) the single message. */
  show(kind: TransitionKind, message: string): void;
  /** Take the message away. */
  hide(): void;
}
export interface TransitionTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}
export interface Transitions {
  show(kind: TransitionKind, name: string): void;
  dismiss(): void;
  current(): { kind: TransitionKind; message: string } | null;
}

export function createTransitions(view: TransitionView, timers: TransitionTimers, holdMs: number = TRANSITION_MS): Transitions {
  let cur: { kind: TransitionKind; message: string } | null = null;
  let handle: unknown = null;
  let gen = 0; // a timer that fires for a superseded transition does nothing

  const clearTimer = () => { if (handle !== null) { timers.clear(handle); handle = null; } };
  function dismiss(): void {
    clearTimer();
    if (!cur) return;
    cur = null;
    view.hide();
  }
  return {
    show(kind, name) {
      clearTimer();
      const mine = ++gen;
      cur = { kind, message: transitionMessage(kind, name) };
      view.show(cur.kind, cur.message);
      handle = timers.set(() => { if (mine === gen) { handle = null; dismiss(); } }, holdMs);
    },
    dismiss,
    current: () => cur,
  };
}
