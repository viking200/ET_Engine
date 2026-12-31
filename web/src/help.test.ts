/// <reference types="vite/client" />
// Help held to the app it is about: each name in quotes is one the app uses, each place in bold is there, and what it says of rules, refunds and
// imports is what the server does. So a text that is out of date fails here. How it opens, and starts the tour, is at the end.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import bronzeSrc from "../../src/cc_engine/bronze.py?raw";
import modelsSrc from "../../src/cc_engine/models.py?raw";
import { contrast, css, media, onStrongPage, rule, THEME_RULES } from "./cssTestUtil";
import { type FakeElement, type FakePage, fakePage } from "./fakeDom";
import { type El, h, press, tags, text } from "./fakeEl";
import { ENTRY_HELP, QUARANTINE_NOTE, type Topic, TOPICS } from "./help";
import { HELP_TITLE, helpView, openHelp } from "./helpView";
import quarantineSrc from "./pages/quarantine.ts?raw";
import { RULE_KINDS, RULE_ORDER } from "./setupForm";
import { HELP_ICON, NAV_ICONS } from "./shellNav";
import { inBold, mainSrc, PAGES, placeOf, quoted, SOURCES, uses } from "./sourceTestUtil";
import { TOUR_START } from "./tour";

const every = (topics: readonly Topic[]): string => topics.flatMap((t) => [t.title, ...t.text]).join("\n");
const plain = (words: string): string => words.replaceAll("**", "").replaceAll("\u00a0", " ");
const [reward, refunds, again] = TOPICS as [Topic, Topic, Topic];

describe("the answers (help.ts)", () => {
  it("are three, on what goes from one page to the next; there is no list of where everything is", () => {
    expect(TOPICS.map((t) => t.title)).toEqual(["How a purchase gets its reward", "Refunds and cap room", "Importing again, and Quarantine"]);
    for (const t of [...TOPICS, ENTRY_HELP]) for (const p of t.text) { expect(p, t.title).toMatch(/^\S.*[.]$/); expect(p.replaceAll("**", "").length, p).toBeLessThan(170); } // two or three lines on a phone
    for (const t of TOPICS) expect(inBold(every([t])).length, t.title).toBeGreaterThan(1); // each says where to look
    expect(new Set(inBold(every(TOPICS)).map((b) => placeOf(b)!.name))).toEqual(new Set(["Setup", "Rewards", "System Health", "Transactions"]));
  });

  it("every name in quotes is one that the app uses, as a whole", () => {
    const names = quoted(every([...TOPICS, ENTRY_HELP]));
    expect(names.length).toBeGreaterThan(4);
    for (const name of names) expect(uses(Object.keys(SOURCES), name), `“${name}”`).toBe(true);
    for (const wrong of ["Mark as cleared", "Set categor", "Save drafts", "dit"]) expect(uses(Object.keys(SOURCES), wrong), wrong).toBe(false); // the check can fail
  });

  it("every place in bold is there: the page, and the section or control on that very page", () => {
    const places = inBold(every(TOPICS));
    expect(places.length).toBeGreaterThan(8);
    for (const place of places) expect(placeOf(place), place).not.toBeNull();
    for (const wrong of ["Setup → Reward ledger", "Settings → Cards", "Rewards → Caps", "Overview → Quarantine", "Setup → Cards → Edit"]) expect(placeOf(wrong), wrong).toBeNull(); // and so can this one
  });

  it("rewards: the order of the rules is the server's and the form's, and the rule that catches the rest is called as there", () => {
    const order = /first that fits: ([\w, ]+)\./.exec(every([reward]))![1]!.split(", ");
    expect(RULE_ORDER).toContain(order.join(" › "));
    const rank = (name: string): number => Number(new RegExp(`^RULE_RANK_${name} = (\\d+)`, "m").exec(modelsSrc)![1]);
    const ranks = ["EXCLUDED_MERCHANT", "EXCLUDED_CATEGORY", "MERCHANT", "CATEGORY", "DEFAULT"].map(rank);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(every([reward])).toContain(`“${RULE_KINDS.find(([kind]) => kind === "DEFAULT")![1]}”`);
    expect(every([reward])).toMatch(/An MCC never decides/);
  });

  it("refunds: in proportion, on the refund's date, and room in a cap only for what comes after", () => {
    expect(every([refunds])).toMatch(/in proportion: half the amount, half the reward.*on the date of the refund/);
    expect(every([refunds])).toMatch(/free again, for purchases after the refund in the same period\. What was capped before stays capped/);
    expect(every([refunds])).toMatch(/“Add anyways”.*the usual reward for its merchant, and no cap gets room back/);
  });

  it("imports: what a row is known by is what the server goes by, and what is not in that is said to be ignored", () => {
    const key = /def business_key[\s\S]*?return \[([\s\S]*?)\n {8}\]/.exec(bronzeSrc)![1]!;
    for (const [name, column] of [["card", "card_id"], ["date", "txn_date"], ["merchant", "merchant_norm"], ["amount", "amount_paise"], ["type", "txn_type"], ["reference", "txn_ref"]] as const) { expect(key, name).toContain(`self.${column}`); expect(again.text[1], name).toContain(name); }
    expect(key).not.toMatch(/category|mcc|description/); // the description is in the reference that is made for a row without one: csvImport.test.ts
    expect(again.text.slice(1, 3).join(" ")).toContain("Without a reference, its description counts. A new category or MCC alone is ignored.");
  });

  it("does not promise that a deleted entry stays away, nor that a corrected row leaves Quarantine", () => {
    expect(every([again])).toContain("A row you deleted comes back when you import its file again.");
    expect(every([again])).toMatch(/They stay there after you have corrected them/);
  });
});

describe("the dialog (helpView.ts)", () => {
  const show = (page = "Overview", tour: (() => void) | null = vi.fn()) => { const on = { close: vi.fn(), tour }; return { view: helpView<El>(h, page, on), on }; };

  it.each(PAGES.map((p) => p.name))("%s: names the page and offers its tour, then the three answers, folded", (name) => {
    const { view, on } = show(name), title = tags(view, "h3")[0]!;
    expect([title.attrs.id, text(title)]).toEqual([HELP_TITLE, "Help"]);
    expect(tags(view, "h4").map(text)).toEqual([`This page: ${name}`, "How the pages work together"]);
    expect(tags(view, "details").map((d) => [text(tags(d, "summary")[0]!), tags(d, "p").map((p) => plain(text(p))), d.attrs.open])).toEqual(TOPICS.map((t) => [t.title, t.text.map(plain), undefined]));
    press(view, TOUR_START); press(view, "×");
    expect([vi.mocked(on.tour!).mock.calls.length, on.close.mock.calls.length]).toEqual([1, 1]);
  });

  it("a page that has nothing to show yet says so, and has no button for it", () => {
    const { view } = show("Overview", null);
    expect(text(view)).toContain("There is nothing to show here yet.");
    expect(tags(view, "button").map(text)).toEqual(["×"]);
  });

  it("leads to no other page: no link, and the places in bold are words", () => {
    const { view } = show();
    expect([tags(view, "a"), tags(view, "strong").length]).toEqual([[], inBold(every(TOPICS)).length]);
    expect(tags(view, "strong").map((s) => plain(text(s)))).toEqual(inBold(every(TOPICS)));
    expect(tags(view, "strong").map(text).join()).not.toContain(" →"); // the arrow is not parted from its page at the end of a line
  });
});

describe("opening it, and going on to the tour (openHelp)", () => {
  let page: FakePage, ui: typeof import("./ui"), log: string[];
  beforeEach(async () => {
    page = fakePage(); Object.assign(page.window, { matchMedia: () => ({ matches: true, addEventListener: () => undefined }) }); // still pages: a dialog goes at once
    vi.stubGlobal("MutationObserver", class { observe(): void { /* nothing is watched */ } }); vi.resetModules(); ui = await import("./ui"); log = [];
  });
  afterEach(async () => { await settle(); vi.unstubAllGlobals(); }); // the frames in which a dialog comes need the page
  const dialogs = (): FakeElement[] => page.body.querySelectorAll("dialog[open]"), settle = (): Promise<void> => new Promise((go) => { setTimeout(go, 20); });
  const say = (what: string): void => { log.push(`${what}${dialogs().length ? " behind a dialog" : ""}`); };
  const open = (): FakeElement => {
    openHelp<HTMLElement>({ h: ui.h as never, page: () => "Transactions", canTour: () => true, closeDrawer: () => say("the drawer goes"), open: (build, closed) => ui.openSlip({ class: "slip help layered", "aria-labelledby": HELP_TITLE }, build, closed), startTour: () => say("the tour") });
    return dialogs()[0]!;
  };
  const start = (dlg: FakeElement): void => { dlg.querySelectorAll("button").find((b) => b.textContent === TOUR_START)!.click(); };

  it("the drawer goes first, then Help comes, with a name", () => {
    const dlg = open();
    expect([log, dialogs().length, page.body.querySelector(`#${dlg.getAttribute("aria-labelledby")}`)!.textContent]).toEqual([["the drawer goes"], 1, "Help"]);
  });

  it("the tour starts once Help has closed, never from inside it, and once", async () => {
    const dlg = open();
    start(dlg);
    expect(log).toEqual(["the drawer goes"]); // not yet
    start(dlg); // a second press, while it fades
    await settle();
    expect([log, page.body.querySelectorAll("dialog").length]).toEqual([["the drawer goes", "the tour"], 0]);
  });

  it("closed in any other way, it starts nothing", async () => {
    for (const away of [(d: FakeElement) => d.fire("cancel"), (d: FakeElement) => d.querySelector(".slip-close")!.click(), (d: FakeElement) => { d.fire("pointerdown", { clientX: 900, clientY: 900 }); d.fire("click", { clientX: 900, clientY: 900 }); }]) {
      away(open()); await settle();
      expect(dialogs()).toHaveLength(0);
    }
    expect(log).toEqual(Array(3).fill("the drawer goes"));
  });

  it("goes at once when the address changes, before anyone acts on that, and lets go of the window; a form that was typed in stays", async () => {
    let over: number | null = null;
    page.window.addEventListener("hashchange", () => { over = dialogs().length; }); // as main.ts listens: whoever has something half typed is asked, but not over a dialog
    open(); page.window.tell({ type: "hashchange" } as never, true); page.window.tell({ type: "hashchange" } as never, false);
    expect([over, page.body.querySelectorAll("dialog").length]).toEqual([0, 0]);
    const gone = vi.spyOn(page.window, "removeEventListener"), dlg = open();
    dlg.close();
    expect(gone.mock.calls.map(([type]) => type)).toEqual(["hashchange"]);
    ui.openSlip({ class: "slip", "aria-labelledby": "x" }, () => ui.h("form", null), () => undefined, false);
    page.window.tell({ type: "hashchange" } as never, true);
    expect(dialogs()).toHaveLength(1);
  });
});

describe("where it is (main.ts, pages/quarantine.ts)", () => {
  it("is a button in the look of the page links, over the profile; it is no page, so it has no address and no icon among theirs", () => {
    expect(mainSrc).toContain('const help = h("button", { type: "button", class: "rail-item", "aria-haspopup": "dialog", onclick: () => showHelp() }, svgArt(HELP_ICON, "rail-icon"), h("span", { class: "rail-label" }, "Help"));');
    expect(mainSrc.match(/"rail-foot" \}, help, menuHost\)/g)).toHaveLength(1);
    expect(Object.values(NAV_ICONS)).not.toContain(HELP_ICON);
    expect(HELP_ICON).toContain('aria-hidden="true"');
    expect(PAGES.map((p) => p.route)).not.toContain("help");
  });

  it("closes the drawer, and is about the page that is open", () => {
    const wired = mainSrc.slice(mainSrc.indexOf("const showHelp = "), mainSrc.indexOf("// Unsaved edits: real"));
    expect(wired).toContain("page: () => PAGE_NAMES[currentRoute()]!, canTour: () => parts(currentRoute()) > 0,");
    expect(wired).toContain("closeDrawer: () => nav.close(),");
    expect(wired).toContain('openSlip({ class: "slip help layered", "aria-labelledby": HELP_TITLE }, build, closed)');
    expect(wired).toMatch(/\n\s+startTour,\n/);
  });

  it("comes with the app, so it opens without a network: no part of the app is loaded later", () => {
    const own = import.meta.glob<string>(["./help.ts", "./helpView.ts", "./tour.ts", "./tourView.ts"], { query: "?raw", import: "default", eager: true });
    expect(Object.keys(own)).toHaveLength(4);
    for (const [file, src] of Object.entries({ ...SOURCES, ...own })) expect(src, file).not.toMatch(/\bimport\(/);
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

  it("with reduced motion nothing fades, nor does what dims the page behind it and every other small dialog", () => {
    expect(media("(prefers-reduced-motion: reduce)")).toContain("dialog.slip::backdrop { transition: none !important; }"); // `*` does not reach it
  });

  it.each(THEME_RULES)("%s: its words reach 4.5:1", (theme, tokens) => {
    const c = onStrongPage(theme, tokens);
    for (const ink of ["accent", "muted", "text"]) expect(contrast(c(ink), c("panel")), ink).toBeGreaterThanOrEqual(4.5);
  });
});
