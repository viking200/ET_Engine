import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { css, media, props, rule, ruleIn } from "./cssTestUtil";
import {
  THEME_FADE_CLASS, THEME_FADE_CLEAR_MS, THEME_FADE_MS, createThemeFader, type FadeRoot,
} from "./themeFade";

function setup(reduced = false) {
  const log: string[] = [];
  const classes = new Set<string>();
  const root: FadeRoot = {
    classList: {
      add: (c) => { classes.add(c); log.push(`add:${c}`); },
      remove: (c) => { classes.delete(c); log.push(`remove:${c}`); },
    },
  };
  const fader = createThemeFader(() => root, {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  }, () => reduced);
  return { fader, log, classes };
}

describe("theme fade window", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("fades over 220ms and clears the class after 240ms", () => {
    expect(THEME_FADE_MS).toBe(220);
    expect(THEME_FADE_CLEAR_MS).toBe(240);
    expect(THEME_FADE_CLEAR_MS).toBeGreaterThan(THEME_FADE_MS);
    expect(THEME_FADE_CLASS).toBe("theme-transitioning");
  });

  it("adds the class BEFORE the theme changes (so colours transition instead of jumping), removes it after 240ms", () => {
    const { fader, log, classes } = setup();
    fader.run(() => log.push("apply"));
    expect(log).toEqual(["add:theme-transitioning", "apply"]);
    vi.advanceTimersByTime(THEME_FADE_CLEAR_MS - 1);
    expect(classes.has(THEME_FADE_CLASS)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(classes.has(THEME_FADE_CLASS)).toBe(false);
    expect(log).toEqual(["add:theme-transitioning", "apply", "remove:theme-transitioning"]);
  });

  it("a quick second toggle restarts the window: the class stays, and is removed once, 240ms after the last", () => {
    const { fader, log, classes } = setup();
    fader.run(() => log.push("apply 1"));
    vi.advanceTimersByTime(150);
    fader.run(() => log.push("apply 2"));
    vi.advanceTimersByTime(THEME_FADE_CLEAR_MS - 1);          // 240ms after the FIRST would have passed long ago
    expect(classes.has(THEME_FADE_CLASS)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(classes.has(THEME_FADE_CLASS)).toBe(false);
    expect(log.filter((l) => l.startsWith("remove"))).toHaveLength(1);
    expect(log.filter((l) => l.startsWith("apply"))).toEqual(["apply 1", "apply 2"]);
  });

  it("under reduced motion the theme still changes but no fade class is ever added", () => {
    const { fader, log, classes } = setup(true);
    fader.run(() => log.push("apply"));
    vi.advanceTimersByTime(THEME_FADE_CLEAR_MS * 2);
    expect(log.filter((l) => l.startsWith("add"))).toEqual([]);
    expect(log).toContain("apply");
    expect(classes.size).toBe(0);
  });
});

describe("theme fade styling (style.css)", () => {
  const block = media("(prefers-reduced-motion: no-preference)");
  const all = ruleIn(block, "html.theme-transitioning, html.theme-transitioning *, html.theme-transitioning *::before, html.theme-transitioning *::after");

  it("is a 220ms cross-fade of colour, surface, border and shadow on the root and everything under it", () => {
    expect(all).not.toBe("");
    for (const p of ["background-color", "color", "border-color", "box-shadow"]) {
      expect(all, p).toMatch(new RegExp(`${p} 220ms`));
    }
    expect(all).toContain("!important"); // wins over the per-component hover transitions while it is on
  });

  it("only exists while the class is on, and only for users who have not asked for reduced motion", () => {
    expect(block).not.toBe("");
    // the selector is never applied outside the media block
    const outside = css.replace(block, "").replace(/\/\*[\s\S]*?\*\//g, ""); // ignoring comments
    expect(outside).not.toContain("theme-transitioning");
    // the reduced-motion block still switches every transition off
    expect(media("(prefers-reduced-motion: reduce)")).toContain("transition: none !important");
  });

  it("also fades the entry backdrop colours (registered <color> properties on <html>)", () => {
    for (const name of ["--entry-glow-a", "--entry-glow-b", "--entry-dot"]) {
      expect(css).toMatch(new RegExp(`@property ${name} \\{[^}]*syntax: "<color>"`));
      expect(ruleIn(block, "html.theme-transitioning")).toContain(`${name} 220ms`);
    }
  });

  it("does not slow ordinary interaction: no 220ms transition on the base button / input rules", () => {
    for (const sel of [".btn", "input:not([type=checkbox]), select, .panel, .kpi-grid .kpi"]) {
      expect(rule(sel), sel).not.toContain("220ms");
    }
    expect(props(ruleIn(block, "html.theme-transitioning"))).toContain("transition");
  });
});
