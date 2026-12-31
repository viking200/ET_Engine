/// <reference types="vite/client" />
import { describe, expect, it, vi } from "vitest";
import { contrast, css, hex, mix, rule, THEME_RULES } from "./cssTestUtil";
import { all, type El, h, press, tags, text } from "./fakeEl";
import mainSrc from "./main.ts?raw";
import { menuStep, profileMenu, type ProfileMenu } from "./profileMenu";

const user = (id: string, name: string) => ({ user_id: id, display_name: name });
function menu(o: Partial<ProfileMenu> = {}) {
  const on = { onLevel: vi.fn(), onSize: vi.fn(), onSwitch: vi.fn(), onAdd: vi.fn(), onRename: vi.fn(), onForget: vi.fn(), onDelete: vi.fn() };
  const groups = profileMenu<El>(h, { user: user("u1", "Test User"), others: [user("u2", "Second Person")], look: { mode: "dark", level: "slate" }, size: "default", ...on, ...o });
  return { groups, view: h("div", null, ...groups), on };
}
const cls = (n: El, name: string): El[] => all(n, (x) => String(x.attrs.class ?? "").split(" ").includes(name));

describe("what the menu of the profile holds", () => {
  it("whose it is, with what can be done with it, then how it looks; each group with a name", () => {
    const { groups } = menu();
    expect(groups.map((g) => cls(g, "menu-label").map(text).join() || g.attrs["aria-label"])).toEqual(["Profiles", "Profile actions", "Dark level,Text size"]);
    expect([cls(groups[2]!, "menu-item"), cls(groups[2]!, "level-row").length, groups.slice(0, 2).flatMap((g) => cls(g, "level-row"))]).toEqual([[], 2, []]); // neither has anything of the other
    expect(all(h("div", null, ...groups), (x) => x.attrs.role === "group").map((g) => g.attrs["aria-label"])).toEqual(["Profiles", "Profile actions", "Dark level", "Text size"]);
    for (const g of groups) for (const label of cls(g, "menu-label")) expect(label.attrs["aria-hidden"]).toBe("true"); // read out once, as the name of the group
  });

  it.each(["soft", "slate", "pitch"] as const)("in Light, with %s kept for Dark, there is nothing about the dark level at all: no choice, no heading and no line of help", (level) => {
    const { groups, view } = menu({ look: { mode: "light", level } });
    expect(groups.map((g) => cls(g, "menu-label").map(text).join() || g.attrs["aria-label"]).filter(Boolean)).toEqual(["Profiles", "Profile actions", "Text size"]);
    expect(all(view, (x) => x.attrs.role === "group").map((g) => g.attrs["aria-label"])).toEqual(["Profiles", "Profile actions", "Text size"]);
    expect(text(view)).not.toMatch(/dark|level|soft|slate|pitch/i);
    expect([cls(view, "level-pick"), cls(view, "menu-level")[0]!.kids]).toEqual([[], []]);
    expect(tags(view, "button").map(text)).toEqual(["SPSecond Person", "Add profile", "Rename profile", "Forget profile", "Delete profile", "Small", "Default", "Larger"]);
  });

  it.each(["light", "dark"] as const)("in %s there are the three text sizes, the one that is on checked; a pick is passed on", (mode) => {
    for (const size of ["small", "default", "larger"] as const) {
      const { view, on } = menu({ look: { mode, level: "slate" }, size }), picks = cls(view, "size-pick");
      expect(picks.map((b) => [text(b), b.attrs.role, b.attrs["aria-checked"]])).toEqual([["Small", "small"], ["Default", "default"], ["Larger", "larger"]].map(([label, id]) => [label, "menuitemradio", String(id === size)]));
      press(view, "Larger");
      expect(on.onSize.mock.calls).toEqual([["larger"]]);
    }
  });

  it("marks the profile that is on, with its full name and initials, and offers the others", () => {
    const { groups, on } = menu(), [profiles] = groups, current = cls(profiles!, "current")[0]!;
    expect([text(current), current.attrs["aria-current"], cls(current, "avatar").length]).toEqual(["TUTest User✓", "true", 1]);
    const other = tags(profiles!, "button");
    expect([other.map(text), cls(other[0]!, "avatar").length]).toEqual([["SPSecond Person"], 1]);
    (other[0]!.attrs.onclick as () => void)();
    expect(on.onSwitch).toHaveBeenCalledWith(user("u2", "Second Person"));
  });

  it("has the three dark levels, the one that is on checked, and passes on what is picked; Light or Dark is not decided here", () => {
    const { view, on } = menu(), checked = cls(view, "level-pick").filter((x) => x.attrs["aria-checked"] === "true");
    expect(cls(view, "level-pick").map(text)).toEqual(["Soft", "Slate", "Pitch"]);
    expect(tags(view, "button").map(text).join(" ")).not.toMatch(/Light|Dark/);
    expect(checked.map(text)).toEqual(["Slate"]);
    press(view, "Pitch");
    expect(on.onLevel.mock.calls[0]![0]).toBe("pitch");
  });

  it.each(["light", "dark"] as const)("in %s there is no avatar to pick, and no heading for one", (mode) => {
    const { view } = menu({ look: { mode, level: "slate" } });
    expect([cls(view, "av-grid"), cls(view, "av-pick"), /avatar/i.test(text(view))]).toEqual([[], [], false]);
  });

  it("adds, renames, forgets and deletes, and says which one cannot be undone", () => {
    const { groups, on } = menu(), actions = tags(groups[1]!, "button");
    expect(actions.map(text)).toEqual(["Add profile", "Rename profile", "Forget profile", "Delete profile"]);
    expect(actions.map((b) => String(b.attrs.class).includes("danger"))).toEqual([false, false, false, true]);
    for (const b of actions) (b.attrs.onclick as () => void)();
    expect([on.onAdd, on.onRename, on.onForget, on.onDelete].map((f) => f.mock.calls.length)).toEqual([1, 1, 1, 1]);
  });

  it("every control is a menu item or one of a choice", () => {
    for (const b of tags(menu().view, "button")) expect(b.attrs.role, text(b)).toMatch(/^menuitem(radio)?$/);
  });
});

describe("arrow keys", () => {
  it("go to the next and the one before, round the ends; Home and End to the first and the last", () => {
    expect([menuStep("ArrowDown", 0, 5), menuStep("ArrowRight", 4, 5), menuStep("ArrowUp", 0, 5), menuStep("ArrowLeft", 3, 5), menuStep("Home", 3, 5), menuStep("End", 0, 5)]).toEqual([1, 0, 4, 2, 0, 4]);
    expect([menuStep("ArrowDown", -1, 5), menuStep("ArrowUp", -1, 5)]).toEqual([0, 4]); // from the chip itself
  });
  it("leave every other key alone, and an empty menu", () => {
    for (const key of ["Tab", "Enter", " ", "Escape", "a"]) expect(menuStep(key, 1, 5), key).toBeNull();
    expect(menuStep("ArrowDown", -1, 0)).toBeNull();
  });
});

describe("how it opens and closes (main.ts)", () => {
  const fn = mainSrc.slice(mainSrc.indexOf("function userMenu("), mainSrc.indexOf("// --- rename profile"));

  it("Escape closes it and gives the focus back, and is not passed on to the drawer around it", () => {
    expect(fn).toContain('if (e.key === "Escape") { e.preventDefault(); setOpen(false); trigger.focus(); return; }');
  });
  it("a click elsewhere closes it, and one on nothing in particular gives the focus back too; so does tabbing on", () => {
    expect(fn).toContain("if (!isOpen() || wrap.contains(e.target as Node)) return;\n    setOpen(false);\n    if (document.activeElement === document.body) trigger.focus({ preventScroll: true });");
    expect(fn).toContain('wrap.addEventListener("focusout", (e) => { if (isOpen() && e.relatedTarget && !wrap.contains(e.relatedTarget as Node)) setOpen(false); });');
  });
  it("what opens a dialog closes it first, with the focus on the chip, so the dialog hands the focus back there", () => {
    expect(fn).toContain("const leave = (run: () => void) => (): void => { setOpen(false); trigger.focus(); run(); };");
    for (const on of ["onAdd", "onRename", "onForget", "onDelete"]) expect(fn, on).toContain(`${on}: leave(() => `);
    expect(fn).toContain("onSwitch: (u) => leave(() => switchTo(u))(),");
  });
  it("a level shows at once and leaves it open", () => {
    expect(fn).toContain('if (!wrap.isConnected) { stop(); return; }\n    if (on.mode === mode) { check(".level-pick", "level", on.level); return; }'); // where it is, so the one pressed keeps the focus
    expect(fn).toContain("const onLevel = (id: DarkLevel, from: Element): void => theme.setLevel(id, from.getBoundingClientRect());");
  });
  it("so does a text size, checked where it is", () => {
    expect(fn).toContain('const onSize = (id: TextSize): void => { setTextSize(id, document.documentElement); check(".size-pick", "size", id); };');
    expect(fn).toContain("size: textSizeOf(document.documentElement),");
  });
  it("its button says what it is, not only whose: the name first, as it is seen; so does the menu", () => {
    expect(fn).toContain('class: "btn ghost menu-trigger", "aria-label": `${user.display_name}, profile menu`,');
    expect(fn).toContain('role: "menu", "aria-label": "Profile menu"');
  });
  it("the button in the top bar brings the levels, and takes them away, while the menu is open", () => {
    expect(fn).toContain('mode = on.mode;\n    list.querySelector(".menu-level")!.replaceChildren(...levelChoice<HTMLElement>(h, on, onLevel));');
    expect(css).toContain(".menu-level:empty { display: none; }"); // empty in Light, it takes no room
  });
  it("stands where style.css puts it: nothing is measured, so it is in its place also while the drawer is still on its way", () => {
    expect(rule(".menu-list")).toContain("position: absolute; left: 0; bottom: calc(100% + .4rem);");
    expect(fn).not.toMatch(/style\.|offsetWidth|"resize"/);
  });
});

describe("its shape (style.css)", () => {
  const rem = (s: string): number => Number(/([\d.]+)rem/.exec(s)![1]) * 15;

  it("is lower than it is wide beside a docked rail, with one other profile: it does not tower over the page", () => {
    const width = rem(/\.menu-list \{ width: ([\d.]+rem)/.exec(css)![1]!), row = rem(/min-height: ([\d.]+rem)/.exec(rule(".menu-profiles .menu-item, .menu-actions .menu-item"))![1]!);
    const height = 11 + 22 + 2 * row + 15 + 2 * row + 35 + 2 * 33 + 9; // the edge, the label, two profiles, a line, two rows of actions, the tray with its edges, the two settings and what is between them
    expect(height).toBeLessThan(width);
  });
  it("on the narrowest phones a large text puts an action on two lines, and nothing sticks out", () => {
    expect(css).toContain(".menu-actions .menu-item { line-height: 1.3; }");
    expect(css).not.toMatch(/\.menu-actions[^{}]*\{[^}]*nowrap/);
  });
  it("in the drawer it is as wide as the chip, with targets of 44px", () => {
    expect(rule(".menu-list")).toContain("width: 100%;");
    const touch = css.slice(css.lastIndexOf("@media (max-width: 720px), (pointer: coarse) {"));
    expect(touch).toMatch(/\.menu-item[^{}]*\{ min-height: 44px; \}/);
    expect(touch).toContain(".rail .rail-item, .level-pick, .layered .callout-go, .layered .disclosure > summary { min-height: 44px; }");
    expect(touch).toContain(".size-pick { min-height: 44px; }");
    expect(touch).toContain(".menu-profiles .menu-item, .menu-actions .menu-item { min-height: 44px; }"); // as exact as the rule that makes them lower elsewhere
  });
  it("puts the actions two by two, and lets a long list of profiles scroll by itself", () => {
    expect(rule(".menu-actions")).toContain("grid-template-columns: repeat(2, minmax(0, 1fr))");
    expect(rule(".menu-profiles")).toMatch(/max-height: min\(9\.6rem, 30vh\); overflow-y: auto;/);
    expect(css).toContain(".menu-list .menu-item:focus-visible { outline-offset: -2px; }"); // the ring is not cut off there
  });
  it("how it looks stands in a tray of its own at the foot: a tint under a line, both from edge to edge", () => {
    const tray = rule(".menu-display");
    expect(tray).toMatch(/display: grid; gap: [^;]+;.*border-top: 1px solid var\(--hair\); background: var\(--soft\);/);
    expect(rule(".menu-list")).toMatch(/--pad: [\d.]+rem; padding: var\(--pad\);/);
    expect(tray).toContain("margin: .6rem calc(-1 * var(--pad)) calc(-1 * var(--pad));"); // however much room the menu leaves at its edge
  });
  it.each(THEME_RULES)("%s: the names of the settings can be read on that tint", (_, tokens) => {
    for (const ink of ["muted", "text"]) expect(contrast(hex(tokens, ink), mix(hex(tokens, "off-bg"), 52, hex(tokens, "panel"))), ink).toBeGreaterThanOrEqual(4.5);
  });
  it("a setting has its name beside its choices, and over them where there is no room", () => {
    expect(rule(".menu-display .menu-group")).toContain("display: flex; flex-wrap: wrap;");
    expect(rule(".menu-display .level-row")).toContain("flex: 1 1 11rem; min-width: 0;");
  });
  it("is opaque, with an edge and a shadow, and never higher than the window", () => {
    const list = rule(".menu-list");
    expect(list).toContain("background: var(--panel)");
    expect(list).toContain("box-shadow: var(--pop-shadow)");
    expect(list).toMatch(/max-height: calc\(100dvh - var\(--bar\) - var\(--notice, 0px\) - 5rem\); overflow: hidden auto;/);
    expect(list).not.toMatch(/opacity|backdrop-filter/);
  });
});
