// What the menu of the profile chip holds, in two parts. First whose it is: the profiles, and what can be done with the one that is on. Then,
// under a line, how it looks: how dark Dark is (in Dark only: Light has nothing of it) and how large the text is (textSize.ts), for
// every profile and in every window. Light or Dark is not decided here: that is the button in the top bar, and only that. Kept low on purpose
// (it opens upwards, over the navigation and the edge of the page): each setting is one row, and a long list of profiles scrolls by itself.
// Pure: elements are made through the `mk` passed in; main.ts opens and closes it and does what is picked.
import { avatarMark } from "./avatars";
import { type TextSize, textSizeChoice } from "./textSize";
import { type DarkLevel, levelChoice, type Look } from "./themes";
import type { User } from "./types";

// accepts ui.h (whose child type is DOM-specific) and the plain test double alike
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Make = (tag: "span" | "button" | "div" | "p" | "strong", attrs: Record<string, unknown> | null, ...kids: any[]) => unknown;

export interface ProfileMenu {
  user: User; others: readonly User[];
  look: Look;
  size: TextSize;
  /** These two show at once and leave the menu open, to try another. */
  onLevel(id: DarkLevel, from: Element): void; onSize(id: TextSize): void;
  /** These close it first. */
  onSwitch(u: User): void; onAdd(): void; onRename(): void; onForget(): void; onDelete(): void;
}

export function profileMenu<N>(mk: Make, o: ProfileMenu): N[] {
  const mark = (u: User): N => avatarMark(mk, u.display_name);
  const label = (text: string): unknown => mk("div", { class: "menu-label", "aria-hidden": "true" }, text); // the group has the name
  const act = (text: string, run: () => void, cls = ""): unknown => mk("button", { type: "button", class: `menu-item${cls}`, role: "menuitem", onclick: run }, text);
  return [
    mk("div", { class: "menu-group", role: "group", "aria-label": "Profiles" }, label("Profiles"),
      mk("div", { class: "menu-profiles" },
        mk("div", { class: "menu-item menu-profile current", "aria-current": "true" }, mark(o.user),
          mk("span", { class: "menu-who" }, o.user.display_name), mk("span", { class: "menu-tick", "aria-hidden": "true" }, "✓")),
        ...o.others.map((u) => mk("button", { type: "button", class: "menu-item menu-profile", role: "menuitem", onclick: () => o.onSwitch(u) }, mark(u), mk("span", { class: "menu-who" }, u.display_name))))),
    mk("div", { class: "menu-group menu-actions", role: "group", "aria-label": "Profile actions" },
      act("Add profile", o.onAdd), act("Rename profile", o.onRename), act("Forget profile", o.onForget), act("Delete profile", o.onDelete, " danger")),
    mk("div", { class: "menu-display" },
      mk("div", { class: "menu-level" }, ...levelChoice<N>(mk, o.look, o.onLevel)), // empty in Light; main.ts fills it anew when the mode changes
      textSizeChoice<N>(mk, o.size, o.onSize)),
  ] as N[];
}

/** Where an arrow key, Home or End goes among the `count` controls of the menu, from the one at `at`; null for any other key. */
export function menuStep(key: string, at: number, count: number): number | null {
  if (count < 1) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowDown" || key === "ArrowRight") return (at + 1) % count;
  if (key === "ArrowUp" || key === "ArrowLeft") return (Math.max(at, 0) - 1 + count) % count;
  return null;
}
