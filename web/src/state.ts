import type { ToastNote } from "./actionToast";
import { removeAvatar } from "./avatars";
import { forgetBudgetAlerts } from "./budgetAlerts";
import { removeSavedDraft } from "./budgetDraft";
import type { HealthReading } from "./healthCard";
import type { Drawing } from "./pageReads";
import { forgetShape, type Shape } from "./pageShape";
import { forgetDismissals } from "./healthWarnings";
import { forgetOverviewAlerts } from "./overviewAlerts";
import { profileKey } from "./profiles";
import { createThemeFader } from "./themeFade";
import { type Box, createThemeRevealer } from "./themeReveal";
import { canvasOf, type DarkLevel, DEFAULT_LEVEL, isDarker, isDarkLevel, isMode, type Look, otherMode } from "./themes";
import { forgetTours } from "./tour";
import type { RunPayload, User } from "./types";

// Local-device users only (no passwords). The API has no "list users" route, so the registry of users known to
// this browser is kept in localStorage; every entry is verified against GET /users/{id} on load.
const USERS_KEY = "cc.users";
const ACTIVE_KEY = "cc.activeUser";
const THEME_KEY = "cc.theme", LEVEL_KEY = "cc.darkLevel";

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
    removeAvatar(id);  // and an avatar it may have picked when there were some
    forgetTours(id);  // and which tours it has had
    forgetShape(id);  // and how large its pages were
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
    handOn: (skip) => {
      const html = document.documentElement;
      /** Where a press began that the animation took. It may outlast the animation, and its click comes to <html> all the same. */
      let down: { x: number; y: number } | null = null, over = false;
      const under = (x: number, y: number): HTMLElement | null => {
        let el = document.elementFromPoint(x, y);
        while (el && !(el instanceof HTMLElement)) el = el.parentElement; // an icon has no click()
        return el;
      };
      const onDown = (e: MouseEvent): void => {
        if (over) end(); // the next one is an ordinary press again
        else down = e.target === html ? { x: e.clientX, y: e.clientY } : null;
      };
      const onClick = (e: MouseEvent): void => {
        const from = down;
        down = null;
        if (over) end();
        if (e.target !== html) return; // it did reach something
        e.stopImmediatePropagation(); // to nobody is it a click on the bare page
        skip();
        const ended = under(e.clientX, e.clientY);
        let meant = from ? under(from.x, from.y) : ended;
        while (meant && !meant.contains(ended)) meant = meant.parentElement; // let go elsewhere, it is a click on what holds both, as always
        if (meant && meant !== html) meant.click();
      };
      const end = (): void => { document.removeEventListener("pointerdown", onDown, true); document.removeEventListener("click", onClick, true); };
      document.addEventListener("pointerdown", onDown, true);
      document.addEventListener("click", onClick, true);
      return () => { over = true; if (!down) end(); };
    },
  }),
  (apply) => fader.run(apply),
  reducedMotion,
);

/** The look a switch still in flight will land on (the page is not repainted until its snapshot is taken). */
let pending: Look | null = null;
const watchers = new Set<(on: Look) => void>();

/** Change to `to` around `anchor` (the button pressed) where the browser can: to a darker look the old one closes into it, to a
 *  brighter one the new one opens out of it. Else they cross-fade, and under reduced motion it just changes. */
function change(to: Look, anchor?: Box): void {
  const from = pending ?? theme.get();
  if (to.mode === from.mode && to.level === from.level) return;
  pending = to;
  const land = (): void => { if (pending) theme.set(pending); pending = null; }; // the newest, whichever switch lands first
  if (from.mode === "light" && to.mode === "light") land(); // nothing to be seen of it yet
  else revealer.run(land, anchor, isDarker(to, from) ? "contract" : "expand");
}

/** The look of the page (themes.ts): `data-theme` and `data-dark` on <html>, which style.css goes by, the colour of the browser's
 *  own bar, and what this browser remembers. */
export const theme = {
  get(): Look {
    const { theme: mode, dark } = document.documentElement.dataset;
    return { mode: isMode(mode) ? mode : "light", level: isDarkLevel(dark) ? dark : DEFAULT_LEVEL };
  },
  set(look: Look): void {
    Object.assign(document.documentElement.dataset, { theme: look.mode, dark: look.level });
    document.getElementById("theme-color-meta")?.setAttribute("content", canvasOf(look));
    try { localStorage.setItem(THEME_KEY, look.mode); localStorage.setItem(LEVEL_KEY, look.level); } catch { /* storage unavailable: it still applies for this session */ }
    for (const tell of [...watchers]) tell(look);
  },
  /** Light to Dark and back, for the button in the top bar only. Dark comes back at the level it had. */
  toggle(anchor?: Box): void { const now = pending ?? theme.get(); change({ ...now, mode: otherMode(now.mode) }, anchor); },
  /** How dark Dark is. In Light it is kept for later, and the mode stays. */
  setLevel(level: DarkLevel, anchor?: Box): void { change({ ...(pending ?? theme.get()), level }, anchor); },
  /** `tell` hears of every change as soon as it is on the page, until the function returned is called. */
  watch(tell: (on: Look) => void): () => void { watchers.add(tell); return () => { watchers.delete(tell); }; },
};

/** What the frame of a page receives: all that is there before the server has said anything. */
export interface FrameCtx {
  user: User;
  /** Draws the page anew from the server, where it is, with the warnings and the card (after any write). */
  refresh(): Promise<void>;
  /** What a page wants to find again when it is drawn again, for as long as it is not left. */
  desk: Map<string, unknown>;
  /** How large the pages of this profile were when they were last drawn. */
  shape: Shape;
  /** Toast the result of the run a write triggered (with any remark about the write), then refresh. */
  afterWrite(what: string, run: RunPayload | null | undefined, note?: ToastNote | null): Promise<void>;
  go(tab: string): void;
}

/** What every page receives, for one drawing of it. */
export interface Ctx extends FrameCtx, Pick<Drawing, "read" | "confirmed"> {
  /** A part of the page that comes after the page itself. What stands under the page waits for it, and a page that is drawn anew is not
   *  put up without it. */
  later(part: Promise<unknown>): void;
  /** How the checks stand: the one reading that everything drawn with this page shares (healthCard.ts). Never rejects. */
  health(): Promise<HealthReading>;
}
