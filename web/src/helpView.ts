// The Help dialog (help.ts has the words): short answers about the page it was opened on, folded so that they can be looked over, then where each
// thing in the app is found. It remembers nothing: there is nothing to dismiss, so nothing can come back. Pure: elements are made through the `h`
// passed in, and what is around it (the drawer, the dialog, the pages) is handed in by main.ts.
import { type HelpEntry, type HelpTarget, INDEX, PROFILE_TOPICS, type Topic, TOPICS } from "./help";
import { type ClickLike, isModifiedClick } from "./homeGuard";
import type { MakeEl } from "./mccFix";

/** The heading of the dialog, which names it. */
export const HELP_TITLE = "help-title";
/** What the two entries without a page stand under. */
export const PROFILE_MENU = "Profile menu";

export interface HelpActions { close(): void; pick(to: HelpTarget): void }

const folds = <N>(h: MakeEl<N>, topics: readonly Topic[]): N[] => topics.map((t) =>
  h("details", { class: "disclosure" }, h("summary", null, t.title), h("div", { class: "disclosure-body" }, t.text.map((p) => h("p", null, p)))));

/** One entry. A page is a real link, so that it can be opened beside this one; the whole row can be pressed (style.css). */
const entryRow = <N>(h: MakeEl<N>, { want, at, to }: HelpEntry, on: HelpActions): N => h("li", { class: "help-row" },
  "page" in to
    ? h("a", { class: "help-go", href: `#/${to.page}`, onclick: (e: ClickLike) => { if (isModifiedClick(e)) return; e.preventDefault(); on.pick(to); } }, want)
    : h("button", { type: "button", class: "help-go", onclick: () => on.pick(to) }, want),
  h("span", { class: "help-at" }, at));

/** `route`: the page that is open. `names`: what the app calls each page. */
export function helpView<N>(h: MakeEl<N>, route: string, names: Readonly<Record<string, string>>, on: HelpActions): N {
  const places = new Map<string, HelpEntry[]>();
  for (const e of INDEX) { const place = "page" in e.to ? names[e.to.page]! : PROFILE_MENU; places.set(place, [...(places.get(place) ?? []), e]); }
  return h("div", { class: "help-card" },
    h("div", { class: "slip-head" },
      h("div", { class: "slip-title" }, h("h3", { id: HELP_TITLE }, `Help: ${names[route]}`)),
      h("button", { type: "button", class: "btn ghost slip-close", "aria-label": "Close", onclick: on.close }, "×")),
    h("div", { class: "help-body" },
      folds(h, TOPICS[route] ?? []),
      h("h4", null, "Your profile"), folds(h, PROFILE_TOPICS),
      h("h4", null, "Where do I find…?"),
      [...places].flatMap(([place, entries]) => [h("h5", null, place), h("ul", null, entries.map((e) => entryRow(h, e, on)))])));
}

/** What Help needs of the app around it. */
export interface HelpDeps<N> {
  h: MakeEl<N>;
  route(): string;
  names: Readonly<Record<string, string>>;
  /** The drawer that the Help button may be in. It goes first: then the focus is on the button that opens it, and comes back there. */
  closeDrawer(): void;
  /** Shows a dialog. `closed` is told once it has gone, and with it what kept the page out of reach. */
  open(build: (close: () => void) => N, closed: () => void): void;
  goTo(page: string): void;
  openMenu(spot: "size" | "profile"): void;
}

/** Opens Help. What is picked in it is gone to once the dialog has closed, and not before: while a dialog is open nobody is asked about unsaved
 *  edits, so the way there would end without a word (createLeaveGuard), and on a page without any it would change behind the dialog. */
export function openHelp<N>(d: HelpDeps<N>): void {
  let picked: HelpTarget | null = null;
  d.closeDrawer();
  d.open((close) => helpView(d.h, d.route(), d.names, { close, pick: (to) => { picked = to; close(); } }), () => {
    if (!picked) return;
    if ("page" in picked) d.goTo(picked.page); else d.openMenu(picked.menu);
  });
}
