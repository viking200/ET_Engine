// Test-only helpers for reading style.css as text. vitest runs in node (no layout), so the stylesheet text is what the
// CSS-contract tests check: it is where the look is defined. Not imported by the app.
import css from "./style.css?raw";
import { DARK_LEVELS, type DarkLevel, DEFAULT_LEVEL } from "./themes";

export { css };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Declarations of the rule whose selector is exactly `sel` ("" when there is none). */
export const rule = (sel: string): string => new RegExp(`(?:^|\\})\\s*${esc(sel)}\\s*\\{([^}]*)\\}`, "m").exec(css)?.[1] ?? "";

/** Text between the braces that start at `css[open]` (balanced). */
function balanced(open: number): string {
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  return "";
}

/** Body of `@keyframes name { ... }`. */
export function keyframes(name: string): string {
  const start = css.indexOf(`@keyframes ${name} {`);
  return start < 0 ? "" : balanced(css.indexOf("{", start));
}

/** Body of the first `@media <query> { ... }` (e.g. "(min-width: 860px)"), from `after` on. */
export function media(query: string, after = 0): string {
  const start = css.indexOf(`@media ${query} {`, after);
  return start < 0 ? "" : balanced(css.indexOf("{", start));
}

/** Declarations of `sel` inside a media body (same matching as `rule`). */
export const ruleIn = (body: string, sel: string): string =>
  new RegExp(`(?:^|\\}|\\{)\\s*${esc(sel)}\\s*\\{([^}]*)\\}`, "m").exec(body)?.[1] ?? "";

/** CSS property names used in a declaration list / keyframes body. */
export const props = (body: string): string[] => [...body.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]!);

/** The colour token `--name` in a :root block, as #rgb or #rrggbb. */
export const hex = (block: string, name: string): string => new RegExp(`--${name}:\\s*(#[0-9a-f]{3,6})\\b`, "i").exec(block)![1]!;

/** What a page can look like: Light, or Dark at one of its levels. */
export type LookName = "light" | DarkLevel;
/** The token block of each look, from the brightest to the darkest: for `it.each`. */
export const THEME_RULES: [look: LookName, tokens: string][] = [["light", rule(":root")],
  ...DARK_LEVELS.map((l): [LookName, string] => [l.id, rule(`:root[data-theme="dark"]${l.id === DEFAULT_LEVEL ? "" : `[data-dark="${l.id}"]`}`)])];

/** Where Light is stronger than on the entry screen: all of the workspace but its bar and panel, and the dialogs opened there; and what Light
 *  changes there. */
export const STRONG_PAGES = ':root[data-theme="light"] :is(.layered, .slip)';
export const STRONG_LIGHT = rule(STRONG_PAGES);
/** A colour as it is there: Light's own where it has one, else the token of the look. */
export const onStrongPage = (theme: LookName, tokens: string) => (name: string): string =>
  hex(theme === "light" && STRONG_LIGHT.includes(`--${name}:`) ? STRONG_LIGHT : tokens, name);

export function luminance(colour: string): number {
  const full = colour.length === 4 ? colour.replace(/[0-9a-f]/gi, "$&$&") : colour;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(full.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** `color-mix(in srgb, a percent%, b)`, as #rrggbb. */
export function mix(a: string, percent: number, b: string): string {
  const parts = (colour: string) => { const full = colour.length === 4 ? colour.replace(/[0-9a-f]/gi, "$&$&") : colour; return [1, 3, 5].map((i) => parseInt(full.slice(i, i + 2), 16)); };
  const [x, y] = [parts(a), parts(b)];
  return `#${x.map((n, i) => Math.round((n * percent + y[i]! * (100 - percent)) / 100).toString(16).padStart(2, "0")).join("")}`;
}

/** WCAG contrast ratio of two hex colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}