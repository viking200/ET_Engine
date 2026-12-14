import { showDqBanner } from "./dqBanner";
import { menuLeft } from "./menuPosition";
import { deletePanel, deleteProfile, forgetPanel, forgetProfile } from "./profileActions";
import { dedupeProfiles, duplicateWarning, findProfileByName, takenProfile } from "./profiles";
import "./style.css";
import { ApiError, api, describeError } from "./api";
import { renderDq } from "./pages/dq";
import { renderOverview } from "./pages/overview";
import { renderRewards } from "./pages/rewards";
import { renderSetup } from "./pages/setup";
import { renderTransactions } from "./pages/transactions";
import { type Ctx, theme, users } from "./state";
import type { DqResult, Envelope, User } from "./types";
import { busy, field, h, openModal, textInput, toast, toastError, toastRun } from "./ui";

type Page = (c: Ctx) => Promise<HTMLElement>;

/** The four primary tabs shown in the main nav. */
const TABS: [string, string, Page][] = [
  ["overview", "Overview", renderOverview],
  ["transactions", "Transactions", renderTransactions],
  ["rewards", "Rewards", renderRewards],
  ["setup", "Setup", renderSetup],
];
/** Pages reachable by route but not in the main nav (System Health opens from the footer). */
const HEALTH = "health";
const ROUTES: Record<string, Page> = { ...Object.fromEntries(TABS.map(([k, , r]) => [k, r])), [HEALTH]: renderDq, dq: renderDq };

const app = document.getElementById("app")!;
let renderToken = 0; // drops results of superseded renders (fast tab / user switching)

const currentRoute = (): string => {
  const t = location.hash.replace(/^#\/?/, "");
  return t in ROUTES ? (t === "dq" ? HEALTH : t) : "overview";
};

const welcomeToast = (u: User) => toast("ok", `Welcome ${u.display_name}`);

// --- registration / switching ---------------------------------------------------------------------
function registerForm(onDone: (u: User) => void, close?: () => void): HTMLElement {
  const f = h("form", { class: "form" });
  const name = textInput("display_name", "", { required: true, maxLength: 120, placeholder: "e.g. Asha" });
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
      close?.();
      welcomeToast(u);
      onDone(u);
    });
  });
  return f;
}

/** Make `u` the active profile (adding it to this device's list) and re-render. */
function switchTo(u: User): void {
  users.add(u); users.setActive(u.user_id);
  welcomeToast(u);
  void boot();
}

async function verifyUsers(): Promise<User[]> {
  // Drop locally remembered users the database no longer knows (404). Network errors keep them.
  const keep: User[] = [];
  for (const u of users.all()) {
    try { keep.push(await api.getUser(u.user_id)); } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) keep.push(u);
    }
  }
  const active = users.activeId();
  // Names are refreshed from the server above; collapse same-name entries (the active profile wins).
  const clean = dedupeProfiles(keep, active);
  users.save(clean);
  if (active && !clean.some((u) => u.user_id === active)) localStorage.removeItem("cc.activeUser");
  return clean;
}

function themeButton(): HTMLElement {
  const label = () => (theme.get() === "dark" ? "☀ Light" : "☾ Dark");
  const b = h("button", { class: "btn ghost", "aria-label": "Toggle light/dark theme", onclick: () => { theme.toggle(); b.textContent = label(); } }, label());
  return b;
}

function welcome(known: User[], apiError?: unknown): void {
  window.onhashchange = null; // no shell: nothing may re-render (or fetch) for a previous profile
  app.replaceChildren(h("main", { class: "narrow" },
    h("div", { class: "row between" }, h("h1", null, "Card Expense & Rewards"), themeButton()),
    apiError ? h("div", { class: "banner error" }, h("strong", null, describeError(apiError).title), ...describeError(apiError).lines.map((l) => h("div", null, l)),
      h("button", { class: "btn sm", onclick: () => void boot() }, "Retry")) : null,
    h("section", { class: "panel" },
      h("h2", null, known.length ? "Choose a profile" : "Create your profile"),
      h("p", { class: "muted" }, "Track card spend, EMIs and rewards. Everything is stored locally and scoped to the profile you pick."),
      known.length ? h("div", { class: "stack tight" }, known.map((u) => h("button", { class: "btn block", onclick: () => switchTo(u) }, u.display_name))) : null,
      h("h3", null, known.length ? "Or create another profile" : "New profile"),
      registerForm(() => void boot()))));
}

// --- shell -----------------------------------------------------------------------------------------
/** `<username> ▾` menu: switch profile, add profile, remove from this device. Opens on click only. */
function userMenu(user: User, all: User[]): HTMLElement {
  const wrap = h("div", { class: "menu" });
  const list = h("div", { class: "menu-list", role: "menu", hidden: true });
  const trigger = h("button", { class: "btn ghost menu-trigger", "aria-haspopup": "menu", "aria-expanded": "false" }, `${user.display_name} ▾`);
  // Right-aligned with the trigger, but kept inside the viewport (the header wraps on narrow screens).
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
    h("button", { class: `menu-item ${cls}`, role: "menuitem", onclick: () => { setOpen(false); onclick(); } }, label);

  const others = all.filter((u) => u.user_id !== user.user_id);
  list.append(
    h("div", { class: "menu-label" }, "Profiles"),
    h("div", { class: "menu-item current", "aria-current": "true" }, `✓ ${user.display_name}`),
    ...others.map((u) => item(u.display_name, () => switchTo(u))),
    h("hr", { class: "menu-sep" }),
    item("Add profile", () => openModal("Add profile", (close) => registerForm(() => void boot(), close))),
    h("hr", { class: "menu-sep" }),
    item("Forget profile", () => openForget(user)),
    item("Delete profile", () => openDelete(user), "danger"));
  wrap.append(trigger, list);
  return wrap;
}

// --- forget / delete profile -------------------------------------------------------------------------
/** A dialog that is only the given confirmation panel (Escape = Cancel). */
function openPanel(build: (close: () => void) => HTMLElement): void {
  const dlg = h("dialog", { class: "dlg confirm-dlg" });
  const close = () => { if (dlg.open) dlg.close(); dlg.remove(); };
  dlg.append(build(close));
  dlg.addEventListener("cancel", () => dlg.remove());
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
    onConfirm: () => { forgetProfile(sessionDeps(close)); toast("info", `Logged out of ${user.display_name}`); },
  }));
}

function openDelete(user: User): void {
  openPanel((close) => deletePanel<HTMLElement>(h, user, {
    onCancel: close,
    onConfirm: (btn) => void busy(btn as HTMLButtonElement, async () => {
      await deleteProfile(user, { ...sessionDeps(close), deleteRemote: (id) => api.deleteUser(id), removeLocal: (id) => users.remove(id) });
      toast("ok", `${user.display_name} was deleted`);
    }),
  }));
}

async function shell(user: User, all: User[]): Promise<void> {
  const banner = h("div", { class: "banner-host" });
  const content = h("main", { class: "content", id: "content" });
  const tabsEl = h("nav", { class: "tabs", "aria-label": "Main" });
  const healthLink = h("a", { href: `#/${HEALTH}`, class: "health-link" }, "System Health");
  const healthNote = h("span", { class: "muted" });
  let lastEnv: Envelope<DqResult> | null = null;

  const ctx: Ctx = {
    user,
    go: (tab) => { location.hash = `#/${tab}`; },
    refresh: async () => { await Promise.all([loadStatus(), loadPage()]); },
    afterWrite: async (what, run) => { toastRun(run, what); await ctx.refresh(); },
  };

  async function loadStatus(): Promise<void> {
    try { lastEnv = await api.dqResults(user.user_id); } catch { lastEnv = null; }
    banner.replaceChildren(...bannerNodes(lastEnv, ctx));
    const n = lastEnv?.warnings.length ?? 0;
    healthNote.textContent = n ? `· ${n} warning${n === 1 ? "" : "s"}` : "";  }

  async function loadPage(): Promise<void> {
    const token = ++renderToken;
    const route = currentRoute();
    for (const b of tabsEl.querySelectorAll("a")) {
      const on = b.dataset.tab === route;
      b.classList.toggle("active", on);
      if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    }
    healthLink.classList.toggle("active", route === HEALTH);
    const scroll = window.scrollY;
    if (!content.firstChild) content.append(h("p", { class: "muted pad" }, "Loading…"));
    try {
      const page = await ROUTES[route]!(ctx);
      if (token !== renderToken) return;
      content.replaceChildren(page);
      window.scrollTo(0, scroll);
    } catch (e) {
      if (token !== renderToken) return;
      const d = describeError(e);
      content.replaceChildren(h("div", { class: "banner error" }, h("strong", null, d.title), ...d.lines.map((l) => h("div", null, l)),
        h("button", { class: "btn sm", onclick: () => void ctx.refresh() }, "Retry")));
    }
  }

  for (const [key, label] of TABS) tabsEl.append(h("a", { href: `#/${key}`, dataset: { tab: key } }, label));
  // every navigation re-reads the latest run too, so the banner never outlives the run it describes
  window.onhashchange = () => { content.replaceChildren(); void loadStatus(); void loadPage(); };

  app.replaceChildren(
    h("header", { class: "top" },
      h("div", { class: "brand" }, "Card Expense & Rewards"),
      h("div", { class: "row end" }, themeButton(), userMenu(user, all))),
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
  if (run.status === "FAILED") {
    out.push(h("div", { class: "banner error", role: "alert" }, h("strong", null, "The latest pipeline run FAILED."),
      h("div", null, run.error_message ?? "No error message recorded."), h("div", { class: "muted" }, "The tables below show whatever the last successful rebuild left.")));
  }
  if (showDqBanner(env, dqDismissed())) {
    const el: HTMLElement = h("div", { class: "banner error dismissible", role: "alert" },
      h("button", { class: "x", "aria-label": "Dismiss", onclick: () => { dismissDq(run.run_id); el.remove(); } }, "×"),
      h("div", { class: "row between wrap" }, h("strong", null, `Data-quality check${env.failing_checks.length === 1 ? "" : "s"} FAILED — figures below are shown but flagged, do not rely on them yet.`),
        h("button", { class: "btn sm", onclick: () => ctx.go(HEALTH) }, "Open System Health")),
      h("ul", null, env.failing_checks.map((c) => h("li", null, h("strong", null, c.check_name), `: ${c.detail}`))),
    );
    out.push(el);
  }
  return out;
}

// The DQ banner is dismissed per run: a later run that fails again shows it again.
const DQ_DISMISSED_KEY = "cc.dqDismissedRun";
const dqDismissed = (): string | null => { try { return sessionStorage.getItem(DQ_DISMISSED_KEY); } catch { return null; } };
const dismissDq = (runId: string): void => { try { sessionStorage.setItem(DQ_DISMISSED_KEY, runId); } catch { /* not kept */ } };

// --- boot -------------------------------------------------------------------------------------------
async function boot(): Promise<void> {
  ++renderToken;
  try {
    await api.health();
  } catch (e) {
    welcome(users.all(), e);
    return;
  }
  const known = await verifyUsers();
  const active = known.find((u) => u.user_id === users.activeId());
  if (!active) { welcome(known); return; }
  try { await shell(active, known); } catch (e) { toastError(e); }
}

void boot();

