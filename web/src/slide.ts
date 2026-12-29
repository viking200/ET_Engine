// A place on the page whose content comes, changes and goes while everything below it glides to its new spot instead of
// jumping. The motion is a CSS transition of grid-template-rows and opacity (`.slide` in style.css), so where that is off
// (reduced motion) the change is immediate. Pure: the two elements are handed in.

export interface SlideOuter {
  isConnected: boolean;
  offsetHeight: number;
  classList: { toggle(name: string, on: boolean): unknown };
  style: { gridTemplateRows: string };
  getBoundingClientRect(): { height: number };
  getAnimations(): { finished: Promise<unknown> }[];
}
export interface SlideInner<N> { offsetHeight: number; replaceChildren(...nodes: N[]): void }

/** While nothing is shown (and as the last content fades out). */
export const SLIDE_CLOSED = "closed";

/** `inner` is the only child of `outer`. The result replaces what is shown, as `Element.replaceChildren` does. */
export function createSlide<N>(outer: SlideOuter, inner: SlideInner<N>): { replaceChildren(...nodes: N[]): void } {
  let latest = 0;
  outer.classList.toggle(SLIDE_CLOSED, true);
  return {
    replaceChildren(...nodes) {
      const turn = ++latest, empty = nodes.length === 0;
      const from = outer.isConnected ? outer.getBoundingClientRect().height : 0; // mid-way through an earlier change too
      if (!empty) inner.replaceChildren(...nodes); // what goes stays until the space has closed over it
      outer.classList.toggle(SLIDE_CLOSED, empty);
      const settle = (): void => {
        if (turn !== latest) return; // a newer change owns the space
        if (empty) inner.replaceChildren();
        outer.style.gridTemplateRows = ""; // back to the height of the content, which may rewrap
      };
      const to = empty || !outer.isConnected ? 0 : inner.offsetHeight;
      if (!outer.isConnected || from === to) { settle(); return; }
      outer.style.gridTemplateRows = `${from}px`;
      void outer.offsetHeight; // read, so the transition starts from here
      outer.style.gridTemplateRows = `${to}px`;
      void Promise.allSettled(outer.getAnimations().map((a) => a.finished)).then(settle);
    },
  };
}
