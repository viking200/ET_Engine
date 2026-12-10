import "./style.css";
import { ApiError, api, describeError } from "./api";
import { renderDq } from "./pages/dq";
import { renderOverview } from "./pages/overview";
import { renderRewards } from "./pages/rewards";
import { renderSetup } from "./pages/setup";
import { renderTransactions } from "./pages/transactions";
import { type Ctx, theme, users } from "./state";
import type { DqResult, Envelope, User } from "./types";
import { badge, busy, confirmDialog, field, h, openModal, textInput, toast, toastError, toastRun } from "./ui";

const TABS: [string, string, (c: Ctx) => Promise<HTMLElement>][] = [
  ["overview", "Overview", renderOverview],
  ["transactions", "Transactions", renderTransactions],
  ["rewards", "Rewards", renderRewards],
  ["setup", "Setup", renderSetup],
  ["dq", "Data quality", renderDq],
];

const app = document.getElementById("app")!;
let renderToken = 0; // drops results of superseded renders (fast tab / user switching)

const currentTab = (): string => {
  const t = location.hash.replace(/^#\/?/, "");
  return TABS.some(([k]) => k === t) ? t : "overview";
};

// --- registration / switching ---------------------------------------------------------------------
function registerForm(onDone: (u: User) => void, close?: () => void): HTMLElement {
  const f = h("form", { class: "form" });
  const name = textInput("display_name", "", { required: true, maxLength: 120, placeholder: "e.g. Asha" });
  f.append(field("Your name", name, "Stored on this device's database only — no password, no remote login."),
    h("div", { class: "row end" },
      close ? h("button", { type: "button", class: "btn", onclick: close }, "Cancel") : null,
      h("button", { type: "submit", class: "btn primary" }, "Create user")));
  f.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void busy(f.querySelector("button[type=submit]"), async () => {
      const u = await api.createUser(name.value.trim());
      users.add(u); users.setActive(u.user_id);
      close?.();
      toast("ok", `Welcome, ${u.display_name}`, [`User id ${u.user_id}`]);
      onDone(u);
    });
  });
  return f;
}

function existingUserForm(onDone: (u: User) => void, close?: () => void): HTMLElement {
  const f = h("form", { class: "form" });
  const id = textInput("user_id", "", { required: true, placeholder: "u_1234abcd5678" });
  f.append(field("Existing user id", id, "Use this to reconnect to a user already in the database."),
    h("div", { class: "row end" }, close ? h("button", { type: "button", class: "btn", onclick: close }, "Cancel") : null,
      h("button", { type: "submit", class: "btn" }, "Add user")));
  f.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void busy(f.querySelector("button[type=submit]"), async () => {
      const u = await api.getUser(id.value.trim());
      users.add(u); users.setActive(u.user_id);
      close?.();
      onDone(u);
    });
  });
  return f;
}

async function verifyUsers(): Promise<User[]> {
  // Drop locally remembered users the database no longer knows (404). Network errors keep them.
  const keep: User[] = [];
  for (const u of users.all()) {
    try { keep.push(await api.getUser(u.user_id)); } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) keep.push(u);
    }
  }
  users.save(keep);
  const active = users.activeId();
  if (active && !keep.some((u) => u.user_id === active)) localStorage.removeItem("cc.activeUser");
  return keep;
}

function themeButton(): HTMLElement {
  const label = () => (theme.get() === "dark" ? "☀ Light" : "☾ Dark");
  const b = h("button", { class: "btn ghost", "aria-label": "Toggle light/dark theme", onclick: () => { theme.toggle(); b.textContent = label(); } }, label());
  return b;
}

function welcome(known: User[], apiError?: unknown): void {
  app.replaceChildren(h("main", { class: "narrow" },
    h("div", { class: "row between" }, h("h1", null, "Card Expense & Rewards"), themeButton()),
    apiError ? h("div", { class: "banner error" }, h("strong", null, describeError(apiError).title), ...describeError(apiError).lines.map((l) => h("div", null, l)),
      h("button", { class: "btn sm", onclick: () => void boot() }, "Retry")) : null,
    h("section", { class: "panel" },
      h("h2", null, known.length ? "Choose a user" : "Create your profile"),
      h("p", { class: "muted" }, "Track card spend, EMIs and rewards. Everything is stored locally and scoped to the user you pick."),
      known.length ? h("div", { class: "stack tight" }, known.map((u) => h("button", { class: "btn block", onclick: () => { users.setActive(u.user_id); void boot(); } }, `${u.display_name} · ${u.user_id}`))) : null,
      h("h3", null, known.length ? "Or add another user" : "Register"),
      registerForm(() => void boot())),
    h("section", { class: "panel" }, h("h3", null, "Reconnect to an existing user"), existingUserForm(() => void boot()))));
}

// --- shell -----------------------------------------------------------------------------------------
async function shell(user: User, all: User[]): Promise<void> {
  const banner = h("div", { class: "banner-host" });
  const content = h("main", { class: "content", id: "content" });
  const tabsEl = h("nav", { class: "tabs", role: "tablist" });
  let lastEnv: Envelope<DqResult> | null = null;

  const switcher = h("select", { class: "user-select", "aria-label": "Active user", onchange: (e: Event) => {
    const v = (e.target as HTMLSelectElement).value;
    users.setActive(v); void boot();
  } }, all.map((u) => h("option", { value: u.user_id, selected: u.user_id === user.user_id }, u.display_name)));

  const ctx: Ctx = {
    user,
    go: (tab) => { location.hash = `#/${tab}`; },
    refresh: async () => { await Promise.all([loadBanner(), loadPage()]); },
    afterWrite: async (what, run) => { toastRun(run, what); await ctx.refresh(); },
  };

  async function loadBanner(): Promise<void> {
    try { lastEnv = await api.dqResults(user.user_id); } catch { lastEnv = null; }
    banner.replaceChildren(...bannerNodes(lastEnv, ctx));
  }

  async function loadPage(): Promise<void> {
    const token = ++renderToken;
    const tab = currentTab();
    for (const b of tabsEl.querySelectorAll("a")) b.classList.toggle("active", b.dataset.tab === tab);
    const scroll = window.scrollY;
    if (!content.firstChild) content.append(h("p", { class: "muted pad" }, "Loading…"));
    try {
      const page = await TABS.find(([k]) => k === tab)![2](ctx);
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

  for (const [key, label] of TABS) tabsEl.append(h("a", { href: `#/${key}`, dataset: { tab: key }, role: "tab" }, label));
  window.onhashchange = () => { content.replaceChildren(); void loadPage(); };

  app.replaceChildren(
    h("header", { class: "top" },
      h("div", { class: "brand" }, "Card Expense & Rewards"),
      h("div", { class: "row wrap grow end" },
        switcher,
        h("button", { class: "btn", onclick: () => openModal("Add user", (close) => h("div", { class: "stack" },
          registerForm(() => void boot(), close), existingUserForm(() => void boot(), close))) }, "+ User"),
        h("button", { class: "btn ghost", title: "Remove this user from this browser's list (data stays in the database)", onclick: async () => {
          if (await confirmDialog(`Forget ${user.display_name} on this device?`, "Only removes the shortcut in this browser. The user and all data remain in the database; you can reconnect using the user id: " + user.user_id, "Forget")) {
            users.remove(user.user_id); void boot();
          }
        } }, "Forget"),
        themeButton())),
    banner, tabsEl, content);
  await ctx.refresh();
}

function bannerNodes(env: Envelope<DqResult> | null, ctx: Ctx): Node[] {
  if (!env?.run) return [];
  const out: Node[] = [];
  const run = env.run;
  if (run.status === "FAILED") {
    out.push(h("div", { class: "banner error", role: "alert" }, h("strong", null, "The latest pipeline run FAILED."),
      h("div", null, run.error_message ?? "No error message recorded."), h("div", { class: "muted" }, "The tables below show whatever the last successful rebuild left.")));
  }
  if (env.dq_failed) {
    out.push(h("div", { class: "banner error", role: "alert" },
      h("div", { class: "row between wrap" }, h("strong", null, `Data-quality check${env.failing_checks.length === 1 ? "" : "s"} FAILED — figures below are shown but flagged, do not rely on them yet.`),
        h("button", { class: "btn sm", onclick: () => ctx.go("dq") }, "Open checks")),
      h("ul", null, env.failing_checks.map((c) => h("li", null, h("strong", null, c.check_name), `: ${c.detail}`))),
    ));
  } else if (env.warnings.length) {
    out.push(h("div", { class: "banner warn" },
      h("details", null, h("summary", null, badge("WARN"), ` ${env.warnings.length} data-quality warning${env.warnings.length === 1 ? "" : "s"} on the latest run`),
        h("ul", null, env.warnings.map((c) => h("li", null, h("strong", null, c.check_name), `: ${c.detail}`))))));
  }
  return out;
}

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

