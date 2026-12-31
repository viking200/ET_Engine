// The Help dialog (help.ts has the words), about the page that is open and no other: the way to its tour, then its questions, folded so that they can be
// looked over. It remembers nothing and leads to no other page. Pure: elements are made through the `h` passed in, and what is around it (the drawer, the
// dialog, the tour) is handed in by main.ts.
import { bold } from "./bold";
import type { Topic } from "./help";
import type { MakeEl } from "./mccFix";
import { TOUR_START } from "./tour";

/** The heading of the dialog, which names it. */
export const HELP_TITLE = "help-title";

/** `tour`: starts the tour; null while the page has nothing to show. */
export interface HelpActions { close(): void; tour: (() => void) | null }

const folds = <N>(h: MakeEl<N>, topics: readonly Topic[]): N[] => topics.map((t) =>
  h("details", { class: "disclosure" }, h("summary", null, t.title), h("div", { class: "disclosure-body" }, t.text.map((p) => h("p", null, bold(h, p))))));

/** `page`: what the app calls the page that is open; `topics`: the questions of that page. */
export function helpView<N>(h: MakeEl<N>, page: string, topics: readonly Topic[], on: HelpActions): N {
  return h("div", { class: "help-card" },
    h("div", { class: "slip-head" },
      h("div", { class: "slip-title" }, h("h3", { id: HELP_TITLE }, "Help")),
      h("button", { type: "button", class: "btn ghost slip-close", "aria-label": "Close", onclick: on.close }, "×")),
    h("div", { class: "help-body" },
      h("div", { class: "help-tour" },
        h("div", null,
          h("h4", null, h("span", { class: "help-kicker" }, "This page", h("span", { class: "help-colon" }, ": ")), page), // read as “This page: Overview”
          h("p", null, on.tour ? "A short tour shows what is here, one part at a time." : "There is nothing to show here yet.")),
        on.tour ? h("button", { type: "button", class: "btn primary", onclick: on.tour }, TOUR_START) : null),
      h("h4", { class: "help-kicker" }, `Questions about ${page}`),
      h("div", { class: "help-topics" }, folds(h, topics))));
}

/** What Help needs of the app around it. */
export interface HelpDeps<N> {
  h: MakeEl<N>;
  page(): string;
  /** The questions of that page. */
  topics(): readonly Topic[];
  canTour(): boolean;
  /** The drawer that the Help button may be in. It goes first: then the focus is on the button that opens it, and comes back there. */
  closeDrawer(): void;
  /** Shows a dialog. `closed` is told once it has gone, and with it what kept the page out of reach. */
  open(build: (close: () => void) => N, closed: () => void): void;
  startTour(): void;
}

/** Opens Help. The tour starts once the dialog has closed, and not before: it is about the page, which is behind it. */
export function openHelp<N>(d: HelpDeps<N>): void {
  let tour = false;
  d.closeDrawer();
  d.open((close) => helpView(d.h, d.page(), d.topics(), { close, tour: d.canTour() ? () => { tour = true; close(); } : null }), () => { if (tour) d.startTour(); });
}
