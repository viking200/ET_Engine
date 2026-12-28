/// <reference types="vite/client" />
import { describe, expect, it, vi } from "vitest";
import { contrast, css, hex, keyframes, media, mix, onStrongPage, rule, THEME_RULES } from "./cssTestUtil";
import { all, type El, h, tags, text } from "./fakeEl";
import mainSrc from "./main.ts?raw";
import { barDelay, BARS_AFTER_MS, bone, fitFrame, pageFrame, skeleton } from "./skeleton";

const cls = (n: El, name: string): El[] => all(n, (x) => String(x.attrs.class ?? "").split(" ").includes(name));

describe("what a frame is made of (each page's own: pageFrames.test.ts)", () => {
  it("the page's own look around its own headings, marked as busy", () => {
    const frame = pageFrame<El>(h, "quarantine-page", h("h1", null, "Quarantine"), h("section", { class: "panel" }));
    expect(frame.attrs).toEqual({ class: "stack quarantine-page layered", "aria-busy": "true" });
    expect(text(tags(frame, "h1")[0]!)).toBe("Quarantine");
  });

  it("rows of bars, each two lines and a figure; said once to those who do not see them", () => {
    const rows = skeleton<El>(h, 4);
    expect(rows.attrs).toMatchObject({ role: "status", "aria-label": "Loading" });
    expect([cls(rows, "skeleton-row").length, tags(rows, "span").length, text(rows)]).toEqual([4, 12, ""]);
  });

  it("a bar in the place of words, as wide as they are, and not to be read or selected", () => {
    const bar = bone<El>(h, "₹00,000.00");
    expect([bar.attrs["aria-hidden"], text(bar)]).toEqual(["true", "₹00,000.00"]);
    expect(rule(".bone")).toMatch(/color: transparent; background: var\(--bar\);.*user-select: none;/);
  });
});

describe("as large as the page that comes", () => {
  const block = () => { const b = { style: { minHeight: "" }, remove: vi.fn() }; return b; };
  it("each block gets the height it had, one that is missing is added, one too many goes", () => {
    const blocks = [block(), block(), block()], added = vi.fn(block);
    fitFrame(blocks, [120.5, 80], added);
    expect([blocks.map((b) => b.style.minHeight), blocks.map((b) => b.remove.mock.calls.length), added.mock.calls.length]).toEqual([["120.5px", "80px", ""], [0, 0, 1], 0]);
    fitFrame(blocks.slice(0, 1), [10, 20, 30], added);
    expect(added.mock.results.map((r) => (r.value as ReturnType<typeof block>).style.minHeight)).toEqual(["20px", "30px"]);
  });
  it("stays as it is when nothing is known of the page", () => {
    const only = block();
    fitFrame([only], [], () => { throw new Error("nothing to add"); });
    expect([only.style.minHeight, only.remove.mock.calls.length]).toEqual(["", 0]);
  });
});

describe("when the bars show", () => {
  it("after 150 ms, so that a quick answer has none; the script and the stylesheet say the same", () => {
    expect(BARS_AFTER_MS).toBe(150);
    expect(rule(":root")).toContain(`--bars-after: ${BARS_AFTER_MS}ms;`);
    expect(css).toContain(".skeleton, .bone, .callout-room { animation: skeleton-in var(--motion-base) var(--wait, var(--bars-after)) backwards; }");
    expect(keyframes("skeleton-in").trim()).toBe("from { opacity: 0; }");
    expect(css).not.toMatch(/shimmer|skeleton[^{}]*\{[^{}]*infinite/); // they are still: nothing runs over them
  });

  it("bars that take the place of others go on where those were", () => {
    expect([barDelay(0), barDelay(60.4), barDelay(400)]).toEqual(["150ms", "90ms", "-250ms"]); // the last were there already
    expect(mainSrc).toContain('for (const bar of page.querySelectorAll<HTMLElement>(".bone, .skeleton")) bar.style.setProperty("--wait", barDelay(framed ? performance.now() - framedAt : 0));');
  });

  it("they wait also where nothing may move: they come at once then, but not at first, or a quick answer would make them flash", () => {
    const still = media("(prefers-reduced-motion: reduce)");
    expect(still).toContain(".skeleton, .bone, .callout-room { animation: skeleton-in 1ms var(--wait, var(--bars-after)) backwards !important; }");
    expect(still).toContain('.layered [aria-busy="true"]:not(:has(.skeleton)) { transition: opacity 1ms var(--bars-after) !important; }');
  });

  it("the words that give a bar its width are not seen where the system sets the colours either", () => {
    expect(css).toContain(".bone, .skeleton-row span { forced-color-adjust: none; }");
  });

  it("a part that is loaded anew keeps what it had, and fades only once that takes as long", () => {
    expect(rule('.layered [aria-busy="true"]:not(:has(.skeleton))')).toBe(" opacity: .6; transition: opacity var(--motion-base) var(--bars-after); ");
  });

  it.each(THEME_RULES)("%s: the bars can be seen on a card, and are quieter than anything that is to be read", (look, tokens) => {
    const c = onStrongPage(look, tokens), panel = c("panel"), bar = mix(c("border-hover"), 42, panel);
    expect(rule(".layered")).toContain("--bar: color-mix(in srgb, var(--border-hover) 42%, transparent)");
    expect(contrast(bar, panel)).toBeGreaterThanOrEqual(1.25);
    expect(contrast(bar, panel)).toBeLessThan(contrast(hex(tokens, "muted"), panel) / 2);
  });
});

describe("what takes their place", () => {
  it("is simply there: no panel, no bar of a cap and no warning fades in, on the way from page to page or after a save", () => {
    expect(css).toContain(".work .panel, .health-host .panel { animation: none; }");
    expect(css.indexOf(".work .panel, .health-host .panel { animation: none; }")).toBeGreaterThan(0);
    expect([rule(".callout"), rule(".rewards-page .cap-fill")].join()).not.toContain("animation");
    expect(css).not.toMatch(/bar-fill|\.framed|\.redrawn/);
  });

  it("the room of a page is kept until its last part is there, then let go", () => {
    expect(mainSrc).toContain('if (block?.querySelector(".skeleton")) block.style.minHeight = `${height}px`;');
    expect(mainSrc).toContain('for (const block of page.children) (block as HTMLElement).style.minHeight = "";');
  });
});
