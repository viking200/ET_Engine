// What clicking the CardLedger mark does once a profile is open. Pure decisions, so they are unit-tested without a DOM.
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

export const discardCopy = {
  title: "Discard unsaved changes?",
  body: "You have edits on this page that are not saved. Going to Overview will throw them away.",
  confirm: "Discard and go",
};
