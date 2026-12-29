// The toast must not jitter: one width, nothing that can scroll mid-motion, opaque, and only its transform moves.
import { describe, expect, it } from "vitest";
import { BANNER_LEAVE_MS } from "./banner";
import css from "./style.css?raw";
import uiSrc from "./ui.ts?raw";

/** Every rule that starts a line with a toast selector, plus the toast's own keyframes. */
const rules = css.split("\n").filter((l) => /^(dialog )?\.toasts?\b|^@keyframes toast-in/.test(l.trim()));
const all = rules.join("\n");
const rule = (selector: string): string => rules.find((l) => l.startsWith(`${selector} {`))!;

describe("toast motion (source text: there is no DOM here)", () => {
  it("has one width whatever it says, and a host that cannot scroll", () => {
    expect(rule(".toasts")).toContain("width: min(420px, calc(100vw - 2rem))");
    expect(rule(".toasts")).toContain("overflow: visible");
    expect(all).not.toContain("width: fit-content; height");
    expect(css).not.toMatch(/\n\.toasts \{[^}]*overflow-y/);
    expect(rule(".toast")).toContain("line-height: 1.45");
  });

  it("moves by transform only and is never see-through", () => {
    expect(all).not.toMatch(/opacity|backdrop-filter|filter:|blur/);
    expect(rule(".toast")).toContain("background: var(--panel)");
    expect(rule(".toast")).toContain(`transition: transform ${BANNER_LEAVE_MS}ms`);
    expect(all).toContain("@keyframes toast-in { from { transform: translateY(8px); } }");
    expect(css).not.toMatch(/\.toast[,\s][^{}\n]*\{ animation: reveal/);
  });

  it("a removal is amber, a save teal, a failure coral", () => {
    expect(all).toMatch(/\.toast\.removed \{[^}]*solid var\(--due\)/);
    expect(all).toMatch(/\.toast\.ok \{[^}]*solid var\(--clear\)/);
    expect(all).toMatch(/\.toast\.error \{[^}]*solid var\(--late\)/);
  });

  it("hides a replaced toast at once", () => {
    expect(rule(".toast.leaving:not(:last-child)")).toContain("visibility: hidden");
  });

  it("one of Budget Plotter leaves in the shared 180 ms ease-out, as long as the next one waits, and nothing waits with reduced motion", () => {
    expect(rule(".toast.in-turn")).toBe(".toast.in-turn { transition: transform var(--motion-base); }  /* Budget Plotter: it leaves first, and the next one comes after it (toastInTurn) */");
    expect(css).toContain(`--motion-base: ${BANNER_LEAVE_MS}ms ease-out;`);
    expect(uiSrc).toContain("exitMs: () => (stillPage() ? 0 : BANNER_LEAVE_MS),");
    expect(uiSrc).toContain('const stillPage = (): boolean => window.matchMedia("(prefers-reduced-motion: reduce)").matches;');
  });

  it("only Budget Plotter takes turns: every other page replaces a toast as before", () => {
    const pages = import.meta.glob<string>("./**/*.ts", { query: "?raw", import: "default", eager: true });
    expect(Object.keys(pages).filter((f) => !f.endsWith(".test.ts") && pages[f]!.includes("toastInTurn")).sort()).toEqual(["./pages/budget.ts", "./ui.ts"]);
    expect(pages["./pages/budget.ts"]).toContain("toastInTurn as toast }");
  });
});
