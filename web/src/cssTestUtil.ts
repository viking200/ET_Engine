// Test-only helpers for reading style.css as text. vitest runs in node (no layout), so the stylesheet text is what the
// CSS-contract tests check: it is where the look is defined. Not imported by the app.
import css from "./style.css?raw";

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

/** Body of the first `@media <query> { ... }` (e.g. "(min-width: 860px)"). */
export function media(query: string): string {
  const start = css.indexOf(`@media ${query} {`);
  return start < 0 ? "" : balanced(css.indexOf("{", start));
}

/** Declarations of `sel` inside a media body (same matching as `rule`). */
export const ruleIn = (body: string, sel: string): string =>
  new RegExp(`(?:^|\\}|\\{)\\s*${esc(sel)}\\s*\\{([^}]*)\\}`, "m").exec(body)?.[1] ?? "";

/** CSS property names used in a declaration list / keyframes body. */
export const props = (body: string): string[] => [...body.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]!);
