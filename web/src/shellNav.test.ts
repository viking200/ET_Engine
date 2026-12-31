/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { css, media, rule, ruleIn, THEME_RULES } from "./cssTestUtil";
import type { KeyValueStore } from "./dismissals";
import mainSrc from "./main.ts?raw";
import dqSrc from "./pages/dq.ts?raw";
import quarantineSrc from "./pages/quarantine.ts?raw";
import { QUARANTINE_ROUTE } from "./quarantineView";
import { createShellNav, DOCK_QUERY, NAV_ICONS, type NavState, RAIL_KEY } from "./shellNav";

function setup(start: { docked?: boolean; kept?: string; refuses?: boolean } = {}) {
  const kept = new Map<string, string>(start.kept ? [[RAIL_KEY, start.kept]] : []);
  const store: KeyValueStore = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { if (start.refuses) throw new Error("full"); kept.set(k, v); }, removeItem: (k) => { kept.delete(k); } };
  const s = { docked: start.docked ?? false, dialog: false, log: [] as string[], seen: null as NavState | null };
  const nav = createShellNav({
    docked: () => s.docked, dialogOpen: () => s.dialog,
    paint: (state) => { s.seen = state; s.log.push("paint"); },
    hold: (on) => s.log.push(on ? "hold" : "give back"),
    focusInside: () => s.log.push("focus inside"), focusOpener: () => s.log.push("focus opener"),
  }, store);
  return { nav, s, kept };
}

describe("the drawer (a narrow window)", () => {
  it("opens over a page that is held, with the focus inside, and gives both back in that order", () => {
    const { nav, s } = setup();
    nav.show();
    expect(s.seen).toEqual({ docked: false, slim: false, open: true });
    expect(s.log).toEqual(["hold", "paint", "focus inside"]);
    s.log.length = 0;
    nav.close();
    expect(s.seen!.open).toBe(false);
    expect(s.log).toEqual(["give back", "paint", "focus opener"]); // an inert button could not take the focus
  });

  it("does each thing once, however often it is asked", () => {
    const { nav, s } = setup();
    nav.close(); nav.show(); nav.show(); nav.close(); nav.close();
    expect(s.log.filter((x) => x === "hold")).toHaveLength(1);
    expect(s.log.filter((x) => x === "give back")).toHaveLength(1);
  });

  it("closes on Escape, unless a dialog is in front or it is not open", () => {
    const { nav, s } = setup();
    expect(nav.escape()).toBe(false);
    nav.show(); s.dialog = true;
    expect(nav.escape()).toBe(false);
    expect(nav.state().open).toBe(true);
    s.dialog = false;
    expect(nav.escape()).toBe(true);
    expect(nav.state().open).toBe(false);
  });

  it("gives the page back when the window becomes wide, or the workspace goes away", () => {
    const { nav, s } = setup();
    nav.show(); s.docked = true; nav.modeChanged();
    expect(s.seen).toEqual({ docked: true, slim: false, open: false });
    expect(s.log).not.toContain("focus opener"); // that button is not there any more
    expect(s.log.filter((x) => x === "give back")).toHaveLength(1);
    s.docked = false; nav.show(); nav.end(); nav.end();
    expect(s.log.filter((x) => x === "give back")).toHaveLength(2);
    expect(nav.state().open).toBe(false);
  });

  it("knows nothing of icons only", () => {
    const { nav, kept } = setup({ kept: "slim" });
    expect(nav.state()).toEqual({ docked: false, slim: false, open: false });
    nav.toggleRail();
    expect(kept.get(RAIL_KEY)).toBe("slim");
  });
});

describe("the rail (a wide window)", () => {
  it("shows labels until it is collapsed, and remembers which", () => {
    const { nav, s, kept } = setup({ docked: true });
    expect(nav.state().slim).toBe(false);
    nav.toggleRail();
    expect([s.seen!.slim, kept.get(RAIL_KEY)]).toEqual([true, "slim"]);
    expect(setup({ docked: true, kept: "slim" }).nav.state().slim).toBe(true);
    nav.toggleRail();
    expect([s.seen!.slim, kept.has(RAIL_KEY)]).toEqual([false, false]);
  });

  it("collapses all the same where nothing can be stored", () => {
    const { nav, s } = setup({ docked: true, refuses: true });
    nav.toggleRail();
    expect(s.seen!.slim).toBe(true);
  });

  it("is never a drawer: it holds no page and leaves Escape alone", () => {
    const { nav, s } = setup({ docked: true });
    nav.show();
    expect(nav.escape()).toBe(false);
    expect(s.log).toEqual([]);
  });
});

describe("one panel (main.ts)", () => {
  it("holds the page links and the profile in a single element, used docked and as a drawer", () => {
    expect(mainSrc.match(/class: "rail"/g)).toHaveLength(1);
    expect(mainSrc).toContain('railToggle, links, h("div", { class: "rail-foot" }, help, menuHost), tip);'); // and Help over the profile, for all three
    expect(mainSrc).toContain('h("div", { class: "top-actions" }, themeButton())'); // the profile is not in the top bar as well
  });

  const pages = [...mainSrc.slice(mainSrc.indexOf("const TABS"), mainSrc.indexOf("\n];", mainSrc.indexOf("const TABS"))).matchAll(/\[("?\w+"?), "([^"]+)", (\w+)\]/g)].map((m) => ({ route: m[1]!.replace(/"/g, "").toLowerCase(), name: m[2], render: m[3] }));

  it("has an icon for each of the six pages, and no other link", () => {
    expect(pages.map((p) => p.name)).toEqual(["Overview", "Transactions", "Rewards", "Budget Plotter", "Setup", "System Health"]);
    expect(Object.keys(NAV_ICONS)).toEqual(pages.map((p) => p.route));
    for (const art of Object.values(NAV_ICONS)) { expect(art).toContain('stroke="currentColor"'); expect(art).toContain('aria-hidden="true"'); }
  });

  it("System Health is a page like the others, the sixth: its route, name, highlight and tooltip come from the one list", () => {
    expect(pages.at(-1)).toEqual({ route: "health", name: "System Health", render: "renderDq" });
    expect(mainSrc).toContain('const HEALTH = "health", SETUP = "setup";');
    expect(mainSrc).not.toMatch(/health-link|class: "foot"/);
  });

  it("with icons only, each control says its name beside it: pointed at with a mouse or reached with the keyboard, at once, and to the eye alone", () => {
    const tip = mainSrc.slice(mainSrc.indexOf("  function showTip("), mainSrc.indexOf("  /** What every drawing of a page shares"));
    expect(tip).toContain('named = on;\n    const name = on?.isConnected && rail.matches(".slim")'); // wide, the name is on it
    expect(mainSrc).toContain("showTip(named);"); // a new number of warnings changes its words, and does not take it away
    expect(tip).toContain('!rail.querySelector(".menu-list:not([hidden])")'); // nor over the menu
    expect(tip).toContain('on.matches(".menu-trigger") ? user.display_name : on.getAttribute("aria-label") ?? on.textContent'); // the name it has for everybody
    expect(tip).toContain('(e.target as Element).closest(".rail-item, .menu-trigger")');
    expect(tip).toContain('if (e.pointerType !== "mouse") return; const on = tipped(e); if (on !== pressed) { pressed = null; showTip(on); }');
    expect(tip).toContain('"pointerdown", (e) => { pressed = tipped(e); showTip(null); }'); // it does not stay over the page the press opened
    expect(tip).toContain('(e.target as Element).matches(":focus-visible") ? tipped(e) : null');
    for (const away of ['"pointerleave", () => { pressed = null; showTip(null); }', '"focusout", () => showTip(null)']) expect(tip).toContain(away);
    expect(mainSrc).toContain('const tip = h("div", { class: "rail-tip", "aria-hidden": "true", hidden: true });');
    expect(mainSrc).toContain('if (e.key !== "Escape") return; showTip(null);');
    expect(rule(".rail-tip")).toMatch(/position: absolute; left: calc\(100% \+ \.5rem\);.*background: var\(--panel\); color: var\(--text\);.*pointer-events: none;/);
  });

  it("one name at a time: the browser's own tooltip is only on the chip of a wide panel, where a long name is cut short", () => {
    expect(mainSrc).toContain('if (chip) chip.title = slim ? "" : user.display_name;');
    expect(mainSrc).not.toMatch(/railToggle\.title|\ba\.title/);
  });

  it("every icon has its name for those who do not see it, slim or wide", () => {
    expect(mainSrc).toContain('railToggle.setAttribute("aria-label", slim ? "Expand menu" : "Collapse menu");');
    expect(mainSrc).toContain('h("span", { class: "rail-label" }, label)');
    expect(css).toContain(".rail.slim :is(.rail-label, .menu-name, .menu-caret) { opacity: 0; }"); // faded, not taken away: the words still name the link
  });

  it("Quarantine is not in the panel but has its page and its name: System Health leads there and stays marked, and an old address still works", () => {
    expect(pages.map((p) => p.route)).not.toContain(QUARANTINE_ROUTE);
    expect(mainSrc).toContain("{ [QUARANTINE_ROUTE]: HEALTH }"); // its parent
    expect(mainSrc).toContain("[QUARANTINE_ROUTE]: renderQuarantine, dq: renderDq }");
    expect(mainSrc).toContain('[QUARANTINE_ROUTE]: "Quarantine" }'); // for the top bar
    expect(mainSrc).toContain("const on = b.dataset.tab === (PARENT[route] ?? route);");
    expect(mainSrc).toContain('if (on) b.setAttribute("aria-current", b.dataset.tab === route ? "page" : "true"); else b.removeAttribute("aria-current");'); // “page” only on the page itself
    expect(dqSrc).toContain('h("a", { class: "btn sm outlined", href: `#/${QUARANTINE_ROUTE}` }, "Open Quarantine")');
    expect(quarantineSrc).toContain('h("a", { class: "back-link", href: "#/health" }, "System Health")');
  });

  it("the link of System Health has the number of open warnings, in words too; a slim panel shows it on the icon", () => {
    expect(mainSrc).toContain('const healthCount = h("span", { class: "rail-count", "aria-hidden": "true" });');
    expect(mainSrc).toContain('link.setAttribute("aria-label", `System Health, ${openWords(reading, checks)}`); else link.removeAttribute("aria-label");'); // errors apart from warnings: healthCallout.test.ts
    expect(css).toContain(".rail-count:empty { display: none; }");
    expect(ruleIn(media(DOCK_QUERY), ".rail.slim .rail-count")).toContain("position: absolute");
  });

  it("an error among them is a square, warnings alone are round: not by the colour alone, and in a slim panel too", () => {
    expect(rule(".rail-count")).toContain("border-radius: 999px");
    expect(rule(".rail-count.late")).toMatch(/border-radius: [0-4]px; background: var\(--late-text\);/);
    expect(ruleIn(media(DOCK_QUERY), ".rail.slim .rail-count")).not.toContain("border-radius");
  });

  it("the first stop of the Tab key goes past it to the page; it is a button, because an address with # is a page of the app", () => {
    expect(mainSrc).toContain('const skip = h("button", { type: "button", class: "btn skip", onclick: () => content.focus() }, "Skip to content");');
    expect(mainSrc).toContain('h("header", { class: "top" }, skip, opener, brandLink,'); // with the bar it is out of reach behind an open drawer
    expect(mainSrc).toContain('h("main", { class: "content", id: "content", tabIndex: -1 })');
    expect(css).toMatch(/\.skip:not\(:focus\) \{[^}]*clip-path: inset\(50%\)/); // seen once it has the focus
    expect(rule(".skip")).toContain("position: fixed"); // it takes no room in the bar
  });

  it("every page has one main heading: the one of the shell is heard only where the page shows none, whatever the reason", () => {
    expect(mainSrc).toContain('const heading = h("h1", { class: "sr-only" });');
    expect(mainSrc).toContain('heading.textContent = PAGE_NAMES[route] ?? "";');
    expect(mainSrc).toContain('const oneHeading = (): void => { heading.hidden = !!content.querySelector("h1"); };');
    expect(mainSrc.match(/content\.replaceChildren\([^;]+;\n\s+oneHeading\(\);/g)).toHaveLength(mainSrc.match(/content\.replaceChildren\(/g)!.length); // after everything that goes up
    expect(css).toContain("[hidden] { display: none !important; }");
  });

  it("puts everything behind an open drawer out of reach, and lets go of it before another view comes", () => {
    expect(mainSrc).toContain('for (const el of [top, work, document.querySelector<HTMLElement>(".demo-notice")]) if (el) el.inert = on;');
    expect(mainSrc.match(/(?<!=> )endShell\(\);/g)).toHaveLength(3); // the entry screen, the next workspace, and a profile that is left
    expect(mainSrc).toContain("endShell = () => { over = true; stage.end(); nav.end();");
  });
});

describe("the profile at its foot", () => {
  it("is its initials and its name; the badge keeps its place when the panel is slim", () => {
    expect(mainSrc).toContain('avatarMark<HTMLElement>(h, user.display_name),\n    h("span", { class: "menu-name" }, user.display_name)');
    expect(css).toContain(".rail.slim :is(.rail-label, .menu-name, .menu-caret) { opacity: 0; }"); // the badge is not among what fades
  });
});

describe("how it looks (style.css)", () => {
  const wide = media(DOCK_QUERY);

  it("docks at the width the script asks about", () => expect(ruleIn(wide, ".shell")).toContain("display: flex"));

  it("is one opaque surface with a hairline edge and a shadow, over a scrim that covers the whole window", () => {
    const rail = rule(".rail"), scrim = rule(".scrim"), z = (r: string) => Number(/z-index: (\d+)/.exec(r)![1]);
    expect(rail).toContain("background: var(--panel)");
    expect(rail).toContain("border-right: 1px solid var(--rail-edge)");
    expect(rail).toContain("box-shadow: var(--drawer-shadow)");
    expect(rail).not.toMatch(/opacity|backdrop-filter|color-mix/);
    for (const [theme, tokens] of THEME_RULES) expect(tokens, theme).toMatch(/--panel: #[0-9a-f]{3,6};/);
    expect(scrim).toContain("position: fixed; inset: 0;");
    expect(z(rail)).toBeGreaterThan(z(scrim));
    // over the bar (40) and whatever a page puts in front (a row menu, 60), under the profile greeting (100)
    expect(z(scrim)).toBeGreaterThan(Math.max(z(rule(".top")), z(rule(".kebab-list"))));
    expect(z(rail)).toBeLessThan(z(rule(".transition-host")));
  });

  it("holds the page still behind the drawer without moving it sideways", () => {
    expect(rule("html.nav-open")).toContain("overflow: hidden");
    expect(css).toContain("html.nav-open body { padding-right: var(--scrollbar, 0px); }");
    expect(rule("html.nav-open .top")).toContain("margin-right: calc(-1 * var(--scrollbar, 0px))"); // no gap where the scrollbar was
  });

  it("the scrollbar is there on a short page too, so the bar and the panels stand still on the way to a long one; an open drawer still holds the page", () => {
    expect(rule("html:has(.shell)")).toBe(" overflow-y: scroll; ");
    expect(css.indexOf("html.nav-open { overflow: hidden; }")).toBeGreaterThan(css.indexOf("html:has(.shell) { overflow-y: scroll; }")); // as strong, so the later one counts
  });

  it("on the narrowest phones the bar is set closer, so that the name of every page fits", () => {
    const narrow = media("(max-width: 359px)");
    expect(ruleIn(narrow, ".top, .rail-head")).toContain("gap: .4rem"); // the drawer's as well: its mark lies over the bar's
    expect(ruleIn(narrow, ".top-page")).toMatch(/font-size: \.8\dem/);
  });

  it("keeps the top bar in view, slim, and as high as the entry screen's strip", () => {
    expect(rule(".top")).toContain("position: sticky; top: 0;");
    expect(rule(":root")).toContain("--bar: calc(3.5rem + env(safe-area-inset-top, 0px))");
    expect(rule("html")).toContain("scroll-padding-top: calc(var(--bar) + .5rem)");
    expect(rule(".top-actions")).toContain("margin-left: auto");
    expect(rule(".top-page")).toContain("text-overflow: ellipsis"); // on a phone the page's name gives way, nothing else
  });

  it("moves with the shared motion only", () => {
    for (const r of [rule(".rail"), rule(".rail.open"), rule(".scrim"), ruleIn(wide, ".rail, .rail:not(.open)")]) {
      expect(r).toMatch(/transition: (transform|opacity|width) var\(--motion-(fast|base|slow)\)/);
    }
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{\s*\*, \*::before, \*::after \{ animation: none !important; transition: none !important/);
  });
});
