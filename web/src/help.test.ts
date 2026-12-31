/// <reference types="vite/client" />
// Help held to the app it is about: each page has a few questions of its own and shows no other page's; each name in quotes is one that page has (or one that the
// answer points to), each place in bold is there, and what is said of payments, imports, rules, months and checks is what the server does. So a text that is out of
// date fails here. How it opens, and starts the tour, is at the end.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import apiSrc from "../../src/cc_engine/api.py?raw";
import bronzeSrc from "../../src/cc_engine/bronze.py?raw";
import advisorSrc from "../../src/cc_engine/budget_advisor.py?raw";
import dqSrc from "../../src/cc_engine/dq.py?raw";
import modelsSrc from "../../src/cc_engine/models.py?raw";
import settlementSrc from "../../src/cc_engine/settlement.py?raw";
import { draftSavedNote, TIER_MEANS } from "./budgetText";
import { buildRows, detectMapping, parseCsv, uploadedRows } from "./csvImport";
import { contrast, css, media, mix, onStrongPage, rule, THEME_RULES } from "./cssTestUtil";
import { CLEARED_NOTE } from "./cycleView";
import { FAILED_LEAD } from "./failedUpdate";
import { type FakeElement, type FakePage, fakePage } from "./fakeDom";
import { all, type El, h, press, tags, text } from "./fakeEl";
import { canDismiss, MCC_CHECK } from "./healthWarnings";
import { ENTRY_HELP, QUARANTINE_NOTE, type Topic, TOPICS } from "./help";
import { HELP_TITLE, helpView, openHelp } from "./helpView";
import { pauseFor } from "./notify";
import { DUE_SOON_DAYS } from "./overviewAlerts";
import quarantineSrc from "./pages/quarantine.ts?raw";
import { capStatusLabel, LEDGER_NOTE, ledgerTotals, NO_RULE } from "./rewardsView";
import { RULE_KINDS, RULE_ORDER } from "./setupForm";
import { HELP_ICON, NAV_ICONS } from "./shellNav";
import { inBold, mainSrc, onPage, PAGES, placeOf, quoted, SOURCES, uses } from "./sourceTestUtil";
import { TOUR_START } from "./tour";
import { deleteLine } from "./txnDetail";
import type { Card, LedgerRow } from "./types";

const every = (topics: readonly Topic[]): string => topics.flatMap((t) => [t.title, ...t.text]).join("\n");
const plain = (words: string): string => words.replaceAll("**", "").replaceAll("\u00a0", " ");
const of = (route: string): readonly Topic[] => TOPICS[route]!;
const EVERYTHING = Object.values(TOPICS).flat();
/** The pages as rows of a table of tests: what a page is called, and the page. */
const EACH = PAGES.map((p) => [p.name, p] as const);

describe("the questions (help.ts)", () => {
  it("each page has two or three, and none is asked, or answered in the same words, on two pages", () => {
    expect(Object.keys(TOPICS)).toEqual(PAGES.map((p) => p.route));
    for (const [name, { route }] of EACH) expect([2, 3], name).toContain(of(route).length);
    for (const said of [EVERYTHING.map((t) => t.title), EVERYTHING.flatMap((t) => t.text)]) expect(new Set(said).size).toBe(said.length);
  });

  it.each<[string, RegExp[]]>([
    ["overview", [/“Mark cleared” settle.*undo/, /Which statement does a payment/, /“Notify me” remind/]],
    ["transactions", [/import again/, /refund do to my rewards/, /deleted entry back/]],
    ["rewards", [/get its reward/, /refund do to a cap/, /“Unsettled”, “Ended” and zero/]],
    ["budget", [/saved draft keep/, /categories does the plan cut/, /How many months/]],
    ["setup", [/Which rule applies/, /“Deactivate” and “Delete…”/, /wrong MCC/]],
    ["health", [/an error and a warning/, /back that I dismissed/, /an update fails/]],
    ["quarantine", [/still here after I corrected it/, /correct before I import again/]],
  ])("%s: about what is particular to it", (route, about) => {
    expect(of(route)).toHaveLength(about.length);
    about.forEach((subject, i) => { expect(of(route)[i]!.title).toMatch(subject); });
  });

  it("are short, and none is about what a button plainly does", () => {
    for (const t of [...EVERYTHING, ENTRY_HELP]) {
      expect(t.title).toMatch(/^[A-Z].*\?$/); expect(t.title.length, t.title).toBeLessThan(52); // two lines on a phone, three with the largest text
      expect(t.title).not.toMatch(/^(How|Where) (do|can) I (add|create|enter|edit|change|delete|remove|filter|sort|find|import|save)\b/i);
      expect(t.text.length, t.title).toBeLessThanOrEqual(4);
      for (const p of t.text) { expect(p, t.title).toMatch(/^\S.*[.]$/); expect(plain(p).length, p).toBeLessThan(170); } // two or three lines there
    }
  });

  it.each(EACH)("%s: every name in quotes is one that this page has, or the page that the same answer points to", (_, page) => {
    for (const t of of(page.route)) for (const name of quoted(every([t]))) expect([page, ...inBold(every([t])).map((b) => placeOf(b)!)].some((p) => onPage(p, name)), `“${name}” in “${t.title}”`).toBe(true);
  });

  it.each(EACH)("%s: every place in bold is there, the page and the section or control on it, and is not on this page", (name, { route }) => {
    const places = inBold(every(of(route)));
    expect(new Set(places).size).toBeGreaterThan(1);
    for (const place of places) { expect(placeOf(place), place).not.toBeNull(); expect(placeOf(place)!.name, place).not.toBe(name); }
  });

  it("both checks can fail: a name of another page, half a name, a section of another page", () => {
    for (const [route, name] of [["overview", "Save draft"], ["overview", "Leave out"], ["transactions", "Mark cleared"], ["rewards", "Add anyways"], ["budget", "Unsettled"], ["setup", "Apply suggested tiers"], ["health", "Reactivate"], ["quarantine", "Notify me"], ["setup", "Reactivat"]] as const)
      expect(onPage(PAGES.find((p) => p.route === route)!, name), `“${name}” on ${route}`).toBe(false);
    for (const wrong of ["Setup → Reward ledger", "Settings → Cards", "Rewards → Caps", "Overview → Quarantine", "Setup → Cards → Edit"]) expect(placeOf(wrong), wrong).toBeNull();
    for (const name of quoted(every([ENTRY_HELP]))) expect(uses(Object.keys(SOURCES), name), name).toBe(true);
  });
});

describe("what they say is what the app and the server do", () => {
  it("Overview: the days of a reminder, the oldest statement first, and the entry that undoes “Mark cleared”, as the button says it", () => {
    const [cleared, lowers, reminds] = of("overview") as [Topic, Topic, Topic];
    expect(reminds.text[0]).toContain(`due within ${DUE_SOON_DAYS} days`);
    expect(inBold(CLEARED_NOTE)).toEqual([`adds a repayment in ${inBold(cleared.text[1]!)[0]}`]);
    expect(settlementSrc).toContain("Each event settles the oldest cycle that still has a positive due"); expect(lowers.text[0]).toMatch(/goes to the oldest unpaid statement first.*The rest goes to the next\.$/);
  });

  it("Transactions: a row is known by what the server goes by, and what is not in that is said to be ignored", () => {
    const [again] = of("transactions") as [Topic], key = /def business_key[\s\S]*?return \[([\s\S]*?)\n {8}\]/.exec(bronzeSrc)![1]!;
    for (const [name, column] of [["card", "card_id"], ["date", "txn_date"], ["merchant", "merchant_norm"], ["amount", "amount_paise"], ["type", "txn_type"], ["reference", "txn_ref"]] as const) { expect(key, name).toContain(`self.${column}`); expect(again.text[0], name).toContain(name); }
    expect(key).not.toMatch(/category|mcc|description/); // the description is in the reference that is made for a row without one: csvImport.test.ts
    expect(again.text[1]).toBe("Without a reference, its description counts. A new category or MCC alone is ignored.");
  });

  it("Transactions: which entry comes back is what one is told before a delete; a refund takes back its share, on its own date", () => {
    const [, refund, deleted] = of("transactions") as [Topic, Topic, Topic];
    expect([deleteLine(true), deleteLine(false)]).toEqual([expect.stringContaining("Importing its file again brings it back."), expect.stringContaining("Cannot be undone.")]);
    expect(deleted.text[0]).toMatch(/^A row of a file comes back when you import that file again\. An entry you typed in is gone for good\./);
    expect(refund.text[0]).toMatch(/its share, on its own date: half the amount, half the reward/);
    expect(refund.text[1]).toMatch(/^“Add anyways” is for a refund whose purchase is not here\. .*the usual reward.*no cap gets room back\.$/);
  });

  it.each([["rewards", 0, 1], ["setup", 0, 0]] as const)("%s: the order of the rules is the server's and the form's", (route, topic, line) => {
    const order = /first that fits: ([\w, ]+)\./.exec(of(route)[topic]!.text[line]!)![1]!.split(", ");
    expect(RULE_ORDER).toContain(order.join(" › "));
    const rank = (name: string): number => Number(new RegExp(`^RULE_RANK_${name} = (\\d+)`, "m").exec(modelsSrc)![1]);
    const ranks = ["EXCLUDED_MERCHANT", "EXCLUDED_CATEGORY", "MERCHANT", "CATEGORY", "DEFAULT"].map(rank);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  });

  it("Rewards: a cap gets room for what comes after a refund, never for what was capped before", () => {
    expect(of("rewards")[1]!.text[0]).toMatch(/room in the cap again, for purchases after the refund in the same period\. What was capped before stays capped\.$/);
  });

  it("Rewards: the words in the ledger are explained as there; what is unsettled is in the total", () => {
    const [unsettled, , , zero] = of("rewards")[2]!.text as [string, string, string, string];
    expect(LEDGER_NOTE).toContain(`${/^“(Unsettled)”(: [^(]+) \(/.exec(unsettled)!.slice(1).join("")}.`);
    expect(quoted(zero)).toEqual([capStatusLabel("EXCLUDED"), capStatusLabel("CAPPED"), NO_RULE]);
    expect(ledgerTotals([{ card_id: "C", reward_unit: "CASHBACK" }] as Card[], [{ card_id: "C", signed_reward_units: 600, settlement_status: "UNSETTLED", txn_date: "2026-12-01" }] as LedgerRow[])).toMatchObject({ cashback_paise: 600, unsettled: 1 });
  });

  it("Budget Plotter: the months it needs are the server's; what a draft leaves out, and who is cut, is as the page has it", () => {
    const [draft, cut, months] = of("budget") as [Topic, Topic, Topic], set = (name: string): string => new RegExp(`^${name} = (\\d+)`, "m").exec(advisorSrc)![1]!;
    expect(months.text[0]).toContain(`${set("MIN_CALIBRATED_MONTHS")} complete calendar months for a savings estimate`);
    expect(months.text[1]).toContain(`High from ${set("HIGH_CONFIDENCE_MONTHS")} complete months on`);
    expect([draftSavedNote(true, true), draft.text[0]]).toEqual([expect.stringMatching(/target.*priorities.*Window selection, excluded months, and sorting remain session-only/), expect.stringMatching(/target.*priorities.*window, left-out months and sorted merchants go/)]);
    expect([TIER_MEANS, cut.text[0]]).toEqual([{ HIGH: "Protected from reductions", MEDIUM: "Requires user review", LOW: "Trim first" }, expect.stringMatching(/^Only those set to Low.*High is never cut, Medium only if you choose to\.$/)]);
  });

  it("Setup: the rule that catches the rest is called as in the form; an MCC only warns; a card that is off refuses purchases only", () => {
    const [which, off, mcc] = of("setup") as [Topic, Topic, Topic];
    expect(quoted(which.text[2]!)).toEqual([RULE_KINDS.find(([kind]) => kind === "DEFAULT")![1]]);
    expect(dqSrc).toMatch(new RegExp(`_result\\("${MCC_CHECK}", "SILVER", "WARN"`)); expect(mcc.text[0]).toMatch(/still earns, with a warning\.$/);
    expect(apiSrc).toMatch(/if t\.txn_type == "PURCHASE" and not con\.execute\(\s*"SELECT is_active FROM cfg_cards[^\n]+\n\s*raise HTTPException\(409/); expect(off.text[2]).toContain("refuses purchases you type in");
  });

  it("System Health: an error cannot be dismissed and pauses both kinds of reminders, a warning neither; what a failed update leaves alone", () => {
    const [kinds, , fails] = of("health") as [Topic, Topic, Topic];
    expect(["ERROR", "WARN"].map(canDismiss)).toEqual([false, true]);
    expect(["DQ_FAILED", "FAILED", "WARN"].map((status) => pauseFor({ status }, false))).toEqual(["data", "update", null]);
    expect(inBold(kinds.text[0]!)).toEqual(["Overview", "Budget Plotter"]); for (const file of ["./overviewAlerts.ts", "./budgetAlerts.ts"]) expect(SOURCES[file], file).toMatch(/pause = .*pauseFor\(/);
    expect(FAILED_LEAD).toMatch(/^Statements and rewards may be missing or out of date.*Nothing you saved before is lost\.$/); expect(fails.text[0]).toMatch(/^Nothing you saved before\. Statements and rewards may be missing or out of date/);
  });

  it("Quarantine: does not promise that a corrected row leaves the list; its number counts only the rows that were ready to import", () => {
    const [stays, correct] = of("quarantine") as [Topic, Topic];
    expect([QUARANTINE_NOTE, stays.text[0]]).toEqual([expect.stringMatching(/stays in this list after you have corrected it: the list is a record/), expect.stringMatching(/^This list is a record .* a row stays as it was\./)]);
    const grid = parseCsv("Date,Merchant,Amount\nnot a date,First,10.00\n2026-11-04,Second,20.00"), rows = buildRows(grid, detectMapping(grid), "C1", ["C1"]);
    expect([rows.map((r) => r.merchant), uploadedRows(rows).map((r) => r.merchant)]).toEqual([["First", "Second"], ["Second"]]); // so the server calls it row 1
    expect(correct.text[1]).toContain("counts only the rows that were ready to import");
  });
});

describe("the dialog (helpView.ts)", () => {
  const show = (route = "overview", tour: (() => void) | null = vi.fn()) => { const on = { close: vi.fn(), tour }; return { view: helpView<El>(h, PAGES.find((p) => p.route === route)!.name, of(route), on), on }; };

  it.each(EACH)("%s: names the page and offers its tour, then has the questions of this page and of no other, folded", (name, { route }) => {
    const { view, on } = show(route), title = tags(view, "h3")[0]!;
    expect([title.attrs.id, text(title)]).toEqual([HELP_TITLE, "Help"]);
    expect(tags(view, "h4").map(text)).toEqual([`This page: ${name}`, `Questions about ${name}`]);
    expect(tags(view, "details").map((d) => [text(tags(d, "summary")[0]!), tags(d, "p").map((p) => plain(text(p))), d.attrs.open])).toEqual(of(route).map((t) => [t.title, t.text.map(plain), undefined]));
    for (const other of PAGES) if (other.route !== route) for (const t of of(other.route)) expect(text(view), `${other.name}: ${t.title}`).not.toContain(t.title);
    press(view, TOUR_START); press(view, "×");
    expect([vi.mocked(on.tour!).mock.calls.length, on.close.mock.calls.length]).toEqual([1, 1]);
  });

  it("the page stands by its name, with a small label over it; both are read as one, “This page: Overview”", () => {
    const [here, label] = tags(show().view, "h4") as [El, El], [kicker, name] = here.kids as [El, string];
    expect([kicker.attrs.class, text(kicker), name]).toEqual(["help-kicker", "This page: ", "Overview"]);
    expect(kicker.kids.map((k) => (typeof k === "string" ? k : [k.attrs.class, text(k)]))).toEqual(["This page", ["help-colon", ": "]]); // the colon is for the ear
    expect(rule(".help-colon")).toBe(" opacity: 0; "); // in the line, or a space would come before it
    expect([label.attrs.class, text(label)]).toEqual(["help-kicker", "Questions about Overview"]);
  });

  it("the questions are one list, and the tour is apart from it", () => {
    const all_ = (cls: string): El[] => all(show().view, (x) => x.attrs.class === cls), [list] = all_("help-topics"), [tour] = all_("help-tour");
    expect([tags(list!, "details").length, tags(list!, "button").length, tags(tour!, "details").length, tags(tour!, "button").map(text)]).toEqual([of("overview").length, 0, 0, [TOUR_START]]);
  });

  it("a page that has nothing to show yet says so, and has no button for it; its questions are there all the same", () => {
    const { view } = show("quarantine", null);
    expect(text(view)).toContain("There is nothing to show here yet.");
    expect([tags(view, "button").map(text), tags(view, "details").length]).toEqual([["×"], of("quarantine").length]);
  });

  it.each(EACH)("%s: leads to no other page: no link, and the places in bold are words", (_, { route }) => {
    const { view } = show(route), places = tags(view, "strong").map(text);
    expect([tags(view, "a"), places.map(plain)]).toEqual([[], inBold(every(of(route)))]);
    expect(places.join()).not.toContain(" →"); // the arrow is not parted from its page at the end of a line
  });
});

describe("opening it, and going on to the tour (openHelp)", () => {
  let page: FakePage, ui: typeof import("./ui"), log: string[], here = "transactions";
  beforeEach(async () => {
    page = fakePage(); Object.assign(page.window, { matchMedia: () => ({ matches: true, addEventListener: () => undefined }) }); // still pages: a dialog goes at once
    vi.stubGlobal("MutationObserver", class { observe(): void { /* nothing is watched */ } }); vi.resetModules(); ui = await import("./ui"); log = [];
  });
  afterEach(async () => { await settle(); vi.unstubAllGlobals(); }); // the frames in which a dialog comes need the page
  const dialogs = (): FakeElement[] => page.body.querySelectorAll("dialog[open]"), settle = (): Promise<void> => new Promise((go) => { setTimeout(go, 20); });
  const say = (what: string): void => { log.push(`${what}${dialogs().length ? " behind a dialog" : ""}`); };
  const open = (): FakeElement => {
    openHelp<HTMLElement>({ h: ui.h as never, page: () => PAGES.find((p) => p.route === here)!.name, topics: () => of(here), canTour: () => true, closeDrawer: () => say("the drawer goes"), open: (build, closed) => ui.openSlip({ class: "slip help layered", "aria-labelledby": HELP_TITLE }, build, closed), startTour: () => say("the tour") });
    return dialogs()[0]!;
  };
  const start = (dlg: FakeElement): void => { dlg.querySelectorAll("button").find((b) => b.textContent === TOUR_START)!.click(); };

  it("the drawer goes first, then Help comes, with a name", () => {
    const dlg = open();
    expect([log, dialogs().length, page.body.querySelector(`#${dlg.getAttribute("aria-labelledby")}`)!.textContent]).toEqual([["the drawer goes"], 1, "Help"]);
  });

  it("is about the page that is open when it is asked for, each time", async () => {
    for (const route of ["rewards", "quarantine", "transactions"]) {
      here = route; const dlg = open();
      expect([dlg.querySelectorAll("h4")[1]!.textContent, dlg.querySelectorAll("summary").map((q) => q.textContent)], route).toEqual([`Questions about ${PAGES.find((p) => p.route === route)!.name}`, of(route).map((t) => t.title)]);
      dlg.close(); await settle();
    }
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

  it("closes the drawer, and is about the page that is open: its name, its questions, its tour", () => {
    const wired = mainSrc.slice(mainSrc.indexOf("const showHelp = "), mainSrc.indexOf("// Unsaved edits: real"));
    expect(wired).toContain("page: () => PAGE_NAMES[currentRoute()]!, topics: () => TOPICS[currentRoute()]!, canTour: () => parts(currentRoute()) > 0,");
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

  it("is a quiet surface: a hairline and a shadow, without the heavy rail that a figure or a warning has; so are the tour, its offer and the profile menu", () => {
    expect(rule(".slip.help")).toContain("border-color: var(--pop-edge, var(--rail-edge)); border-radius: 16px; box-shadow: var(--pop-shadow), 0 28px 64px -24px rgba(2, 6, 23, .5);"); // on Pitch, where no shadow shows, the brighter edge
    expect(rule(".tour-card")).toMatch(/border: 1px solid var\(--pop-edge, var\(--rail-edge\)\);.*box-shadow: var\(--pop-shadow\), 0 24px 56px -20px rgba\(2, 6, 23, \.55\);/);
    for (const sheet of [".slip.help", ".tour-card", ".tour-offer"]) expect(rule(sheet), sheet).not.toMatch(/inset|dashed/);
    expect(rule(".slip.help, .tour-card, .tour-offer, .menu-list")).toMatch(/--hair: [^;]+; --soft: color-mix\(in srgb, var\(--off-bg\) 52%, var\(--panel\)\); --glow: color-mix\(in srgb, var\(--accent\) 6%, var\(--panel\)\);/); // mixed from the look: none of them is said for one level alone
  });

  it("an answer opens in place, by a chevron at the end of its row; the ring of the focus stays inside the list, which would cut it off", () => {
    expect(rule(".slip.help .disclosure > summary::before")).toMatch(/order: 1; margin-left: auto;.*rotate\(45deg\)/);
    expect(rule(".slip.help .disclosure[open] > summary::before")).toContain("rotate(-135deg)");
    expect([/overflow: clip/.test(rule(".help-topics")), /outline-offset: -\d+px/.test(rule(".slip.help .disclosure > summary:focus-visible"))]).toEqual([true, true]);
    expect(rule(".slip.help .disclosure-body")).toBe(""); // no padding of its own: that would keep a closed answer open
  });

  it.each(THEME_RULES)("%s: its words reach 4.5:1 on the sheet, on the tint of the tour and on that of an open answer", (theme, tokens) => {
    const c = onStrongPage(theme, tokens), glow = mix(c("accent"), 6, c("panel")), soft = mix(c("off-bg"), 52, c("panel"));
    for (const ink of ["accent", "muted", "text"]) expect(contrast(c(ink), c("panel")), ink).toBeGreaterThanOrEqual(4.5);
    for (const ink of ["spend-text", "muted", "text"]) expect(contrast(c(ink), glow), `${ink} on the tour`).toBeGreaterThanOrEqual(4.5);
    for (const ink of ["muted", "text"]) expect(contrast(c(ink), soft), `${ink} on an answer`).toBeGreaterThanOrEqual(4.5);
  });
});
