// The one navigation panel of the workspace: the page links with the profile at its foot. On a wide window it is docked at
// the left as a rail, with labels or as icons only (remembered in this browser). On a narrower one it is a drawer over the
// page, closed until it is asked for. This file decides which it is and what each control does; main.ts draws it. No DOM.
import { browserStore, type KeyValueStore } from "./dismissals";

/** From this width on the rail is docked (style.css has the same query). The pages lay themselves out by the width of the
 *  window, and their widest layout starts at 1000px: with the rail open beside it, a page still has that much. */
export const DOCK_QUERY = "(min-width: 1240px)";
export const RAIL_KEY = "cc.rail";

export interface NavState {
  docked: boolean;
  /** Docked, icons only. */
  slim: boolean;
  /** The drawer is over the page. Never while docked. */
  open: boolean;
}

export interface NavDeps {
  docked(): boolean;
  /** A dialog is in front (one opened from the profile menu, say): Escape is for that one. */
  dialogOpen(): boolean;
  paint(state: NavState): void;
  /** The page behind the drawer: held still and out of reach, or given back. */
  hold(on: boolean): void;
  focusInside(): void;
  focusOpener(): void;
}

export function createShellNav(d: NavDeps, store: KeyValueStore = browserStore) {
  let slim = store.getItem(RAIL_KEY) === "slim", open = false;
  const state = (): NavState => { const docked = d.docked(); return { docked, slim: docked && slim, open: !docked && open }; };
  const paint = (): void => d.paint(state());

  /** `refocus`: give the focus back to the button that opens it. */
  function close(refocus = true): void {
    if (!open) return;
    open = false;
    d.hold(false); // first, or the button could not take the focus
    paint();
    if (refocus) d.focusOpener();
  }

  return {
    state,
    paint,
    close,
    show(): void {
      if (open || d.docked()) return;
      open = true;
      d.hold(true);
      paint();
      d.focusInside();
    },
    /** The rail's own button: labels or icons only. */
    toggleRail(): void {
      if (!d.docked()) return;
      slim = !slim;
      paint();
      try { if (slim) store.setItem(RAIL_KEY, "slim"); else store.removeItem(RAIL_KEY); } catch { /* for this visit only */ }
    },
    /** True when Escape closed the drawer. */
    escape(): boolean {
      if (!open || d.dialogOpen()) return false;
      close();
      return true;
    },
    /** The window became wide or narrow. A drawer that is open ends there, whichever way it goes. */
    modeChanged(): void { if (open) close(false); else paint(); },
    /** The workspace goes away (another profile, the entry screen): nothing of the page stays held. */
    end(): void { if (open) { open = false; d.hold(false); } },
  };
}

const icon = (body: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;

/** 24x24 line icons in `currentColor`, one per page link, by its route. */
export const NAV_ICONS: Record<string, string> = {
  overview: icon('<rect x="3.5" y="3.5" width="7" height="8.5" rx="1.8"/><rect x="13.5" y="3.5" width="7" height="5" rx="1.8"/><rect x="3.5" y="15.5" width="7" height="5" rx="1.8"/><rect x="13.5" y="12" width="7" height="8.5" rx="1.8"/>'),
  transactions: icon('<path d="M4 8.5h14.5M15 5l3.5 3.5L15 12M20 15.5H5.5M9 12l-3.5 3.5L9 19"/>'),
  rewards: icon('<path d="M12 3.8l2.5 5.1 5.6.8-4.05 3.95.95 5.55L12 16.6l-5 2.6.95-5.55L3.9 9.7l5.6-.8z"/>'),
  budget: icon('<path d="M12 3.5a8.5 8.5 0 1 0 8.5 8.5H12z"/><path d="M15.8 3.8a8.5 8.5 0 0 1 4.4 4.4h-4.4z"/>'),
  setup: icon('<path d="M4 7.5h8.5M17.5 7.5H20M4 16.5h2.5M11.5 16.5H20"/><circle cx="15" cy="7.5" r="2.5"/><circle cx="9" cy="16.5" r="2.5"/>'),
  health: icon('<path d="M12 3.5l7.5 2.8v5.4c0 4.3-3 7.5-7.5 8.8-4.5-1.3-7.5-4.5-7.5-8.8V6.3z"/><path d="M7.8 12h2.2l1.3-2.8 1.8 5.2L14.4 12h1.8"/>'),
};
/** Help is no page: a button at the foot, over the profile. */
export const HELP_ICON = icon('<circle cx="12" cy="12" r="8.5"/><path d="M9.5 9.6a2.6 2.6 0 1 1 3.8 2.3c-.85.45-1.3 1-1.3 1.95"/><path d="M12 16.6v.05"/>');
export const MENU_ICON = icon('<path d="M4 7h16M4 12h16M4 17h16"/>');
export const CLOSE_ICON = icon('<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>');
/** A panel with its left part marked, and an arrow that points the way the panel will go (turned round while slim). */
export const RAIL_ICON = icon('<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M9 4.5v15"/><path class="rail-arrow" d="M16 9.5L13.5 12l2.5 2.5"/>');
