// The rows and controls of System Health, made through the `h` passed in, so they render in tests without a DOM.
import { safeText } from "./api";
import { canDismissAll, DISMISSED_LOG_LABEL } from "./dismissals";
import { type PlainCheck, SEVERITY_LABEL } from "./healthText";
import type { MakeEl } from "./mccFix";
import type { DqResult } from "./types";

let findings = 0;
/** One finding: what it is, how serious, what is wrong and how to fix it, with any one-click offers after that. Only
 *  a warning gets a Dismiss button (`onDismiss`), and nothing is asked first: it hides the row until it changes. Every one of them is called
 *  that, and of what it is, is in its description: by its name the focus is found again once one has gone (pageKeep.ts). */
export function findingRow<N>(h: MakeEl<N>, p: PlainCheck, severity: string,
  o: { subject?: string; offers?: N | null; onDismiss?: (button: HTMLButtonElement) => void } = {}): N {
  const { onDismiss } = o, title = `finding-${++findings}`;
  const tone = severity === "ERROR" ? "late" : "due";
  return h("li", { class: `check-item tone-${tone}` },
    h("div", { class: "row between wrap" },
      h("strong", { id: title }, o.subject ? `${o.subject}: ${p.title}` : p.title),
      h("div", { class: "row" },
        h("span", { class: `badge tone-badge tone-${tone}` }, SEVERITY_LABEL[severity as DqResult["severity"]] ?? "Warning"),
        onDismiss ? h("button", { type: "button", class: "btn sm ghost dismiss", "aria-describedby": title, onclick: (e: Event) => onDismiss(e.currentTarget as HTMLButtonElement) }, "Dismiss") : null)),
    p.problems.map((text) => h("p", null, safeText(text))),
    p.fixes.map((fix) => h("p", { class: "how-to-fix" }, h("strong", null, "How to fix: "), fix)),
    o.offers ?? null);
}

/** The check whose rows the Quarantine view lists. */
export const QUARANTINE_CHECK = "BRONZE_QUARANTINE";

/** Under that warning: a quiet link to the rows themselves. The page header's "Open Quarantine" stays the one button. */
export const quarantineOffer = <N>(h: MakeEl<N>, href: string): N =>
  h("p", { class: "how-to-fix" }, h("a", { href, class: "text-link" }, "See the rows in Quarantine"));

export interface Described { heading: string; text: string }

/** The two controls every section has, built by this one function: Dismiss all (only with 2+ active warnings; the
 *  caller asks before doing it) and a read-only log of what was dismissed. The log carries no buttons: it is for
 *  looking, not restoring. `title`: the id of the section's heading, which says what "all" is. */
export function dismissalControls<N, T>(h: MakeEl<N>, o: {
  activeCount: number; log: readonly T[]; describe: (item: T) => Described; onDismissAll: (button: HTMLButtonElement) => void; title?: string;
}): { dismissAll: N | null; log: N | null } {
  const dismissAll = canDismissAll(o.activeCount)
    ? h("button", { type: "button", class: "btn sm ghost dismiss-all", "aria-describedby": o.title, onclick: (e: Event) => o.onDismissAll(e.currentTarget as HTMLButtonElement) }, "Dismiss all")
    : null;
  const log = o.log.length
    ? h("details", { class: "disclosure dismissed-log" },
      h("summary", null, `${DISMISSED_LOG_LABEL} (${o.log.length})`),
      h("div", { class: "disclosure-body" },
        h("ul", { class: "plain-list" }, o.log.map((item) => {
          const d = o.describe(item);
          return h("li", null, h("strong", null, d.heading), ` ${d.text}`);
        }))))
    : null;
  return { dismissAll, log };
}
