// The dropdowns of Transactions and Rewards are real <select> elements whose list style.css draws (`appearance: base-select`, where the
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
