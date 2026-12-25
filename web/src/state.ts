import type { ToastNote } from "./actionToast";
import { forgetBudgetAlerts } from "./budgetAlerts";
import { removeSavedDraft } from "./budgetDraft";
import { forgetDismissals } from "./healthWarnings";
import { forgetOverviewAlerts } from "./overviewAlerts";
import { profileKey } from "./profiles";
import { createThemeFader } from "./themeFade";
import { type Box, createThemeRevealer } from "./themeReveal";
import type { RunPayload, User } from "./types";

// Local-device users only (no passwords). The API has no "list users" route, so the registry of users known to
// this browser is kept in localStorage; every entry is verified against GET /users/{id} on load.
const USERS_KEY = "cc.users";
const ACTIVE_KEY = "cc.activeUser";
const THEME_KEY = "cc.theme";

function read<T>(key: string, fallback: T): T {
  try { const s = localStorage.getItem(key); return s ? (JSON.parse(s) as T) : fallback; } catch { return fallback; }
}

export const users = {
  all: (): User[] => read<User[]>(USERS_KEY, []),
  save(list: User[]): void { localStorage.setItem(USERS_KEY, JSON.stringify(list)); },
  /** Add or refresh `u`; any other entry with the same (case/whitespace-insensitive) name is replaced. */
  add(u: User): void {
    const key = profileKey(u.display_name);
    const list = users.all().filter((x) => x.user_id !== u.user_id && profileKey(x.display_name) !== key);
    list.push({ user_id: u.user_id, display_name: u.display_name.trim() });
    users.save(list);
  },
  remove(id: string): void {
    users.save(users.all().filter((x) => x.user_id !== id));
    if (users.activeId() === id) localStorage.removeItem(ACTIVE_KEY);
    forgetDismissals(id);  // what the profile had dismissed in System Health goes with it
    removeSavedDraft(id);  // and its Budget Plotter draft
    forgetBudgetAlerts(id);  // with its "Notify me" choice and what was sent
    forgetOverviewAlerts(id);  // and Overview's
  },
  activeId: (): string | null => localStorage.getItem(ACTIVE_KEY),
  setActive(id: string): void { localStorage.setItem(ACTIVE_KEY, id); },
  /** Log out of the active profile on this browser (the profile stays in the list). */
  clearActive(): void { localStorage.removeItem(ACTIVE_KEY); },
};

const reducedMotion = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

const fader = createThemeFader(
  () => document.documentElement,
  { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) },
  reducedMotion,
);

const revealer = createThemeRevealer(
  () => ({
    // bound here: startViewTransition must be called on the document
    startViewTransition: typeof document.startViewTransition === "function" ? (cb) => document.startViewTransition(cb) : undefined,
    documentElement: document.documentElement,
    viewport: () => ({ w: window.innerWidth, h: window.innerHeight }),
  }),
  (apply) => fader.run(apply),
  reducedMotion,
);

export type Theme = "light" | "dark";
/** The theme a switch still in flight will land on (the page is not repainted until its snapshot is taken). */
let pending: Theme | null = null;
export const theme = {
  get: (): Theme => (document.documentElement.dataset.theme === "dark" ? "dark" : "light"),
  set(t: Theme): void {
    document.documentElement.dataset.theme = t;
    const meta = document.getElementById("theme-color-meta");
    if (meta) meta.setAttribute("content", t === "dark" ? "#0b0f19" : "#f4f6f9"); // --bg of each theme
    try { localStorage.setItem(THEME_KEY, t); } catch { /* storage unavailable: theme still applies for this session */ }
  },
  /** Flip the theme around `anchor` (the toggle) where the browser can (to Dark the old theme closes into it, to
   *  Light the new one opens out of it), else cross-fading (neither under reduced motion). `applied` runs as soon as
   *  the new theme is on the page. */
  toggle(anchor?: Box, applied?: () => void): Theme {
    const n: Theme = (pending ?? theme.get()) === "dark" ? "light" : "dark";
    pending = n;
    revealer.run(() => { theme.set(n); if (pending === n) pending = null; applied?.(); }, anchor, n === "light" ? "expand" : "contract");
    return n;
  },
};

/** What every page receives. */
export interface Ctx {
  user: User;
  /** Re-fetch banner + the current page (after any write). */
  refresh(): Promise<void>;
  /** Toast the result of the run a write triggered (with any remark about the write), then refresh. */
  afterWrite(what: string, run: RunPayload | null | undefined, note?: ToastNote | null): Promise<void>;
  go(tab: string): void;
}
