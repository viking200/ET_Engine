/// <reference types="vite/client" />
// The tour of a page: its words held to the app (each part, name and place is there), what is remembered of it, where the ring and the card stand,
// and that it goes through one page and to no other. That its parts are found on the pages as they are drawn is in pageTruth.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { contrast, css, media, mix, onStrongPage, rule, ruleIn, THEME_RULES } from "./cssTestUtil";
import { CLEARED_NOTE } from "./cycleView";
import type { KeyValueStore } from "./dismissals";
import { FakeElement, type FakePage, fakePage } from "./fakeDom";
import { type El, h, press, tags, text } from "./fakeEl";
import { DUE_SOON_DAYS } from "./overviewAlerts";
import { inBold, madeOf, mainSrc, PAGES, placeOf, quoted, SOURCES, uses } from "./sourceTestUtil";
import tourSrc from "./tour.ts?raw";
import { createTourMemory, OFFER_FROM, SLICES, type Slice, TOUR_START, type TourEnd, tourKey } from "./tour";
import tourViewSrc from "./tourView.ts?raw";
import { type Box, cardPlace, GAP, narrower, NEAR, ringEnd, ROOM, scrollFor, tourOffer, type View } from "./tourView";

const plain = (words: string): string => words.replaceAll("**", "").replaceAll("\u00a0", " ");

describe("the parts of each page (tour.ts)", () => {
  const every = PAGES.flatMap((p) => SLICES[p.route]!.map((s) => ({ ...s, page: p }))).map((s) => [`${s.page.name}: ${s.title}`, s] as const);

  it("every page has a tour of its own, short enough to go through; no page that is not there has one", () => {
    expect(Object.keys(SLICES)).toEqual(PAGES.map((p) => p.route));
    for (const [route, slices] of Object.entries(SLICES)) {
      expect(slices.length, route).toBeGreaterThanOrEqual(OFFER_FROM); expect(slices.length, route).toBeLessThanOrEqual(6);
      expect(new Set(slices.map((s) => s.title)).size, route).toBe(slices.length);
    }
  });

  it.each(every)("%s: where it is, what it is called and what it says are of that page", (_, s) => {
    const files = madeOf(s.page.file), there = (token: string): boolean => [...files].some((f) => new RegExp(`["\`][^"\`\\n]*(?<![\\w-])${token}(?![\\w-])[^"\`\\n]*["\`]`).test(SOURCES[f]!));
    expect(s.at.length).toBeGreaterThan(0);
    for (const where of s.at) for (const [, token] of where.matchAll(/[.#]([a-z][\w-]*)/g)) expect(there(token!), `${where}: ${token}`).toBe(true);
    for (const name of quoted(s.text)) expect(uses(files, name), `“${name}”`).toBe(true);
    for (const line of [s.text, s.note ?? "."]) expect(line).toMatch(/[.]$/);
    expect(plain(`${s.text} ${s.note ?? ""}`).length).toBeLessThan(330); // it is read on a card, over the page
  });

  it.each(every.filter(([, s]) => s.note))("%s: its note is one line on another page, with the place in bold, and that place is there", (_, s) => {
    const places = inBold(s.note!), files = places.flatMap((p) => [...madeOf(placeOf(p)?.file ?? "")]);
    expect(places.length).toBeGreaterThan(0);
    for (const place of places) expect(placeOf(place), place).not.toBeNull();
    expect(places.some((p) => placeOf(p) !== s.page || PAGES.some((x) => p.endsWith(`→ ${x.name}`)))).toBe(true); // elsewhere: Quarantine, under System Health, is a page of its own
    for (const name of quoted(s.note!)) expect(uses([...files, ...madeOf(s.page.file)], name), `“${name}”`).toBe(true);
    expect(s.text).not.toContain("**");
  });

  it("whatever changes something on another page has such a note, “Mark cleared” with the way back", () => {
    const noted = (route: string): string[] => SLICES[route]!.filter((s) => s.note).map((s) => s.title);
    expect(noted("overview")).toContain("Mark cleared");
    expect(noted("transactions")).toEqual(expect.arrayContaining(["Import CSV", "Add a transaction", "Convert to EMI", "Record a card payment", "What can be done with an entry"]));
    expect(noted("setup")).toEqual(expect.arrayContaining(["Cards", "Reward rules", "Merchants"]));
    expect(SLICES.overview!.find((s) => s.title === "Mark cleared")!.note).toBe(CLEARED_NOTE);
    expect(CLEARED_NOTE).toBe("Marks this statement paid and **adds a repayment in Transactions → Transaction history**. Delete that entry there to undo it.");
    expect(SOURCES["./pages/overview.ts"]).toContain('"Record payment", false, CLEARED_NOTE)'); // and where it is asked
  });

  it("the numbers are those the code goes by", () => {
    expect(SLICES.overview!.find((s) => s.title === "Reminders")!.text).toContain(`from ${DUE_SOON_DAYS} days before a payment is due`);
  });
});

describe("what is remembered (createTourMemory)", () => {
  const memory = (start: Record<string, string> = {}) => {
    const kept = new Map(Object.entries(start));
    return { kept, getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } } satisfies KeyValueStore & { kept: Map<string, string> };
  };

  it("page by page, for one profile, over a reload; what was gone through stays so when it is broken off later", () => {
    const store = memory(), tours = createTourMemory("u1", store);
    expect(tours.of("overview")).toBeNull();
    tours.keep("overview", "skipped"); tours.keep("setup", "seen"); tours.keep("setup", "skipped");
    expect([tours.of("overview"), tours.of("setup"), tours.of("rewards")]).toEqual(["skipped", "seen", null]);
    expect([createTourMemory("u1", store).of("overview"), createTourMemory("u2", store).of("overview")]).toEqual(["skipped", null]);
    tours.keep("overview", "seen");
    expect(JSON.parse(store.kept.get("cc.tour.u1")!)).toEqual({ overview: "seen", setup: "seen" });
    expect([...store.kept.keys()]).toEqual([tourKey("u1")]);
  });

  it("two tabs do not undo each other", () => {
    const store = memory(), one = createTourMemory("u1", store), two = createTourMemory("u1", store);
    one.keep("overview", "seen"); two.keep("rewards", "skipped");
    expect(JSON.parse(store.kept.get("cc.tour.u1")!)).toEqual({ overview: "seen", rewards: "skipped" });
  });

  it.each(["not json", "null", "7", '{"overview":"yes","setup":true}'])("is offered once more after damage: %s", (junk) => {
    const tours = createTourMemory("u1", memory({ [tourKey("u1")]: junk }));
    expect([tours.of("overview"), tours.of("setup")]).toEqual([null, null]);
    tours.keep("overview", "seen");
    expect(tours.of("overview")).toBe("seen");
  });

  it("a browser that keeps nothing still has it for this visit", () => {
    const tours = createTourMemory("u1", { ...memory(), setItem: () => { throw new Error("full"); } });
    tours.keep("overview", "skipped");
    expect(tours.of("overview")).toBe("skipped");
  });

  it("goes with a deleted profile, and with one the database no longer has", async () => {
    const store = memory({ "cc.tour.u1": "{}", "cc.tour.u2": "{}" });
    vi.stubGlobal("localStorage", store);
    const { users } = await import("./state");
    users.save([{ user_id: "u1", display_name: "A" }, { user_id: "u2", display_name: "B" }]);
    users.remove("u1");
    expect([store.kept.has("cc.tour.u1"), store.kept.has("cc.tour.u2")]).toEqual([false, true]);
    expect(mainSrc).toContain("forgetTours(id);");
    vi.unstubAllGlobals();
  });
});

describe("where the card stands, and how far the page scrolls (tourView.ts)", () => {
  const view: View = { width: 1000, height: 700, top: 50 }, card = { width: 400, height: 200 };
  const on = (top: number, height: number, left = 100, width = 300): Box => ({ left, top, width, height });

  it("under the part; over it, where there is no room under it; beside one that is too high for both; at the foot of the window over one that is too wide as well", () => {
    expect(cardPlace(on(100, 80), card, view)).toEqual({ left: 100, top: 180 + NEAR });
    expect(cardPlace(on(560, 100), card, view)).toEqual({ left: 100, top: 560 - NEAR - 200 });
    expect([cardPlace(on(64, 600), card, view), cardPlace(on(64, 600, 600), card, view)]).toEqual([{ left: 400 + NEAR, top: 64 }, { left: 600 - NEAR - 400, top: 64 }]);
    expect(cardPlace(on(64, 600, 20, 960), card, view)).toEqual({ left: 20, top: 700 - GAP - 200 });
  });

  it("the ring is clear of the card, and of what stands beside it: where the card has to lie on the part, the ring ends above it", () => {
    expect(NEAR - ROOM).toBe(18);
    expect(Number(/box-shadow: 0 0 0 (\d+)px/.exec(rule(".tour-ring"))![1])).toBeLessThanOrEqual((NEAR - ROOM) / 3); // the halo takes no more than a third of it
    for (const part of [on(100, 80), on(560, 100), on(64, 600), on(64, 600, 20, 960), on(64, 2000, 20, 960)]) {
      const at = cardPlace(part, card, view), end = ringEnd(part, at, card), beside = at.left >= part.left + part.width + NEAR || at.left + card.width <= part.left - NEAR;
      expect(beside || at.top - end >= NEAR - ROOM || at.top + card.height <= part.top - NEAR, JSON.stringify([part, at, end])).toBe(true);
    }
    expect(ringEnd(on(64, 600), cardPlace(on(64, 600), card, view), card)).toBe(664 + ROOM); // all of it, with the card beside it
    for (let high = 380; high < 460; high++) { const wide = on(64, high, 20, 960), at = cardPlace(wide, card, view); expect(at.top - ringEnd(wide, at, card), `a part ${high}px high`).toBeGreaterThanOrEqual(NEAR - ROOM); } // also where the two only just do not touch
  });

  it("goes beside a tall part a little narrower, where that is all the room there is; not so narrow that it cannot be read", () => {
    const tall = (width: number) => on(64, 600, 20, width);
    expect([narrower(tall(600), card, view), narrower(tall(700), card, view), narrower(tall(960), card, view)]).toEqual([1000 - GAP - 620 - NEAR, null, null]);
    expect(narrower(on(100, 80), card, view)).toBeNull(); // it fits as it is
    const slim = { width: narrower(tall(600), card, view)!, height: 260 };
    expect(cardPlace(tall(600), slim, view)).toEqual({ left: 620 + NEAR, top: 64 });
  });

  it("never past an edge, nor over the bar, wherever the part is", () => {
    expect([cardPlace(on(100, 20, 900, 60), card, view).left, cardPlace(on(100, 20, -40, 60), card, view).left]).toEqual([1000 - GAP - 400, GAP]);
    for (const [width, height] of [[320, 568], [375, 667], [768, 1024], [1366, 768]] as const) for (const tall of [120, 260]) {
      const small = { width: Math.min(405, width - 2 * GAP), height: tall }, window = { width, height, top: 53 };
      for (let top = -300; top <= height + 200; top += 23) for (const high of [30, 200, 900]) for (const left of [-20, 8, width - 40]) {
        const at = cardPlace(on(top, high, left, 60), small, window);
        expect(at.left >= GAP && at.left + small.width <= width - GAP && at.top >= 53 + GAP && at.top + tall <= height - GAP, `${width}: part at ${left},${top} (${high}), card at ${at.left},${at.top}`).toBe(true);
      }
    }
  });

  it("the page stands still while all of a part is in view with room for the card on either side of it, and else brings it right under the bar", () => {
    expect([scrollFor(on(100, 80), card, view), scrollFor(on(560, 100), card, view)]).toEqual([0, 0]);
    expect([scrollFor(on(900, 80), card, view), scrollFor(on(-200, 80), card, view), scrollFor(on(60, 80), card, view), scrollFor(on(100, 650), card, view)]).toEqual([900 - 50 - GAP, -200 - 50 - GAP, 60 - 50 - GAP, 100 - 50 - GAP]);
    expect([scrollFor(on(200, 300), card, view), scrollFor(on(200, 300, 20, 960), card, view)]).toEqual([0, 200 - 50 - GAP]); // in view: with room beside it, and with none on any side
  });

  it("after that the card is under the part, unless the part itself is too high", () => {
    for (const top of [-400, 10, 300, 660, 2000]) for (const high of [30, 200, 380]) {
      const was = on(top, high), now = on(top - scrollFor(was, card, view), high), at = cardPlace(now, card, view);
      expect(at.top >= now.top + high || at.top + card.height <= now.top, `${top} ${high}`).toBe(true); // they do not lie on each other
    }
  });
});

describe("going through a page (runTour)", () => {
  let page: FakePage, view: typeof import("./tourView"), main: FakeElement, bar: FakeElement, ended: TourEnd[], sizes: { fn: () => void; on: unknown[] }[];
  const WINDOW = { left: 0, top: 0, right: 1265, bottom: 800, width: 1265, height: 800 }, CARD = { width: 400, height: 200 };
  const parts: Slice[] = [
    { at: [".one"], title: "One", text: "The first." }, { at: [".nowhere"], title: "Nowhere", text: "Not there." },
    { at: [".two"], title: "Two", text: "The second.", note: "It shows in **Setup → Cards**." }, { at: [".gone", ".three"], title: "Three", text: "The third." }];
  const box = (top: number, height = 40, left = 100, width = 300) => ({ left, top, width, height, right: left + width, bottom: top + height });
  const put = (cls: string, at: ReturnType<typeof box>): FakeElement => { const el = page.document.createElement("section"); el.className = cls; el.box = at; main.append(el); return el; };

  beforeEach(async () => {
    page = fakePage(); Object.assign(page.window, { matchMedia: () => ({ matches: true, addEventListener: () => undefined }), location: { hostname: "localhost", hash: "#/overview" } }); // still pages: a dialog goes at once
    vi.stubGlobal("MutationObserver", class { observe(): void { /* nothing is watched */ } });
    sizes = []; vi.stubGlobal("ResizeObserver", class { me: { fn: () => void; on: unknown[] }; constructor(fn: () => void) { this.me = { fn, on: [] }; sizes.push(this.me); } observe(el: unknown): void { this.me.on.push(el); } disconnect(): void { this.me.on = []; } });
    vi.spyOn(FakeElement.prototype, "getBoundingClientRect").mockImplementation(function (this: FakeElement) { return this.tagName === "DIALOG" ? WINDOW : this.className === "tour-card" ? { ...this.box, ...CARD } : this.box; });
    vi.resetModules(); view = await import("./tourView");
    main = page.document.createElement("main"); bar = page.document.createElement("header"); bar.box = box(0, 52, 0, 1265);
    page.body.append(bar, main); ended = [];
    put("one", box(100)); put("two", box(1500)); put("three", box(1700));
    page.window.scrollBy = (_: number, y: number): void => { for (const el of main.children) el.box = box(el.box.top - y, el.box.height, el.box.left, el.box.width); };
  });
  afterEach(async () => { await settle(); vi.restoreAllMocks(); vi.unstubAllGlobals(); }); // the frames in which a dialog comes need the page
  const settle = (): Promise<void> => new Promise((go) => { setTimeout(go, 20); });
  const run = (slices: Slice[] = parts): void => view.runTour({ page: main as unknown as HTMLElement, bar: bar as unknown as Element, slices, ended: (how) => { ended.push(how); } });
  const dialog = (): FakeElement | null => page.body.querySelector("dialog[open]");
  const button = (words: string): FakeElement | undefined => dialog()?.querySelectorAll("button").find((b) => b.textContent === words && !b.hidden);
  const said = (): string[] => [".tour-count", "h3", "#tour-text", "#tour-note"].map((s) => { const el = dialog()!.querySelector(s)!; return el.hidden ? "" : plain(el.textContent); });
  const px = (selector: string): number[] => { const { left, top, width, height } = dialog()!.querySelector(selector)!.style as Record<string, string>; return [left, top, width, height].filter((v) => v !== undefined).map((v) => parseFloat(v!)); };

  it("one part after the other, each with its number, what it is and what it has to do with another page; then it is over, and seen", async () => {
    run();
    expect([said(), !!button("Skip"), !!button("Next")]).toEqual([["1 of 3", "One", "The first.", ""], true, true]); // what is not there is not counted
    button("Next")!.click();
    expect(said()).toEqual(["2 of 3", "Two", "The second.", "It shows in Setup → Cards."]);
    expect(dialog()!.querySelector("#tour-note strong")!.textContent).toBe("Setup\u00a0→ Cards");
    button("Next")!.click();
    expect([said(), !!button("Skip"), !!button("Next")]).toEqual([["3 of 3", "Three", "The third.", ""], false, false]); // the second place it names is the one that is there
    button("Done")!.click(); await settle();
    expect([page.body.querySelectorAll("dialog").length, ended]).toEqual([0, ["seen"]]);
  });

  it("a bar for each part that is there, filled up to the one it is at: for the eye only, the count beside them says it", () => {
    run();
    const bars = (): boolean[] => dialog()!.querySelectorAll(".tour-steps i").map((i) => i.classList.contains("on")), live = dialog()!.querySelector('[role="status"]')!;
    expect([bars(), dialog()!.querySelector(".tour-steps")!.getAttribute("aria-hidden"), dialog()!.querySelector(".tour-steps")!.textContent]).toEqual([[true, false, false], "true", ""]);
    button("Next")!.click(); expect([bars(), said()[0]]).toEqual([[true, true, false], "2 of 3"]);
    main.querySelector(".three")!.remove(); put("three", box(1800)); button("Next")!.click(); expect([bars(), said()[0]]).toEqual([[true, true, true], "3 of 3"]);
    expect(live.textContent).toBe("3 of 3ThreeThe third."); // what is read out has nothing of them
  });

  it("is a dialog called by the part it is at and described by its words; those are read out as they change, the buttons are not", () => {
    run();
    const dlg = dialog()!, named = (attr: string): string => dlg.getAttribute(attr)!.split(" ").map((id) => dlg.querySelector(`#${id}`)!.textContent).join("");
    expect([named("aria-labelledby"), named("aria-describedby")]).toEqual(["One", "The first."]);
    const live = dlg.querySelector('[role="status"]')!;
    expect([!!live.querySelector("h3"), !!live.querySelector("#tour-note"), live.querySelectorAll("button").length]).toEqual([true, true, 0]);
    expect([button("Next")!.getAttribute("autofocus"), button("Skip")!.getAttribute("autofocus"), dlg.querySelector(".tour-ring")!.getAttribute("aria-hidden")]).toEqual(["", null, "true"]);
    const next = button("Next")!;
    next.focus(); next.click();
    expect(page.active).toBe(next); // it can be pressed again
  });

  it("Skip and Escape break it off; at the last part there is nothing left to skip, so it was seen", async () => {
    for (const [steps, away] of [[0, () => button("Skip")!.click()], [1, () => { dialog()!.fire("cancel"); }], [2, () => { dialog()!.fire("cancel"); }]] as const) { run(); for (let i = 0; i < steps; i++) button("Next")!.click(); away(); await settle(); }
    expect([ended, dialog()]).toEqual([["skipped", "skipped", "seen"], null]);
  });

  it("the ring is around the part and the card beside it; the page scrolls to one that is out of view, and both follow when it moves", () => {
    run();
    expect([px(".tour-ring"), px(".tour-card")]).toEqual([[94, 94, 312, 52], [100, 100 + 40 + NEAR]]);
    button("Next")!.click();
    expect(main.querySelector(".two")!.box.top).toBe(52 + GAP); // right under the bar
    expect([px(".tour-ring")[1], px(".tour-card")[1]]).toEqual([52 + GAP - 6, 52 + GAP + 40 + NEAR]);
    page.window.scrollBy(0, -90); page.window.tell({ type: "scroll" } as never);
    expect([px(".tour-ring")[1], px(".tour-card")[1]]).toEqual([52 + GAP - 6 + 90, 52 + GAP + 40 + NEAR + 90]);
    main.querySelector(".two")!.box = box(300, 40, -30, 1400); expect(sizes[0]!.on).toEqual([main]); sizes[0]!.fn(); // a part above it came late
    expect([px(".tour-ring"), px(".tour-card")]).toEqual([[4, 294, 1265 - 8, 52], [GAP, 340 + NEAR]]); // and the ring stays in the window
  });

  it("a page that is drawn anew under it: the ring goes on around the new part; one that has gone is passed over, and with none left it is over", async () => {
    run();
    main.querySelector(".one")!.remove(); put("one", box(400)); page.window.tell({ type: "scroll" } as never);
    expect([said()[1], px(".tour-ring")[1]]).toEqual(["One", 394]);
    main.querySelector(".two")!.remove(); button("Next")!.click();
    expect(said()[1]).toBe("Three");
    button("Done")!.click(); await settle();
    put("two", box(1500)); run(); main.replaceChildren(); page.window.tell({ type: "scroll" } as never);
    expect(dialog()!.querySelector(".tour-ring")!.hidden).toBe(true); // nothing to draw it around
    button("Next")!.click(); await settle();
    expect([ended, dialog()]).toEqual([["seen", "seen"], null]);
  });

  it("where there is nothing to show it does not begin", () => {
    main.replaceChildren(); run();
    expect([dialog(), ended]).toEqual([null, []]);
  });

  it("what is hidden, or in a fold that is closed, is not there; of several places the first that can be seen is it", () => {
    const fold = page.document.createElement("details"), inside = page.document.createElement("p"); inside.className = "in"; fold.append(inside); main.append(fold);
    const find = (...at: string[]) => view.spotOf(main as unknown as ParentNode, { at, title: "", text: "" });
    expect(find(".in")).toBeNull();
    fold.open = true; expect(find(".in")).toBe(inside);
    main.querySelector(".one")!.hidden = true;
    expect([find(".one"), find(".one", ".two")]).toEqual([null, main.querySelector(".two")]);
    expect(view.partsOn(main as unknown as ParentNode, parts).map((s) => s.title)).toEqual(["Two", "Three"]);
  });

  it("stays on its page: it changes no address, holds no link, and goes at once when the address changes, before anyone acts on that", () => {
    run();
    expect(dialog()!.querySelectorAll("a")).toEqual([]);
    for (const src of [tourSrc, tourViewSrc]) expect(src.replace(/\/\/.*$/gm, "")).not.toMatch(/location|history\.|href|\bgo\(["'`]|hash/);
    const where = page.window.location;
    button("Next")!.click(); button("Next")!.click();
    expect([page.window.location, where]).toEqual([{ hostname: "localhost", hash: "#/overview" }, page.window.location]);
    let over: number | null = null;
    page.window.addEventListener("hashchange", () => { over = page.body.querySelectorAll("dialog").length; }); // whoever has something half typed is asked, but not over a dialog (createLeaveGuard)
    page.window.tell({ type: "hashchange" } as never, true); page.window.tell({ type: "hashchange" } as never, false);
    expect([over, ended]).toEqual([0, ["seen"]]);
  });

  it("lets go of the window once it is over", async () => {
    const add = vi.spyOn(page.window, "addEventListener"), remove = vi.spyOn(page.window, "removeEventListener");
    run(); button("Skip")!.click(); await settle();
    expect(remove.mock.calls.map(([type]) => type).sort()).toEqual(add.mock.calls.map(([type]) => type).sort());
    expect([add.mock.calls.length, sizes[0]!.on]).toEqual([3, []]);
  });
});

describe("the offer", () => {
  it("names the page, starts the tour or takes no for an answer, and says where to find it later", () => {
    const on = { start: vi.fn(), no: vi.fn() }, view = tourOffer<El>(h, "Rewards", on);
    expect([view.tag, view.attrs["aria-label"], text(tags(view, "p")[0]!)]).toEqual(["section", "Tour of Rewards", "First time on Rewards? A short tour shows what is here. It is also under “Help”, for later."]);
    expect(tags(view, "button").map(text)).toEqual([TOUR_START, "No thanks"]);
    press(view, TOUR_START); press(view, "No thanks");
    expect([on.start.mock.calls.length, on.no.mock.calls.length]).toEqual([1, 1]);
  });

  const wired = mainSrc.slice(mainSrc.indexOf("const tours = "), mainSrc.indexOf("const showHelp = "));
  it("is made as a page is come to, with the page itself, while its tour was neither taken nor turned down and there are parts to show", () => {
    expect(wired).toContain("if (tours.of(route) || parts(route) < OFFER_FROM) return;");
    const put = mainSrc.slice(mainSrc.indexOf("  function put("), mainSrc.indexOf("  function whole("));
    expect(put).toContain('if (how === "visit") offerTour(route);');
    expect(mainSrc.match(/offerTour\(/g)).toHaveLength(1); // a save, or a change made elsewhere, does not bring it back
    expect(mainSrc).toContain("content.before(tourHost);"); // over the page, under what is wrong
  });

  it("is about the page that is open and no other: it goes as another one comes, and only the parts of this one are shown", () => {
    const arrive = mainSrc.slice(mainSrc.indexOf("  function arrive("), mainSrc.indexOf("  function frame("));
    expect(arrive.indexOf("tourHost.replaceChildren();")).toBeGreaterThan(0);
    expect(arrive.indexOf("tourHost.replaceChildren();")).toBeLessThan(arrive.indexOf("content.replaceChildren(by);"));
    expect(arrive).toContain("[content, calloutHost, tourHost, cardHost].some("); // whoever was on it is taken to the new page
    expect(wired).toMatch(/const route = currentRoute\(\);\n\s+tourHost\.replaceChildren\(\);\n\s+runTour\(\{ page: content, bar: top, slices: SLICES\[route\]!, ended: \(how\) => \{ tours\.keep\(route, how\); backToPage\(\); \} \}\);/);
    expect(wired).not.toMatch(/shared\.go|location|\.go\(/);
    expect(mainSrc.match(/runTour\(/g)).toHaveLength(1); // the same for the offer and for Help
  });

  it("turned down it goes at once, is not made again, and the focus is not lost", () => {
    expect(wired).toContain('no: () => { tours.keep(route, "skipped"); tourHost.replaceChildren(); backToPage(); }');
    expect(wired).toContain("if (document.activeElement === document.body) content.focus({ preventScroll: true });");
  });
});

describe("how it looks (style.css)", () => {
  it("lies over all of the window and dims it with the shadow of the ring alone, so that the part inside is as bright as ever", () => {
    expect(rule("dialog.tour")).toMatch(/position: fixed; inset: 0; width: 100%; height: 100%; max-width: none; max-height: none;.*overflow: hidden; background: none;/);
    expect(rule("dialog.tour::backdrop")).toContain("background: none");
    expect(rule(".tour-ring")).toMatch(/outline: 2px solid var\(--accent\); box-shadow: 0 0 0 5px color-mix\(in srgb, var\(--accent\) 28%, transparent\), 0 0 0 200vmax var\(--behind, rgba\(2, 6, 23, \.5\)\);/); // a thin line with a halo
    expect(rule(".tour-ring")).not.toContain("background");
  });

  it("the card fits the narrowest phone, with the same room at its edges as tourView.ts leaves, and scrolls where the window is too low", () => {
    expect(rule(".tour-card")).toContain(`width: min(27rem, calc(100% - ${2 * GAP}px)); max-height: calc(100% - ${2 * GAP}px); overflow-y: auto;`);
  });

  it("fades as every small dialog does, and with reduced motion not at all", () => {
    expect([rule("dialog.tour"), rule("dialog.tour.open")].join()).toMatch(/opacity: 0; transition: opacity var\(--slip-ms\) ease-out;.*opacity: 1;/);
    expect(media("(prefers-reduced-motion: reduce)")).toMatch(/^\s*\*, \*::before, \*::after \{ animation: none !important; transition: none !important;/);
    expect(rule(".tour-ring") + rule(".tour-card")).not.toMatch(/transition|animation/); // they jump with the part: anything slower would lag behind a page that scrolls
  });

  it("in high contrast, where no shadow and no fill is drawn, the ring is in the system's own colour and as strong as ever, and so are the bars", () => {
    const body = media("(forced-colors: active)", css.indexOf("/* High contrast:"));
    expect(ruleIn(body, ".tour-ring")).toContain("outline-color: Highlight; outline-width: 3px;");
    expect([ruleIn(body, ".tour-steps i"), ruleIn(body, ".tour-steps .on")]).toEqual([" forced-color-adjust: none; background: GrayText; ", " background: Highlight; "]);
  });

  it("one button leads on; Skip and “No thanks” are words beside it, at the other end of the card", () => {
    expect(rule(".tour-offer .btn.ghost, .tour-card .btn.ghost")).toContain("color: var(--muted)");
    expect(rule(".tour-card .row")).toContain("justify-content: space-between");
    expect(rule(".tour-card .btn.primary")).toContain("margin-left: auto"); // “Done” stands alone, where “Next” was
  });

  it("on a phone the card has less room at its edges, not smaller words", () => {
    const phone = media("(max-width: 639px), (max-height: 480px)");
    expect(ruleIn(phone, ".tour-card")).toBe(" padding: .75rem 1rem; ");
    expect(phone).not.toMatch(/\.tour-card (p|\.tour-note|\.tour-count) \{[^}]*font-size/);
    expect(ruleIn(media("(max-width: 639px)"), ".tour-offer .row")).toContain("grid-column: 1 / -1");
    expect(ruleIn(media("(max-height: 480px)"), ".tour-card")).toBe(` width: min(36rem, calc(100% - ${2 * GAP}px)); `); // on its side: wider, and so lower
  });

  it("the offer has the look of the pages, their edges, and no washes of its own", () => {
    expect(mainSrc).toContain('const tourHost = h("div", { class: "tour-host layered" });');
    expect(css).toContain(".tour-host::before { content: none; } .tour-host:empty { display: none; }");
    expect([rule(".tour-host"), rule(".callout-host")].map((r) => /max-width: \d+px; margin: 0 auto; padding: 1rem 1rem 0;/.test(r))).toEqual([true, true]);
  });

  it.each(THEME_RULES)("%s: the words of the offer, of the card and of its note reach 4.5:1, the ring 3:1 on the page, a bar that is filled 3:1 beside one that is not", (theme, tokens) => {
    const c = onStrongPage(theme, tokens), canvas = theme === "light" ? c("canvas") : c("bg"), offer = mix(c("accent"), 6, c("panel")), note = mix(c("off-bg"), 52, c("panel")), empty = mix(c("rail-edge"), 68, c("panel"));
    expect([rule(".tour-offer"), rule(".tour-card .tour-note"), rule(".tour-steps i")].map((r) => /background: var\(--(\w+)\)/.exec(r)![1])).toEqual(["glow", "soft", "hair"]);
    for (const ink of ["text", "muted"]) for (const on of [offer, note, c("panel")]) expect(contrast(c(ink), on), `${ink} on ${on}`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c("accent"), empty)).toBeGreaterThanOrEqual(3);
    for (const on of [canvas, c("panel")]) expect(contrast(c("accent"), on)).toBeGreaterThanOrEqual(3);
  });
});
