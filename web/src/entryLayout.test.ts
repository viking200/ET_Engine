import { describe, expect, it } from "vitest";
import { css, keyframes, media, props, rule, ruleIn } from "./cssTestUtil";

describe("entry screen layout (style.css)", () => {
  it("is one centred column below 860px, in the order card, motif, features (the hero sits above)", () => {
    const stage = rule(".entry .entry-stage");
    expect(stage).toContain("max-width: 560px");
    expect(stage).toContain("flex-direction: column");
    const grid = rule(".entry .entry-grid");
    expect(grid).toContain("grid-template-columns: minmax(0, 1fr)");
    expect(grid).toContain('grid-template-areas: "card" "motif" "features"');
    expect(rule(".entry-hero")).toContain("text-align: center");
  });

  it("is a balanced two-column showcase, at most 960px wide, from 860px up: visuals left, a 450px card right", () => {
    const wide = media("(min-width: 860px)");
    expect(ruleIn(wide, ".entry .entry-stage")).toContain("max-width: 960px");
    const grid = ruleIn(wide, ".entry .entry-grid");
    expect(grid).toMatch(/grid-template-columns: minmax\(0, 1fr\) minmax\(0, 450px\)/);   // right column 440-460px
    expect(grid).toContain('grid-template-areas: "motif card" "features card"');
    expect(ruleIn(wide, ".entry-card")).toContain("align-self: center");
    expect(ruleIn(wide, ".entry .panel")).toMatch(/padding: 1\.6rem 1\.75rem/);          // generous card padding
  });

  it("centres in the viewport below a fixed top strip and scrolls (never clips) when it is taller", () => {
    expect(rule(".entry-body")).toContain("min-height: calc(100dvh - var(--entry-top))");
    expect(rule(".entry-body")).toContain("padding-block: 1rem");
    expect(rule(".entry-top")).toContain("height: var(--entry-top)");
    const stage = rule(".entry .entry-stage");
    expect(stage).toContain("margin: auto");
    expect(stage).not.toMatch(/overflow|[^-]height:/);
  });

  it("lets long names and copy wrap instead of overflowing", () => {
    expect(rule(".entry-brand")).toContain("max-width: 100%");
    expect(rule(".feature-body")).toContain("overflow-wrap: anywhere");
    expect(rule(".feature")).toContain("min-width: 0");
  });

  it("fades the hero and grid in with opacity/transform only", () => {
    expect(new Set(props(keyframes("entry-in")))).toEqual(new Set(["opacity", "transform"]));
    expect(css).toMatch(/\.entry \.entry-hero, \.entry \.entry-grid \{ animation: entry-in /);
  });

  it("makes the wordmark the hero: large, display face, tightly tracked", () => {
    const brand = rule(".entry-brand");
    expect(brand).toContain("font-family: var(--font-display)");
    expect(brand).toMatch(/font-size: clamp\(2\.4rem, 9vw, 3\.9rem\)/);
    expect(brand).toContain("display: inline-block");   // so its box is the text's box (the opening measures it)
  });
});

describe("entry backdrop (style.css)", () => {
  it("has a dual-tone radial glow on a static fixed layer", () => {
    const glow = rule(".entry::before");
    expect(glow).toContain("position: fixed");
    expect(glow).toContain("pointer-events: none");
    expect(glow.match(/radial-gradient/g)).toHaveLength(2);
    expect(glow).toContain("var(--entry-glow-a)");
    expect(glow).toContain("var(--entry-glow-b)");
    expect(glow).not.toMatch(/animation|transition/);
  });

  it("has a dot grid that fades toward the viewport edges (mask-image)", () => {
    const dots = rule(".entry::after");
    expect(dots).toContain("pointer-events: none");
    expect(dots).toMatch(/background-image:\s*radial-gradient\(var\(--entry-dot\)/);
    for (const m of ["-webkit-mask-image", "mask-image"]) {
      expect(dots, m).toMatch(new RegExp(`${m}:\\s*radial-gradient\\(ellipse[^;]*#000[^;]*transparent`));
    }
    expect(dots).not.toMatch(/animation|transition/);
  });

  it("is calibrated separately for Light and Dark", () => {
    const light = rule(":root");
    const dark = rule(':root[data-theme="dark"]');
    for (const t of ["--entry-glow-a", "--entry-glow-b", "--entry-dot", "--entry-violet"]) {
      const a = new RegExp(`${t}:\\s*([^;]+);`).exec(light)?.[1];
      const b = new RegExp(`${t}:\\s*([^;]+);`).exec(dark)?.[1];
      expect(a, `${t} light`).toBeTruthy();
      expect(b, `${t} dark`).toBeTruthy();
      if (t !== "--entry-glow-a") expect(a, t).not.toBe(b); // glow-a differs through the theme's own --accent
    }
  });
});

describe("theme toggle position (style.css)", () => {
  it("uses the same strip height and side padding on the entry screen and in the workspace header", () => {
    expect(css).toMatch(/\.entry \{ --entry-top: 3\.5rem;/);
    expect(rule(".top")).toContain("min-height: 3.5rem");
    expect(rule(".top")).toContain("padding: 0 1rem");
    expect(rule(".entry-top")).toContain("padding: 0 1rem");
    expect(rule(".entry-top")).toContain("justify-content: flex-end"); // far right
  });

  it("keeps the header on one row so the toggle cannot wrap to the middle", () => {
    expect(rule(".top")).not.toContain("flex-wrap: wrap");
    expect(rule(".brand")).toContain("flex: none");                 // the CardLedger mark never shrinks or wraps
    expect(rule(".top-actions")).toContain("min-width: 0");
    expect(rule(".menu")).toContain("display: flex");               // so the trigger can shrink with its container
    expect(rule(".menu-trigger")).toContain("min-width: 0");        // and the name ellipsis takes the slack, not the toggle
    expect(rule(".theme-toggle")).toContain("flex: none");          // the toggle never shrinks or moves
  });

  it("truncates a long profile name in the header (the caret stays) and shows only the glyph on phones", () => {
    expect(rule(".menu-name")).toContain("text-overflow: ellipsis");
    expect(rule(".menu-caret")).toContain("flex: none");
    expect(ruleIn(media("(max-width: 480px)"), ".theme-word")).toContain("display: none");
  });
});
