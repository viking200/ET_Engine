import { describe, expect, it } from "vitest";
import { css, keyframes, props, rule } from "./cssTestUtil";
import { INTRO_MAX_SCALE, INTRO_MS, INTRO_SIDE_MARGIN, createIntroGate, introStart } from "./entryIntro";

describe("introStart (the wordmark's opening pose)", () => {
  const vp = { w: 1280, h: 800 };

  it("puts the wordmark's centre at the viewport's centre", () => {
    const box = { left: 500, top: 160, width: 280, height: 60 };
    const s = introStart(box, vp);
    expect(box.left + box.width / 2 + s.dx).toBe(vp.w / 2);
    expect(box.top + box.height / 2 + s.dy).toBe(vp.h / 2);
  });

  it("starts larger than its final size, but never by more than the cap", () => {
    const s = introStart({ left: 500, top: 160, width: 280, height: 60 }, vp);
    expect(s.scale).toBeGreaterThan(1);
    expect(s.scale).toBeLessThanOrEqual(INTRO_MAX_SCALE);
  });

  it("never lets the scaled wordmark exceed the viewport minus its margins (no overflow at 375px)", () => {
    const narrow = { w: 375, h: 667 };
    for (const width of [150, 210, 260, 300]) {
      const s = introStart({ left: (narrow.w - width) / 2, top: 140, width, height: 40 }, narrow);
      expect(width * s.scale).toBeLessThanOrEqual(narrow.w - 2 * INTRO_SIDE_MARGIN + 0.001);
      expect(s.scale).toBeGreaterThanOrEqual(1);
    }
  });

  it("does not shrink a wordmark that is already as wide as the viewport allows", () => {
    expect(introStart({ left: 16, top: 10, width: 343, height: 40 }, { w: 375, h: 667 }).scale).toBe(1);
  });
});

describe("the opening plays once", () => {
  it("plays on the first screen when it is the entry screen", () => {
    const gate = createIntroGate();
    expect(gate.take(true, false)).toBe(true);
  });

  it("never plays again: not on later entry renders (Retry, Forget, Delete, errors)", () => {
    const gate = createIntroGate();
    expect(gate.take(true, false)).toBe(true);
    for (let i = 0; i < 5; i++) expect(gate.take(true, false)).toBe(false);
  });

  it("does not play for an entry screen that follows a workspace (the first screen was not the entry)", () => {
    const gate = createIntroGate();
    expect(gate.take(false, false)).toBe(false);   // the workspace was first
    expect(gate.take(true, false)).toBe(false);    // so Forget -> entry stays calm
  });

  it("does not play under reduced motion, and that still uses up the one opening", () => {
    const gate = createIntroGate();
    expect(gate.take(true, true)).toBe(false);
    expect(gate.take(true, false)).toBe(false);
  });
});

describe("opening animation styling (style.css)", () => {
  it("lasts about 2.1s (between 2.0s and 2.2s), matches INTRO_MS, and is clearly slower than 1.3s", () => {
    const body = rule(".entry-intro-play .entry-brand");
    const m = /animation:\s*brand-settle\s+(\d+)ms\s+(cubic-bezier\([^)]*\))\s+both/.exec(body);
    expect(m, body).not.toBeNull();
    const ms = Number(m![1]);
    expect(ms).toBe(INTRO_MS);
    expect(ms).toBeGreaterThanOrEqual(2000);
    expect(ms).toBeLessThanOrEqual(2200);
    expect(ms).toBeGreaterThan(1300 * 1.5);
    expect(m![2]).toBe("cubic-bezier(0.16, 1, 0.3, 1)");   // one smooth ease-out for the whole opening
  });

  it("moves with transform and fades with opacity only (no layout properties, no per-keyframe overrides)", () => {
    expect(new Set(props(keyframes("brand-settle")))).toEqual(new Set(["opacity", "transform"]));
    expect(keyframes("brand-settle")).toMatch(/translate\(var\(--bx\), var\(--by\)\) scale\(var\(--bs\)\)/);
    expect(keyframes("brand-settle")).toMatch(/100% \{[^}]*translate\(0, 0\) scale\(1\)/);   // ends exactly in place
  });

  it("holds at the centre long enough to read it (about a third of the opening) before it moves", () => {
    const frames = keyframes("brand-settle");
    const at = (pct: number) => new RegExp(`${pct}% \\{([^}]*)\\}`).exec(frames)?.[1] ?? "";
    expect(at(16)).toContain("opacity: 1");                       // fully visible after the fade-in...
    expect(at(16)).toBe(at(34));                                  // ...and not moving between 16% and 34%
    expect(Math.round(INTRO_MS * 0.34)).toBeGreaterThanOrEqual(700);
  });

  it("never blocks input: the wordmark ignores the pointer and nothing covers the form", () => {
    const brand = rule(".entry-intro-play .entry-brand");
    expect(brand).toContain("pointer-events: none");
    for (const sel of [".entry-intro-play .entry-tagline, .entry-intro-play .entry-grid", ".entry-intro-play .entry-hero"]) {
      expect(rule(sel), sel).not.toMatch(/pointer-events|visibility|display/);   // the form underneath stays live
    }
  });
  it("brings the showcase in while the wordmark is settling, and finishes with it", () => {
    const body = rule(".entry-intro-play .entry-tagline, .entry-intro-play .entry-grid");
    const m = /animation:\s*entry-in\s+(\d+)ms\s+cubic-bezier\([^)]*\)\s+(\d+)ms\s+backwards/.exec(body);
    expect(m, body).not.toBeNull();
    const [dur, delay] = [Number(m![1]), Number(m![2])];
    expect(delay).toBeGreaterThan(INTRO_MS * 0.4);                  // after the wordmark has started to move
    expect(body).toContain("cubic-bezier(0.16, 1, 0.3, 1)");
    expect(delay + dur).toBeLessThanOrEqual(INTRO_MS + 100);        // and done about when it lands
    expect(rule(".entry-intro-play .entry-hero")).toContain("animation: none"); // the hero box itself does not fade twice
  });

  it("is switched off by the global reduced-motion rule", () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^@]*animation: none !important/);
  });
});

describe("card illustration (style.css)", () => {
  it("sways once, for 3.6s, with translateY and a slight rotate, on the compositor; then it rests, so nothing has to stop it", () => {
    const motif = rule(".entry-motif"), [, ms, times] = /animation:\s*card-float\s+(\d+)ms\s+ease-in-out\s+(\S+);/.exec(motif)!;
    expect([Number(ms), times]).toEqual([3600, "1"]);
    expect(Number(ms) * Number(times)).toBeLessThan(5000); // from five seconds on motion needs a way to stop it
    expect(css).not.toMatch(/card-float[^;{}]*infinite/);
    expect(motif).toContain("will-change: transform");
    const frames = keyframes("card-float");
    expect(frames).toContain("0%, 100% { transform: translateY(0) rotate(0deg); }"); // it ends where it stays, and under reduced motion is there from the start
    expect(new Set(props(frames))).toEqual(new Set(["transform"]));
    expect(frames).toContain("translateY");
    expect(frames).toContain("rotate");
    // subtle: a few pixels and about a degree at most
    const y = [...frames.matchAll(/translateY\((-?[\d.]+)px\)/g)].map((m) => Math.abs(Number(m[1])));
    const deg = [...frames.matchAll(/rotate\((-?[\d.]+)deg\)/g)].map((m) => Math.abs(Number(m[1])));
    expect(Math.max(...y)).toBeLessThanOrEqual(14);
    expect(Math.max(...deg)).toBeLessThanOrEqual(2);
  });
});
