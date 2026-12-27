// The dropdowns of Transactions, Rewards and Budget Plotter are real <select> elements whose list style.css draws (`appearance: base-select`, where the
// browser has it; the browser's own list elsewhere). Drawn so, an arrow key on a closed one opens the list. Before, it
// stepped to the next choice, which is how one goes through the sort orders without opening anything: this keeps that.

/** The next choice that can be picked in one direction, or -1. */
export function stepOption(disabled: readonly boolean[], from: number, step: 1 | -1): number {
  for (let i = from + step; i >= 0 && i < disabled.length; i += step) if (!disabled[i]) return i;
  return -1;
}

/** One listener for every select in `root`, those added later included. */
export function keepArrowStep(root: HTMLElement): void {
  if (!CSS.supports("appearance", "base-select")) return; // the browser still does it
  root.addEventListener("keydown", (e) => {
    const el = e.target;
    if (!(el instanceof HTMLSelectElement) || el.matches(":open") || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const to = stepOption([...el.options].map((o) => o.disabled || (o.parentElement as HTMLOptGroupElement).disabled === true), el.selectedIndex, e.key === "ArrowDown" ? 1 : -1);
    if (to < 0) return;
    el.selectedIndex = to;
    for (const type of ["input", "change"]) el.dispatchEvent(new Event(type, { bubbles: true }));
  });
}

const LIST_FRAME = 20; // px a list takes besides its choices: its padding and edge, and 4 to its box and to the window's edge

/** How far the page has to scroll for a list that opens under its box to be seen whole: 0 when it is, or when it opened above.
 *  `list`: from its first choice to its last, whether or not all of it shows. */
export const missingRoom = (box: { top: number; bottom: number }, list: { top: number; height: number }, windowHeight: number): number =>
  (list.top < box.top ? 0 : Math.max(0, Math.ceil(box.bottom + list.height + LIST_FRAME - windowHeight)));

/** For lists that style.css keeps from opening upwards over what is above them: when there is too little room below as well,
 *  the page scrolls by what is missing. It waits for the button to be released, so that no choice slides under it. By then the
 *  browser may have moved the page a little by itself, and the button comes up over something else: it goes by the box that was
 *  pressed, not by where the click ended. */
export function keepListWhole(root: HTMLElement, selector: string): void {
  if (!CSS.supports("appearance", "base-select")) return; // the browser places its own list
  const makeRoom = (el: HTMLSelectElement): void => { requestAnimationFrame(() => {
    if (!el.isConnected || !el.matches(":open") || !el.options.length) return;
    const first = el.options[0]!.getBoundingClientRect(), last = el.options[el.options.length - 1]!.getBoundingClientRect();
    const top = missingRoom(el.getBoundingClientRect(), { top: first.top, height: last.bottom - first.top }, window.innerHeight);
    if (top) window.scrollBy({ top, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }); };
  const box = (e: Event) => (e.target as Element).closest<HTMLSelectElement>(selector);
  root.addEventListener("mousedown", (e) => { const el = box(e); if (el) window.addEventListener("mouseup", () => makeRoom(el), { once: true }); });
  root.addEventListener("keydown", (e) => { const el = box(e); if (el) makeRoom(el); });
}
