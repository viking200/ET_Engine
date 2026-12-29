/// <reference types="vite/client" />
// Pop-ups and the focus: what ui.ts does with real presses and keys, on a stand-in for a page (fakeDom.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pickerSrc from "./datePicker.ts?raw";
import { type FakeElement, type FakeEvent, type FakePage, fakePage } from "./fakeDom";
import mainSrc from "./main.ts?raw";
import pageSrc from "./pages/transactions.ts?raw";

let page: FakePage, ui: typeof import("./ui");
beforeEach(async () => { page = fakePage(); vi.resetModules(); ui = await import("./ui"); });
afterEach(() => { vi.unstubAllGlobals(); });

const fake = (el: HTMLElement): FakeElement => el as unknown as FakeElement;
const put = <T extends HTMLElement>(el: T): FakeElement => { page.body.append(fake(el)); return fake(el); };
const button = (words: string): FakeElement => put(ui.h("button", null, words));
const key = (name: string, more = {}): FakeEvent => page.active.fire("keydown", { key: name, ...more });
const on = (): string => (page.active === page.body ? "nobody" : page.active.getAttribute("aria-label") ?? page.active.textContent);

describe("the ⋮ menu of a row", () => {
  const ran: string[] = [];
  function row(): { btn: FakeElement; list: FakeElement } {
    ran.length = 0;
    const el = put(ui.kebab("Actions for A", ["Edit", "Deactivate", "Delete…"].map((label) => ({ label, run: () => { ran.push(`${label}, on ${on()}`); } }))));
    return { btn: el.querySelector(".kebab-btn")!, list: el.querySelector(".kebab-list")! };
  }

  it("opened with the mouse leaves the focus on its button; with a key it goes to the first item", () => {
    const { btn, list } = row();
    btn.focus(); btn.click();
    expect([list.hidden, btn.getAttribute("aria-expanded"), on()]).toEqual([false, "true", "Actions for A"]);
    btn.click();
    expect([list.hidden, btn.getAttribute("aria-expanded")]).toEqual([true, "false"]);
    btn.click(0);
    expect([list.hidden, on()]).toEqual([false, "Edit"]);
  });

  it("the arrow keys, Home and End go through it and round its ends, and the page under it does not scroll", () => {
    const { btn } = row();
    btn.focus(); btn.click();
    const went = ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp", "Home", "End"].map((k) => { const e = key(k); return [on(), e.defaultPrevented]; });
    expect(went).toEqual([["Edit", true], ["Deactivate", true], ["Delete…", true], ["Edit", true], ["Delete…", true], ["Edit", true], ["Delete…", true]]);
  });

  it("an arrow key opens it from its button; Home, End and shortcuts are the page's while it is closed", () => {
    const { btn, list } = row();
    btn.focus();
    expect([key("End").defaultPrevented, key("ArrowDown", { altKey: true }).defaultPrevented, list.hidden]).toEqual([false, false, true]);
    expect([key("ArrowDown").defaultPrevented, list.hidden, on()]).toEqual([true, false, "Edit"]);
  });

  it("Escape closes it, gives the focus back to its button and is spent; with nothing open it is left to others", () => {
    const { btn, list } = row();
    btn.focus(); btn.click(0);
    expect([key("Escape").defaultPrevented, list.hidden, on()]).toEqual([true, true, "Actions for A"]);
    expect(key("Escape").defaultPrevented).toBe(false);
  });

  it("tabbing on closes it and leaves the focus where it went; so does a click elsewhere, a scroll and another size of the window", () => {
    const { btn, list } = row(), next = button("Next");
    btn.focus(); btn.click(0); next.focus();
    expect([list.hidden, btn.getAttribute("aria-expanded"), on()]).toEqual([true, "false", "Next"]);
    for (const leave of [() => page.body.fire("click"), () => page.body.fire("scroll"), () => page.body.fire("resize")]) { btn.click(); expect(list.hidden).toBe(false); leave(); expect(list.hidden).toBe(true); }
  });

  it("a pick closes it and puts the focus on its button before it acts, so that a dialog hands it back there", () => {
    const { btn, list } = row();
    btn.focus(); btn.click(0); key("ArrowDown");
    page.active.click(0);
    expect([ran, list.hidden]).toEqual([["Deactivate, on Actions for A"], true]);
  });

  it("only one is open at a time", () => {
    const first = row(), second = row();
    first.btn.click(); second.btn.click();
    expect([first.list.hidden, second.list.hidden]).toEqual([true, false]);
  });
});

describe("a dialog closes on a click beside it", () => {
  const INSIDE = { clientX: 150, clientY: 150 }, BESIDE = { clientX: 5, clientY: 5 }, box = { left: 100, top: 100, right: 300, bottom: 200, width: 200, height: 100 };
  function dialog(): { dlg: FakeElement; close: ReturnType<typeof vi.fn>; inner: FakeElement } {
    const close = vi.fn(), dlg = put(ui.h("dialog", null, ui.h("p", null, "words"))) as FakeElement;
    dlg.box = box;
    ui.closeBeside(dlg as unknown as HTMLDialogElement, close);
    return { dlg, close, inner: dlg.querySelector("p")! };
  }
  /** Down on one place, up on another: the click goes to what holds both. */
  const drag = (from: FakeElement, at: Record<string, number>, to: FakeElement, end: Record<string, number>): void => { from.fire("pointerdown", at); (from === to ? from : from.contains(to) ? from : to).fire("click", end); };

  it("and on nothing else: not inside it, on its own edge, nor when a text that is being selected is let go of outside", () => {
    const { dlg, close, inner } = dialog();
    drag(inner, INSIDE, inner, INSIDE); drag(dlg, INSIDE, dlg, INSIDE); drag(dlg, { clientX: 100, clientY: 150 }, dlg, { clientX: 100, clientY: 150 });
    drag(inner, INSIDE, dlg, BESIDE); drag(dlg, BESIDE, dlg, INSIDE);
    inner.fire("click", { clientX: 0, clientY: 0, detail: 0 }); // a button pressed with a key has no place
    expect(close).not.toHaveBeenCalled();
    drag(dlg, BESIDE, dlg, BESIDE);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("a question is answered with no; Escape means the same", async () => {
    for (const leave of [(d: FakeElement) => drag(d, BESIDE, d, BESIDE), (d: FakeElement) => d.fire("cancel")]) {
      const answer = ui.confirmDialog("Sure?", "It is gone then."), dlg = page.body.querySelector("dialog")!;
      dlg.box = box;
      leave(dlg);
      expect([await answer, page.body.querySelector("dialog")]).toEqual([false, null]);
    }
  });

  it("a form goes as well while nothing was typed in it; what was typed is not thrown away by a slip of the hand", () => {
    const open = (): FakeElement => { ui.openModal("Add profile", () => ui.h("form", null, ui.textInput("name"))); const d = page.body.querySelector("dialog")!; d.box = box; return d; };
    const empty = open();
    drag(empty, BESIDE, empty, BESIDE);
    expect(page.body.querySelector("dialog")).toBeNull();
    const typed = open();
    typed.querySelector("input")!.fire("input");
    drag(typed, BESIDE, typed, BESIDE);
    expect(page.body.querySelector("dialog")).toBe(typed);
    typed.querySelectorAll("button").find((b) => b.getAttribute("aria-label") === "Close")!.click();
    expect(page.body.querySelector("dialog")).toBeNull();
  });

  it("every dialog of the app goes by it, and none by a rule of its own", () => {
    const uiCode = Object.values(import.meta.glob<string>("./ui.ts", { query: "?raw", import: "default", eager: true }))[0]!;
    for (const src of [uiCode, mainSrc, pageSrc]) expect(src).not.toMatch(/e\.target === dlg\) close/);
    expect(uiCode.match(/closeBeside\(dlg, /g)).toHaveLength(3); // the question, the form, the slip
    expect(mainSrc).toContain("closeBeside(dlg, close);"); // forget and delete a profile
    expect(pageSrc).toContain("closeBeside(dlg, close);"); // the details of a transaction
  });
});

describe("a button at work", () => {
  /** A piece of work that ends when it is told to. */
  const work = () => { let end!: () => void; const done = new Promise<void>((go) => { end = go; }); return { run: () => done, end: async () => { end(); await new Promise((go) => setTimeout(go)); } }; };

  it("has the focus again when it is done; meanwhile it still counts as the one someone was on", async () => {
    const save = button("Save"), w = work();
    save.focus();
    void ui.busy(save as unknown as HTMLButtonElement, w.run);
    expect([save.disabled, on(), ui.lastFocused()]).toEqual([true, "nobody", save]);
    await w.end();
    expect([save.disabled, save.classList.contains("loading"), on()]).toEqual([false, false, "Save"]);
  });

  it("does not take the focus from someone who has moved on, nor give it to a button that has gone or was not pressed", async () => {
    const save = button("Save"), other = button("Other"), one = work(), two = work(), three = work();
    save.focus(); void ui.busy(save as unknown as HTMLButtonElement, one.run); other.focus(); await one.end();
    expect(on()).toBe("Other");
    save.focus(); void ui.busy(save as unknown as HTMLButtonElement, two.run); save.remove(); await two.end();
    expect(on()).toBe("nobody");
    void ui.busy(other as unknown as HTMLButtonElement, three.run); await three.end();
    expect(on()).toBe("nobody");
  });

  it("is pressed once, however often it is", async () => {
    const save = button("Save"), w = work(), run = vi.fn(w.run);
    void ui.busy(save as unknown as HTMLButtonElement, run); void ui.busy(save as unknown as HTMLButtonElement, run);
    await w.end();
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("a box with suggestions", () => {
  it("lists them when it is gone to, but not when it is only given the focus back on a page that was drawn anew", () => {
    const { el, input } = ui.combobox("merchant", [{ value: "a", label: "A" }]), list = put(el).querySelector(".combo-list")!;
    ui.focusQuietly(input);
    expect([page.active === fake(input), list.hidden]).toEqual([true, true]);
    button("Next").focus(); fake(input).focus();
    expect(list.hidden).toBe(false);
  });

  it("one that is told to wait lists them for a click, an arrow key or a letter, not because the focus came by", () => {
    const { el, input } = ui.combobox("merchant", [{ value: "a", label: "A" }], { careful: true }), list = put(el).querySelector(".combo-list")!, next = button("Next");
    const after = (ask: () => void): boolean[] => { next.focus(); fake(input).focus(); const before = list.hidden; ask(); const seen = [before, list.hidden]; fake(input).fire("blur"); return seen; };
    expect([after(() => fake(input).fire("click")), after(() => { key("ArrowDown"); }), after(() => { fake(input).value = "a"; fake(input).fire("input"); })]).toEqual([[true, false], [true, false], [true, false]]);
  });

  const careful = (o = {}) => {
    const { el, input } = ui.combobox("category", [{ value: "Dining", label: "Dining" }, { value: "Fuel", label: "Fuel" }], { careful: true, ...o }), box = fake(input), select = vi.fn();
    Object.assign(box, { select, selectionStart: 0, selectionEnd: 0 });
    return { box, select, list: put(el).querySelector(".combo-list")! };
  };
  it("such a box has its text selected after a pick and after a click into it, so that what is typed next is not added to its end; the next click sets the cursor", () => {
    const { box, select, list } = careful(), click = () => { box.focus(); box.fire("click"); return select.mock.calls.length; };
    expect([click(), click()]).toEqual([1, 1]);
    list.querySelectorAll(".combo-opt")[0]!.fire("mousedown");
    expect([box.value, list.hidden, select.mock.calls.length]).toEqual(["Dining", true, 2]);
    expect([click(), click()]).toEqual([3, 3]);
    button("Next").focus(); Object.assign(box, { selectionEnd: 3 });
    expect(click()).toBe(3); // a part that was marked with the mouse stays marked
    box.value = "Din"; box.fire("input"); Object.assign(box, { selectionEnd: 0 });
    expect(click()).toBe(3); // nor in the middle of typing
  });
  it("its list stays while the mouse is down elsewhere, and goes once that click is over; with the keyboard it goes at once", async () => {
    const { box, list } = careful(), next = button("Next");
    box.focus(); box.fire("click");
    next.fire("mousedown"); next.focus();
    expect(list.hidden).toBe(false);
    next.fire("mouseup"); expect(list.hidden).toBe(false);
    await new Promise((go) => { setTimeout(go, 0); });
    expect([list.hidden, box.getAttribute("aria-expanded")]).toEqual([true, "false"]);
    box.focus(); box.fire("click"); expect(list.hidden).toBe(false);
    next.focus(); expect(list.hidden).toBe(true);
  });
  it("two of them share nothing: what is picked or typed in one is not in the other, nor in its list", () => {
    const one = careful(), two = ui.combobox("merchant_name", [{ value: "Bookmyshow", label: "Bookmyshow" }], { careful: true }), box = fake(two.input), list = put(two.el).querySelector(".combo-list")!;
    Object.assign(box, { select: vi.fn() });
    one.box.focus(); one.box.fire("click"); one.list.querySelectorAll(".combo-opt")[0]!.fire("mousedown");
    box.focus(); box.fire("click"); list.querySelectorAll(".combo-opt")[0]!.fire("mousedown");
    expect([one.box.value, box.value]).toEqual(["Dining", "Bookmyshow"]);
    one.box.focus(); one.box.fire("click");
    expect([one.list, list].map((l) => l.querySelectorAll(".combo-opt").map((o) => o.textContent))).toEqual([["Dining", "Fuel"], ["Bookmyshow"]]);
    expect(one.box.getAttribute("aria-controls")).not.toBe(box.getAttribute("aria-controls"));
  });
});

describe("the calendar", () => {
  it("closed by a click on nothing in particular gives the focus back to its button", () => {
    expect(pickerSrc).toContain("if (!now && document.activeElement === document.body) button.focus({ preventScroll: true });");
  });
});

describe("the name of a new profile", () => {
  it("has the focus as the dialog opens, except where that would bring up the keyboard of a phone", () => {
    expect(mainSrc).toContain('if (close && window.matchMedia("(pointer: fine)").matches) queueMicrotask(() => name.focus());');
  });
});
