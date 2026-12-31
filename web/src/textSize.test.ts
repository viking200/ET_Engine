/// <reference types="vite/client" />
import { describe, expect, it, vi } from "vitest";
import indexHtml from "../index.html?raw";
import { contrast, css, hex, mix, rule, THEME_RULES } from "./cssTestUtil";
import type { KeyValueStore } from "./dismissals";
import { all, type El, h, press, tags, text } from "./fakeEl";
import mainSrc from "./main.ts?raw";
import shapeSrc from "./pageShape.ts?raw";
import { DEFAULT_TEXT, isTextSize, setTextSize, TEXT_SIZE_KEY, TEXT_SIZES, type TextRoot, type TextSize, textSizeChoice, textSizeOf } from "./textSize";

const memory = (start: Record<string, string> = {}) => {
  const kept = new Map(Object.entries(start));
  return { kept, getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } } satisfies KeyValueStore & { kept: Map<string, string> };
};
const page = (on?: string): TextRoot => ({ dataset: on === undefined ? {} : { text: on } });

describe("the text size", () => {
  it("is one of three, the middle one to start with", () => {
    expect(TEXT_SIZES.map((s) => [s.id, s.label])).toEqual([["small", "Small"], ["default", "Default"], ["larger", "Larger"]]);
    expect(["small", "default", "larger", "large", "", null, undefined, "constructor"].map(isTextSize)).toEqual([true, true, true, false, false, false, false, false]);
    expect([textSizeOf(page()), textSizeOf(page("larger")), textSizeOf(page("large"))]).toEqual([DEFAULT_TEXT, "larger", DEFAULT_TEXT]);
  });

  it("picked, is on the page at once and kept in this browser; back at the default nothing is left of it", () => {
    const root = page(), store = memory();
    setTextSize("small", root, store);
    expect([textSizeOf(root), store.kept.get(TEXT_SIZE_KEY), TEXT_SIZE_KEY]).toEqual(["small", "small", "cc.textSize"]);
    setTextSize("larger", root, store);
    expect([root.dataset, [...store.kept]]).toEqual([{ text: "larger" }, [["cc.textSize", "larger"]]]);
    setTextSize("default", root, store);
    expect([root.dataset, store.kept.size]).toEqual([{}, 0]);
  });

  it("applies for this visit where nothing can be stored", () => {
    const root = page();
    setTextSize("larger", root, { ...memory(), setItem: () => { throw new Error("full"); } });
    expect(textSizeOf(root)).toBe("larger");
  });

  it("is the browser's, not a profile's: nothing of it is asked for or removed with one", () => {
    expect(TEXT_SIZE_KEY).not.toMatch(/user/i);
    expect(mainSrc).not.toMatch(/removeItem\(TEXT_SIZE_KEY|cc\.textSize/);
  });
});

describe("index.html, before the first paint", () => {
  const script = /<script>([\s\S]*?)<\/script>/.exec(indexHtml)![1]!;
  /** <html> after the script ran. It has a dataset and nothing else, so a script that uses more of it throws. */
  const run = (saved: Record<string, string>, blocked = false): Record<string, string> => {
    const root = { dataset: { theme: "light", dark: "slate" } as Record<string, string> };
    new Function("localStorage", "matchMedia", "document", script)({ getItem: (k: string) => { if (blocked) throw new Error("blocked"); return saved[k] ?? null; } }, () => ({ matches: false }), { documentElement: root, getElementById: () => ({ content: "" }) });
    return root.dataset;
  };

  it("sets the one that was picked, with the look; the default has no mark at all", () => {
    for (const size of ["small", "larger"]) expect(run({ [TEXT_SIZE_KEY]: size, "cc.theme": "dark" })).toEqual({ theme: "dark", dark: "slate", text: size });
    expect(run({})).toEqual({ theme: "light", dark: "slate" });
    expect(run({ [TEXT_SIZE_KEY]: "default" })).toEqual({ theme: "light", dark: "slate" });
  });

  it("takes nothing unknown for one, nor the “large” of an earlier version, which is the default now; and is none the worse where nothing can be read", () => {
    for (const junk of ["large", "", "huge", "SMALL", "constructor", "1.5"]) expect(run({ [TEXT_SIZE_KEY]: junk }).text, junk).toBeUndefined();
    expect(run({ [TEXT_SIZE_KEY]: "larger" }, true).text).toBeUndefined();
  });

  it("knows the sizes that there are, and works through `dataset` alone", () => {
    const known = [...script.matchAll(/text === "(\w+)"/g)].map((m) => m[1]);
    expect(known).toEqual(TEXT_SIZES.map((s) => s.id).filter((id) => id !== DEFAULT_TEXT));
    expect(script).not.toMatch(/\.style\b|classList|setAttribute/);
  });
});

describe("how large each is (style.css)", () => {
  const scale = (size: TextSize): number => Number(new RegExp(`:root${size === DEFAULT_TEXT ? ":not\\(\\[data-text\\]\\)" : `\\[data-text="${size}"\\]`} \\{ --text-scale: ([\\d.]+); \\}`).exec(css)![1]);

  it("goes by the size the browser is set to: 15px where that is the usual 16, and in step with any other", () => {
    expect(rule(":root")).toContain("font-size: calc(93.75% * var(--text-scale, 1));");
    expect(0.9375 * 16).toBe(15);
    expect(css).not.toMatch(/font-size: \d+px/); // a size in px anywhere would stay behind
  });

  it("Small is the size the browser is set to, the default a tenth more and Larger a fifth, and no more: at a third the profile menu no longer fits a phone", () => {
    expect(TEXT_SIZES.map((s) => scale(s.id))).toEqual([1, 1.1, 1.2]);
  });

  it("the scale is no token of a look, so it has a fallback where it is used", () => {
    for (const [look, tokens] of THEME_RULES) expect(tokens, look).not.toMatch(/--text-scale:/);
    for (const use of css.matchAll(/var\(--text-scale(.)/g)) expect(use[1]).toBe(",");
  });
});

describe("where it counts: in every window, for every profile", () => {
  it("nothing asks whether the app is installed, neither for the row in the menu nor for the size itself", () => {
    const sources = import.meta.glob<string>(["./**/*.ts", "!./**/*.test.ts"], { query: "?raw", import: "default", eager: true });
    for (const [file, src] of Object.entries(sources)) expect(src, file).not.toContain("display-mode");
    expect(css).not.toContain("display-mode");
    expect(css.match(/--text-scale: /g)).toHaveLength(3);
    expect(mainSrc).toContain("size: textSizeOf(document.documentElement),");
  });

  it("the pages keep no shape by it: what is kept of them goes by the width of the window alone", () => {
    expect(mainSrc).toContain("createShape(uid, () => window.innerWidth)");
    expect(shapeSrc).not.toMatch(/text|size of the words|dataset/i);
  });
});

describe("its row in the profile menu", () => {
  const row = (now: TextSize, onPick = vi.fn()) => ({ el: textSizeChoice<El>(h, now, onPick), onPick });

  it("is a group with a name and one choice of three, the one that is on checked", () => {
    const { el } = row("default"), group = all(el, (x) => x.attrs.role === "group")[0]!;
    expect([group.attrs["aria-label"], text(el)]).toEqual(["Text size", "Text sizeSmallDefaultLarger"]);
    expect(tags(group, "button").map((b) => [text(b), b.attrs.role, b.attrs["aria-checked"]])).toEqual([["Small", "menuitemradio", "false"], ["Default", "menuitemradio", "true"], ["Larger", "menuitemradio", "false"]]);
  });

  it("passes on what is picked", () => {
    const { el, onPick } = row("default");
    for (const label of ["Larger", "Small", "Default"]) press(el, label);
    expect(onPick.mock.calls).toEqual([["larger"], ["small"], ["default"]]);
  });

  it("shows which is on by more than a colour: an edge that stands out from the groove in every look, and a heavier name; also where the system draws the colours", () => {
    expect(css).toContain('.level-pick[aria-checked="true"], .size-pick[aria-checked="true"] { border-color: var(--accent); box-shadow: 0 1px 3px rgba(2, 6, 23, .16); font-weight: 600; }');
    expect(rule(".level-row")).toContain("background: color-mix(in srgb, var(--rail-edge) 16%, var(--off-bg));");
    expect(rule('.size-pick[aria-checked="true"]')).toBe(" background: color-mix(in srgb, var(--accent) 12%, var(--panel)); color: var(--spend-text); ");
    for (const [look, tokens] of THEME_RULES) {
      const c = (name: string): string => hex(tokens, name), groove = mix(c("rail-edge"), 16, c("off-bg"));
      expect(contrast(c("accent"), groove), `${look}: its edge`).toBeGreaterThanOrEqual(3);
      expect(contrast(c("spend-text"), mix(c("accent"), 12, c("panel"))), `${look}: its name`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c("text"), groove), `${look}: the names of the others`).toBeGreaterThanOrEqual(4.5);
    }
    expect(css).toMatch(/@media \(forced-colors: active\) \{ [^{}]*\.size-pick\[aria-checked="true"\] \{ outline: 2px solid Highlight; \} \}/);
  });
});
