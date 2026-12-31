/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vitest";
import indexHtml from "../index.html?raw";
import { contrast, css, hex, type LookName, luminance, media, mix, rule, STRONG_LIGHT, THEME_RULES } from "./cssTestUtil";
import { all, type El, h, tags, text } from "./fakeEl";
import mainSrc from "./main.ts?raw";
import menuSrc from "./profileMenu.ts?raw";
import { THEME_EXPAND_CLASS } from "./themeReveal";
import themesSrc from "./themes.ts?raw";
import { canvasOf, DARK_LEVELS, type DarkLevel, DEFAULT_LEVEL, isDarker, isDarkLevel, isMode, levelChoice, LIGHT_CANVAS, type Look, MODE_ICONS, modeButtonText, otherMode } from "./themes";

const block = (look: LookName): string => THEME_RULES.find(([id]) => id === look)![1];
/** The tokens of a block, by name. */
const values = (tokens: string) => new Map([...tokens.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
const dark = (level: DarkLevel): Look => ({ mode: "dark", level }), light = (level: DarkLevel): Look => ({ mode: "light", level });
const plainCss = css.replace(/\/\*[\s\S]*?\*\//g, "");

describe("two modes, and three levels of Dark", () => {
  it("are Light and Dark, and Soft, Slate and Pitch", () => {
    expect(["light", "dark", "dim", "black", "", null, undefined, "constructor"].map(isMode)).toEqual([true, true, false, false, false, false, false, false]);
    expect(DARK_LEVELS.map((l) => [l.id, l.label])).toEqual([["soft", "Soft"], ["slate", "Slate"], ["pitch", "Pitch"]]);
    expect(["soft", "pitch", "dim", "", null, undefined, "constructor"].map(isDarkLevel)).toEqual([true, true, false, false, false, false, false]);
    expect(DARK_LEVELS.map((l) => l.label).join(" ")).not.toMatch(/dim|oled/i);
  });

  it("each level has a darker canvas and darker cards than the one before, all of them darker than Light; Pitch's canvas is black itself", () => {
    expect(THEME_RULES.map(([id]) => id)).toEqual(["light", "soft", "slate", "pitch"]);
    for (const surface of ["bg", "panel"]) {
      const lum = THEME_RULES.map(([, tokens]) => luminance(hex(tokens, surface)));
      for (let i = 1; i < lum.length; i++) expect(lum[i], `${surface} of ${THEME_RULES[i]![0]}`).toBeLessThan(lum[i - 1]!);
    }
    expect(hex(block("pitch"), "bg")).toBe("#000000");
    expect(hex(block("slate"), "bg")).toBe("#0b0f19"); // the Dark there was before there were levels
  });

  it("the levels are close: one navy family, with the text standing out a little more from one to the next", () => {
    expect(contrast(hex(block("soft"), "bg"), hex(block("pitch"), "bg"))).toBeLessThan(1.3);
    for (const { id } of DARK_LEVELS) for (const surface of ["panel", "off-bg", "border"]) {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex(block(id), surface).slice(i, i + 2), 16)) as [number, number, number];
      expect(b > g && g > r, `${surface} of ${id} is a navy`).toBe(true);
    }
    const strength = DARK_LEVELS.map(({ id }) => contrast(hex(block(id), "text"), hex(block(id), "panel")));
    expect(strength[0]).toBeGreaterThan(12);
    expect(strength[1]).toBeGreaterThan(strength[0]!);
    expect(strength[2]).toBeGreaterThan(strength[1]!);
  });

  it("know which of two looks is the darker one, whatever level Light has in store", () => {
    expect([isDarker(dark("soft"), light("pitch")), isDarker(dark("pitch"), dark("slate")), isDarker(light("pitch"), dark("soft")), isDarker(dark("slate"), dark("slate")), isDarker(light("pitch"), light("soft"))]).toEqual([true, true, false, false, false]);
    expect([otherMode("light"), otherMode("dark")]).toEqual(["dark", "light"]);
  });
});

describe("one set of names and colours everywhere", () => {
  it("the canvas and text the picker shows are the level's own", () => {
    for (const l of DARK_LEVELS) expect([l.canvas, l.ink, canvasOf(dark(l.id))], l.id).toEqual([hex(block(l.id), "bg"), hex(block(l.id), "text"), l.canvas]);
    expect([LIGHT_CANVAS, canvasOf(light("pitch"))]).toEqual([hex(block("light"), "bg"), LIGHT_CANVAS]);
  });

  describe("index.html, before the first paint", () => {
    const script = /<script>([\s\S]*?)<\/script>/.exec(indexHtml)![1]!;
    const run = (saved: Record<string, string>, o: { dark?: boolean; blocked?: boolean } = {}) => {
      const root = { dataset: { theme: "light", dark: "slate" } as Record<string, string> }, meta = { content: "" };
      new Function("localStorage", "matchMedia", "document", script)({ getItem: (k: string) => { if (o.blocked) throw new Error("blocked"); return saved[k] ?? null; } }, () => ({ matches: !!o.dark }), { documentElement: root, getElementById: () => meta });
      return [root.dataset.theme, root.dataset.dark, meta.content];
    };

    it("sets the saved mode and level, and the browser's bar with them", () => {
      expect(indexHtml).toContain(`<html lang="en" data-theme="light" data-dark="${DEFAULT_LEVEL}">`); // also when the script cannot run
      for (const l of DARK_LEVELS) {
        expect(run({ "cc.theme": "dark", "cc.darkLevel": l.id })).toEqual(["dark", l.id, l.canvas]);
        expect(run({ "cc.theme": "light", "cc.darkLevel": l.id })).toEqual(["light", l.id, LIGHT_CANVAS]); // kept for when Dark comes back
      }
    });

    it.each([["dim", "soft"], ["black", "pitch"], ["dark", "slate"]] as const)("a browser that has “%s” from before gets Dark at %s", (before, level) => {
      expect(run({ "cc.theme": before })).toEqual(["dark", level, canvasOf(dark(level))]);
    });

    it("takes nothing unknown for either, and goes by the system then", () => {
      for (const junk of ["", "sepia", "toString", "constructor"]) {
        expect(run({ "cc.theme": junk, "cc.darkLevel": junk }), junk).toEqual(["light", "slate", LIGHT_CANVAS]);
        expect(run({ "cc.theme": junk, "cc.darkLevel": junk }, { dark: true }), junk).toEqual(["dark", "slate", "#0b0f19"]);
      }
      expect(run({}, { dark: true })[0]).toBe("dark");
      expect(run({ "cc.theme": "dark" }, { blocked: true })[0]).toBe("light");
    });

    it("goes by the look alone for that, whatever text size was picked (textSize.test.ts)", () => {
      for (const size of ["large", "larger", "junk"]) expect(run({ "cc.theme": "dark", "cc.darkLevel": "pitch", "cc.textSize": size }), size).toEqual(["dark", "pitch", "#000000"]);
    });
  });

  it("every look has every colour the others have", () => {
    const [onLight, soft, slate, pitch] = THEME_RULES.map(([, tokens]) => values(tokens)) as [Map<string, string>, Map<string, string>, Map<string, string>, Map<string, string>];
    const shared = ["radius", "ease-ui", "font-display", "motion-fast", "motion-base", "motion-slow", "bars-after", "bar", "rail-wide", "rail-slim"]; // no colours: said once
    expect([...onLight.keys()].filter((name) => !slate.has(name))).toEqual(shared);
    for (const [id, tokens] of [["soft", soft], ["pitch", pitch]] as const) expect([...slate.keys()].filter((name) => !tokens.has(name)), id).toEqual([]);
    expect([...soft.keys(), ...pitch.keys()].filter((name) => !slate.has(name)).sort()).toEqual(["behind", "behind-more", "level-tint", "pop-edge"]); // each with a fallback where it is used
    for (const name of ["behind", "behind-more", "level-tint", "pop-edge"]) for (const use of css.matchAll(new RegExp(`var\\(--${name}(?![\\w-])(.)`, "g"))) expect(use[1], name).toBe(",");
  });

  it("no rule takes “not dark” for light, or speaks of one level alone", () => {
    expect(plainCss).not.toMatch(/:not\(\[data-(theme|dark)/);
    for (const level of ["soft", "pitch"]) expect(plainCss.split(`[data-dark="${level}"]`), level).toHaveLength(2); // its tokens, and nothing else
    expect(plainCss).not.toMatch(/data-dark="slate"|data-theme="(dim|black)"/);
  });
});

describe("every look can be read", () => {
  const WORDS: [ink: string, on: string][] = [["text", "bg"], ["text", "panel"], ["text", "off-bg"], ["muted", "bg"], ["muted", "panel"], ["muted", "off-bg"], ["off", "off-bg"], ["off", "panel"], ["accent", "panel"], ["accent", "bg"], ["accent-text", "accent"],
    ["placeholder", "bg"], ["placeholder", "panel"], ["ok-text", "ok-bg"], ["warn-text", "warn-bg"], ["warn-text", "panel"], ["err", "err-bg"], ["err", "panel"], ["err-ink", "err"], ["late-text", "late-bg"], ["due-text", "due-bg"], ["clear-text", "clear-bg"],
    ["reward-text", "reward-bg"], ["spend-text", "spend-bg"], ["tag-text", "tag-bg"], ["severe-text", "severe-bg"], ["late-text", "panel"], ["due-text", "panel"], ["clear-text", "panel"], ["reward-text", "panel"], ["spend-text", "panel"], ["clear-cta-text", "clear-cta"], ["danger-cta-text", "danger-cta"]];

  it.each(THEME_RULES)("%s: words reach 4.5:1 on everything they stand on", (_, tokens) => {
    for (const [ink, on] of WORDS) expect(contrast(hex(tokens, ink), hex(tokens, on)), `${ink} on ${on}`).toBeGreaterThanOrEqual(4.5);
  });

  it.each(THEME_RULES)("%s: the focus ring is plain to see on the canvas, a card, a button and the marked link", (_, tokens) => {
    expect(rule(":focus-visible")).toContain("outline: 2px solid var(--accent)");
    for (const on of ["bg", "panel", "off-bg", "spend-bg"]) expect(contrast(hex(tokens, "accent"), hex(tokens, on)), on).toBeGreaterThanOrEqual(3);
  });

  it("an example in an empty box is weaker than what is filled in, in a colour of ours", () => {
    expect(rule("::placeholder")).toContain("color: var(--placeholder); opacity: 1;"); // some browsers fade it once more
    for (const [look, tokens] of THEME_RULES) expect(contrast(hex(tokens, "placeholder"), hex(tokens, "bg")) * 1.8, look).toBeLessThan(contrast(hex(tokens, "text"), hex(tokens, "bg")));
  });

  it.each(DARK_LEVELS.map((l) => l.id))("%s: a card has a crisp edge, against itself and against the canvas; a box to fill in a stronger one", (level) => {
    const edge = (name: string, on: string) => contrast(hex(block(level), name), hex(block(level), on));
    for (const on of ["bg", "panel"]) expect(edge("border", on), on).toBeGreaterThanOrEqual(1.5);
    expect(edge("field-border", "panel")).toBeGreaterThan(edge("border", "panel"));
    expect(edge("rail-edge", "panel")).toBeGreaterThanOrEqual(1.8);
  });

  it("in Pitch, where no shadow shows, hairlines carry the edges: brighter than in Slate, brightest around what lies over the page", () => {
    const slate = block("slate"), pitch = block("pitch"), edge = (t: string, name: string, on: string) => contrast(hex(t, name), hex(t, on));
    for (const on of ["bg", "panel"]) expect(edge(pitch, "border", on), on).toBeGreaterThan(edge(slate, "border", on));
    expect(edge(pitch, "pop-edge", "panel")).toBeGreaterThanOrEqual(2.8);
    for (const over of [".menu-list", ".kebab-list", ".combo-list", "dialog.dlg", ".txn-page .cal"]) expect(rule(over), over).toMatch(/border: 1px solid var\(--pop-edge, var\(--(border|rail-edge)\)\)/);
    expect(contrast(mix(hex(pitch, "text"), 26, hex(pitch, "panel")), "#000000")).toBeGreaterThanOrEqual(2); // the edge of the forms
    expect([values(pitch).get("entry-glow-a"), values(pitch).get("wash-a")]).toEqual(["transparent", "transparent"]); // nothing tints the canvas
  });

  it("Light is stronger in the workspace than on the entry screen, and the same on every page: nothing changes shade on the way from one to another", () => {
    expect(STRONG_LIGHT).toContain("--canvas: #e8edf4");
    expect(rule(".layered::before")).toContain("position: fixed; inset: 0; z-index: -1; pointer-events: none; background-color: var(--canvas, transparent);"); // the canvas itself, painted by whichever page is on
    expect([...plainCss.matchAll(/:root\[data-theme="(\w+)"\] ([^{}]+) \{/g)].map((m) => [m[1], m[2]])).toEqual([["light", ":is(.layered, .slip)"], ["light", ".rewards-page"]]); // the marks on Rewards' meters; Dark differs by its colours alone
  });

  it.each([["text", 7], ["muted", 4.5]] as const)("Light in the workspace: %s on the canvas reaches %d:1, and hairlines are drawn harder than on the entry screen", (ink, least) => {
    const there = (name: string) => (STRONG_LIGHT.includes(`--${name}:`) ? hex(STRONG_LIGHT, name) : hex(block("light"), name));
    expect(contrast(there(ink), there("canvas"))).toBeGreaterThanOrEqual(least);
    expect(contrast(there("border"), there("panel"))).toBeGreaterThan(contrast(hex(block("light"), "border"), hex(block("light"), "panel")));
  });
});

describe("the button in the top bar owns the mode", () => {
  it("shows and says what a press gives", () => {
    expect((["light", "dark"] as const).map(modeButtonText).map((t) => [t.word, t.label])).toEqual([["Dark", "Switch to Dark mode"], ["Light", "Switch to Light mode"]]);
    for (const mode of ["light", "dark"] as const) { const t = modeButtonText(mode); expect(t.label).toContain(t.word); expect(t.art).toBe(MODE_ICONS[otherMode(mode)]); }
    for (const art of Object.values(MODE_ICONS)) { expect(art).toContain('aria-hidden="true"'); expect(art).not.toMatch(/#[0-9a-f]{3}|rgb/i); }
  });

  it("is the only thing that changes it: one toggle in the code, one button to a view, none in the panel or the menu", () => {
    expect(mainSrc.match(/theme\.toggle\(/g)).toHaveLength(1);
    expect(mainSrc).toContain("onclick: () => theme.toggle(b.getBoundingClientRect())");
    expect(mainSrc.match(/(?<!function )themeButton\(\)/g)).toHaveLength(2); // the entry screen and the workspace, never both at once
    expect(mainSrc).toContain('h("div", { class: "top-actions" }, themeButton())');
    expect(mainSrc).not.toMatch(/theme\.set\(/);
    expect(menuSrc).not.toMatch(/\bMode\b|modeButton|otherMode|toggle/);
  });

  it("keeps its place from one to the other, and on a phone is the glyph alone", () => {
    expect(rule(".theme-word")).toContain("min-width: 2.35rem");
    expect(media("(max-width: 480px)")).toContain(".theme-word { display: none; }");
  });

  it("stays the only control in the bar: the text size, where there is one, is in the profile menu beside the levels, and says nothing of the mode", () => {
    expect(mainSrc).toContain('const top = h("header", { class: "top" }, skip, opener, brandLink, pageName, h("div", { class: "top-actions" }, themeButton()));');
    expect(menuSrc).toContain("...(o.size ? [textSizeChoice<N>(mk, o.size, o.onSize)] : []),");
  });
});

describe("the levels in the profile menu", () => {
  it("in Light there is nothing about them, whichever level is kept: no choice, no name and no line of help", () => {
    for (const l of DARK_LEVELS) expect(levelChoice<El>(h, light(l.id), () => { throw new Error("picked"); })).toEqual([]);
    for (const src of [themesSrc, menuSrc, mainSrc]) expect(src).not.toMatch(/switch to Dark to change|level-off/);
    expect(css).not.toContain(".level-off");
  });

  it("in Dark they stand side by side from the lightest to the blackest, each in its own colours, the picked one checked; no Light among them", () => {
    const onPick = vi.fn(), [group] = levelChoice<El>(h, dark("soft"), onPick) as [El], row = all(group, (x) => x.attrs.role === "group")[0]!, buttons = tags(row, "button");
    expect([row.attrs["aria-label"], text(group)]).toEqual(["Dark level", "Dark levelSoftSlatePitch"]);
    expect(buttons.map(text)).toEqual(["Soft", "Slate", "Pitch"]);
    expect(buttons.map((b) => [b.attrs.role, b.attrs["aria-checked"]])).toEqual([["menuitemradio", "true"], ["menuitemradio", "false"], ["menuitemradio", "false"]]);
    expect(buttons.map((b) => b.attrs.style)).toEqual(DARK_LEVELS.map((l) => `--own-canvas: ${l.canvas}; --own-ink: ${l.ink}`));
    for (const l of DARK_LEVELS) expect(contrast(l.canvas, l.ink), l.id).toBeGreaterThanOrEqual(10);
    const pressed = {} as Element;
    (buttons[2]!.attrs.onclick as (e: unknown) => void)({ currentTarget: pressed });
    expect(onPick).toHaveBeenCalledWith("pitch", pressed); // the new one closes around the button pressed
  });
});

describe("the profile menu on Pitch", () => {
  const pitch = block("pitch"), panel = hex(pitch, "panel"), blue = (c: string): number => parseInt(c.slice(5, 7), 16) - parseInt(c.slice(1, 3), 16);

  it.each(DARK_LEVELS.filter((l) => l.id !== "pitch"))("$label, not picked, lies close to the panel: less navy, still a clear edge, and 4.5:1 for its name", (l) => {
    expect(rule('.level-pick:not([aria-checked="true"])')).toContain("background: color-mix(in srgb, var(--own-canvas) var(--level-tint, 100%), var(--panel));");
    const share = Number(/--level-tint: (\d+)%/.exec(pitch)![1]), ground = mix(l.canvas, share, panel);
    expect(contrast(ground, panel)).toBeLessThan(1.05);
    expect(blue(ground)).toBeLessThan(blue(l.canvas));
    expect(contrast(l.ink, ground)).toBeGreaterThanOrEqual(4.5);
    for (const side of [ground, panel]) expect(contrast(hex(pitch, "rail-edge"), side)).toBeGreaterThanOrEqual(2);
  });

  it("the other looks show each level in its own canvas, as before", () => {
    for (const look of ["light", "soft", "slate"] as const) expect(block(look), look).not.toContain("--level-tint");
  });

  it("“Delete profile” is a true red, not a pink: 4.5:1 on the menu and when pointed at, plain to tell from the words beside it, and no channel at its limit", () => {
    const red = hex(pitch, "err"), [r, g, b] = [1, 3, 5].map((i) => parseInt(red.slice(i, i + 2), 16)) as [number, number, number];
    expect(rule(".menu-item.danger")).toContain("color: var(--err)");
    for (const on of ["panel", "err-bg"]) expect(contrast(red, hex(pitch, on)), on).toBeGreaterThanOrEqual(4.5);
    expect(contrast(red, hex(pitch, "text"))).toBeGreaterThanOrEqual(2.5);
    expect(r).toBeLessThan(255);
    expect(r - Math.max(g, b)).toBeGreaterThanOrEqual(135);
  });
});

describe("the look of the page (state.ts)", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });
  /** A page: <html>, the browser's bar, storage, and view transitions that run at once. */
  async function page(mode: string | undefined, level?: string, o: { blocked?: boolean } = {}) {
    const kept = new Map<string, string>(), classes = new Set<string>(), seen: string[] = [], bar = { content: "" };
    const root = { dataset: { theme: mode, dark: level } as Record<string, string | undefined>, classList: { add: (c: string) => { classes.add(c); }, remove: (c: string) => { classes.delete(c); } }, style: { setProperty() {} } };
    const heard = { click: new Set<(e: unknown) => void>(), pointerdown: new Set<(e: unknown) => void>() }, under: { el: unknown } = { el: null }, ends: (() => void)[] = [], skips: number[] = [];
    let started = 0;
    class Html { parentElement: Html | null = null; constructor(public click: () => void, public kids: Html[] = []) { for (const kid of kids) kid.parentElement = this; } contains(x: Html | null): boolean { return x === this || this.kids.some((k) => k.contains(x)); } }
    vi.stubGlobal("document", { addEventListener: (type: keyof typeof heard, fn: (e: unknown) => void) => { heard[type].add(fn); }, removeEventListener: (type: keyof typeof heard, fn: (e: unknown) => void) => { heard[type].delete(fn); }, documentElement: root, getElementById: () => ({ setAttribute: (_: string, v: string) => { bar.content = v; } }),
      elementFromPoint: () => under.el,
      startViewTransition: (apply: () => void) => { const n = ++started; seen.push(classes.has(THEME_EXPAND_CLASS) ? "opens" : "closes"); apply(); return { ready: Promise.resolve(), finished: new Promise<void>((done) => { ends.push(done); }), skipTransition: () => { seen.push("skipped"); if (skips.at(-1) !== n) skips.push(n); } }; } });
    vi.stubGlobal("HTMLElement", Html);
    vi.stubGlobal("window", { innerWidth: 1280, innerHeight: 800 });
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { if (o.blocked) throw new Error("blocked"); kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } });
    vi.resetModules();
    const { theme } = await import("./state");
    const tell = (type: keyof typeof heard, target: unknown, meant: unknown): boolean => { let on = true; under.el = meant; for (const fn of [...heard[type]]) if (on) fn({ target, clientX: 5, clientY: 5, stopImmediatePropagation: () => { on = false; } }); return on; };
    /** A click that the browser gives to `target`, over `meant`. Returns whether the rest of the page hears of it. */
    const click = (target: unknown, meant: unknown): boolean => tell("click", target, meant), press = (target: unknown, meant: unknown): boolean => tell("pointerdown", target, meant);
    /** The animation comes to its end. */
    const settle = async (): Promise<void> => { for (const done of ends.splice(0)) done(); await new Promise((r) => setTimeout(r)); };
    return { theme, root, kept, seen, skips, bar, click, press, settle, listening: () => heard.click.size + heard.pointerdown.size, under, Html };
  }
  const at = { left: 0, top: 0, width: 10, height: 10 };

  it("goes from Light to Dark and back; <html>, the browser's bar and storage agree at every step, and Dark comes back at its level", async () => {
    const { theme, root, kept, bar } = await page("light", "pitch");
    for (const mode of ["dark", "light", "dark"] as const) {
      theme.toggle(at);
      expect([theme.get(), root.dataset.theme, root.dataset.dark, kept.get("cc.theme"), kept.get("cc.darkLevel"), bar.content]).toEqual([{ mode, level: "pitch" }, mode, "pitch", mode, "pitch", canvasOf({ mode, level: "pitch" })]);
    }
  });

  it("a level picked in Light is kept for Dark and changes nothing else: the page stays light, and nothing moves", async () => {
    const { theme, kept, seen, bar } = await page("light", "slate");
    theme.setLevel("soft", at);
    expect([theme.get(), kept.get("cc.theme"), kept.get("cc.darkLevel"), bar.content, seen]).toEqual([light("soft"), "light", "soft", LIGHT_CANVAS, []]);
    theme.toggle(at);
    expect([theme.get(), seen]).toEqual([dark("soft"), ["closes"]]);
  });

  it("a click that comes while it still moves reaches what it was meant for: three quick presses end in the other mode", async () => {
    const { theme, root, seen, skips, click, Html } = await page("light", "slate"), button = new Html(() => theme.toggle(at)), icon = { parentElement: button };
    theme.toggle(at);
    // the animation takes the clicks from the button and gives them to <html>, where they would pass for clicks elsewhere
    expect([click(root, button), click(root, icon)]).toEqual([false, false]);
    expect([theme.get().mode, seen]).toEqual(["dark", ["closes", "skipped", "opens", "skipped", "closes"]]);
    expect(skips).toEqual([1, 2]); // the one that runs, also while the browser is not yet done with the one before
    const other = new Html(vi.fn());
    click(root, other);
    expect(other.click).toHaveBeenCalledOnce(); // not only the button
    expect(click(button, button)).toBe(true); // one that did reach something is left alone
    expect([click(root, root), click(root, null)]).toEqual([false, false]); // nothing there: no click on <html> again and again
    expect(theme.get().mode).toBe("dark");
  });

  it("a press that begins while it moves and is let go after it has ended counts as well, once; after that nothing listens any more", async () => {
    const { theme, root, click, press, settle, listening, Html } = await page("light", "slate"), button = new Html(() => theme.toggle(at));
    theme.toggle(at);
    press(root, button);
    await settle();
    expect(click(root, button)).toBe(false);
    expect(theme.get().mode).toBe("light");
    await settle();
    expect([click(root, button), theme.get().mode, listening()]).toEqual([true, "light", 0]);
  });

  it("one that is let go elsewhere is a click on what holds both, as it always is; one that never comes to a click leaves the next press alone", async () => {
    const { theme, root, click, press, settle, listening, under, Html } = await page("light", "slate"), glyph = new Html(vi.fn()), word = new Html(vi.fn()), button = new Html(vi.fn(), [glyph, word]), link = new Html(vi.fn()), bar = new Html(vi.fn(), [button, link]);
    const clicks = () => [glyph, word, button, link, bar].map((x) => vi.mocked(x.click).mock.calls.length);
    theme.toggle(at);
    vi.stubGlobal("document", Object.assign(document, { elementFromPoint: () => { const now = under.el; under.el = glyph; return now; } })); // where it ends first, then the icon, where it began
    press(root, glyph); click(root, word);
    expect(clicks()).toEqual([0, 0, 1, 0, 0]); // from the icon to the word: the button
    press(root, glyph); click(root, link);
    expect(clicks()).toEqual([0, 0, 1, 0, 1]); // from the button to a link: neither
    press(root, button);
    await settle();
    expect(listening()).toBe(2); // still waiting for it
    press(link, link);
    expect(listening()).toBe(0);
  });

  it("closes the old look into the button on the way to a darker one, and opens the new one out of it on the way to a brighter one", async () => {
    const { theme, seen } = await page("dark", "slate");
    theme.setLevel("pitch", at); theme.setLevel("soft", at); theme.setLevel("slate", at); theme.toggle(at);
    expect(seen).toEqual(["closes", "opens", "closes", "opens"]);
    theme.setLevel("slate", at); // it is that already: nothing to do
    expect([seen.length, theme.get()]).toEqual([4, light("slate")]);
  });

  it("tells whoever shows it, until they let go", async () => {
    const { theme } = await page("light", "slate"), one = vi.fn(), two = vi.fn();
    const stop = theme.watch(one); theme.watch(two);
    theme.toggle(at); stop(); theme.setLevel("pitch", at);
    expect([one.mock.calls, two.mock.calls]).toEqual([[[dark("slate")]], [[dark("slate")], [dark("pitch")]]]);
  });

  it("changes all the same where nothing can be stored, and reads anything unknown as Light and Slate", async () => {
    const { theme } = await page(undefined, undefined, { blocked: true });
    expect(theme.get()).toEqual(light("slate"));
    theme.toggle(at);
    expect(theme.get()).toEqual(dark("slate"));
  });
});
