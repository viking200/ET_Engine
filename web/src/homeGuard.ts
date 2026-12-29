// What clicking the CardLedger mark does once a profile is open, and what any other way to another page does while something is typed
// on this one (`createLeaveGuard`). Pure decisions, so they are unit-tested without a DOM. The mark:
//   - A modal or confirmation dialog is open: do nothing (the dialog owns the screen; no stale backdrop is left).
//   - The current page has unsaved form edits: ask before discarding them.
//   - Otherwise go to Overview (or just scroll to the top when already there).

export type HomeAction = "ignore" | "confirm" | "go" | "top";

export function homeAction(s: { dialogOpen: boolean; dirty: boolean; onOverview: boolean }): HomeAction {
  if (s.dialogOpen) return "ignore";
  if (s.dirty) return "confirm";
  return s.onOverview ? "top" : "go";
}

/** A click that should keep its browser meaning (open in a new tab / window, middle click). */
export function isModifiedClick(e: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }): boolean {
  return e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;
}

/** Tracks whether the user has edited a form on the current page. Only trusted (real user) input and change events
 *  inside a form or the CSV import panel count: values the page fills in itself never mark it dirty. It is reset
 *  whenever a page is (re)rendered. */
export function createDirtyTracker() {
  let dirty = false;
  return {
    /** `inEditableArea`: the event's target sits inside a `form` or the import panel of the page. */
    note(event: { isTrusted: boolean }, inEditableArea: boolean): void {
      if (event.isTrusted && inEditableArea) dirty = true;
    },
    reset(): void { dirty = false; },
    isDirty: (): boolean => dirty,
  };
}

export interface ClickLike {
  button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean;
  preventDefault(): void;
}

/** Everything the click handler touches, injected so the whole flow is testable without a DOM. */
export interface HomeDeps {
  dialogOpen(): boolean;
  dirty(): boolean;
  onOverview(): boolean;
  /** Navigate to Overview. */
  go(): void;
  /** Already on Overview: just scroll to the top. */
  top(): void;
  /** Show the discard prompt; resolves true when the user chooses to discard. */
  confirmDiscard(): Promise<boolean>;
  /** Forget the page's unsaved-edit state (after the user chose to discard). */
  resetDirty(): void;
}

/** The click handler of the CardLedger link. It is a real link, so a modified click (new tab / window) is left to the
 *  browser; every other click is handled here, with the dialog and unsaved-edit guards of `homeAction`. */
export function createHomeClick(d: HomeDeps): (e: ClickLike) => void {
  return (e) => {
    if (isModifiedClick(e)) return;
    e.preventDefault();
    const action = homeAction({ dialogOpen: d.dialogOpen(), dirty: d.dirty(), onOverview: d.onOverview() });
    if (action === "go") d.go();
    else if (action === "top") d.top();
    else if (action === "confirm") {
      void d.confirmDiscard().then((ok) => {
        if (!ok) return;
        d.resetDirty();
        if (d.onOverview()) d.top(); else d.go();
      });
    }
    // "ignore": a dialog is open and owns the screen; nothing navigates and there is nothing to tear down
  };
}

/** `to`: the page someone is on the way to, by its name. */
export const leaveCopy = (to: string) => ({
  title: "Discard unsaved changes?",
  body: `You have edits on this page that are not saved. Going to ${to} will throw them away.`,
  confirm: "Discard and go",
});
export const discardCopy = leaveCopy("Overview");

/** Deleting a transaction draws its page anew, with empty forms. */
export const deleteDiscards = {
  title: "Discard unsaved changes?",
  body: "You have edits on this page that are not saved. Deleting a transaction draws the page anew, which throws them away.",
  confirm: "Discard and delete",
};

// --- every other way to another page: the panel's links, a button that leads on, Back and Forward ---
/** Everything the guard touches, injected as above. */
export interface LeaveDeps {
  /** The number that this entry of the browser's history was given; null for one that has none yet. */
  place(): number | null;
  number(n: number): void;
  /** Goes so many entries through the history. The address changes a moment later and is heard of like any other change. */
  go(by: number): void;
  /** The name of the page the address stands for. */
  page(): string;
  dialogOpen(): boolean;
  dirty(): boolean;
  confirmDiscard(to: string): Promise<boolean>;
  resetDirty(): void;
  /** Draws the page the address stands for. */
  leave(): void;
}

/** What to do when the address has changed. The browser tells of it afterwards and cannot be held back, so with unsaved edits the way is
 *  gone back at once, while the page itself stays as it is; then it is asked, and on a yes gone again. The entries are numbered, because
 *  the browser does not say whether it went back or on. Nothing is added to the history or taken from it. */
export function createLeaveGuard(d: LeaveDeps): () => void {
  const first = d.place();
  let at = first ?? 0; // the entry of the page that is on screen
  let wanted: { place: number; page: string } | null = null; // where someone was going when they were taken back
  if (first === null) d.number(at);
  return () => {
    const found = d.place(), now = found ?? at + 1; // one without a number is new: a link was followed, and it comes right after this one
    if (found === null) d.number(now);
    // unless it is from before entries were numbered: then the way back led further away. That is not tried twice
    const lost = found === null && wanted !== null;
    if (now === at) {
      const to = wanted;
      wanted = null;
      if (!to || d.dialogOpen()) return; // a dialog owns the screen, also the question itself: no second one on top of it
      void d.confirmDiscard(to.page).then((ok) => {
        if (!ok) return;
        d.resetDirty();
        d.go(to.place - at);
      });
    } else if (d.dirty() && !lost) {
      wanted = { place: now, page: d.page() };
      d.go(at - now);
    } else {
      wanted = null;
      at = now;
      d.leave();
    }
  };
}
