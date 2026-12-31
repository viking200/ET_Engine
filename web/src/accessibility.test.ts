/// <reference types="vite/client" />
// What is there for those who cannot tell the colours apart, who listen to the pages, or whose system picks the colours: the shapes of the
// marks, the names of dialogs and boxes, what is read out, and high contrast. What only one page has is in that page's own tests.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { css, media, rule, ruleIn } from "./cssTestUtil";
import { CLEARED_NOTE } from "./cycleView";
import { type FakeElement, type FakePage, fakePage } from "./fakeDom";
import mainSrc from "./main.ts?raw";
import { forgetPanel } from "./profileActions";
import uiSrc from "./ui.ts?raw";

const plain = css.replace(/\/\*[\s\S]*?\*\//g, "");
const CIRCLE = "circle(50%)", TRIANGLE = "polygon(50% 0, 100% 100%, 0 100%)", SQUARE = "inset(0)";

describe("the marks: a shape for each tone, not only a colour (style.css)", () => {
  /** The shape that the rule setting the colours of `.tone-<tone>` gives it. */
  const mark = (tone: string): string | undefined => new RegExp(`\\.layered \\.tone-${tone}\\b[^{}]*\\{[^}]*--mark: ([^;]+);`).exec(plain)?.[1];

  it("late is a square, due a triangle, everything else a circle", () => {
    expect(["late", "due", "clear", "reward", "now", "spend"].map((t) => [t, mark(t)])).toEqual([["late", SQUARE], ["due", TRIANGLE], ["clear", CIRCLE], ["reward", CIRCLE], ["now", CIRCLE], ["spend", CIRCLE]]);
    expect(rule(".layered, .budget-page.slip")).toContain(`--mark: ${CIRCLE};`); // of what has no tone
  });

  it("whoever sets the colours of a tone sets its shape too, so that a mark never has the shape of the row around it", () => {
    const tones = [...plain.matchAll(/[^{}]*\.tone-(?:late|due|clear|reward|now|spend)\s*\{([^}]*--tone:[^}]*)\}/g)].map((m) => m[1]!);
    expect(tones).toHaveLength(6);
    for (const body of tones) expect(body).toContain("--mark: ");
  });

  it("the five places that draw one cut it to that shape; where none is known, as in a dialog that is not layered, to a circle and not to a square", () => {
    const drawn = [...plain.matchAll(/([^{}]*)::before \{([^}]*clip-path: var\(--mark, circle\(50%\)\);[^}]*)\}/g)].map((m) => m[1]!.trim());
    expect(drawn).toEqual([":is(.layered, .txn-page, .budget-page) .tone-badge", ".overview .cycle .badge", ".rewards-page .rw-dot", ".budget-page .budget-order li", '.setup-page .setup-state[class*="tone-"]']);
    expect(plain).not.toMatch(/border-radius: 50%; background: var\(--tone\)/); // none is left that is round whatever it means
    for (const use of plain.matchAll(/var\(--mark(.)/g)) if (use[1] !== ",") expect(plain.slice(0, use.index)).toMatch(/\.cap\.ended \.tone-badge::before \{ clip-path: $/); // that one always has it
  });

  it("“Unsettled” keeps its own triangle, also on a reversal, whose tone is a square; it goes by the same words as its colour", () => {
    const own = rule('.rewards-page .tone-badge:not([class*="tone-late"], [class*="tone-due"])::before');
    expect(own).toBe(` clip-path: ${TRIANGLE}; background: var(--due); `);
    expect(mark("due")).toBe(TRIANGLE); // the shape of its colour
  });

  it("a cap period that has ended has a dash, on its row and in the legend: four shapes, and no two alike", () => {
    const ended = /--mark: (inset\((\d+)% 0\));/.exec(rule(".rewards-page .cap.ended, .rewards-page .rw-dot.ended"))!;
    expect(Number(ended[2])).toBeGreaterThanOrEqual(30); // flat enough to be told from the square
    expect(rule(".rewards-page .cap.ended .tone-badge::before")).toBe(" clip-path: var(--mark); background: var(--tone); ");
    expect(new Set([mark("clear"), mark("due"), mark("late"), ended[1]]).size).toBe(4);
  });
});

describe("high contrast, where the system picks the colours (style.css)", () => {
  const body = media("(forced-colors: active)", css.indexOf("/* High contrast:"));

  it("the page that is on has a line on its left, and stays where it was; no outline, which would lie where the focus ring does", () => {
    const active = ruleIn(body, ".rail-item.active");
    expect(active).toContain("border-left: 4px solid Highlight;");
    expect(active).toContain("padding-left: calc(.75rem - 4px);");
    expect(active).not.toContain("outline");
  });

  it("the chosen day and the chosen “Applies to” are in the system's colours for what is chosen; today has a stronger edge", () => {
    const chosen = ruleIn(body, '.txn-page .cal-day[aria-selected="true"], .setup-page .setup-choice label:has(:checked)');
    expect(chosen).toMatch(/forced-color-adjust: none;.*background: Highlight; color: HighlightText;/);
    expect(ruleIn(body, '.txn-page .cal-day[aria-current="date"]')).toContain("border: 2px solid CanvasText");
    expect(body.indexOf('[aria-current="date"]')).toBeLessThan(body.indexOf('[aria-selected="true"]')); // a today that is chosen is chosen first of all
  });

  it("a cap bar is filled, the marks keep their shapes, and the round and the square count have an edge to tell them by", () => {
    expect(ruleIn(body, ".rewards-page .cap-fill")).toBe(" forced-color-adjust: none; background: Highlight; ");
    expect(ruleIn(body, ".rail-count")).toContain("border: 1px solid");
    const drawn = [...plain.matchAll(/([^{}]*::before) \{[^}]*clip-path: var\(--mark, /g)].map((m) => m[1]!.trim());
    for (const place of drawn) expect(body, place).toContain(place);
  });

  it("the suggestion the arrow keys are on has an outline, which is drawn there as well; a tint or a shadow is not", () => {
    expect(rule(".combo-opt.active")).toBe(" outline: 2px solid var(--accent); outline-offset: -2px; ");
  });
});

describe("a page as it is heard (ui.ts)", () => {
  let page: FakePage, ui: typeof import("./ui");
  beforeEach(async () => { page = fakePage(); vi.stubGlobal("MutationObserver", class { observe(): void { /* a notice stays where it is put */ } }); vi.resetModules(); ui = await import("./ui"); });
  afterEach(() => { vi.unstubAllGlobals(); });
  const fake = (el: HTMLElement): FakeElement => el as unknown as FakeElement;
  const put = (el: HTMLElement): FakeElement => { page.body.append(fake(el)); return fake(el); };
  /** The words that `attr` of an element points at, as they are read out. */
  const pointed = (el: FakeElement, attr: string): string => (el.getAttribute(attr) ?? "").split(" ").filter(Boolean).map((id) => page.body.querySelector(`#${id}`)!.textContent).join(" | ");
  const dialogs = (): FakeElement[] => page.body.querySelectorAll("dialog");

  describe("dialogs", () => {
    it("a question is called by its title and described by its words: the focus goes to Cancel, past both", async () => {
      const answer = ui.confirmDialog("Mark Sep 2026 as cleared?", "Records a payment of ₹5.00 today."), [dlg] = dialogs();
      expect([pointed(dlg!, "aria-labelledby"), pointed(dlg!, "aria-describedby")]).toEqual(["Mark Sep 2026 as cleared?", "Records a payment of ₹5.00 today."]);
      dlg!.querySelector("button")!.click(); await answer;
    });

    it("what a yes changes on another page is part of that description, in quieter words, with the place in bold", async () => {
      const answer = ui.confirmDialog("Mark Sep 2026 as cleared?", "Records a payment of ₹5.00 today.", "Record payment", false, CLEARED_NOTE), [dlg] = dialogs();
      expect(pointed(dlg!, "aria-describedby").replaceAll("\u00a0", " ")).toBe(`Records a payment of ₹5.00 today.${CLEARED_NOTE.replaceAll("**", "")}`);
      expect([dlg!.querySelectorAll("p").map((p) => p.className), dlg!.querySelector("p.muted strong")!.textContent]).toEqual([["", "muted"], "adds a repayment in Transactions\u00a0→ Transaction history"]);
      dlg!.querySelectorAll("button").at(-1)!.click();
      expect(await answer).toBe(true);
    });

    it("so are the forms for a profile, and forgetting and deleting one", () => {
      ui.openModal("Rename profile", () => ui.h("form", null));
      expect(pointed(dialogs()[0]!, "aria-labelledby")).toBe("Rename profile");
      const dlg = ui.h("dialog", null, forgetPanel<HTMLElement>(ui.h as never, { user_id: "u1", display_name: "Asha" }, { onCancel: () => undefined, onConfirm: () => undefined }));
      put(dlg); ui.nameDialog(dlg);
      expect(pointed(fake(dlg), "aria-labelledby")).toBe("Forget Asha on this browser?");
      expect(mainSrc).toMatch(/dlg\.append\(build\(close\)\);\n\s+nameDialog\(dlg\);/); // openPanel, for both
    });

    it("two at once have two names: the ids are numbered", async () => {
      ui.openModal("Add profile", () => ui.h("form", null));
      const answer = ui.confirmDialog("Discard unsaved changes?", "They are gone then."), [form, question] = dialogs();
      expect([pointed(form!, "aria-labelledby"), pointed(question!, "aria-labelledby")]).toEqual(["Add profile", "Discard unsaved changes?"]);
      const all = page.body.querySelectorAll("h3, p, span, small").map((x) => x.id).filter(Boolean);
      expect(new Set(all).size).toBe(all.length);
      question!.querySelector("button")!.click(); await answer;
    });

    it("none is opened without a name", () => {
      const sources = import.meta.glob<string>(["./**/*.ts", "!./**/*.test.ts"], { query: "?raw", import: "default", eager: true });
      for (const [file, src] of Object.entries(sources)) for (const call of src.matchAll(/openSlip\(\{([^}]|\}`|\}[^,)])*/g)) expect(call[0], file).toContain('"aria-labelledby"');
      expect(uiSrc.match(/nameDialog\(dlg\);/g)).toHaveLength(2); // the question and the form
    });
  });

  describe("a box in its label", () => {
    it("is called by the words over it alone; the hint describes it, beside what does so already", () => {
      const input = ui.textInput("name"), el = put(ui.field("Your name", input, "Stored on this device only."));
      expect([pointed(fake(input), "aria-labelledby"), pointed(fake(input), "aria-describedby"), el.textContent]).toEqual(["Your name", "Stored on this device only.", "Your nameStored on this device only."]);
      const file = ui.textInput("file");
      file.setAttribute("aria-describedby", "own-note");
      page.body.append(fake(ui.h("p", { id: "own-note" }, "Own note")));
      put(ui.field("CSV file", file, "Max 5 MB."));
      expect(pointed(fake(file), "aria-describedby")).toBe("Own note | Max 5 MB.");
    });

    it("so what a form adds to the label later, a limit say, is no part of its name", () => {
      const input = ui.textInput("description"), el = ui.field("Description (optional)", input);
      el.append(ui.h("small", { class: "hint" }, "100 characters max allowed"));
      put(el);
      expect([pointed(fake(input), "aria-labelledby"), input.getAttribute("aria-describedby")]).toEqual(["Description (optional)", null]);
    });

    it("two of a name are still two: no id is given twice", () => {
      const [a, b] = [ui.textInput("a"), ui.textInput("b")];
      put(ui.field("Amount ₹", a, "One")); put(ui.field("Amount ₹", b, "Two"));
      expect([pointed(fake(a), "aria-describedby"), pointed(fake(b), "aria-describedby")]).toEqual(["One", "Two"]);
    });
  });

  describe("lists that open", () => {
    it("the suggestions of a box are called as the box is, also after it was renamed", () => {
      const { el, input } = ui.combobox("match_value", [{ value: "a", label: "A" }]), box = fake(input), list = put(el).querySelector(".combo-list")!, label = { textContent: "Merchant" };
      expect(list.getAttribute("role")).toBe("listbox");
      Object.assign(box, { labels: [label] });
      box.focus();
      expect(list.getAttribute("aria-label")).toBe("Merchant");
      box.fire("blur"); label.textContent = "Category"; box.fire("click");
      expect(list.getAttribute("aria-label")).toBe("Category");
    });

    it("the menu of a row is called as its button is", () => {
      const row = put(ui.kebab("Actions for Swiggy on 9 Dec 2026", [{ label: "Delete…", run: () => undefined }]));
      expect([row.querySelector(".kebab-list")!.getAttribute("aria-label"), row.querySelector(".kebab-btn")!.getAttribute("aria-label")]).toEqual(Array(2).fill("Actions for Swiggy on 9 Dec 2026"));
    });

    it("a table has a name", () => {
      expect(put(ui.table("EMI instalments", [{ head: "Card", cell: (r: string) => r }], ["Axis"])).querySelector("table")!.getAttribute("aria-label")).toBe("EMI instalments");
    });
  });

  describe("what is read out", () => {
    const host = (): FakeElement => page.body.querySelector(".toasts")!;

    it("the place of the notices is there from the start: words that come together with it may not be heard", () => {
      ui.readyBanner();
      expect([host().getAttribute("role"), host().getAttribute("aria-live"), host().children.length]).toEqual(["status", "polite", 0]);
      const place = host();
      ui.toast("ok", "Saved.");
      expect([host() === place, place.children.length]).toEqual([true, 1]);
      expect(mainSrc).toMatch(/\nreadyBanner\(\);\nvoid boot\(\);/);
    });

    it("a failure speaks up by itself, at once, and its place is quiet meanwhile, so that it is not said twice; other notices wait their turn", () => {
      ui.toast("error", "Cannot reach CardLedger.");
      expect([host().children.at(-1)!.getAttribute("role"), host().getAttribute("aria-live")]).toEqual(["alert", "off"]);
      for (const kind of ["ok", "warn", "info", "removed"] as const) {
        ui.toast(kind, "Done.");
        expect([host().children.at(-1)!.getAttribute("role"), host().getAttribute("aria-live")], kind).toEqual([null, "polite"]);
      }
    });

    it("the line on what came of a filter stays, says a thing once, and is seen only where nothing else shows it", () => {
      const line = ui.spokenLine(), el = put(line.el), set = vi.spyOn(el, "textContent", "set");
      expect([el.getAttribute("role"), el.className]).toEqual(["status", "sr-only"]);
      line.say("3 caps"); line.say("3 caps");
      expect(set).toHaveBeenCalledTimes(1);
      line.say("No caps match.", true);
      expect([el.textContent, el.className, el.isConnected]).toEqual(["No caps match.", "muted", true]);
      line.say("1 cap");
      expect([el.textContent, el.className]).toEqual(["1 cap", "sr-only"]);
    });

    it("words for the ear alone take no room and are not taken away: what is not drawn at all is not read out either", () => {
      const only = rule(".sr-only");
      expect(only).toMatch(/position: absolute; width: 1px; height: 1px;.*clip-path: inset\(50%\);/);
      expect(only).not.toMatch(/display: none|visibility: hidden/);
    });

    it("on the entry screen an error is said at once, and a name that is taken once, not by the message and its place both", () => {
      expect(mainSrc).toContain('apiError ? h("div", { class: "banner error", role: "alert" }, h("strong", null, describeError(apiError).title)');
      expect(mainSrc.match(/h\("div", \{ class: "inline-warn-host" \}\)/g)).toHaveLength(2); // its message has role="alert" (profiles.ts)
    });
  });
});
