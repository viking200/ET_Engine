import { describe, expect, it } from "vitest";
import indexHtml from "../index.html?raw";
import { css } from "./cssTestUtil";
import {
  BRAND_FIRST, BRAND_NAME, BRAND_SECOND, CARD_MOTIF_SVG, ENTRY_FEATURES, ENTRY_TAGLINE, FEATURE_ICONS, type FeatureIcon,
} from "./entry";

/** Every opened tag is closed in order (self-closing tags aside). Enough for the constant SVG strings here. */
function balanced(markup: string): boolean {
  const stack: string[] = [];
  for (const m of markup.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>/g)) {
    const [, closing, name, , selfClosing] = m;
    if (selfClosing) continue;
    if (closing) { if (stack.pop() !== name) return false; } else stack.push(name!);
  }
  return stack.length === 0;
}

/** Visible words of every string shown on the entry screen (not the SVG markup). */
const visibleCopy = (): string[] => [ENTRY_TAGLINE, ...ENTRY_FEATURES.flatMap((f) => [f.title, f.text])];

describe("CardLedger brand", () => {
  it("is one word made of two parts", () => {
    expect(BRAND_NAME).toBe("CardLedger");
    expect(`${BRAND_FIRST}|${BRAND_SECOND}`).toBe("Card|Ledger");
  });

  it("is the page title", () => {
    expect(indexHtml).toMatch(/<title>CardLedger<\/title>/);
    expect(indexHtml).not.toMatch(/Card Expense/);
  });

  it("is shown as a two-tone wordmark in a display face with system fallbacks", () => {
    expect(css).toMatch(/\.wm-first \{ color: var\(--text\); \}/);
    expect(css).toMatch(/\.wm-second \{ color: var\(--accent\); \}/);      // text colour + accent: high contrast in both themes
    const stack = /--font-display:\s*([^;]+);/.exec(css)?.[1] ?? "";
    expect(stack.startsWith('"Plus Jakarta Sans", "Space Grotesk"')).toBe(true);
    expect(stack).toContain("system-ui");                                    // clean system fallbacks
    expect(stack.trim().endsWith("sans-serif")).toBe(true);
  });
});

describe("entry copy", () => {
  it("has a tagline and exactly the three feature blocks, word for word", () => {
    expect(ENTRY_TAGLINE.length).toBeGreaterThan(20);
    expect(ENTRY_FEATURES).toEqual([
      { icon: "precision", title: "Zero-Drift Minor-Unit & Reward Math",
        text: "Every transaction amount, cashback cap, and refund clawback is computed in exact integer minor units—never lost to floating-point rounding." },
      { icon: "cycles", title: "Statement Cycles & Split EMIs on Autopilot",
        text: "Transactions align automatically with each card's billing cutover, spreading multi-month EMIs into the exact cycles they hit." },
      { icon: "privacy", title: "100% Local-First Privacy",
        text: "All card activity and ledger state stay stored locally on your device—no cloud accounts, no remote tracking." },
    ]);
  });

  it("is currency-neutral and does not name the database", () => {
    for (const s of visibleCopy()) expect(s).not.toMatch(/paise|paisa|rupee|duckdb|₹|\binr\b/i);
  });

  it("shows no ids", () => {
    for (const s of visibleCopy()) expect(s).not.toMatch(/u_[0-9a-f]{6}/);
  });
});

describe("feature icons", () => {
  it.each(Object.keys(FEATURE_ICONS) as FeatureIcon[])("%s is a decorative, theme-coloured, well-formed SVG", (key) => {
    const svg = FEATURE_ICONS[key];
    expect(svg.startsWith("<svg ")).toBe(true);
    expect(svg.endsWith("</svg>")).toBe(true);
    expect(balanced(svg)).toBe(true);
    expect(svg).toContain('aria-hidden="true"');
    expect(svg).toContain('stroke="currentColor"');
    expect(svg).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|<text|<script|on\w+=/); // tokens only, no text, nothing active
  });
  it("every feature has its own icon", () => {
    expect(new Set(ENTRY_FEATURES.map((f) => f.icon)).size).toBe(3);
    for (const f of ENTRY_FEATURES) expect(FEATURE_ICONS[f.icon]).toBeTruthy();
  });
});

describe("card motif", () => {
  it("is one decorative, well-formed SVG with no text, numbers or fixed colours", () => {
    expect(CARD_MOTIF_SVG.match(/<svg /g)).toHaveLength(1);
    expect(balanced(CARD_MOTIF_SVG)).toBe(true);
    expect(CARD_MOTIF_SVG).toContain('aria-hidden="true"');
    expect(CARD_MOTIF_SVG).not.toMatch(/<text|<tspan|₹|rupay|#[0-9a-fA-F]{3,8}\b|rgb\(|<script|on\w+=/i);
  });

  it("shows a card, a cycle ring and six EMI installment pills (three filled)", () => {
    expect(CARD_MOTIF_SVG).toContain('class="motif-front"');
    expect(CARD_MOTIF_SVG).toContain('class="motif-ring"');
    expect(CARD_MOTIF_SVG.match(/class="motif-seg"/g)).toHaveLength(3);
    expect(CARD_MOTIF_SVG.match(/class="motif-seg off"/g)).toHaveLength(3);
  });

  it("carries an original dual-chevron network emblem on the card (two plain chevrons, drawn in theme tokens)", () => {
    const emblem = /<g class="motif-emblem"[^>]*>(.*?)<\/g>/.exec(CARD_MOTIF_SVG)?.[1] ?? "";
    const chevrons = [...emblem.matchAll(/<path class="motif-chevron( soft)?" d="([^"]+)"\/>/g)];
    expect(chevrons).toHaveLength(2);
    for (const [, , d] of chevrons) expect(d).toMatch(/^M[\d.]+ [\d.]+l[\d.]+ [\d.]+L[\d.]+ [\d.]+$/); // one open ">" per chevron
    expect(chevrons[1]![1]).toBe(" soft");                       // the second is the softer echo
    // it is inside the front card's bounds (x 22..314, y 22..182 before the group offset)
    const [, x, y] = /translate\((\d+) (\d+)\)/.exec(CARD_MOTIF_SVG.slice(CARD_MOTIF_SVG.indexOf('class="motif-emblem"') - 6)) ?? [];
    expect(Number(x) + 30).toBeLessThanOrEqual(314);
    expect(Number(y) + 30).toBeLessThanOrEqual(182);
  });

  it("references a gradient that exists", () => {
    expect(CARD_MOTIF_SVG).toContain('id="motif-card"');
    expect(CARD_MOTIF_SVG).toContain('fill="url(#motif-card)"');
  });

  it("every motif class is styled in style.css (colours come from theme tokens there)", () => {
    const classes = new Set([...CARD_MOTIF_SVG.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1]!.split(" ")).filter((c) => c.startsWith("motif-")));
    expect(classes.size).toBeGreaterThan(9);
    for (const c of classes) expect(css, c).toContain(`.${c}`);
  });
});
