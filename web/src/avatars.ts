// The badge of a profile: the initials of its name. There is nothing to pick. Earlier versions had avatars to choose from and kept the
// pick in this browser; such a pick is never read any more, only removed. The look, with its halo, is in style.css. Pure (no DOM).
import { browserStore, type KeyValueStore } from "./dismissals";
/** The first letters of the first and the last word ("Test User" is TU, "personal" is P); a number or a sign counts only
 *  when there is nothing else ("Home 2026" is H). Whole characters, so an accent or an emoji is never cut in half. */
export function initials(name: string): string {
  const all = name.trim().split(/\s+/).filter(Boolean), lettered = all.filter((word) => /^\p{L}/u.test(word));
  const words = lettered.length ? lettered : all;
  const first = (word: string): string => {
    const [letter] = typeof Intl.Segmenter === "function" ? new Intl.Segmenter().segment(word) : [];
    return letter?.segment ?? [...word][0] ?? "";
  };
  const picked = words.length > 1 ? [words[0]!, words[words.length - 1]!] : words;
  return picked.map(first).join("").toUpperCase() || "?";
}

/** Where an earlier version kept the pick of a profile. */
export const avatarKey = (userId: string): string => `cc.avatar.${userId}`;
export const removeAvatar = (userId: string, store: KeyValueStore = browserStore): void => { store.removeItem(avatarKey(userId)); };

// accepts ui.h (whose child type is DOM-specific) and the plain test double alike
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Make = (tag: "span", attrs: Record<string, unknown> | null, ...kids: any[]) => unknown;

/** The badge. Decorative: the name always stands beside it, or on the button around it. */
export const avatarMark = <N>(mk: Make, name: string): N =>
  mk("span", { class: "avatar", "aria-hidden": "true" }, mk("span", { class: "av-text" }, initials(name))) as N;
