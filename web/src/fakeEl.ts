// Test helper (no DOM in the tests): a stand-in for ui.h that keeps tags, attributes and children (flattening one
// level, as h does), plus ways to look inside what was made and to press its buttons.
export interface El { tag: string; attrs: Record<string, unknown>; kids: (El | string)[] }

export const h = (tag: string, attrs: Record<string, unknown> | null, ...kids: unknown[]): El =>
  ({ tag, attrs: attrs ?? {}, kids: (kids.flat() as (El | string | null | undefined)[]).filter((k): k is El | string => k != null) });

export const all = (n: El, is: (x: El) => boolean): El[] =>
  [...(is(n) ? [n] : []), ...n.kids.flatMap((k) => (typeof k === "string" ? [] : all(k, is)))];

export const tags = (n: El, tag: string): El[] => all(n, (x) => x.tag === tag);

export const text = (n: El | string): string => (typeof n === "string" ? n : n.kids.map(text).join(""));

/** Clicks the button whose text is `label`. */
export function press(n: El, label: string): void {
  const b = tags(n, "button").find((x) => text(x) === label);
  if (!b) throw new Error(`no button “${label}”`);
  (b.attrs.onclick as (e: unknown) => void)({ currentTarget: b });
}
