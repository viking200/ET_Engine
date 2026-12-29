/// <reference types="vite/client" />
// Help held to the app it is about: each page has its answers, each entry leads to a place that is there, each name in quotes is one the app uses,
// and each number is the one the code goes by. So a text that is out of date fails here. How it opens and closes is at the end.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { displayCase } from "./combo";
import { contrast, css, media, onStrongPage, rule, ruleIn, THEME_RULES } from "./cssTestUtil";
import { olderWords } from "./cycleView";
import { type FakeElement, type FakePage, fakePage } from "./fakeDom";
import { all, type El, h, press, tags, text } from "./fakeEl";
import { ENTRY_HELP, type HelpTarget, INDEX, PROFILE_TOPICS, QUARANTINE_NOTE, type Topic, TOPICS } from "./help";
import { HELP_TITLE, helpView, openHelp, PROFILE_MENU } from "./helpView";
import { createLeaveGuard } from "./homeGuard";
import mainSrc from "./main.ts?raw";
import { OTHER } from "./merchantMap";
import { DUE_SOON_DAYS, HIGH_UTILIZATION_BPS } from "./overviewAlerts";
import quarantineSrc from "./pages/quarantine.ts?raw";
import transactionsSrc from "./pages/transactions.ts?raw";
import { NEAR_CAP_PERCENT, SPENT_CAP_PERCENT } from "./rewardsView";
import { RULE_ORDER } from "./setupForm";
import { RULES_OPEN } from "./setupView";
import { HELP_ICON, NAV_ICONS } from "./shellNav";
import type { CycleSummary } from "./types";

// --- the app, as its source has it ---------------------------------------------------------------------------------------------
/** Every part of the app but Help itself, without the remarks: those may name a control that is long gone. */
const SOURCES = Object.fromEntries(Object.entries(import.meta.glob<string>(["./**/*.ts", "!./**/*.test.ts", "!./help.ts", "!./helpView.ts", "!./fake*.ts", "!./cssTestUtil.ts"], { query: "?raw", import: "default", eager: true }))
  .map(([file, src]) => [file, src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1")]));
/** The pages: route, name, and the file that draws it. */
const PAGES = [...mainSrc.matchAll(/^ {2}\[(\w+|"\w+"), "([^"]+)", (\w+)\]/gm)].map((m) => ({ route: m[1]!.replace(/"/g, "").toLowerCase(), name: m[2]!, render: m[3]! })).concat({ route: "quarantine", name: "Quarantine", render: "renderQuarantine" })
  .map((p) => ({ ...p, file: `./${new RegExp(`\\b${p.render}\\b[^}]*\\} from "\\./(pages/\\w+)"`).exec(mainSrc)![1]}.ts` }));
const NAMES = Object.fromEntries(PAGES.map((p) => [p.route, p.name]));
/** A file and all it is made of. */
function madeOf(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file) || !SOURCES[file]) return seen;
  seen.add(file);
  for (const m of SOURCES[file]!.matchAll(/from "(\.{1,2}\/[^"]+)"/g)) madeOf(`.${new URL(m[1]!, `http://x/${file.slice(2)}`).pathname}.ts`, seen);
  return seen;
}
/** Whether these files have the name as a whole string: `"Edit"`, not the middle of "Edited". A colon or a number in brackets may come after it. */
const uses = (files: Iterable<string>, name: string): boolean => {
  const whole = new RegExp(`(["\`])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?::? ?\\1| \\(\\$\\{)`);
  return [...files].some((f) => whole.test(SOURCES[f]!));
};
const every = (topics: readonly Topic[]): string => topics.flatMap((t) => [t.title, ...t.text]).join("\n");

describe("the answers (help.ts)", () => {
  it("every page has some, Quarantine as well, and no page that is not there has any", () => {
    expect(PAGES.map((p) => p.route)).toEqual(["overview", "transactions", "rewards", "budget", "setup", "health", "quarantine"]);
    expect(Object.keys(TOPICS)).toEqual(PAGES.map((p) => p.route));
    for (const [route, topics] of [...Object.entries(TOPICS), ["profile", PROFILE_TOPICS], ["entry", [ENTRY_HELP]]] as const) {
      expect(topics.length, route).toBeGreaterThan(0);
      expect(new Set(topics.map((t) => t.title)).size, route).toBe(topics.length);
      for (const t of topics) { expect(t.title).toMatch(/\S/); expect(t.text.length, t.title).toBeGreaterThan(0); for (const p of t.text) expect(p, t.title).toMatch(/^\S.*[.]$/); }
    }
  });

  it("each surface that needs one has it, where it is asked about", () => {
    const about: Record<string, RegExp[]> = {
      overview: [/overdue longest/, /credit, which lowers your next bill/, /To undo it, delete that payment/, /nothing comes while CardLedger is closed/],
      transactions: [/category of its purchase/, /“Add anyways”/, /“Set category…”/, /“Convert to EMI”/, /CSV file/, /Delete the refunds of a purchase first/, /stay for the next entry/],
      rewards: [/“Ended”/, /circle.*triangle.*square.*dash/, /earned nothing/, /Unsettled means/],
      budget: [/it is a range/, /High is never cut/, /“Save draft” keeps/, /go when you reload/],
      setup: [/start day/, /in this order: Excluded, Merchant, Category, Base/, /“Merchants”/, /only switched off/],
      health: [/figures may be wrong/, /“Dismissed warnings”/, /Nothing you saved is lost/],
      quarantine: [/None of them is in your figures/, /import the file again/, /keeps the row after you have corrected it/],
    };
    for (const [route, wanted] of Object.entries(about)) for (const it of wanted) expect(every(TOPICS[route]!), route).toMatch(it);
    expect(every(PROFILE_TOPICS)).toMatch(/Forget only logs you out.*Delete removes the profile and all its data/);
  });

  it("every name in quotes is one that the app uses, as a whole", () => {
    const quoted = [...`${Object.values(TOPICS).map(every).join("\n")}\n${every(PROFILE_TOPICS)}\n${every([ENTRY_HELP])}`.matchAll(/“([^”]+)”/g)].map((m) => m[1]!), files = Object.keys(SOURCES);
    expect(quoted.length).toBeGreaterThan(20);
    for (const name of quoted) expect(uses(files, name) || name === displayCase(OTHER), `“${name}”`).toBe(true); // the category a purchase has without one
    for (const wrong of ["Mark as cleared", "Set categor", "Save drafts", "dit"]) expect(uses(files, wrong), wrong).toBe(false); // the check can fail
  });

  it("the numbers are those the code goes by", () => {
    expect(every(TOPICS.overview!)).toContain(`from ${DUE_SOON_DAYS} days before it is due`);
    expect(every(TOPICS.overview!)).toContain(`from ${HIGH_UTILIZATION_BPS / 100}% of the limit`);
    expect(every(TOPICS.rewards!)).toContain(`a triangle from ${NEAR_CAP_PERCENT}% used, a square from ${SPENT_CAP_PERCENT}%`);
    expect(every(TOPICS.setup!)).toContain(`more than ${RULES_OPEN} rules in all`);
    expect(RULE_ORDER).toContain("Excluded › Merchant › Category › Base");
    expect([/const MAX_IMPORT_ROWS = (\d+);/.exec(transactionsSrc)![1], /const MAX_UPLOAD_BYTES = (\d+) \* 1024 \* 1024;/.exec(transactionsSrc)![1]]).toEqual(["1000", "5"]);
    expect(every(TOPICS.transactions!)).toContain("1,000 rows and 5 MB");
  });

  it("does not promise that a deleted entry stays away: an import in the app brings it back", () => {
    expect(every(TOPICS.transactions!)).toContain("If you import the file again, the deleted row comes back.");
  });
});

describe("where do I find…? (help.ts)", () => {
  const page = (to: HelpTarget): string | null => ("page" in to ? to.page : null);

  it("has 31 entries, each once and each with one place to go to", () => {
    expect(INDEX).toHaveLength(31);
    expect(new Set(INDEX.map((e) => e.want)).size).toBe(31);
    for (const e of INDEX) expect(Object.keys(e.to), e.want).toHaveLength(1);
    expect(PAGES.map((p) => [p.route, INDEX.filter((e) => page(e.to) === p.route).length])).toEqual([["overview", 6], ["transactions", 10], ["rewards", 2], ["budget", 4], ["setup", 4], ["health", 2], ["quarantine", 1]]);
    expect(INDEX.filter((e) => page(e.to) === null).map((e) => [e.want, e.to])).toEqual([["Change the text size", { menu: "size" }], ["Switch, rename, forget or delete a profile", { menu: "profile" }]]);
  });

  it("the control it names is on the page it leads to", () => {
    const own: Record<string, () => boolean> = {
      "Show … older statements": () => /^Show \d+ older .*statements/.test(olderWords([{ payment_status: "PAID" }, { payment_status: "PAID" }] as CycleSummary[]).show),
      "Your name": () => mainSrc.includes('h("span", { class: "menu-name" }, user.display_name)'),
    };
    for (const e of INDEX) {
      const files = madeOf(PAGES.find((p) => p.route === page(e.to))?.file ?? "./profileMenu.ts");
      expect(files.size, e.want).toBeGreaterThan(1);
      if (own[e.at]) expect(own[e.at]!(), e.at).toBe(true);
      else for (const name of e.at.split(" › ")) if (!name.startsWith("⋮")) expect(uses(files, name), `“${name}” for “${e.want}”`).toBe(true);
    }
    expect(uses(madeOf("./pages/rewards.ts"), "Import CSV")).toBe(false); // it is told apart from the other pages
  });

  it("says nothing of the dark levels, which Light does not mention either", () => {
    expect(`${Object.values(TOPICS).map(every).join(" ")} ${JSON.stringify(INDEX)}`).not.toMatch(/\bdark\b|slate|pitch/i);
  });
});

describe("the dialog (helpView.ts)", () => {
  const show = (route: string, on = { close: vi.fn(), pick: vi.fn() }): { view: El; on: typeof on } => ({ view: helpView<El>(h, route, NAMES, on), on });
  const plain = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };

  it.each(PAGES.map((p) => [p.name, p.route]))("%s: is called by the page, has its answers folded, then the profile and all of the index", (name, route) => {
    const { view } = show(route), title = tags(view, "h3")[0]!;
    expect([title.attrs.id, text(title)]).toEqual([HELP_TITLE, `Help: ${name}`]);
    expect(tags(view, "details").map((d) => [text(tags(d, "summary")[0]!), tags(d, "p").map(text), d.attrs.open])).toEqual([...TOPICS[route]!, ...PROFILE_TOPICS].map((t) => [t.title, t.text, undefined]));
    expect(tags(view, "h4").map(text)).toEqual(["Your profile", "Where do I find…?"]);
    expect(tags(view, "h5").map(text)).toEqual([...PAGES.map((p) => p.name), PROFILE_MENU]);
    expect(tags(view, "li").map((li) => li.kids.map((k) => text(k)))).toEqual(INDEX.map((e) => [e.want, e.at]));
  });

  it("a page is a link with its address, so it can be opened beside this one; the profile menu, which has none, is a button", () => {
    const { view } = show("overview"), go = all(view, (x) => x.attrs.class === "help-go");
    expect(go.map((x) => [x.tag, x.attrs.href])).toEqual(INDEX.map((e) => ("page" in e.to ? ["a", `#/${e.to.page}`] : ["button", undefined])));
  });

  it("a plain click is not followed by the browser but handed on; one that opens a new tab is left alone, and Help stays", () => {
    const { view, on } = show("overview"), link = tags(view, "a")[1]!, click = (e: object) => { const preventDefault = vi.fn(); (link.attrs.onclick as (e: object) => void)({ ...plain, preventDefault, ...e }); return preventDefault.mock.calls.length; };
    expect([click({ ctrlKey: true }), click({ button: 1 }), on.pick.mock.calls.length]).toEqual([0, 0, 0]);
    expect([click({}), on.pick.mock.calls]).toEqual([1, [[{ page: "overview" }]]]);
    press(view, "Change the text size");
    expect(on.pick).toHaveBeenLastCalledWith({ menu: "size" });
    press(view, "×");
    expect(on.close).toHaveBeenCalledOnce();
  });
});

describe("opening it, and going on from it (openHelp)", () => {
  let page: FakePage, ui: typeof import("./ui"), log: string[];
  beforeEach(async () => {
    page = fakePage(); Object.assign(page.window, { matchMedia: () => ({ matches: true, addEventListener: () => undefined }) }); // still pages: a dialog goes at once
    vi.stubGlobal("MutationObserver", class { observe(): void { /* nothing is watched */ } }); vi.resetModules(); ui = await import("./ui"); log = [];
  });
  afterEach(async () => { await settle(); vi.unstubAllGlobals(); }); // the frames in which a dialog comes need the page
  const dialogs = (): FakeElement[] => page.body.querySelectorAll("dialog[open]"), settle = (): Promise<void> => new Promise((go) => { setTimeout(go, 20); });
  const say = (what: string): void => { log.push(`${what}${dialogs().length ? " behind a dialog" : ""}`); };
  const open = (goTo: (to: string) => void = (to) => say(`to ${to}`)): FakeElement => {
    openHelp<HTMLElement>({ h: ui.h as never, route: () => "transactions", names: NAMES, closeDrawer: () => say("the drawer goes"), open: (build, closed) => ui.openSlip({ class: "slip help layered", "aria-labelledby": HELP_TITLE }, build, closed), goTo, openMenu: (spot) => say(`menu: ${spot}`) });
    return dialogs()[0]!;
  };
  const go = (dlg: FakeElement, want: string): void => { dlg.querySelectorAll(".help-go").find((x) => x.textContent === want)!.fire("click", { button: 0 }); };

  it("the drawer goes first, then Help comes, with a name", () => {
    const dlg = open();
    expect([log, dialogs().length, page.body.querySelector(`#${dlg.getAttribute("aria-labelledby")}`)!.textContent]).toEqual([["the drawer goes"], 1, "Help: Transactions"]);
  });

  it("a page is gone to once Help has closed, never from inside it, and once", async () => {
    const dlg = open();
    go(dlg, "Mark a whole statement as paid");
    expect(log).toEqual(["the drawer goes"]); // not yet
    go(dlg, "Set a monthly target"); // a second press, while it fades
    await settle();
    expect([log.length, log[1], page.body.querySelectorAll("dialog").length]).toEqual([2, expect.not.stringContaining("behind a dialog"), 0]);
  });

  it("the profile menu is opened once Help has closed", async () => {
    go(open(), "Change the text size"); await settle();
    go(open(), "Switch, rename, forget or delete a profile"); await settle();
    expect(log).toEqual(["the drawer goes", "menu: size", "the drawer goes", "menu: profile"]);
  });

  it("closed in any other way, it leads nowhere", async () => {
    for (const away of [(d: FakeElement) => d.fire("cancel"), (d: FakeElement) => d.querySelector(".slip-close")!.click(), (d: FakeElement) => { d.fire("pointerdown", { clientX: 900, clientY: 900 }); d.fire("click", { clientX: 900, clientY: 900 }); }]) {
      away(open()); await settle();
      expect(dialogs()).toHaveLength(0);
    }
    expect(log).toEqual(Array(3).fill("the drawer goes"));
  });

  it("so whoever has something half typed is asked first; from inside the dialog nobody would be, and nothing would happen", async () => {
    const asked: string[] = [], places: (number | null)[] = [null], routes = ["transactions"];
    let at = 0;
    const changed = createLeaveGuard({ place: () => places[at]!, number: (n) => { places[at] = n; }, go: (by) => { at += by; changed(); }, page: () => NAMES[routes[at]!]!, dialogOpen: () => dialogs().length > 0, dirty: () => true,
      confirmDiscard: (to) => { asked.push(to); return new Promise(() => undefined); }, resetDirty: () => undefined, leave: () => { log.push("left"); } });
    const follow = (to: string): void => { routes[++at] = to; places[at] = null; changed(); };
    go(open(follow), "See how much of a cap is left"); await settle();
    expect([asked, log, routes[at]]).toEqual([["Rewards"], ["the drawer goes"], "transactions"]);
    open(); follow("rewards"); // as if it were gone to from inside
    expect(asked).toEqual(["Rewards"]);
  });
});

describe("where it is (main.ts, pages/quarantine.ts)", () => {
  it("is a button in the look of the page links, over the profile; it is no page, so it has no address and no icon among theirs", () => {
    expect(mainSrc).toContain('const help = h("button", { type: "button", class: "rail-item", "aria-haspopup": "dialog", onclick: () => showHelp() }, svgArt(HELP_ICON, "rail-icon"), h("span", { class: "rail-label" }, "Help"));');
    expect(mainSrc.match(/"rail-foot" \}, help, menuHost\)/g)).toHaveLength(1);
    expect(Object.values(NAV_ICONS)).not.toContain(HELP_ICON);
    expect(HELP_ICON).toContain('aria-hidden="true"');
    expect(Object.keys(NAMES)).not.toContain("help");
  });

  it("closes the drawer, goes to a page as a link does, to the top of the one that is open, and to the profile in the drawer where that is", () => {
    const wired = mainSrc.slice(mainSrc.indexOf("const showHelp = "), mainSrc.indexOf("// Unsaved edits: real"));
    expect(wired).toContain("route: currentRoute, names: PAGE_NAMES,");
    expect(wired).toContain("closeDrawer: () => nav.close(),");
    expect(wired).toContain('openSlip({ class: "slip help layered", "aria-labelledby": HELP_TITLE }, build, closed)');
    expect(wired).toContain("if (page === currentRoute()) window.scrollTo({ top: 0 }); else shared.go(page);");
    expect(wired).toMatch(/nav\.show\(\);[^\n]*\n\s+menuHost\.querySelector<HTMLElement>\('\.menu-trigger\[aria-expanded="false"\]'\)\?\.click\(\);\n\s+if \(spot === "size"\) menuHost\.querySelector<HTMLElement>\('\.size-pick\[aria-checked="true"\]'\)\?\.focus\(\);/);
  });

  it("comes with the app, so it opens without a network: no part of the app is loaded later", () => {
    for (const [file, src] of Object.entries(SOURCES)) expect(src, file).not.toMatch(/\bimport\(/);
    expect(mainSrc).toContain('import { HELP_TITLE, openHelp } from "./helpView";');
  });

  it("the entry screen has no menu, so what is asked there is folded under the form", () => {
    expect(ENTRY_HELP.title).toBe("Your profile is not listed?");
    expect(mainSrc).toMatch(/registerForm\(\(\) => void boot\(\)\),\n\s+disclosure\(ENTRY_HELP\.title, \.\.\.ENTRY_HELP\.text\.map\(\(p\) => h\("p", null, p\)\)\)/);
  });

  it("Quarantine says itself, under its title, that a corrected row stays", () => {
    expect(QUARANTINE_NOTE).toMatch(/stays in this list after you have corrected it/);
    expect(quarantineSrc).toMatch(/h\("h1", null, "Quarantine"\),\n.*\n\s+h\("p", \{ class: "muted" \}, QUARANTINE_NOTE\)\);/); // in `head`, which the frame of the page has as well
  });
});

describe("how it looks (style.css)", () => {
  it("is as high as the window at the most: its head stays, the rest scrolls; no other small dialog does", () => {
    expect(rule(".help-card")).toMatch(/flex-direction: column; max-height: calc\(100vh[^;]+; max-height: calc\(100dvh/);
    expect(rule(".help-card .slip-head")).toContain("flex: none");
    expect(rule(".help-body")).toMatch(/min-height: 0; overflow-y: auto; overscroll-behavior: contain;/);
    expect(css.slice(css.indexOf("dialog.slip {"), css.indexOf("}", css.indexOf("dialog.slip {")))).not.toMatch(/max-height|overflow-y/);
  });

  it("all of a row can be pressed, and the ring is around what can be pressed; on a phone it is 44px high, one below the other", () => {
    expect(rule(".help-row")).toContain("position: relative");
    expect(rule(".help-go::after")).toContain('content: ""; position: absolute; inset: 0;');
    expect(rule(".help-go:focus-visible::after")).toContain("outline: 2px solid var(--accent)");
    expect(ruleIn(media("(max-width: 720px), (pointer: coarse)"), ".help-row")).toBe(" min-height: 44px; ");
    expect(ruleIn(media("(max-width: 480px)", css.indexOf("/* Help (helpView.ts)")), ".help-row")).toBe(" grid-template-columns: minmax(0, 1fr); ");
  });

  it("with reduced motion nothing fades, nor does what dims the page behind it and every other small dialog", () => {
    expect(media("(prefers-reduced-motion: reduce)")).toContain("dialog.slip::backdrop { transition: none !important; }"); // `*` does not reach it
  });

  it.each(THEME_RULES)("%s: an entry and its control reach 4.5:1", (theme, tokens) => {
    const c = onStrongPage(theme, tokens);
    for (const ink of ["accent", "muted", "text"]) expect(contrast(c(ink), c("panel")), ink).toBeGreaterThanOrEqual(4.5);
  });
});
