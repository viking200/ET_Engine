import { forgetBudgetAlerts } from "./budgetAlerts";
import { removeSavedDraft } from "./budgetDraft";
import { showDqBanner } from "./dqBanner";
import { plainCheck, SEVERITY_LABEL } from "./healthText";
import { activeWarningCount, forgetDismissals } from "./healthWarnings";
import { BRAND_FIRST, BRAND_SECOND, CARD_MOTIF_SVG, ENTRY_FEATURES, ENTRY_TAGLINE, FEATURE_ICONS } from "./entry";
import { createIntroGate, introStart } from "./entryIntro";
import { createDirtyTracker, createHomeClick, discardCopy } from "./homeGuard";
import { menuLeft } from "./menuPosition";
import { forgetOverviewAlerts } from "./overviewAlerts";
import { deletePanel, deleteProfile, forgetPanel, forgetProfile } from "./profileActions";
import {
  dedupeProfiles, duplicateWarning, findProfileByName, renameConflict, renameTakenMessage, takenProfile,
} from "./profiles";
import "./style.css";
import { ApiError, api, describeError, isPublicDemo } from "./api";
import { renderBudget } from "./pages/budget";
import { renderDq } from "./pages/dq";
import { renderOverview } from "./pages/overview";
import { renderQuarantine } from "./pages/quarantine";
import { renderRewards } from "./pages/rewards";
import { renderSetup } from "./pages/setup";
import { renderTransactions } from "./pages/transactions";
import { QUARANTINE_ROUTE } from "./quarantineView";
import { type Ctx, theme, users } from "./state";
import type { DqResult, Envelope, User } from "./types";
import { busy, confirmDialog, field, h, openModal, showTransition, textInput, toast, toastError, toastRun } from "./ui";

type Page = (c: Ctx) => Promise<HTMLElement>;

/** The home view: where the CardLedger mark goes. */
const HOME = "overview";

/** The primary tabs shown in the main nav. Budget Plotter is the fifth, added to the original four (HANDOFF_STATE.md). */
const TABS: [string, string, Page][] = [
  ["overview", "Overview", renderOverview],
  ["transactions", "Transactions", renderTransactions],
  ["rewards", "Rewards", renderRewards],
  ["budget", "Budget Plotter", renderBudget],
  ["setup", "Setup", renderSetup],
];
/** Pages reachable by route but not in the main nav (System Health opens from the footer, Quarantine from there). */
const HEALTH = "health";
const ROUTES: Record<string, Page> = { ...Object.fromEntries(TABS.map(([k, , r]) => [k, r])), [HEALTH]: renderDq, dq: renderDq,
  [QUARANTINE_ROUTE]: renderQuarantine };

const app = document.getElementById("app")!;
let renderToken = 0; // drops results of superseded renders (fast tab / user switching)

const currentRoute = (): string => {
  const t = location.hash.replace(/^#\/?/, "");
  return t in ROUTES ? (t === "dq" ? HEALTH : t) : "overview";
};

/** The profile just logged into / created / switched to. `boot()` shows "Welcome <name>" for it once that profile
 *  is confirmed to exist and its shell is about to mount (so a profile deleted elsewhere is never welcomed, and a
 *  plain page reload shows nothing). */
let pendingGreeting: string | null = null;

// --- registration / switching ---------------------------------------------------------------------
function registerForm(onDone: (u: User) => void, close?: () => void): HTMLElement {
  const f = h("form", { class: "form" });
  const name = textInput("display_name", "", { required: true, maxLength: 120, placeholder: "e.g. Personal or Demo Ledger" });
  const warnHost = h("div", { class: "inline-warn-host", "aria-live": "polite" });
  const useExisting = (u: User) => { close?.(); switchTo(u); };
  const warn = (existing: User) => warnHost.replaceChildren(duplicateWarning<HTMLElement>(h, existing, useExisting));
  name.addEventListener("input", () => warnHost.replaceChildren());
  f.append(field("Your name", name, "Stored on this device's database only — no password, no remote login."), warnHost,
    h("div", { class: "row end" },
      close ? h("button", { type: "button", class: "btn", onclick: close }, "Cancel") : null,
      h("button", { type: "submit", class: "btn primary" }, "Create profile")));
  f.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const typed = name.value.trim();
    // Duplicate (case/whitespace-insensitive) of a profile this device knows: stop before any request.
    const local = findProfileByName(users.all(), typed);
    if (local) { warn(local); name.focus(); return; }
    void busy(f.querySelector("button[type=submit]"), async () => {
      let u: User;
      try { u = await api.createUser(typed); } catch (e) {
        const existing = e instanceof ApiError ? takenProfile(e.status, e.detail) : null;
        if (!existing) throw e;
        warn(existing); name.focus(); return; // taken on the server (e.g. created on another device)
      }
      users.add(u); users.setActive(u.user_id);
      pendingGreeting = u.user_id;
      close?.();
      onDone(u);
    });
  });
  return f;
}

/** Make `u` the active profile (adding it to this device's list) and re-render. */
function switchTo(u: User): void {
  users.add(u); users.setActive(u.user_id);
  pendingGreeting = u.user_id;
  void boot();
}

async function verifyUsers(): Promise<User[]> {
  // Drop locally remembered users the database no longer knows (404). Network errors keep them.
  const keep: User[] = [], gone: string[] = [];
  for (const u of users.all()) {
    try { keep.push(await api.getUser(u.user_id)); } catch (e) {
      if (e instanceof ApiError && e.status === 404) gone.push(u.user_id); else keep.push(u);
    }
  }
  const active = users.activeId();
  // Names are refreshed from the server above; collapse same-name entries (the active profile wins).
  const clean = dedupeProfiles(keep, active);
  users.save(clean);
  // a profile the database no longer has keeps nothing here
  for (const id of gone) { forgetDismissals(id); removeSavedDraft(id); forgetBudgetAlerts(id); forgetOverviewAlerts(id); }
  if (active && !clean.some((u) => u.user_id === active)) localStorage.removeItem("cc.activeUser");
  return clean;
}

/** The Light/Dark switch. One button, used at the far right of both the entry screen's top strip and the workspace
 *  header, so it never moves. Below 480px only the glyph shows (see `.theme-word` in style.css). */
function themeButton(): HTMLElement {
  const next = () => (theme.get() === "dark" ? "Light" : "Dark");
  const glyph = h("span", { class: "theme-glyph", "aria-hidden": "true" });
  const word = h("span", { class: "theme-word" });
  const b = h("button", { type: "button", class: "btn ghost theme-toggle", onclick: () => theme.toggle(b.getBoundingClientRect(), sync) }, glyph, word);
  const sync = () => {
    glyph.textContent = theme.get() === "dark" ? "☀" : "☾";
    word.textContent = next();
    b.setAttribute("aria-label", `Switch to ${next()} theme`);
  };
  sync();
  return b;
}

/** The CardLedger wordmark: "Card" in the text colour, "Ledger" in the accent (see .wm-first / .wm-second). */
const wordmark = (): HTMLElement[] => [h("span", { class: "wm-first" }, BRAND_FIRST), h("span", { class: "wm-second" }, BRAND_SECOND)];

const introGate = createIntroGate();
const prefersReducedMotion = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Decorative inline SVG from a constant string in entry.ts (never user input). */
function svgArt(markup: string, cls: string): HTMLElement {
  const el = h("span", { class: cls, "aria-hidden": "true" });
  el.innerHTML = markup;
  return el;
}

function welcome(known: User[], apiError?: unknown): void {
  window.onhashchange = null; // no shell: nothing may re-render (or fetch) for a previous profile
  // Entry screen: a full-width top strip whose far right holds the theme toggle (the same spot as in the workspace
  // header), then, centred in the remaining viewport height: the CardLedger hero (wordmark + tagline) above a
  // showcase grid. The grid has the card motif and feature blocks on the left and the profile card on the right;
  // on narrow screens its areas stack as card, motif, features.
  const main = h("main", { class: "entry" },
    h("div", { class: "entry-top" }, themeButton()),
    h("div", { class: "entry-body" },
      h("div", { class: "entry-stage" },
        h("header", { class: "entry-hero" },
          h("h1", { class: "entry-brand" }, ...wordmark()),
          h("p", { class: "entry-tagline" }, ENTRY_TAGLINE)),
        h("div", { class: "entry-grid" },
          svgArt(CARD_MOTIF_SVG, "entry-motif"),
          h("ul", { class: "entry-features" }, ENTRY_FEATURES.map((f) =>
            h("li", { class: "feature" },
              svgArt(FEATURE_ICONS[f.icon], "feature-icon"),
              h("div", { class: "feature-body" }, h("strong", { class: "feature-title" }, f.title), h("p", { class: "feature-text" }, f.text))))),
          h("div", { class: "entry-card" },
            apiError ? h("div", { class: "banner error" }, h("strong", null, describeError(apiError).title), ...describeError(apiError).lines.map((l) => h("div", null, l)),
              h("button", { class: "btn sm", onclick: () => void boot() }, "Retry")) : null,
            h("section", { class: "panel" },
              h("h2", null, known.length ? "Choose a profile" : "Create your profile"),
              h("p", { class: "muted" }, "Track card spend, EMIs and rewards. Everything is stored locally and scoped to the profile you pick."),
              known.length ? h("div", { class: "stack tight" }, known.map((u) => h("button", { class: "btn block", onclick: () => switchTo(u) }, u.display_name))) : null,
              h("h3", null, known.length ? "Or create another profile" : "New profile"),
              registerForm(() => void boot())))))));
  app.replaceChildren(main);
  // The opening plays once per page load, on the first screen only: the wordmark starts big at the centre of the
  // viewport (measured here, before the animation class is on) and settles up into the hero spot.
  if (introGate.take(true, prefersReducedMotion())) {
    const brand = main.querySelector<HTMLElement>(".entry-brand")!;
    const hero = main.querySelector<HTMLElement>(".entry-hero")!;
    hero.style.animation = "none";  // measure the real layout spot, not the hero's own fade-in offset
    const s = introStart(brand.getBoundingClientRect(), { w: document.documentElement.clientWidth, h: window.innerHeight });
    brand.style.setProperty("--bx", `${s.dx}px`);
    brand.style.setProperty("--by", `${s.dy}px`);
    brand.style.setProperty("--bs", String(s.scale));
    main.classList.add("entry-intro-play"); // (this class stops the hero's own fade-in for good)
    hero.style.removeProperty("animation");
  }
}

// --- shell -----------------------------------------------------------------------------------------
/** `<username> ▾` menu: switch profile, add profile, rename, remove from this device. Opens on click only.
 *  `onRenamed` receives the server's updated profile after a successful rename. */
function userMenu(user: User, all: User[], onRenamed: (u: User) => void): HTMLElement {
  const wrap = h("div", { class: "menu" });
  const list = h("div", { class: "menu-list", role: "menu", hidden: true });
  // The name is truncated with an ellipsis in the header (the caret always shows); the menu lists it in full.
  const trigger = h("button", { class: "btn ghost menu-trigger", "aria-haspopup": "menu", "aria-expanded": "false" },
    h("span", { class: "menu-name" }, user.display_name), h("span", { class: "menu-caret", "aria-hidden": "true" }, "▾"));
  // Right-aligned with the trigger, but kept inside the viewport.
  const place = () => {
    list.style.left = "0px"; // measure from a position that does not depend on the previous one
    const left = menuLeft(trigger.getBoundingClientRect().right, list.offsetWidth, document.documentElement.clientWidth);
    list.style.left = `${left - wrap.getBoundingClientRect().left}px`;
  };
  const onResize = () => {
    if (!wrap.isConnected) { window.removeEventListener("resize", onResize); return; }
    if (!list.hidden) place();
  };
  window.addEventListener("resize", onResize);
  const setOpen = (open: boolean) => {
    list.hidden = !open;
    if (open) place();
    trigger.setAttribute("aria-expanded", String(open));
    if (open) (list.querySelector("button") as HTMLButtonElement | null)?.focus();
  };
  const onDoc = (e: Event) => {
    if (!wrap.isConnected) { document.removeEventListener("click", onDoc); return; }
    if (!wrap.contains(e.target as Node)) setOpen(false);
  };
  document.addEventListener("click", onDoc);
  const isOpen = () => trigger.getAttribute("aria-expanded") === "true";
  trigger.addEventListener("click", () => setOpen(!isOpen()));
  wrap.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "Escape" && isOpen()) { setOpen(false); trigger.focus(); }
  });
  const item = (label: string, onclick: () => void, cls = "") =>
    // the menu closes first and the focus goes to its trigger, so a dialog this opens hands the focus back there
    h("button", { class: `menu-item ${cls}`, role: "menuitem", onclick: () => { setOpen(false); trigger.focus(); onclick(); } }, label);

  const others = all.filter((u) => u.user_id !== user.user_id);
  list.append(
    h("div", { class: "menu-label" }, "Profiles"),
    h("div", { class: "menu-item current", "aria-current": "true" }, `✓ ${user.display_name}`),
    ...others.map((u) => item(u.display_name, () => switchTo(u))),
    h("hr", { class: "menu-sep" }),
    item("Add profile", () => openModal("Add profile", (close) => registerForm(() => void boot(), close))),
    item("Rename profile", () => openModal("Rename profile", (close) => renameForm(user, onRenamed, close))),
    h("hr", { class: "menu-sep" }),
    item("Forget profile", () => openForget(user)),
    item("Delete profile", () => openDelete(user), "danger"));
  wrap.append(trigger, list);
  return wrap;
}

// --- rename profile ----------------------------------------------------------------------------------
/** Edit the active profile's name. Only the `users` row changes server-side. Duplicates (trimmed, case-insensitive,
 *  other profiles only) are shown inline, from this device's list before any request and from a 409 afterwards. */
function renameForm(user: User, onRenamed: (u: User) => void, close: () => void): HTMLElement {
  const f = h("form", { class: "form" });
  const name = textInput("display_name", user.display_name, { required: true, maxLength: 120 });
  const warnHost = h("div", { class: "inline-warn-host", "aria-live": "polite" });
  const warn = (existing: User) => {
    warnHost.replaceChildren(h("div", { class: "inline-warn", role: "alert" }, h("span", null, renameTakenMessage(existing))));
    name.setAttribute("aria-invalid", "true");
    name.focus();
  };
  name.addEventListener("input", () => { warnHost.replaceChildren(); name.removeAttribute("aria-invalid"); });
  f.append(field("Profile name", name), warnHost,
    h("div", { class: "row end" },
      h("button", { type: "button", class: "btn", onclick: close }, "Cancel"),
      h("button", { type: "submit", class: "btn primary" }, "Save name")));
  f.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const typed = name.value.trim();
    if (typed === user.display_name) { close(); return; }  // nothing changed
    const clash = renameConflict(users.all(), user.user_id, typed);
    if (clash) { warn(clash); return; }
    void busy(f.querySelector("button[type=submit]"), async () => {
      let updated: User;
      try { updated = await api.renameUser(user.user_id, typed); } catch (e) {
        if (e instanceof ApiError) {
          const existing = takenProfile(e.status, e.detail);
          if (existing) { warn(existing); return; }  // taken on the server (e.g. renamed on another device)
          if (e.status === 404) {                    // the profile was deleted elsewhere
            close();
            users.remove(user.user_id);
            toast("warn", "This profile no longer exists", ["It was deleted on another device."]);
            void boot();
            return;
          }
        }
        throw e;
      }
      users.add(updated);          // same id: the stored entry is replaced, so storage, header and menu agree
      close();
      onRenamed(updated);
      toast("ok", `Profile renamed to ${updated.display_name}`);
    });
  });
  queueMicrotask(() => { name.focus(); name.select(); });
  return f;
}

// --- forget / delete profile -------------------------------------------------------------------------
/** A dialog that is only the given confirmation panel (Escape = Cancel). */
function openPanel(build: (close: () => void) => HTMLElement): void {
  const dlg = h("dialog", { class: "dlg confirm-dlg" });
  const close = () => { if (dlg.open) dlg.close(); dlg.remove(); };
  dlg.append(build(close));
  dlg.addEventListener("cancel", close);  // Esc: closing it first gives the focus back (as openModal)
  document.body.append(dlg);
  dlg.showModal();
  dlg.querySelector<HTMLElement>("input, .confirm-actions .btn")?.focus();
}

/** Per-session state of the profile being left: route listener, pending renders, DQ-banner dismissal, route. */
function resetSession(): void {
  window.onhashchange = null; // the old shell's listener would otherwise fire requests for the old profile
  ++renderToken;              // results of renders still in flight are dropped
  try { sessionStorage.removeItem(DQ_DISMISSED_KEY); } catch { /* storage unavailable */ }
  history.replaceState(null, "", location.pathname + location.search);
}

function sessionDeps(close: () => void) {
  return { clearActive: () => users.clearActive(), resetSession, restart: () => { close(); void boot(); } };
}

function openForget(user: User): void {
  openPanel((close) => forgetPanel<HTMLElement>(h, user, {
    onCancel: close,
    // restart() closes the dialog (and starts boot() at once), then the message goes up over the profile picker
    onConfirm: () => { forgetProfile(sessionDeps(close)); showTransition("forget", user.display_name); },
  }));
}

function openDelete(user: User): void {
  openPanel((close) => deletePanel<HTMLElement>(h, user, {
    onCancel: close,
    onConfirm: (btn) => void busy(btn as HTMLButtonElement, async () => {
      await deleteProfile(user, { ...sessionDeps(close), deleteRemote: (id) => api.deleteUser(id), removeLocal: (id) => users.remove(id) });
      showTransition("delete", user.display_name);  // only reached when the server delete succeeded
    }),
  }));
}

async function shell(user: User): Promise<void> {
  introGate.take(false, false); // a workspace is the first screen: the entry opening will not play later
  const banner = h("div", { class: "banner-host" });
  const content = h("main", { class: "content", id: "content" });
  const tabsEl = h("nav", { class: "tabs", "aria-label": "Main" });
  const healthLink = h("a", { href: `#/${HEALTH}`, class: "health-link" }, "System Health");
  const healthNote = h("span", { class: "muted" });
  let lastEnv: Envelope<DqResult> | null = null;

  // The profile menu is rebuilt in place after a rename: `user` is the same object as ctx.user, so every closure
  // (Forget / Delete copy, pages) sees the new name; nothing else is re-fetched and no data table is touched.
  const menuHost = h("div", { class: "menu-host" });
  const renderMenu = (): void => {
    menuHost.replaceChildren(userMenu(user, users.all(), (updated) => {
      user.display_name = updated.display_name;
      renderMenu();
      menuHost.querySelector<HTMLElement>(".menu-trigger")?.focus();
    }));
  };
  renderMenu(); // reads the profile list from storage, where verifyUsers has just saved the verified one

  const ctx: Ctx = {
    user,
    go: (tab) => { location.hash = `#/${tab}`; },
    refresh: async () => { await Promise.all([loadStatus(), loadPage()]); },
    afterWrite: async (what, run, note) => { toastRun(run, what, note); await ctx.refresh(); },
  };

  // Unsaved edits: real (trusted) typing / choosing inside a form or the CSV import panel of the current page. Reset
  // whenever a page is rendered or cleared. The CardLedger mark asks before throwing such edits away.
  const dirty = createDirtyTracker();
  const noteEdit = (e: Event): void => dirty.note(e, !!(e.target as Element | null)?.closest?.("form, .import-panel"));
  content.addEventListener("input", noteEdit, true);
  content.addEventListener("change", noteEdit, true);

  /** The CardLedger mark in the header: a real link to Overview (so middle / ctrl-click still work), with guards. */
  const brandLink = h("a", { class: "brand", href: `#/${HOME}`, onclick: createHomeClick({
    dialogOpen: () => !!document.querySelector("dialog[open]"),
    dirty: () => dirty.isDirty(),
    onOverview: () => currentRoute() === HOME,
    go: () => { location.hash = `#/${HOME}`; },
    top: () => window.scrollTo({ top: 0 }),
    confirmDiscard: () => confirmDialog(discardCopy.title, discardCopy.body, discardCopy.confirm, true),
    resetDirty: () => dirty.reset(),
  }) }, ...wordmark());

  async function loadStatus(): Promise<void> {
    try { lastEnv = await api.dqResults(user.user_id); } catch { lastEnv = null; }
    banner.replaceChildren(...bannerNodes(lastEnv, ctx));
    // the same count System Health shows: warnings dismissed in this session are not counted
    const n = lastEnv ? await activeWarningCount(user.user_id, lastEnv.warnings, () => api.mccMismatches(user.user_id)) : 0;
    healthNote.textContent = n ? `· ${n} warning${n === 1 ? "" : "s"}` : "";  }

  async function loadPage(): Promise<void> {
    const token = ++renderToken;
    const route = currentRoute();
    for (const b of tabsEl.querySelectorAll("a")) {
      const on = b.dataset.tab === route;
      b.classList.toggle("active", on);
      if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    }
    // where the bar swipes, bring the active tab onto it; only the bar moves, never the page
    const tab = tabsEl.querySelector<HTMLElement>("a.active");
    if (tab) {
      const side = (tabsEl.firstElementChild as HTMLElement).offsetLeft; // the bar's side padding
      const least = tab.offsetLeft + tab.offsetWidth + side - tabsEl.clientWidth, most = tab.offsetLeft - side;
      tabsEl.scrollLeft = Math.min(Math.max(tabsEl.scrollLeft, least), most);
    }
    healthLink.classList.toggle("active", route === HEALTH);
    if (route === HOME) brandLink.setAttribute("aria-current", "page"); else brandLink.removeAttribute("aria-current");
    const scroll = window.scrollY;
    if (!content.firstChild) content.append(h("p", { class: "muted pad" }, "Loading…"));
    try {
      const page = await ROUTES[route]!(ctx);
      if (token !== renderToken) return;
      content.replaceChildren(page);
      dirty.reset(); // a freshly rendered page has no edits
      window.scrollTo(0, scroll);
    } catch (e) {
      if (token !== renderToken) return;
      dirty.reset();
      const d = describeError(e);
      content.replaceChildren(h("div", { class: "banner error" }, h("strong", null, d.title), ...d.lines.map((l) => h("div", null, l)),
        h("button", { class: "btn sm", onclick: () => void ctx.refresh() }, "Retry")));
    }
  }

  for (const [key, label] of TABS) tabsEl.append(h("a", { href: `#/${key}`, dataset: { tab: key } }, label));
  // every navigation re-reads the latest run too, so the banner never outlives the run it describes
  window.onhashchange = () => { content.replaceChildren(); dirty.reset(); void loadStatus(); void loadPage(); };

  app.replaceChildren(
    h("header", { class: "top" },
      brandLink,
      // profile menu, then the theme toggle at the far right: the same corner as on the entry screen
      h("div", { class: "top-actions" }, menuHost, themeButton())),
    tabsEl, banner, content,
    h("footer", { class: "foot" }, h("div", { class: "row wrap" }, healthLink, healthNote)));
  // Cycles that opened since the last run (and the EMI installments they bill) appear without any new entry:
  // the API re-runs the pipeline as of today when its data is older. A no-op otherwise; failures surface in the banner.
  await api.catchUp(user.user_id).catch(() => null);
  await ctx.refresh();
}

/** Only blocking problems (a FAILED run or a DQ_FAILED ERROR gate) are shown at the top of a page;
 *  WARN-level checks live behind the footer's System Health link. */
function bannerNodes(env: Envelope<DqResult> | null, ctx: Ctx): Node[] {
  if (!env?.run) return [];
  const out: Node[] = [];
  const run = env.run;
  // one banner at most: a run is either FAILED or DQ_FAILED, never both
  if (run.status === "FAILED") {
    out.push(h("div", { class: "banner error", role: "alert" }, h("strong", null, "Your figures could not be updated."),
      h("div", null, "What you see below is from the last update that worked."),
      h("div", null, h("strong", null, "How to fix: "), "try your last change again. If it keeps failing, open System Health."),
      h("button", { class: "btn sm", onclick: () => ctx.go(HEALTH) }, "Open System Health")));
  } else if (showDqBanner(env, dqDismissed())) {
    const el: HTMLElement = h("div", { class: "banner error dismissible", role: "alert" },
      h("button", { class: "x", "aria-label": "Dismiss", onclick: () => { dismissDq(run.run_id); el.remove(); } }, "×"),
      h("div", { class: "row between wrap" }, h("strong", null, "Some figures may be wrong. Check them before relying on them."),
        h("button", { class: "btn sm", onclick: () => ctx.go(HEALTH) }, "Open System Health")),
      h("ul", null, env.failing_checks.map((c) => {
        const p = plainCheck(c);
        return h("li", null, h("strong", null, `${SEVERITY_LABEL[c.severity]} · ${p.title}: `), p.problems.join(" "),
          p.fixes.map((fix) => h("div", null, h("strong", null, "How to fix: "), fix)));
      })),
    );
    out.push(el);
  }
  return out;
}

// The DQ banner is dismissed per run: a later run that fails again shows it again.
const DQ_DISMISSED_KEY = "cc.dqDismissedRun";
const dqDismissed = (): string | null => { try { return sessionStorage.getItem(DQ_DISMISSED_KEY); } catch { return null; } };
const dismissDq = (runId: string): void => { try { sessionStorage.setItem(DQ_DISMISSED_KEY, runId); } catch { /* not kept */ } };

// --- public demo notice -------------------------------------------------------------------------------
const DEMO_DISMISSED_KEY = "cc.demoNoticeDismissed";

/** Hosted builds only. Mounted above #app, so it stays through every screen change; dismissed for this tab session. */
function mountDemoNotice(): void {
  if (!isPublicDemo(api.baseUrl)) return;
  try { if (sessionStorage.getItem(DEMO_DISMISSED_KEY)) return; } catch { /* storage unavailable */ }
  const el: HTMLElement = h("div", { class: "demo-notice", role: "note" },
    h("span", null, "Public demo mode — sample/test entries only; do not enter real financial data."),
    h("button", { type: "button", class: "x", "aria-label": "Dismiss", onclick: () => {
      try { sessionStorage.setItem(DEMO_DISMISSED_KEY, "1"); } catch { /* not kept */ }
      el.remove();
    } }, "×"));
  app.before(el);
}

// --- boot -------------------------------------------------------------------------------------------
async function boot(): Promise<void> {
  ++renderToken;
  try {
    await api.health();
  } catch (e) {
    pendingGreeting = null;
    welcome(users.all(), e);
    return;
  }
  const known = await verifyUsers();
  const active = known.find((u) => u.user_id === users.activeId());
  const greet = pendingGreeting;
  pendingGreeting = null;
  if (!active) { welcome(known); return; }
  // Not awaited and not delayed: the shell loads behind the message, which fades after ~0.9 s (or on click / Escape).
  if (greet === active.user_id) showTransition("welcome", active.display_name);
  try { await shell(active); } catch (e) { toastError(e); }
}

mountDemoNotice();
void boot();

// production / preview builds only: a service worker would get in the way of the dev server
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => { navigator.serviceWorker.register("/sw.js").catch(() => undefined); });
}
