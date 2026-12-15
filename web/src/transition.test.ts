import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { css, keyframes, props, rule } from "./cssTestUtil";
import uiSource from "./ui.ts?raw";
import {
  TRANSITION_HINT, TRANSITION_KINDS, TRANSITION_MS, createTransitions, isSkipKey, transitionMessage,
  type TransitionKind, type TransitionView,
} from "./transition";

function setup() {
  const log: string[] = [];
  const view: TransitionView = {
    show: (kind, message) => log.push(`show:${kind}:${message}`),
    hide: () => log.push("hide"),
  };
  const t = createTransitions(view, {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  });
  return { t, log };
}

describe("transitionMessage", () => {
  it("uses the exact copy for each kind", () => {
    expect(transitionMessage("welcome", "Kabira")).toBe("Welcome, Kabira");
    expect(transitionMessage("forget", "Kabira")).toBe("Closed Kabira");
    expect(transitionMessage("delete", "Kabira")).toBe("Kabira removed forever");
  });

  it("trims the name and passes it through as plain text (the view renders text, never markup)", () => {
    expect(transitionMessage("welcome", "  Asha  ")).toBe("Welcome, Asha");
    expect(transitionMessage("delete", "<b>x</b>")).toBe("<b>x</b> removed forever");
  });

  it("never produces the same text for two kinds, so Forget and Delete cannot be confused", () => {
    expect(TRANSITION_KINDS).toEqual(["welcome", "forget", "delete"]);
    const texts = TRANSITION_KINDS.map((k) => transitionMessage(k, "Kabira"));
    expect(new Set(texts).size).toBe(TRANSITION_KINDS.length);
    expect(transitionMessage("delete", "Kabira")).not.toContain("Closed");          // Delete never reads like Forget
    expect(transitionMessage("forget", "Kabira")).not.toMatch(/removed|forever/);   // Forget never claims data is gone
    expect(transitionMessage("welcome", "Kabira")).not.toMatch(/Closed|removed|forever/);
  });
});

describe("transitions", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("shows the message and removes it after the hold time, not before", () => {
    const { t, log } = setup();
    t.show("welcome", "Kabira");
    expect(log).toEqual(["show:welcome:Welcome, Kabira"]);
    expect(t.current()).toEqual({ kind: "welcome", message: "Welcome, Kabira" });
    vi.advanceTimersByTime(TRANSITION_MS - 1);
    expect(log).toEqual(["show:welcome:Welcome, Kabira"]);
    vi.advanceTimersByTime(1);
    expect(log).toEqual(["show:welcome:Welcome, Kabira", "hide"]);
    expect(t.current()).toBeNull();
  });

  it("holds for about 2.2-2.5 s: long enough to read and to skip on purpose", () => {
    expect(TRANSITION_MS).toBeGreaterThanOrEqual(2200);
    expect(TRANSITION_MS).toBeLessThanOrEqual(2500);
  });

  it("can be skipped at any moment of the hold, and never reappears afterwards", () => {
    for (const at of [0, 1, 300, 1200, TRANSITION_MS - 1]) {
      const { t, log } = setup();
      t.show("welcome", "Kabira");
      vi.advanceTimersByTime(at);
      expect(t.current()).not.toBeNull();   // still up until it is skipped
      t.dismiss();
      expect(t.current()).toBeNull();
      vi.advanceTimersByTime(TRANSITION_MS * 2);
      expect(log).toEqual(["show:welcome:Welcome, Kabira", "hide"]);
    }
  });

  it("only Escape is a skip key (a click anywhere is wired in ui.ts)", () => {
    expect(isSkipKey("Escape")).toBe(true);
    for (const k of ["Enter", " ", "Tab", "Esc", "escape", "a", "ArrowDown"]) expect(isSkipKey(k)).toBe(false);
  });

  it("the skip prompt is the exact subtle line", () => {
    expect(TRANSITION_HINT).toBe("Click or press Esc to skip");
  });

  it("a newer transition supersedes the older one and restarts the hold", () => {
    const { t, log } = setup();
    t.show("forget", "Kabira");
    vi.advanceTimersByTime(500);
    t.show("delete", "Asha");
    expect(t.current()).toEqual({ kind: "delete", message: "Asha removed forever" });
    vi.advanceTimersByTime(TRANSITION_MS - 500 + 1); // the FIRST timer's deadline passes: the delete message stays
    expect(t.current()?.kind).toBe("delete");
    expect(log).not.toContain("hide");
    vi.advanceTimersByTime(500);                      // the second timer's own deadline
    expect(log.filter((l) => l === "hide")).toHaveLength(1);
    expect(t.current()).toBeNull();
  });

  it("only the latest message is ever the current one, whatever the order", () => {
    const orders: TransitionKind[][] = [["forget", "delete"], ["delete", "forget"], ["welcome", "delete", "forget", "welcome"]];
    for (const order of orders) {
      const { t } = setup();
      order.forEach((k, i) => t.show(k, `User${i}`));
      const last = order.length - 1;
      expect(t.current()).toEqual({ kind: order[last], message: transitionMessage(order[last]!, `User${last}`) });
      t.dismiss();
    }
  });

  it("click / Escape dismiss at once, only once, and cancel the pending timer", () => {
    const { t, log } = setup();
    t.dismiss(); // nothing showing: no-op
    expect(log).toEqual([]);
    t.show("delete", "Kabira");
    t.dismiss();
    t.dismiss();
    expect(log).toEqual(["show:delete:Kabira removed forever", "hide"]);
    vi.advanceTimersByTime(TRANSITION_MS * 3);
    expect(log).toHaveLength(2);
  });

  it("a stale timer from a dismissed transition cannot hide the next one", () => {
    const { t, log } = setup();
    t.show("welcome", "Kabira");
    vi.advanceTimersByTime(400);
    t.dismiss();
    t.show("forget", "Kabira");
    vi.advanceTimersByTime(TRANSITION_MS - 1);
    expect(t.current()?.kind).toBe("forget");
    vi.advanceTimersByTime(1);
    expect(log).toEqual([
      "show:welcome:Welcome, Kabira", "hide",
      "show:forget:Closed Kabira", "hide",
    ]);
  });
});

describe("greeting overlay styling", () => {
  it("is an opaque backdrop in the active theme's canvas colour", () => {
    const host = rule(".transition-host");
    expect(host).toMatch(/background:\s*var\(--bg\)\s*;/);
    expect(host).not.toMatch(/color-mix|rgba|transparent|opacity\s*:/); // not see-through
    expect(host).toMatch(/position:\s*fixed;[^}]*inset:\s*0/);           // the whole viewport
    expect(rule(":root")).toMatch(/--bg:\s*#f4f6f9/i);
    expect(rule(':root[data-theme="dark"]')).toMatch(/--bg:\s*#0b0f19/i);
  });

  it("hides the page scrollbar while up, so the canvas really covers the full width", () => {
    expect(rule("html.greeting-open")).toContain("overflow: hidden");
  });

  it("has no box: no card element, border, shadow or fill around the text", () => {
    expect(css).not.toContain("transition-card");
    for (const sel of [".transition-msg", ".transition-text", ".transition-hint"]) {
      expect(rule(sel), sel).not.toMatch(/border|box-shadow|background|padding:\s*[1-9]/);
    }
  });

  it("uses a large fluid size", () => {
    expect(rule(".transition-text")).toContain("font-size: clamp(1.75rem, 3.6vw, 2.75rem)");
  });

  it("colours each kind differently and keeps Forget and Delete apart", () => {
    const colour = (kind: TransitionKind) => /color:\s*([^;]+);/.exec(rule(`.transition-host.${kind} .transition-text`))?.[1];
    expect(TRANSITION_KINDS.map(colour)).toEqual(["var(--accent)", "var(--ok-text)", "var(--err)"]);
    expect(new Set(TRANSITION_KINDS.map(colour)).size).toBe(TRANSITION_KINDS.length);
  });

  it("floats the text over about the hold time, with transform/opacity only", () => {
    const ms = Number(/animation:\s*drift\s+(\d+)ms/.exec(rule(".transition-text"))?.[1]);
    expect(Math.abs(ms - TRANSITION_MS)).toBeLessThanOrEqual(300);
    expect(keyframes("drift")).toContain("translateY");
    for (const name of ["drift", "float-in"]) {
      expect(new Set(props(keyframes(name))), name).toEqual(new Set(name === "drift" ? ["transform"] : ["opacity", "transform"]));
    }
    // the global reduced-motion rule is what switches the drift off
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^@]*animation: none !important/);
  });

  it("gives Delete clearly more weight than Welcome, and Welcome more than the calm Forget", () => {
    const base = Number(/font-weight:\s*(\d+)/.exec(rule(".transition-text"))![1]);
    const weight = (k: TransitionKind) => Number(/font-weight:\s*(\d+)/.exec(rule(`.transition-host.${k} .transition-text`))?.[1] ?? base);
    expect(weight("delete")).toBeGreaterThan(weight("welcome"));
    expect(weight("welcome")).toBeGreaterThan(weight("forget"));
    expect(weight("delete")).toBe(900);
    expect(rule(".transition-host.delete .transition-text")).toMatch(/text-shadow:[^;]*var\(--err\)/);  // a soft red glow
    expect(rule(".transition-host.forget .transition-text")).not.toMatch(/text-shadow/);
    expect(rule(".transition-host.welcome .transition-text")).not.toMatch(/text-shadow/);
  });

  it("keeps all three the same size (they differ by colour and weight, not scale)", () => {
    for (const k of TRANSITION_KINDS) expect(rule(`.transition-host.${k} .transition-text`), k).not.toMatch(/font-size|transform|scale/);
  });

  it("wraps long names inside a max width", () => {
    expect(rule(".transition-text")).toContain("overflow-wrap: anywhere");
    expect(rule(".transition-msg")).toContain("max-width: min(46rem, 100%)");
  });
  it("shows the skip prompt quietly and never lets it catch clicks", () => {
    const hint = rule(".transition-hint");
    expect(hint).toContain("pointer-events: none");
    expect(hint).toContain("color: var(--muted)");
  });
});

describe("how the greeting is skipped (ui.ts wiring)", () => {
  it("a click anywhere on the overlay dismisses it", () => {
    expect(uiSource).toMatch(/class: "transition-host", onclick: \(\) => transitions\.dismiss\(\)/);
  });

  it("Escape dismisses it, captured before anything else, and the listener is removed again on hide", () => {
    expect(uiSource).toContain("if (!isSkipKey(e.key)) return;");
    expect(uiSource).toMatch(/addEventListener\("keydown", onTransitionKey, true\)/);
    expect(uiSource).toMatch(/removeEventListener\("keydown", onTransitionKey, true\)/);
  });

  it("is one host on document.body (a newer greeting reuses it), and never inside #app", () => {
    expect(uiSource).toMatch(/document\.body\.append\(tHost\)/);
    expect(uiSource.match(/transition-host/g)!.length).toBeGreaterThan(1);
    expect(uiSource).toMatch(/if \(!tHost\) \{/);
  });
});