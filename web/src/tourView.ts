// Shows someone around the page that is open (tour.ts has the words): one part after the other, with a ring around it and a card beside it. The same for
// the offer on top of a page and for “Help”. It scrolls the page and does nothing else to it, and it has no way to another one: it ends with “Skip”,
// “Done” or Escape, or because the address changes. It is a dialog: what is behind it is out of reach, and the page is not drawn anew under it
// for a change made elsewhere (`inUse`, main.ts).
import { bold } from "./bold";
import type { MakeEl } from "./mccFix";
import { type Slice, TOUR_START, type TourEnd } from "./tour";
import { h, openSlip } from "./ui";

// --- where things stand -------------------------------------------------------------------------------------------------------
export interface Size { width: number; height: number }
export interface Box extends Size { left: number; top: number }
/** The window, and where the page begins to show in it: under the bar. */
export interface View extends Size { top: number }
/** Between a part and the card, and between the card and the edge of the window. */
export const GAP = 14;

const under = (on: Box): number => on.top + on.height + GAP;
const over = (on: Box, card: Size): number => on.top - GAP - card.height;

/** The card stands under the part it is about; over it, where there is no room; else at the foot of the window, on the lower end of a part that is too
 *  high for both. */
export function cardPlace(on: Box, card: Size, view: View): { left: number; top: number } {
  const first = view.top + GAP, last = view.height - GAP - card.height, fits = (top: number): boolean => top >= first && top <= last;
  const top = [under(on), over(on, card)].find(fits) ?? Math.max(first, last);
  return { left: Math.max(GAP, Math.min(on.left, view.width - GAP - card.width)), top };
}

/** How far the page has to scroll for a part: not at all while all of it can be seen with the card beside it, else until it stands right under the bar. */
export function scrollFor(on: Box, card: Size, view: View): number {
  const first = view.top + GAP, seen = on.top >= first && on.top + on.height + GAP <= view.height;
  return seen && (under(on) + card.height + GAP <= view.height || over(on, card) >= first) ? 0 : on.top - first;
}

// --- which parts there are ----------------------------------------------------------------------------------------------------
/** Drawn, and not in a fold that is closed. */
const seen = (el: HTMLElement): boolean => el.getClientRects().length > 0 && (typeof el.checkVisibility !== "function" || el.checkVisibility());
export function spotOf(page: ParentNode, s: Slice): HTMLElement | null {
  for (const where of s.at) for (const el of page.querySelectorAll<HTMLElement>(where)) if (seen(el)) return el;
  return null;
}
/** Those that the page has right now. */
export const partsOn = (page: ParentNode, slices: readonly Slice[]): Slice[] => slices.filter((s) => spotOf(page, s));

// --- the tour -----------------------------------------------------------------------------------------------------------------
const TITLE = "tour-title", TEXT = "tour-text", NOTE = "tour-note";

/** `bar`: what lies over the top of the page. `ended` is told once it has gone, however it went. Nothing happens where there is nothing to show. */
export function runTour(o: { page: HTMLElement; bar: Element; slices: readonly Slice[]; ended(how: TourEnd): void }): void {
  const parts = partsOn(o.page, o.slices);
  if (!parts.length) return;
  let at = 0, on: HTMLElement | null = null, how: TourEnd = "skipped", close = (): void => undefined;

  const count = h("p", { class: "tour-count" }), title = h("h3", { id: TITLE }), text = h("p", { id: TEXT }), note = h("p", { class: "tour-note", id: NOTE });
  const skip = h("button", { type: "button", class: "btn", onclick: () => close() }, "Skip"), go = h("button", { type: "button", class: "btn primary", autofocus: true, onclick: () => next() }, "Next");
  const ring = h("div", { class: "tour-ring", "aria-hidden": "true" });
  // the words are read out as they change; the focus stays on the button, so that it can be pressed again
  const card = h("div", { class: "tour-card" }, h("div", { role: "status" }, count, title, text, note), h("div", { class: "row end" }, skip, go));

  const tell = (): void => {
    const s = parts[at]!, last = at === parts.length - 1;
    if (last) how = "seen";
    count.textContent = `${at + 1} of ${parts.length}`;
    title.textContent = s.title; text.textContent = s.text;
    note.replaceChildren(...bold<HTMLElement>(h, s.note ?? "")); note.hidden = !s.note;
    skip.hidden = last; go.textContent = last ? "Done" : "Next";
  };
  const px = (el: HTMLElement, box: Partial<Box>): void => { for (const [side, n] of Object.entries(box)) el.style.setProperty(side, `${n}px`); };
  /** Puts the ring and the card where the part is now. `bring`: it is a new part, so the page scrolls to it first. */
  const place = (bring = false): void => {
    if (!on?.isConnected) on = spotOf(o.page, parts[at]!); // a part of the page was drawn anew
    const { width, height } = card.parentElement!.getBoundingClientRect(), view = { width, height, top: Math.max(0, o.bar.getBoundingClientRect().bottom) };
    const spot = (): Box => on?.getBoundingClientRect() ?? { left: GAP, top: view.top, width: 0, height: 0 };
    const by = bring && on ? scrollFor(spot(), card.getBoundingClientRect(), view) : 0;
    if (by) window.scrollBy(0, by);
    const r = spot(), room = 6, left = Math.max(4, r.left - room), right = Math.min(width - 4, r.left + r.width + room);
    ring.hidden = !on;
    px(ring, { left, top: r.top - room, width: right - left, height: r.height + 2 * room });
    px(card, cardPlace(r, card.getBoundingClientRect(), view));
  };
  const show = (n: number): void => { at = n; on = spotOf(o.page, parts[n]!); tell(); place(true); };
  const next = (): void => {
    const n = parts.findIndex((s, i) => i > at && spotOf(o.page, s)); // one that has gone meanwhile is passed over
    if (n > 0) show(n); else { how = "seen"; close(); }
  };

  const follow = (): void => place(), sizes = typeof ResizeObserver === "function" ? new ResizeObserver(follow) : null; // a part that comes late moves the others
  tell(); // before it opens, so that it opens with a name
  openSlip({ class: "tour layered", "aria-labelledby": TITLE, "aria-describedby": `${TEXT} ${NOTE}` }, (end) => { close = end; return card; }, () => {
    window.removeEventListener("scroll", follow, true); window.removeEventListener("resize", follow); sizes?.disconnect();
    o.ended(how);
  });
  card.before(ring);
  window.addEventListener("scroll", follow, true); window.addEventListener("resize", follow); sizes?.observe(o.page);
  show(0);
}

/** One quiet line over the page. */
export const tourOffer = <N>(h: MakeEl<N>, page: string, on: { start(): void; no(): void }): N => h("section", { class: "tour-offer", "aria-label": `Tour of ${page}` },
  h("p", null, h("strong", null, `First time on ${page}?`), " A short tour shows what is here. It is also under “Help”, for later."),
  h("div", { class: "row" },
    h("button", { type: "button", class: "btn sm outlined", onclick: on.start }, TOUR_START),
    h("button", { type: "button", class: "btn sm ghost", onclick: on.no }, "No thanks")));
