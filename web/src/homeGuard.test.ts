import { describe, expect, it } from "vitest";
import { css, rule } from "./cssTestUtil";
import { createDirtyTracker, createHomeClick, discardCopy, homeAction, isModifiedClick, type ClickLike, type HomeDeps } from "./homeGuard";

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