import { avatarMark, removeAvatar } from "./avatars";
import { forgetBudgetAlerts } from "./budgetAlerts";
import { removeSavedDraft } from "./budgetDraft";
import { createDayCatchUp } from "./dayCatchUp";
import { isFailedRun, retryDiscards, tryAgain } from "./failedUpdate";
import { type Callout, calloutFor, calloutView, openCount, openWords } from "./healthCallout";
import { createHealthFeed, healthCard, type HealthReading } from "./healthCard";
import { forgetDismissals, setupChecks } from "./healthWarnings";
import { BRAND_FIRST, BRAND_SECOND, CARD_MOTIF_SVG, ENTRY_FEATURES, ENTRY_TAGLINE, FEATURE_ICONS } from "./entry";
import { createIntroGate, introStart } from "./entryIntro";
import { ENTRY_HELP } from "./help";
import { HELP_TITLE, openHelp } from "./helpView";
import { createDirtyTracker, createHomeClick, createLeaveGuard, discardCopy, isModifiedClick, leaveCopy } from "./homeGuard";
import { forgetOverviewAlerts } from "./overviewAlerts";
import { keepFolds, sameControl } from "./pageKeep";
import { createReads, type Plain, READS } from "./pageReads";
import { createShape, forgetShape } from "./pageShape";
import { createStage } from "./pageStage";
import { deletePanel, deleteProfile, forgetPanel, forgetProfile } from "./profileActions";
import { menuStep, profileMenu } from "./profileMenu";
import {
  dedupeProfiles, duplicateWarning, findProfileByName, renameConflict, renameTakenMessage, takenProfile,
} from "./profiles";
import { CLOSE_ICON, createShellNav, DOCK_QUERY, HELP_ICON, MENU_ICON, NAV_ICONS, RAIL_ICON } from "./shellNav";
import "./style.css";
import { ApiError, api, describeError, isPublicDemo } from "./api";
import { budgetFrame, renderBudget } from "./pages/budget";
import { healthFrame, renderDq } from "./pages/dq";
import { overviewFrame, renderOverview } from "./pages/overview";
import { quarantineFrame, renderQuarantine } from "./pages/quarantine";
import { renderRewards, rewardsFrame } from "./pages/rewards";
import { renderSetup, setupFrame } from "./pages/setup";
import { renderTransactions, transactionsFrame } from "./pages/transactions";
import { QUARANTINE_ROUTE } from "./quarantineView";
import { NO_BASE_CHECK } from "./setupView";
import { barDelay, fitFrame, skeleton } from "./skeleton";
import { type Ctx, type FrameCtx, theme, users } from "./state";
import { INSTALLED, setTextSize, type TextSize, textSizeOf } from "./textSize";
import { type DarkLevel, levelChoice, modeButtonText } from "./themes";
import { createTourMemory, forgetTours, OFFER_FROM, SLICES } from "./tour";
import { partsOn, runTour, tourOffer } from "./tourView";
import type { User } from "./types";
import { busy, closeBeside, confirmDialog, disclosure, field, focusQuietly, h, lastFocused, nameDialog, openModal, openSlip, readyBanner, showTransition, textInput, toast, toastError, toastRun, todayIso } from "./ui";

type Page = (c: Ctx) => Promise<HTMLElement>;

/** The home view: where the CardLedger mark goes. */
const HOME = "overview";
const HEALTH = "health", SETUP = "setup";

/** The pages linked in the navigation panel. */
const TABS: [string, string, Page][] = [
  ["overview", "Overview", renderOverview],
  ["transactions", "Transactions", renderTransactions],
  ["rewards", "Rewards", renderRewards],
  ["budget", "Budget Plotter", renderBudget],
  [SETUP, "Setup", renderSetup],
  [HEALTH, "System Health", renderDq],
];
/** The pages reached from one of those, whose link stays marked meanwhile: Quarantine is a part of System Health. */
const PARENT: Record<string, string> = { [QUARANTINE_ROUTE]: HEALTH };
const ROUTES: Record<string, Page> = { ...Object.fromEntries(TABS.map(([k, , r]) => [k, r])), [QUARANTINE_ROUTE]: renderQuarantine, dq: renderDq };
/** What the top bar calls each of them. */
const PAGE_NAMES: Record<string, string> = { ...Object.fromEntries(TABS.map(([k, label]) => [k, label])), [QUARANTINE_ROUTE]: "Quarantine" };
/** What stands in for a page until what it is about has come: its own headings, labels and panels, with bars for the rest (skeleton.ts). */
const FRAMES: Record<string, (c: FrameCtx) => HTMLElement> = {
  overview: overviewFrame, transactions: transactionsFrame, rewards: rewardsFrame, budget: budgetFrame, [SETUP]: setupFrame, [HEALTH]: healthFrame, [QUARANTINE_ROUTE]: quarantineFrame,
};
/** What each page asks for. When a link is pointed at, this is asked for ahead, so the page is often there with the click. */
const NEEDS: Record<string, Plain[]> = {
  overview: ["cards", "cycles", "emi"], transactions: ["cards", "merchants", "cycles", "mappings", "rules", "history", "ledger"], rewards: ["cards", "caps", "cycles", "ledger"], budget: [], [SETUP]: ["cards", "rules", "mappings", "merchants"], [HEALTH]: ["mcc"],
};

const app = document.getElementById("app")!;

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
  const warnHost = h("div", { class: "inline-warn-host" }); // what comes in here speaks up by itself (role="alert")
  const useExisting = (u: User) => { close?.(); switchTo(u); };
  const warn = (existing: User) => warnHost.replaceChildren(duplicateWarning<HTMLElement>(h, existing, useExisting));
  name.addEventListener("input", () => warnHost.replaceChildren());
  f.append(field("Your name", name, "Stored on this device's database only — no password, no remote login."), warnHost,
    h("div", { class: "row end" },
      close ? h("button", { type: "button", class: "btn", onclick: close }, "Cancel") : null,
      h("button", { type: "submit", class: "btn primary" }, "Create profile")));
  if (close && window.matchMedia("(pointer: fine)").matches) queueMicrotask(() => name.focus()); // else a phone's keyboard comes up by itself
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
  const keep: User[] = [], gone: string[] = [], known = users.all();
  const found = await Promise.allSettled(known.map((u) => api.getUser(u.user_id)));
  found.forEach((r, i) => {
    const u = known[i]!;
    if (r.status === "fulfilled") keep.push(r.value);
    else if (r.reason instanceof ApiError && r.reason.status === 404) gone.push(u.user_id); else keep.push(u);
  });
  const active = users.activeId();
  // Names are refreshed from the server above; collapse same-name entries (the active profile wins).
  const clean = dedupeProfiles(keep, active);
  users.save(clean);
  for (const u of known) removeAvatar(u.user_id); // a pick from when there were avatars to pick
  // a profile the database no longer has keeps nothing here
  for (const id of gone) { forgetDismissals(id); removeSavedDraft(id); forgetBudgetAlerts(id); forgetOverviewAlerts(id); removeAvatar(id); forgetTours(id); forgetShape(id); }
  if (active && !clean.some((u) => u.user_id === active)) localStorage.removeItem("cc.activeUser");
  return clean;
}

/** The Light/Dark button, the only control of the mode; it says what a press gives. Used at the far right of both the entry
 *  screen's top strip and the workspace header, so it never moves. Below 480px only the glyph shows (see `.theme-word` in
 *  style.css). How dark Dark is, is picked in the profile menu. */
function themeButton(): HTMLElement {
  const glyph = h("span", { class: "theme-glyph", "aria-hidden": "true" }), word = h("span", { class: "theme-word" });
  const b = h("button", { type: "button", class: "btn ghost theme-toggle", onclick: () => theme.toggle(b.getBoundingClientRect()) }, glyph, word);
  const show = (): void => {
    const t = modeButtonText(theme.get().mode);
    glyph.innerHTML = t.art; // a constant of themes.ts
    word.textContent = t.word;
    b.setAttribute("aria-label", t.label);
    b.title = t.label;
  };
  const stop = theme.watch(() => { if (b.isConnected) show(); else stop(); }); // one of a view that is gone lets go
  show();
  return b;
}

/** The CardLedger wordmark: "Card" in the text colour, "Ledger" in the accent (see .wm-first / .wm-second). */
const BRAND = `${BRAND_FIRST}${BRAND_SECOND}`;
const wordmark = (): HTMLElement[] => [h("span", { class: "wm-first" }, BRAND_FIRST), h("span", { class: "wm-second" }, BRAND_SECOND)];

const introGate = createIntroGate();
const prefersReducedMotion = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Decorative inline SVG from a constant string (entry.ts, shellNav.ts; never user input). */
function svgArt(markup: string, cls: string): HTMLElement {
  const el = h("span", { class: cls, "aria-hidden": "true" });
  el.innerHTML = markup;
  return el;
}

/** Lets go of the workspace on screen (its listeners, and the page behind an open drawer) before another view takes its place. */
let endShell: () => void = () => undefined;

function welcome(known: User[], apiError?: unknown): void {
  endShell();
  document.title = BRAND;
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
            apiError ? h("div", { class: "banner error", role: "alert" }, h("strong", null, describeError(apiError).title), ...describeError(apiError).lines.map((l) => h("div", null, l)),
              h("button", { class: "btn sm", onclick: () => void boot() }, "Retry")) : null,
            h("section", { class: "panel" },
              h("h2", null, known.length ? "Choose a profile" : "Create your profile"),
              h("p", { class: "muted" }, "Track card spend, EMIs and rewards. Everything is stored locally and scoped to the profile you pick."),
              known.length ? h("div", { class: "stack tight" }, known.map((u) => h("button", { class: "btn block", onclick: () => switchTo(u) }, u.display_name))) : null,
              h("h3", null, known.length ? "Or create another profile" : "New profile"),
              registerForm(() => void boot()),
              disclosure(ENTRY_HELP.title, ...ENTRY_HELP.text.map((p) => h("p", null, p)))))))));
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
/** The chip at the foot of the navigation panel (initials and name) and its menu (profileMenu.ts): switch profile, pick the dark
 *  level (and in the installed app the text size), add, rename or remove a profile. Opens on click only. `onRenamed` receives the server's
 *  updated profile after a successful rename. */
function userMenu(user: User, all: User[], onRenamed: (u: User) => void): HTMLElement {
  const wrap = h("div", { class: "menu" });
  const list = h("div", { class: "menu-list", role: "menu", "aria-label": "Profile menu", hidden: true });
  // The name is truncated with an ellipsis on the chip (the caret always shows); the menu lists it in full.
  const trigger = h("button", { type: "button", class: "btn ghost menu-trigger", "aria-label": `${user.display_name}, profile menu`, "aria-haspopup": "menu", "aria-expanded": "false" },
    avatarMark<HTMLElement>(h, user.display_name),
    h("span", { class: "menu-name" }, user.display_name), h("span", { class: "menu-caret", "aria-hidden": "true" }, "▴"));
  const setOpen = (open: boolean) => {
    list.hidden = !open;
    trigger.setAttribute("aria-expanded", String(open));
    if (open) (list.querySelector("button") as HTMLButtonElement | null)?.focus();
  };
  const onDoc = (e: Event) => {
    if (!wrap.isConnected) { document.removeEventListener("click", onDoc); return; }
    if (!isOpen() || wrap.contains(e.target as Node)) return;
    setOpen(false);
    if (document.activeElement === document.body) trigger.focus({ preventScroll: true }); // a click on nothing in particular
  };
  document.addEventListener("click", onDoc);
  const isOpen = () => trigger.getAttribute("aria-expanded") === "true";
  trigger.addEventListener("click", () => setOpen(!isOpen()));
  wrap.addEventListener("keydown", (e: KeyboardEvent) => {
    if (!isOpen() || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Escape") { e.preventDefault(); setOpen(false); trigger.focus(); return; } // this one only: the drawer around it stays
    const controls = [...list.querySelectorAll("button")], to = menuStep(e.key, controls.indexOf(document.activeElement as HTMLButtonElement), controls.length);
    if (to === null) return;
    e.preventDefault();
    controls[to]!.focus();
  });
  wrap.addEventListener("focusout", (e) => { if (isOpen() && e.relatedTarget && !wrap.contains(e.relatedTarget as Node)) setOpen(false); }); // tabbed on
  /** The menu closes first and the focus goes to the chip, so a dialog that is opened hands the focus back there. */
  const leave = (run: () => void) => (): void => { setOpen(false); trigger.focus(); run(); };
  const check = (picks: string, key: string, id: string): void => {
    for (const b of list.querySelectorAll<HTMLElement>(picks)) b.setAttribute("aria-checked", String(b.dataset[key] === id));
  };
  const onLevel = (id: DarkLevel, from: Element): void => theme.setLevel(id, from.getBoundingClientRect());
  const onSize = (id: TextSize): void => { setTextSize(id, document.documentElement); check(".size-pick", "size", id); };
  list.append(...profileMenu<HTMLElement>(h, {
    user, others: all.filter((u) => u.user_id !== user.user_id), look: theme.get(), size: window.matchMedia(INSTALLED).matches ? textSizeOf(document.documentElement) : null,
    onLevel, onSize,
    onSwitch: (u) => leave(() => switchTo(u))(),
    onAdd: leave(() => openModal("Add profile", (close) => registerForm(() => void boot(), close))),
    onRename: leave(() => openModal("Rename profile", (close) => renameForm(user, onRenamed, close))),
    onForget: leave(() => openForget(user)),
    onDelete: leave(() => openDelete(user)),
  }));
  let mode = theme.get().mode;
  const stop = theme.watch((on) => {
    if (!wrap.isConnected) { stop(); return; }
    if (on.mode === mode) { check(".level-pick", "level", on.level); return; } // where it is, so the one pressed keeps the focus
    mode = on.mode;
    list.querySelector(".menu-level")!.replaceChildren(...levelChoice<HTMLElement>(h, on, onLevel));
  });
  wrap.append(trigger, list);
  return wrap;
}

// --- rename profile ----------------------------------------------------------------------------------
/** Edit the active profile's name. Only the `users` row changes server-side. Duplicates (trimmed, case-insensitive,
 *  other profiles only) are shown inline, from this device's list before any request and from a 409 afterwards. */
function renameForm(user: User, onRenamed: (u: User) => void, close: () => void): HTMLElement {
  const f = h("form", { class: "form" });
  const name = textInput("display_name", user.display_name, { required: true, maxLength: 120 });
  const warnHost = h("div", { class: "inline-warn-host" });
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
  nameDialog(dlg);
  dlg.addEventListener("cancel", close);  // Esc: closing it first gives the focus back (as openModal)
  closeBeside(dlg, close);
  document.body.append(dlg);
  dlg.showModal();
  dlg.querySelector<HTMLElement>("input, .confirm-actions .btn")?.focus();
}

/** Per-session state of the profile being left: route listener, pending renders, the callout that was hidden, route. */
function resetSession(): void {
  window.onhashchange = null; // the old shell's listener would otherwise fire requests for the old profile
  endShell();                 // pages still being drawn are dropped
  try { sessionStorage.removeItem(HIDDEN_CALLOUT_KEY); } catch { /* storage unavailable */ }
  history.replaceState(history.state, "", location.pathname + location.search); // with its number (createLeaveGuard)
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

/** Puts the workspace of a profile on screen: the top bar, the navigation panel, and the frame of the page. It asks the server for nothing;
 *  what comes back does, once the profile is confirmed. */
function workspace(user: User): (confirmed: User) => Promise<void> {
  introGate.take(false, false); // a workspace is the first screen: the entry opening will not play later
  const uid = user.user_id, shape = createShape(uid, () => window.innerWidth), reads = createReads(uid, READS, { heard: (name, rows) => shape.counted(name, rows) });
  const calloutHost = h("div", { class: "callout-host layered" });
  const content = h("main", { class: "content", id: "content", tabIndex: -1 });
  const links = h("nav", { class: "rail-nav", "aria-label": "Main" });
  const pageName = h("span", { class: "top-page" });
  const heading = h("h1", { class: "sr-only" }); // of a page that shows none of its own (`oneHeading`)
  const tourHost = h("div", { class: "tour-host layered" }); // where the tour of a page is offered: over it, under what is wrong
  const cardHost = h("div", { class: "health-host layered" });

  // The profile menu is rebuilt in place after a rename: `user` is the same object as ctx.user, so every closure
  // (Forget / Delete copy, pages) sees the new name; nothing else is re-fetched and no data table is touched.
  const menuHost = h("div", { class: "menu-host" });
  const renderMenu = (): void => {
    menuHost.replaceChildren(userMenu(user, users.all(), (updated) => {
      user.display_name = updated.display_name;
      renderMenu();
      nav.paint(); // the new chip's tooltip
      menuHost.querySelector<HTMLElement>(".menu-trigger")?.focus();
    }));
  };
  renderMenu(); // reads the profile list from storage, where verifyUsers has just saved the verified one

  // --- the navigation panel: a docked rail or a drawer, always this one element (shellNav.ts decides, style.css draws) ---
  const railLabel = h("span", { class: "rail-label" }, "Collapse");
  const railToggle = h("button", { type: "button", class: "rail-item rail-toggle", "aria-controls": "rail", onclick: () => nav.toggleRail() }, svgArt(RAIL_ICON, "rail-icon"), railLabel);
  const opener = h("button", { type: "button", class: "btn ghost menu-btn", "aria-label": "Open menu", "aria-haspopup": "dialog", "aria-controls": "rail", onclick: () => nav.show() }, svgArt(MENU_ICON, "rail-icon"));
  const help = h("button", { type: "button", class: "rail-item", "aria-haspopup": "dialog", onclick: () => showHelp() }, svgArt(HELP_ICON, "rail-icon"), h("span", { class: "rail-label" }, "Help"));
  const tip = h("div", { class: "rail-tip", "aria-hidden": "true", hidden: true }); // for the eye: every control has its name anyway
  const rail = h("div", { class: "rail", id: "rail" },
    h("div", { class: "rail-head" }, // the drawer's: over the top bar, with the mark in the same place
      h("button", { type: "button", class: "btn ghost menu-btn", "aria-label": "Close menu", onclick: () => nav.close() }, svgArt(CLOSE_ICON, "rail-icon")),
      h("span", { class: "brand" }, ...wordmark())),
    railToggle, links, h("div", { class: "rail-foot" }, help, menuHost), tip);
  const scrim = h("div", { class: "scrim", onclick: () => nav.close() });
  const work = h("div", { class: "work" }, calloutHost, content, cardHost);
  work.prepend(heading); content.before(tourHost);
  const wide = window.matchMedia(DOCK_QUERY), installed = window.matchMedia(INSTALLED);
  const nav = createShellNav({
    docked: () => wide.matches,
    dialogOpen: () => !!document.querySelector("dialog[open]"),
    paint: ({ slim, open }) => {
      rail.classList.toggle("slim", slim);
      rail.classList.toggle("open", open);
      scrim.classList.toggle("open", open);
      opener.setAttribute("aria-expanded", String(open));
      railToggle.setAttribute("aria-expanded", String(!slim));
      railToggle.setAttribute("aria-label", slim ? "Expand menu" : "Collapse menu");
      if (open) { rail.setAttribute("role", "dialog"); rail.setAttribute("aria-modal", "true"); rail.setAttribute("aria-label", "Menu"); }
      else for (const a of ["role", "aria-modal", "aria-label"]) rail.removeAttribute(a);
      showTip(named); // the number in it may be another, or the panel wide now
      const chip = menuHost.querySelector<HTMLElement>(".menu-trigger");
      if (chip) chip.title = slim ? "" : user.display_name; // cut short there when it is long
    },
    hold: (on) => {
      const root = document.documentElement;
      // the scrollbar goes while the page is held; its width is kept free, so nothing moves sideways
      if (on) root.style.setProperty("--scrollbar", `${window.innerWidth - root.clientWidth}px`); else root.style.removeProperty("--scrollbar");
      root.classList.toggle("nav-open", on);
      for (const el of [top, work, document.querySelector<HTMLElement>(".demo-notice")]) if (el) el.inert = on;
    },
    focusInside: () => (links.querySelector<HTMLElement>("a.active") ?? links.querySelector<HTMLElement>("a"))?.focus({ preventScroll: true }),
    focusOpener: () => opener.focus({ preventScroll: true }),
  });
  const onKey = (e: KeyboardEvent): void => { if (e.key !== "Escape") return; showTip(null); if (!e.defaultPrevented && nav.escape()) e.preventDefault(); };

  // With icons only, the name of what is pointed at, or reached with the keyboard, stands beside it, at once and in the look of the app
  let named: Element | null = null;
  function showTip(on: Element | null): void {
    named = on;
    const name = on?.isConnected && rail.matches(".slim") && !rail.querySelector(".menu-list:not([hidden])") ? (on.matches(".menu-trigger") ? user.display_name : on.getAttribute("aria-label") ?? on.textContent) : "";
    tip.hidden = !name;
    if (!name) return;
    const r = on!.getBoundingClientRect();
    tip.textContent = name;
    tip.style.top = `${r.top + r.height / 2 - rail.getBoundingClientRect().top}px`;
  }
  const tipped = (e: Event): Element | null => (e.target as Element).closest(".rail-item, .menu-trigger");
  let pressed: Element | null = null; // its name does not come back over the page it opened, until the pointer has been elsewhere
  rail.addEventListener("pointerover", (e) => { if (e.pointerType !== "mouse") return; const on = tipped(e); if (on !== pressed) { pressed = null; showTip(on); } });
  rail.addEventListener("pointerdown", (e) => { pressed = tipped(e); showTip(null); });
  rail.addEventListener("pointerleave", () => { pressed = null; showTip(null); });
  rail.addEventListener("focusin", (e) => showTip((e.target as Element).matches(":focus-visible") ? tipped(e) : null));
  rail.addEventListener("focusout", () => showTip(null));

  /** What every drawing of a page shares; each adds its own reads (`make`). */
  const shared = {
    user, shape,
    go: (tab: string): void => { location.hash = `#/${tab}`; },
    refresh: (): Promise<void> => stage.draw("save"),
    afterWrite: async (what: string, run: Parameters<Ctx["afterWrite"]>[1], note?: Parameters<Ctx["afterWrite"]>[2]): Promise<void> => { toastRun(run, what, note); await stage.draw("save"); },
  };

  // --- the tour of a page (tour.ts, tourView.ts): of the one that is open, and only of that. It is offered the first time a page is come to that has
  // something to show, until it is taken or turned down, and Help starts it at any time.
  const tours = createTourMemory(uid), parts = (route: string): number => partsOn(content, SLICES[route]!).length;
  /** What the focus was on has gone. */
  const backToPage = (): void => { if (document.activeElement === document.body) content.focus({ preventScroll: true }); };
  const startTour = (): void => {
    const route = currentRoute();
    tourHost.replaceChildren();
    runTour({ page: content, bar: top, slices: SLICES[route]!, ended: (how) => { tours.keep(route, how); backToPage(); } });
  };
  const offerTour = (route: string): void => {
    if (tours.of(route) || parts(route) < OFFER_FROM) return;
    tourHost.replaceChildren(tourOffer<HTMLElement>(h, PAGE_NAMES[route]!, { start: startTour, no: () => { tours.keep(route, "skipped"); tourHost.replaceChildren(); backToPage(); } }));
  };

  /** Help, with the tour of the page that is open. */
  const showHelp = (): void => openHelp<HTMLElement>({
    h, page: () => PAGE_NAMES[currentRoute()]!, canTour: () => parts(currentRoute()) > 0,
    closeDrawer: () => nav.close(),
    open: (build, closed) => openSlip({ class: "slip help layered", "aria-labelledby": HELP_TITLE }, build, closed),
    startTour,
  });

  // Unsaved edits: real (trusted) typing / choosing inside a form or the CSV import panel of the current page, but for a
  // choice that the page keeps by itself (data-stays). Reset whenever a page is rendered or cleared. Whatever leads to
  // another page asks before throwing such edits away.
  const dirty = createDirtyTracker();
  const noteEdit = (e: Event): void => { const on = e.target as Element | null; dirty.note(e, !!on?.closest?.("form, .import-panel") && !on.matches("[data-stays]")); };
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

  // --- a page, with what stands above it (what is wrong right now) and under it (the System Health card). pageStage.ts says when ---
  let framed = "", framedAt = 0;             // the page whose frame stands, and since when
  let toTop = false;                         // the next thing that goes up is of another page
  let desk: Ctx["desk"] = new Map();         // of the page that is on screen
  let lastReading: HealthReading | null = null;
  let outOfDate: (found: "changed" | "unknown") => void = () => undefined; // of the page that was made last: it waits for whoever is at work on it

  const stage = createStage<HTMLElement, HealthReading>({
    route: currentRoute,
    make(route, how, differs) {
      if (how === "visit") desk = new Map();
      if (how === "save") reads.forget();
      outOfDate = differs;
      const now = reads.drawing(how !== "again", differs), parts: Promise<unknown>[] = [];
      const feed = createHealthFeed({ dqResults: () => now.read("update"), mccMismatches: () => now.read("mcc"), configChecks: () => now.read("checks") });
      const ctx: Ctx = { ...shared, desk, read: now.read, confirmed: now.confirmed, health: () => feed.read(uid), later: (part) => { parts.push(part.catch(() => undefined)); } };
      return { reading: ctx.health(), page: ROUTES[route]!(ctx).catch(problem), parts: () => Promise.all(parts), waiting: now.waiting };
    },
    inUse: () => dirty.isDirty() || !!document.querySelector("dialog[open], .kebab-list:not([hidden]), .import-panel:not([hidden])") || !!document.activeElement?.closest("[popover]") || !!content.querySelector(':is(input:not([type="checkbox"]), select, textarea):focus'),
    known: () => lastReading !== null,
    enter, frame, put, whole,
    nextPaint: (then) => { requestAnimationFrame(then); },
    now: () => performance.now(),
    wait: (ms) => new Promise((go) => { setTimeout(go, ms); }),
  });

  /** What can be said of a page before anything is known of what is on it: its link, its name in the top bar and in the window's title. */
  function enter(route: string): void {
    pageName.textContent = PAGE_NAMES[route] ?? "";
    heading.textContent = PAGE_NAMES[route] ?? "";
    document.title = `${PAGE_NAMES[route]} · ${BRAND}`;
    for (const b of links.querySelectorAll("a")) {
      const on = b.dataset.tab === (PARENT[route] ?? route);
      b.classList.toggle("active", on);
      if (on) b.setAttribute("aria-current", b.dataset.tab === route ? "page" : "true"); else b.removeAttribute("aria-current");
    }
    if (route === HOME) brandLink.setAttribute("aria-current", "page"); else brandLink.removeAttribute("aria-current");
  }

  /** Every page has one main heading: its own where it shows one, else the one of the shell. It goes by what is there, because a page without a
   *  card, or one that could not be loaded, may have none where it otherwise does. */
  const oneHeading = (): void => { heading.hidden = !!content.querySelector("h1"); };

  /** Something of another page takes the place of what is there. Whoever was on a control that goes with it is taken to the new one. */
  function arrive(by: HTMLElement, around: () => void): void {
    const inside = [content, calloutHost, tourHost, cardHost].some((host) => host.contains(document.activeElement));
    around();
    tourHost.replaceChildren(); // it was about the page before
    content.replaceChildren(by);
    oneHeading();
    if (inside && document.activeElement === document.body) content.focus({ preventScroll: true });
    if (toTop) window.scrollTo(0, 0);
    toTop = false;
  }

  function frame(route: string): void {
    if (framed === route) return; // it stands
    framed = route;
    framedAt = performance.now();
    const el = FRAMES[route]!({ ...shared, desk: new Map() });
    fitFrame([...el.children] as HTMLElement[], shape.blocks(route), () => { const more = h("section", { class: "panel" }, skeleton<HTMLElement>(h, 2)); el.append(more); return more; });
    arrive(el, () => { if (lastReading) showWarnings(lastReading, route); else expectWarnings(route); cardHost.replaceChildren(); });
  }

  /** The page itself, in the place of its frame or of the page before. */
  function put(route: string, page: HTMLElement, how: "visit" | "save" | "again", reading: HealthReading | null): void {
    if (reading) lastReading = reading;
    const warn = (): void => { if (lastReading) showWarnings(lastReading, route); };
    // bars that take the place of bars go on where those were
    for (const bar of page.querySelectorAll<HTMLElement>(".bone, .skeleton")) bar.style.setProperty("--wait", barDelay(framed ? performance.now() - framedAt : 0));
    // a part that is still on its way will be as high as it was
    shape.blocks(route).forEach((height, i) => { const block = page.children[i] as HTMLElement | undefined; if (block?.querySelector(".skeleton")) block.style.minHeight = `${height}px`; });
    framed = "";
    if (how === "visit") arrive(page, () => { warn(); cardHost.replaceChildren(); });
    else { // under someone's hands: where they were, and what they had open, is as it was
      const y = window.scrollY, on = lastFocused(), inside = content.contains(on), same = inside ? sameControl(content, on, page) : null;
      const menu = sameControl(content, content.querySelector(".kebab-btn[aria-expanded='true']"), page);
      keepFolds(content, page);
      warn();
      content.replaceChildren(page);
      oneHeading();
      window.scrollTo(0, y);
      if (inside) focusQuietly(same ?? content);
      menu?.click(); // the ⋮ that was open
    }
    dirty.reset(); // a freshly drawn page has no edits
    if (page.querySelector("form[data-typed]")) dirty.note({ isTrusted: true }, true); // but what was typed on the one before can be on it (Transactions)
    if (how === "visit") offerTour(route); // with the page, in one step
  }

  function whole(route: string, page: HTMLElement, reading: HealthReading): void {
    for (const block of page.children) (block as HTMLElement).style.minHeight = "";
    lastReading = reading;
    showWarnings(reading, route);
    showCard(reading, route);
    if (page.matches(".page-problem")) return;
    requestAnimationFrame(() => { // how large it is, for its frame
      if (!page.isConnected) return;
      const high = (el: Element): number => Math.round(el.getBoundingClientRect().height * 100) / 100;
      shape.measured(route, [...page.children].map(high));
      shape.measured(`above ${route}`, [high(calloutHost)]);
    });
  }

  const problem = (e: unknown): HTMLElement => {
    const d = describeError(e);
    return h("div", { class: "stack page-problem" }, h("div", { class: "banner error", role: "alert" }, h("strong", null, d.title), ...d.lines.map((l) => h("div", null, l)),
      h("button", { class: "btn sm", onclick: () => { reads.forget(); void stage.draw(); } }, "Retry")));
  };

  /** What is wrong right now, above the page and as a count on the panel's link. System Health itself is the full list, so it has
   *  no callout; Setup names the missing base rule on its own. The same callout stays put from page to page. */
  let calloutShown = "";
  const showCallout = (c: Callout | null): void => {
    const seen = c && (c.key === null || c.key !== hiddenCallout()) ? c : null, now = seen ? JSON.stringify(seen) : "";
    if (now === calloutShown) return;
    calloutShown = now;
    calloutHost.replaceChildren(...(seen ? [calloutView<HTMLElement>(h, seen, { open: () => shared.go(HEALTH), hide: () => { hideCallout(seen.key!); showCallout(null); if (document.activeElement === document.body) content.focus({ preventScroll: true }); }, retry })] : []));
  };
  /** "Try again" after an update that failed. The page is drawn anew then, so it is asked first whether what was typed on it may go. */
  const retry = (button: HTMLButtonElement): void => void busy(button, async () => {
    if (dirty.isDirty() && !(await confirmDialog(retryDiscards.title, retryDiscards.body, retryDiscards.confirm, true))) return;
    await tryAgain(api, uid, { toast, refresh: shared.refresh });
    if (!button.isConnected && document.activeElement === document.body) content.focus({ preventScroll: true }); // it worked: the button went with the callout
  });
  /** As the app opens, nothing is known of the warnings but how much room they took: that is kept free, so the page does not move. */
  function expectWarnings(route: string): void {
    const height = (shape.blocks(`above ${route}`)[0] ?? 0) - parseFloat(getComputedStyle(calloutHost).paddingTop);
    calloutShown = "?"; // whatever comes takes its place
    calloutHost.replaceChildren(...(height > 0 ? [h("div", { class: "callout-room", style: `height: ${height}px` })] : []));
  }
  function showWarnings(reading: HealthReading, route: string): void {
    const checks = setupChecks.active(uid, reading.checks), open = openCount(reading, checks);
    healthCount.textContent = open ? String(open) : "";
    healthCount.classList.toggle("late", reading.env?.run?.status === "FAILED" || !!reading.env?.dq_failed);
    const link = healthCount.closest("a")!;
    if (open) link.setAttribute("aria-label", `System Health, ${openWords(reading, checks)}`); else link.removeAttribute("aria-label");
    nav.paint(); // the tooltip says it too
    showCallout(route === HEALTH ? null : calloutFor(reading, route === SETUP ? checks.filter((c) => c.code !== NO_BASE_CHECK) : checks));
  }

  /** The System Health card, last on the page. Not on System Health itself, nor on a page that has it among its own panels (Setup). */
  function showCard(reading: HealthReading, route: string): void {
    cardHost.replaceChildren(...(route === HEALTH || content.querySelector(".health-card") ? []
      : [healthCard<HTMLElement>(h, reading.health, setupChecks.active(uid, reading.checks).length, () => shared.go(HEALTH))]));
  }

  const healthCount = h("span", { class: "rail-count", "aria-hidden": "true" }); // the link says it in words
  for (const [key, label] of TABS) {
    // the drawer has done its work once a page is picked, also the one that is already there
    const ahead = (): void => { if (lastReading && currentRoute() !== key) reads.warm([...NEEDS[key]!, "update", "checks"]); };
    links.append(h("a", { class: "rail-item", href: `#/${key}`, dataset: { tab: key }, onclick: (e: MouseEvent) => { if (!isModifiedClick(e)) nav.close(); }, onpointerenter: ahead, onfocus: ahead },
      svgArt(NAV_ICONS[key]!, "rail-icon"), h("span", { class: "rail-label" }, label), key === HEALTH ? healthCount : null));
  }
  const addressChanged = createLeaveGuard({
    place: () => { const n: unknown = (history.state as { place?: unknown } | null)?.place; return typeof n === "number" ? n : null; },
    number: (n) => history.replaceState({ ...(history.state as object | null), place: n }, ""),
    go: (by) => history.go(by),
    page: () => PAGE_NAMES[currentRoute()]!,
    dialogOpen: () => !!document.querySelector("dialog[open]"),
    dirty: () => dirty.isDirty(),
    confirmDiscard: (to) => { const c = leaveCopy(to); return confirmDialog(c.title, c.body, c.confirm, true); },
    resetDirty: () => dirty.reset(),
    leave: () => { dirty.reset(); toTop = true; void stage.draw(); },
  });
  window.onhashchange = () => { nav.close(false); addressChanged(); };
  // Back from the first page of the app leaves the app itself, where only the browser can ask, in its own words. It cannot tell that from
  // a reload or from closing the tab, so it asks there too.
  const onUnload = (e: BeforeUnloadEvent): void => { if (dirty.isDirty()) e.preventDefault(); };
  window.addEventListener("beforeunload", onUnload);

  // Cycles that opened since the last run (and the EMI installments they bill) appear without any new entry: the API re-runs the
  // pipeline as of today when its data is older. A no-op otherwise; failures surface in the callout. As the app opens, and again when
  // the tab is come back to on another day: then the page is drawn anew, but not under the hands of someone who is typing.
  const day = createDayCatchUp({
    today: todayIso,
    visible: () => document.visibilityState === "visible",
    catchUp: () => api.catchUp(uid),
    ranAndFailed: isFailedRun,
    renew: () => { reads.forget(); outOfDate("unknown"); },
  });
  const onSeen = (): void => void day.seen();
  document.addEventListener("visibilitychange", onSeen);

  // a button, not a link to #content: that is an address, and none that the app knows
  const skip = h("button", { type: "button", class: "btn skip", onclick: () => content.focus() }, "Skip to content");
  // the bar stays in view on long pages, with the theme button at its far right: the same corner as on the entry screen
  const top = h("header", { class: "top" }, skip, opener, brandLink, pageName, h("div", { class: "top-actions" }, themeButton()));
  endShell(); // a switch from an open drawer: the workspace before this one gives the page back
  let over = false;
  endShell = () => { over = true; stage.end(); nav.end(); wide.removeEventListener("change", nav.modeChanged); installed.removeEventListener("change", renderMenu); document.removeEventListener("keydown", onKey);
    window.removeEventListener("beforeunload", onUnload); document.removeEventListener("visibilitychange", onSeen); endShell = () => undefined; };
  wide.addEventListener("change", nav.modeChanged);
  installed.addEventListener("change", renderMenu); // a tab that is made the installed app goes on in a window of its own
  document.addEventListener("keydown", onKey);
  nav.paint();
  app.replaceChildren(top, scrim, h("div", { class: "shell" }, rail, work));
  void stage.draw(); // its frame: nothing is asked for yet

  return async (confirmed) => {
    if (confirmed.display_name !== user.display_name) { user.display_name = confirmed.display_name; renderMenu(); nav.paint(); } // renamed on another device
    await day.open();
    if (!over) await stage.start(); // else another profile, or the entry screen, has taken its place
  };
}

// A callout that was hidden stays hidden for this visit while it says the same; anything new in it shows it again.
const HIDDEN_CALLOUT_KEY = "cc.calloutHidden";
const hiddenCallout = (): string | null => { try { return sessionStorage.getItem(HIDDEN_CALLOUT_KEY); } catch { return null; } };
const hideCallout = (key: string): void => { try { sessionStorage.setItem(HIDDEN_CALLOUT_KEY, key); } catch { /* not kept */ } };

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
let boots = 0;
async function boot(): Promise<void> {
  const turn = ++boots;
  // The page was loaded: the workspace that was open last stands at once, with the frame of its page, while the server is asked whether
  // it is there and still knows the profile. (A profile that is switched to is welcomed first, so nothing of it is shown before.)
  const last = app.firstChild ? undefined : users.all().find((u) => u.user_id === users.activeId());
  const early = last ? workspace(last) : null;
  const [down, known] = await Promise.all([api.health().then(() => null, (e: unknown) => ({ e })), verifyUsers()]);
  if (turn !== boots) return; // another profile was picked meanwhile
  const greet = pendingGreeting;
  pendingGreeting = null;
  if (down) { welcome(users.all(), down.e); return; }
  const active = known.find((u) => u.user_id === users.activeId());
  if (!active) { welcome(known); return; }
  // Not awaited and not delayed: the workspace loads behind the message, which fades after ~0.9 s (or on click / Escape).
  if (greet === active.user_id) showTransition("welcome", active.display_name);
  const start = early && last!.user_id === active.user_id ? early : workspace(active);
  try { await start(active); } catch (e) { toastError(e); }
}

mountDemoNotice();
readyBanner();
void boot();

// production / preview builds only: a service worker would get in the way of the dev server
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => { navigator.serviceWorker.register("/sw.js").catch(() => undefined); });
}
