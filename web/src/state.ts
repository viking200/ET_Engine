import { profileKey } from "./profiles";
import { createThemeFader } from "./themeFade";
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
  },
  activeId: (): string | null => localStorage.getItem(ACTIVE_KEY),
  setActive(id: string): void { localStorage.setItem(ACTIVE_KEY, id); },
  /** Log out of the active profile on this browser (the profile stays in the list). */
  clearActive(): void { localStorage.removeItem(ACTIVE_KEY); },
};

const fader = createThemeFader(
  () => document.documentElement,
  { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) },
  () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches,
);

export type Theme = "light" | "dark";
export const theme = {
  get: (): Theme => (document.documentElement.dataset.theme === "dark" ? "dark" : "light"),
  set(t: Theme): void {
    document.documentElement.dataset.theme = t;
    const meta = document.getElementById("theme-color-meta");
    if (meta) meta.setAttribute("content", t === "dark" ? "#0b0f19" : "#f4f6f9"); // --bg of each theme
    try { localStorage.setItem(THEME_KEY, t); } catch { /* storage unavailable: theme still applies for this session */ }
  },
  /** Flip the theme with a short colour cross-fade (none under reduced motion). */
  toggle(): Theme { const n = theme.get() === "dark" ? "light" : "dark"; fader.run(() => theme.set(n)); return n; },
};

/** What every page receives. */
export interface Ctx {
  user: User;
  /** Re-fetch banner + the current page (after any write). */
  refresh(): Promise<void>;
  /** Toast the result of the run a write triggered, then refresh. */
  afterWrite(what: string, run: RunPayload | null | undefined): Promise<void>;
  go(tab: string): void;
}
