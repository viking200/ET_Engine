// What someone was doing on a page that is drawn anew under their hands (after a save, say): which control they were on, and what they
// had folded open. The new page has other elements, so both are found again by what they are called. The matching is pure; the rest
// touches only the two pages it is given.

/** Where the one at `at` of `before` is in `after`: the one of the same name with as many of that name before it. The last of that name
 *  when there are fewer now; -1 when there is none. */
export function sameOne(before: readonly string[], at: number, after: readonly string[]): number {
  const name = before[at];
  if (name === undefined) return -1;
  const nth = before.slice(0, at).filter((n) => n === name).length, places = after.flatMap((n, i) => (n === name ? [i] : []));
  return places[Math.min(nth, places.length - 1)] ?? -1;
}

const CONTROLS = "a[href], button, input, select, textarea, summary, [tabindex]";
/** Numbers are left out: "Show 3 older statements" is still the same when there are 4. */
const words = (e: Element): string => (e.getAttribute("aria-label") ?? e.textContent ?? "").replace(/\d+/g, "#").trim();
const controlName = (e: Element): string => (e.matches("input, select, textarea") ? `${e.tagName} ${e.getAttribute("name") ?? e.id}` : `${e.tagName} ${words(e)}`);
/** A fold whose words come and go with what is in it ("…, 1 overdue") has a name of its own for this (`data-keep`). */
const foldName = (e: Element): string => e.getAttribute("data-keep") ?? words(e.querySelector("summary") ?? e);

/** The same control of `now` as `on` was of `old`, or null. */
export function sameControl(old: ParentNode, on: Element | null, now: ParentNode): HTMLElement | null {
  const before = [...old.querySelectorAll(CONTROLS)], after = [...now.querySelectorAll<HTMLElement>(CONTROLS)], at = on ? before.indexOf(on) : -1;
  return after[sameOne(before.map(controlName), at, after.map(controlName))] ?? null;
}

/** What is folded open on `old` is so on `now`, and what is closed is closed. Before `now` is on the page, so nothing is seen to move. */
export function keepFolds(old: ParentNode, now: ParentNode): void {
  const before = [...old.querySelectorAll("details")], after = [...now.querySelectorAll("details")], names = after.map(foldName);
  const was = before.map(foldName);
  before.forEach((d, i) => { const same = after[sameOne(was, i, names)]; if (same) same.open = d.open; });
}
