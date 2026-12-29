/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vitest";
import * as avatars from "./avatars";
import { avatarKey, avatarMark, initials, removeAvatar } from "./avatars";
import { contrast, css, hex, media, mix, rule, THEME_RULES } from "./cssTestUtil";
import { type El, h, text } from "./fakeEl";
import mainSrc from "./main.ts?raw";

const halo = (tokens: string): [number, number, number, number] => /--halo: rgba\((\d+), (\d+), (\d+), (\.\d+)\);/.exec(tokens)!.slice(1).map(Number) as [number, number, number, number];
const rem = (body: string, name: string): number => Number(new RegExp(`(?:^|[ ;])${name}: ([\\d.]+)rem`).exec(body)![1]) * 15;

describe("the initials", () => {
  it.each([
    ["Test User", "TU"], ["personal", "P"], ["  spaced   out  name ", "SN"], ["QA Budget 647738", "QB"], ["Home 2026", "H"], ["2026", "2"], ["élan vital", "ÉV"], ["शर्मा परिवार", "शप"], ["", "?"],
  ])("of %j are %j", (name, letters) => {
    const got = initials(name);
    expect(got.startsWith(letters[0]!)).toBe(true);
    if (/^[\x20-\xff?]*$/.test(name)) expect(got).toBe(letters);
  });

  it("do not cut an emoji in half", () => expect(initials("👩‍💻")).toBe("👩‍💻"));

  it("stand on the badge as decoration, as text and never markup", () => {
    const mark = avatarMark<El>(h, "Test User");
    expect([mark.attrs, text(mark)]).toEqual([{ class: "avatar", "aria-hidden": "true" }, "TU"]);
    expect(text(avatarMark<El>(h, "<b>x</b> <i>"))).toBe("<<");
  });
});

describe("the avatars there were to pick", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("are gone, with their picker, their drawings and their styles", () => {
    expect(Object.keys(avatars).sort()).toEqual(["avatarKey", "avatarMark", "initials", "removeAvatar"]);
    expect(css).not.toMatch(/av-(grid|pick|art)|\.avatar\.drawn/);
    expect(mainSrc).not.toMatch(/onAvatar|saveAvatar|readAvatar/);
  });

  it.each(["horizon", "ocean", "compass", "beanie", "beard", "orbit", "<img src=x>"])("a pick from then, %s, changes nothing on the badge and is removed", (old) => {
    const kept = new Map([[avatarKey("u1"), old], [avatarKey("u2"), old]]), store = { getItem: vi.fn((k: string) => kept.get(k) ?? null), setItem: () => undefined, removeItem: (k: string) => { kept.delete(k); } };
    vi.stubGlobal("localStorage", store);
    expect(text(avatarMark<El>(h, "Test User"))).toBe("TU");
    expect(store.getItem).not.toHaveBeenCalled();
    removeAvatar("u1");
    expect([...kept.keys()]).toEqual([avatarKey("u2")]);
  });

  it("are cleared away for every profile as the app opens, and for one that is deleted", async () => {
    expect(mainSrc).toContain("for (const u of known) removeAvatar(u.user_id);");
    const kept = new Map([[avatarKey("u1"), "cube"], [avatarKey("u2"), "cube"]]);
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } });
    const { users } = await import("./state");
    users.save([{ user_id: "u1", display_name: "A" }, { user_id: "u2", display_name: "B" }]);
    users.remove("u1");
    expect([kept.has(avatarKey("u1")), kept.has(avatarKey("u2"))]).toEqual([false, true]);
  });
});

describe("the badge and its halo (style.css)", () => {
  const badge = rule(".avatar"), chip = rule(".menu-trigger .avatar"), row = rule(".menu-profile.current .avatar");

  it.each(THEME_RULES)("%s: the letters reach 4.5:1 on the badge, and its edge 3:1 on the panel", (_, tokens) => {
    const accent = hex(tokens, "accent"), panel = hex(tokens, "panel");
    expect(badge).toContain("border: 1px solid color-mix(in srgb, var(--accent) 82%, var(--panel))");
    expect(badge).toContain("background: color-mix(in srgb, var(--accent) 13%, var(--panel)); color: var(--text);");
    expect(contrast(hex(tokens, "text"), mix(accent, 13, panel))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(hex(tokens, "text"), hex(tokens, "off-bg")), "on that of another profile").toBeGreaterThanOrEqual(4.5);
    expect(contrast(mix(accent, 82, panel), panel)).toBeGreaterThanOrEqual(3);
  });

  it.each(THEME_RULES)("%s: the halo is the accent of the look, and restrained", (_, tokens) => {
    const [r, g, b, a] = halo(tokens);
    expect(`#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`).toBe(hex(tokens, "accent"));
    expect(a).toBeGreaterThanOrEqual(0.35);
    expect(a).toBeLessThanOrEqual(0.6);
  });

  it("is one soft shadow, not a stack of rings, and only on the profile that is on", () => {
    for (const r of [chip, row]) expect(r).toMatch(/^ box-shadow: 0 0 \d+px var\(--halo\); $/);
    expect(css.match(/var\(--halo\)/g)).toHaveLength(2);
    expect(badge).not.toMatch(/box-shadow|gradient/);
  });

  it("stays inside the free room around the badge, on the chip as in a row of the menu", () => {
    const blur = (r: string): number => Number(/0 0 (\d+)px/.exec(r)![1]), trigger = rule(".menu-trigger");
    expect(blur(chip)).toBeLessThanOrEqual((rem(trigger, "min-height") - rem(badge, "height")) / 2);
    expect(css).toContain(".btn.menu-trigger { padding: .4rem .45rem; }"); // as strong as it takes against the padding of every button
    expect(blur(chip)).toBeLessThanOrEqual(0.45 * 15); // where the chip cuts, on its left
    const slim = Number(/--rail-slim: (\d+)rem/.exec(css)![1]) * 15 - 2 * 0.5 * 15; // the chip in a slim panel, and on the right of the badge there
    expect(blur(chip)).toBeLessThanOrEqual(slim - 2 - 0.45 * 15 - rem(badge, "height"));
    expect(rule(".menu-profiles .menu-item, .menu-actions .menu-item")).toContain("padding: .25rem .4rem;");
    expect(blur(row)).toBeLessThanOrEqual(0.25 * 15);
  });

  it("stands still, so there is nothing to stop under reduced motion, which would stop it all the same", () => {
    expect([badge, chip, row].join()).not.toMatch(/animation|transition/);
    expect(media("(prefers-reduced-motion: reduce)")).toContain("*, *::before, *::after { animation: none !important; transition: none !important;");
  });
});
