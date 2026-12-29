/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { css, rule } from "./cssTestUtil";
import { createDirtyTracker, createHomeClick, createLeaveGuard, deleteDiscards, discardCopy, homeAction, isModifiedClick, leaveCopy, type ClickLike, type HomeDeps } from "./homeGuard";
import mainSrc from "./main.ts?raw";

describe("homeAction (what a click on the CardLedger mark does)", () => {
  it("goes to Overview from any other page", () => {
    expect(homeAction({ dialogOpen: false, dirty: false, onOverview: false })).toBe("go");
  });

  it("only scrolls to the top when already on Overview", () => {
    expect(homeAction({ dialogOpen: false, dirty: false, onOverview: true })).toBe("top");
  });

  it("ignores the click while a modal or confirmation dialog is open, whatever else is true", () => {
    for (const dirty of [false, true]) for (const onOverview of [false, true]) {
      expect(homeAction({ dialogOpen: true, dirty, onOverview })).toBe("ignore");
    }
  });

  it("asks before leaving a page with unsaved edits", () => {
    expect(homeAction({ dialogOpen: false, dirty: true, onOverview: false })).toBe("confirm");
  });

  it("the discard prompt names the consequence and the action, and has no ids", () => {
    expect(discardCopy.title).toBe("Discard unsaved changes?");
    expect(discardCopy.body).toMatch(/not saved/);
    expect(discardCopy.confirm).toBe("Discard and go");
    expect(Object.values(discardCopy).join(" ")).not.toMatch(/u_[0-9a-f]{6}/);
  });
});

describe("isModifiedClick (a link keeps its browser meaning)", () => {
  const base = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
  it("a plain left click is ours", () => expect(isModifiedClick(base)).toBe(false));
  it.each([["ctrl", { ctrlKey: true }], ["cmd", { metaKey: true }], ["shift", { shiftKey: true }], ["alt", { altKey: true }], ["middle", { button: 1 }]])(
    "%s-click is left to the browser", (_n, o) => expect(isModifiedClick({ ...base, ...o })).toBe(true));
});

describe("dirty tracker", () => {
  it("starts clean", () => expect(createDirtyTracker().isDirty()).toBe(false));

  it("a real edit inside a form marks the page dirty, and a render resets it", () => {
    const t = createDirtyTracker();
    t.note({ isTrusted: true }, true);
    expect(t.isDirty()).toBe(true);
    t.reset();
    expect(t.isDirty()).toBe(false);
  });

  it("values the page fills in itself (untrusted events) never count", () => {
    const t = createDirtyTracker();
    t.note({ isTrusted: false }, true);
    expect(t.isDirty()).toBe(false);
  });

  it("edits outside forms (filters, search boxes) never count", () => {
    const t = createDirtyTracker();
    t.note({ isTrusted: true }, false);
    expect(t.isDirty()).toBe(false);
  });
});

describe("brand link styling (style.css)", () => {
  it("is a compact wordmark that never wraps or shrinks, so the header stays one row", () => {
    const brand = rule(".brand");
    expect(brand).toContain("flex: none");
    expect(brand).toContain("white-space: nowrap");
    expect(brand).toContain("font-family: var(--font-display)");
    expect(brand).toContain("text-decoration: none");     // a link that reads as the brand, not as underlined text
    expect(css).not.toMatch(/\.brand\s*\{[^}]*(cursor: help|title)/); // no tooltip-style affordances
  });
});

// --- the whole click, against a small fake of the workspace -------------------------------------------------
function fakeShell(start: { route?: string; dirty?: boolean; dialog?: boolean } = {}) {
  const s = { route: start.route ?? "transactions", dirty: start.dirty ?? false, dialog: start.dialog ?? false,
    prompts: 0, answers: [] as boolean[], navigations: [] as string[], scrolls: 0, resets: 0, pending: [] as ((ok: boolean) => void)[] };
  const deps: HomeDeps = {
    dialogOpen: () => s.dialog,
    dirty: () => s.dirty,
    onOverview: () => s.route === "overview",
    go: () => { s.navigations.push("overview"); s.route = "overview"; s.dirty = false; },
    top: () => { s.scrolls++; },
    confirmDiscard: () => new Promise<boolean>((resolve) => { s.prompts++; s.dialog = true; s.pending.push((ok) => { s.dialog = false; resolve(ok); }); }),
    resetDirty: () => { s.resets++; s.dirty = false; },
  };
  const click = createHomeClick(deps);
  const left = (o: Partial<ClickLike> = {}): ClickLike & { prevented: boolean } => {
    const e = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...o, prevented: false, preventDefault() { e.prevented = true; } };
    return e;
  };
  return { s, click, left };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("clicking CardLedger (createHomeClick)", () => {
  it("returns to Overview from any other view and takes over the click", async () => {
    for (const route of ["transactions", "rewards", "setup", "health"]) {
      const { s, click, left } = fakeShell({ route });
      const e = left();
      click(e);
      expect(e.prevented).toBe(true);              // the link's own navigation is replaced by ours
      expect(s.navigations).toEqual(["overview"]);
      expect(s.route).toBe("overview");
      expect(s.prompts).toBe(0);
    }
  });

  it("on Overview it stays put and only scrolls to the top", () => {
    const { s, click, left } = fakeShell({ route: "overview" });
    click(left());
    expect(s.navigations).toEqual([]);
    expect(s.scrolls).toBe(1);
  });

  it("leaves a ctrl / cmd / shift / middle click to the browser (no preventDefault, no navigation of ours)", () => {
    for (const o of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      const { s, click, left } = fakeShell({ dirty: true });
      const e = left(o);
      click(e);
      expect(e.prevented).toBe(false);
      expect(s.navigations).toEqual([]);
      expect(s.prompts).toBe(0);
    }
  });

  describe("modal / confirmation dialog guard", () => {
    it("ignores the click while a dialog is open: no navigation, no scroll, no second prompt", () => {
      for (const o of [{ dirty: false, route: "transactions" }, { dirty: true, route: "transactions" }, { dirty: false, route: "overview" }]) {
        const { s, click, left } = fakeShell({ ...o, dialog: true });
        click(left());
        expect([s.navigations, s.scrolls, s.prompts, s.resets]).toEqual([[], 0, 0, 0]);
      }
    });

    it("a click while the discard prompt itself is open does nothing (no stacked prompts)", async () => {
      const { s, click, left } = fakeShell({ dirty: true });
      click(left());
      expect(s.prompts).toBe(1);
      click(left());
      click(left());
      expect(s.prompts).toBe(1);
      expect(s.navigations).toEqual([]);
      s.pending[0]!(false);                      // the prompt is closed (Cancel)
      await flush();
      expect(s.dialog).toBe(false);              // nothing is left open
    });

    it("works again as soon as the dialog is closed", () => {
      const { s, click, left } = fakeShell({ dialog: true });
      click(left());
      expect(s.navigations).toEqual([]);
      s.dialog = false;
      click(left());
      expect(s.navigations).toEqual(["overview"]);
    });
  });

  describe("unsaved-edit guard", () => {
    it("asks first, and does not navigate before the answer", () => {
      const { s, click, left } = fakeShell({ dirty: true });
      click(left());
      expect(s.prompts).toBe(1);
      expect(s.navigations).toEqual([]);
      expect(s.route).toBe("transactions");
      expect(s.dirty).toBe(true);
    });

    it("Cancel keeps the page and its edits", async () => {
      const { s, click, left } = fakeShell({ dirty: true });
      click(left());
      s.pending[0]!(false);
      await flush();
      expect(s.route).toBe("transactions");
      expect(s.dirty).toBe(true);
      expect(s.navigations).toEqual([]);
      expect(s.resets).toBe(0);
    });

    it("Discard and go clears the edit state and goes to Overview", async () => {
      const { s, click, left } = fakeShell({ dirty: true });
      click(left());
      s.pending[0]!(true);
      await flush();
      expect(s.resets).toBe(1);
      expect(s.navigations).toEqual(["overview"]);
      expect(s.route).toBe("overview");
      expect(s.dirty).toBe(false);
    });

    it("after Cancel, a second click asks again; after Discard it does not ask on the next page", async () => {
      const { s, click, left } = fakeShell({ dirty: true });
      click(left()); s.pending[0]!(false); await flush();
      click(left()); expect(s.prompts).toBe(2);
      s.pending[1]!(true); await flush();
      s.route = "rewards";                        // on another page, with nothing edited
      click(left());
      expect(s.prompts).toBe(2);
      expect(s.navigations).toEqual(["overview", "overview"]);
    });

    it("a clean page never prompts", () => {
      const { s, click, left } = fakeShell({ dirty: false });
      click(left());
      expect(s.prompts).toBe(0);
      expect(s.navigations).toEqual(["overview"]);
    });
  });
});

// --- every other way to another page, against a small browser -------------------------------------------------
/** A tab with a history of its own. As in a browser: the address changes first and is told of afterwards; going through the history takes a
 *  moment; a link cuts off what lay ahead; and an entry keeps what was written on it, also over a reload. */
function browser(...routes: string[]) {
  const s = { entries: routes.map((route) => ({ route, place: null as number | null })), pos: routes.length - 1, shown: routes.at(-1)!, dirty: false, dialog: false, drawn: [] as string[], asked: [] as string[], answers: [] as ((ok: boolean) => void)[] };
  let changed = (): void => undefined;
  const move = (by: number): void => { setTimeout(() => { if (!s.entries[s.pos + by] || !by) return; s.pos += by; changed(); }); };
  const load = (): void => {
    changed = createLeaveGuard({
      place: () => s.entries[s.pos]!.place, number: (n) => { s.entries[s.pos]!.place = n; }, go: move, page: () => s.entries[s.pos]!.route,
      dialogOpen: () => s.dialog, dirty: () => s.dirty,
      confirmDiscard: (to) => new Promise((resolve) => { s.asked.push(to); s.dialog = true; s.answers.push((ok) => { s.dialog = false; resolve(ok); }); }),
      resetDirty: () => { s.dirty = false; },
      leave: () => { s.dirty = false; s.shown = s.entries[s.pos]!.route; s.drawn.push(s.shown); },
    });
  };
  load();
  return {
    s, load, move,
    link: (route: string): void => { s.entries.splice(s.pos + 1); s.entries.push({ route, place: null }); s.pos++; changed(); },
    /** What is on screen, what the address says, and the whole history. */
    at: () => [s.shown, s.entries[s.pos]!.route, s.entries.map((e) => e.route).join(" ")],
    answer: async (ok: boolean): Promise<void> => { s.answers.shift()!(ok); await flush(); await flush(); },
  };
}

describe("leaving a page with something half typed (createLeaveGuard)", () => {
  /** On Transactions, with a page before it and one after it. */
  const tab = async () => { const b = browser("overview"); b.link("transactions"); b.link("rewards"); b.move(-1); await flush(); b.s.drawn = []; return b; };

  it("with nothing typed every way leads on at once, and nobody is asked", async () => {
    const b = await tab();
    b.move(-1); await flush(); b.move(2); await flush(); b.link("setup");
    expect([b.s.drawn, b.s.asked, b.at()]).toEqual([["overview", "rewards", "setup"], [], ["setup", "setup", "overview transactions rewards setup"]]);
  });

  it("a link in the panel: the page and its address stay, and it is asked by the name of where it leads", async () => {
    const b = await tab(); b.s.dirty = true;
    b.link("setup"); await flush();
    expect([b.at().slice(0, 2), b.s.asked, b.s.drawn, b.s.dirty]).toEqual([["transactions", "transactions"], ["setup"], [], true]);
    await b.answer(false);
    expect([b.at().slice(0, 2), b.s.drawn, b.s.dirty]).toEqual([["transactions", "transactions"], [], true]);
    b.link("setup"); await flush(); await b.answer(true);
    expect([b.at(), b.s.drawn, b.s.dirty]).toEqual([["setup", "setup", "overview transactions setup"], ["setup"], false]);
  });

  it("Back and Forward, also over several pages: No stays, Yes goes to that very entry, and the history is as it would be", async () => {
    for (const [by, to] of [[-1, "overview"], [1, "rewards"]] as const) {
      const b = await tab(), was = b.at()[2]; b.s.dirty = true;
      b.move(by); await flush(); await flush();
      expect([b.at(), b.s.asked, b.s.drawn], to).toEqual([["transactions", "transactions", was], [to], []]);
      await b.answer(false);
      expect([b.at(), b.s.dirty], to).toEqual([["transactions", "transactions", was], true]);
      b.move(by); await flush(); await flush(); await b.answer(true);
      expect([b.at(), b.s.asked.length, b.s.drawn], to).toEqual([[to, to, was], 2, [to]]);
    }
    const far = browser("overview"); far.link("rewards"); far.link("budget"); far.link("transactions"); far.s.dirty = true; far.s.drawn = [];
    far.move(-3); await flush(); await flush(); await far.answer(true);
    expect([far.at(), far.s.asked, far.s.drawn]).toEqual([["overview", "overview", "overview rewards budget transactions"], ["overview"], ["overview"]]);
  });

  it("Back pressed again and again asks once, and never gets past the question", async () => {
    const b = browser("overview"); b.link("rewards"); b.link("transactions"); b.s.dirty = true; b.s.drawn = [];
    b.move(-1); b.move(-1); for (let i = 0; i < 4; i++) await flush();
    expect([b.at().slice(0, 2), b.s.asked.length, b.s.drawn]).toEqual([["transactions", "transactions"], 1, []]);
    b.move(-1); for (let i = 0; i < 3; i++) await flush(); // while it is asked
    expect([b.at().slice(0, 2), b.s.asked.length, b.s.drawn, b.s.dirty]).toEqual([["transactions", "transactions"], 1, [], true]);
  });

  it("another dialog that is open owns the screen: the page stays, without a question on top", async () => {
    const b = await tab(); b.s.dirty = true; b.s.dialog = true;
    b.move(-1); await flush(); await flush();
    expect([b.at().slice(0, 2), b.s.asked]).toEqual([["transactions", "transactions"], []]);
  });

  it("knows its way after a reload too: the entries keep their numbers", async () => {
    const b = await tab(); b.load(); b.s.dirty = true;
    b.move(-1); await flush(); await flush(); await b.answer(true);
    expect([b.at().slice(0, 2), b.s.drawn]).toEqual([["overview", "overview"], ["overview"]]);
  });

  it("entries from before there were numbers: it does not run further and further back", async () => {
    const b = browser("overview", "rewards", "budget", "setup", "transactions"); b.s.dirty = true; // only the last one gets a number
    b.move(-1); for (let i = 0; i < 6; i++) await flush();
    expect([b.at()[0] === b.at()[1], b.s.pos >= 2, b.s.asked]).toEqual([true, true, []]); // the one case in which it cannot ask; page and address agree
  });

  it("says what is lost and where it leads", () => {
    expect(leaveCopy("Rewards")).toEqual({ title: "Discard unsaved changes?", body: "You have edits on this page that are not saved. Going to Rewards will throw them away.", confirm: "Discard and go" });
    expect(discardCopy).toEqual(leaveCopy("Overview"));
    expect([deleteDiscards.title, deleteDiscards.confirm]).toEqual([discardCopy.title, "Discard and delete"]);
  });
});

describe("how the shell wires the guard (main.ts)", () => {
  it("every change of the address goes through it, and nothing else draws another page", () => {
    expect(mainSrc).toContain("window.onhashchange = () => { nav.close(false); addressChanged(); };");
    expect(mainSrc.match(/window\.onhashchange = \(/g)).toHaveLength(1);
    expect(mainSrc).toContain("go: (by) => history.go(by),");
    expect(mainSrc).toContain('number: (n) => history.replaceState({ ...(history.state as object | null), place: n }, ""),');
    expect(mainSrc).toContain("history.replaceState(history.state, \"\", location.pathname + location.search);"); // a profile that is left does not take the number along
  });

  it("Back out of the app is asked about by the browser, only while something is typed, and not once the workspace is gone", () => {
    expect(mainSrc).toContain("const onUnload = (e: BeforeUnloadEvent): void => { if (dirty.isDirty()) e.preventDefault(); };");
    expect(mainSrc).toContain('window.addEventListener("beforeunload", onUnload);');
    expect(mainSrc).toContain('window.removeEventListener("beforeunload", onUnload);');
  });
});

describe("how the shell wires the link (main.ts)", () => {
  it("renders it as a plain link to Overview with no controls inside, from the shared handler", async () => {
    const src = (await import("./main.ts?raw")).default;
    expect(src).toMatch(/h\("a", \{ class: "brand", href: `#\/\$\{HOME\}`, onclick: createHomeClick\(/);
    expect(src).toContain('dialogOpen: () => !!document.querySelector("dialog[open]")');
    expect(src).toMatch(/\.\.\.wordmark\(\) \}\)|\}\) \}, \.\.\.wordmark\(\)\)/);   // children are only the two wordmark spans
    expect(src).toMatch(/const HOME = "overview"/);
  });

  it("tracks edits only from real input inside a form or the import panel, and resets on every page render", async () => {
    const src = (await import("./main.ts?raw")).default;
    expect(src).toContain('closest?.("form, .import-panel")');
    expect(src).toMatch(/content\.addEventListener\("input", noteEdit, true\)/);
    expect(src).toMatch(/content\.addEventListener\("change", noteEdit, true\)/);
    expect(src.match(/dirty\.reset\(\)/g)!.length).toBeGreaterThanOrEqual(3);   // render, error render, navigation
  });

  it("a page that has what was typed on the one before it is not a clean one (Transactions, when a category is saved on the way)", async () => {
    const src = (await import("./main.ts?raw")).default, put = src.slice(src.indexOf("  function put("), src.indexOf("  function whole("));
    expect(put).toMatch(/dirty\.reset\(\);[^\n]*\n    if \(page\.querySelector\("form\[data-typed\]"\)\) dirty\.note\(\{ isTrusted: true \}, true\);/);
    const t = createDirtyTracker();
    t.reset(); t.note({ isTrusted: true }, true);
    expect(t.isDirty()).toBe(true);
  });
});