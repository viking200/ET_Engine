// What is wrong right now, said at the top of a page: one callout at most. Coral when the last update failed or found errors,
// amber for warnings. It names what was found and leads to System Health, which has everything with how to fix it. The card under
// the page (healthCard.ts) says how things stand in any case; this is only there while something is open. Pure: elements are made
// through the `h` passed in.
import { safeText } from "./api";
import { stableRef } from "./csvImport";
import { FAILED_LEAD, FAILED_TITLE, TRY_AGAIN } from "./failedUpdate";
import type { HealthReading } from "./healthCard";
import { type PlainCheck, plainCheck, plainConfigCheck } from "./healthText";
import { configFingerprint, dqFingerprint } from "./healthWarnings";
import type { MakeEl } from "./mccFix";
import type { ConfigCheck } from "./types";

export interface Finding { title: string; text: string; /** "" when only System Health says it. */ fix: string }
export interface Callout {
  tone: "late" | "due"; title: string; lead: string; findings: Finding[];
  /** What is open besides the findings named. */
  rest: string;
  action: string;
  /** It offers to work the figures out again, which may well be all that is needed. */
  retry: boolean;
  /** What hiding it remembers: the same findings stay hidden, anything new shows it again. Null: it cannot be hidden. */
  key: string | null;
}

/** Warnings named; errors all are, because figures may be wrong until each is fixed. */
export const WARNINGS_NAMED = 2;
const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;
const finding = (p: PlainCheck, fixed: boolean, subject = ""): Finding =>
  ({ title: subject ? `${subject}: ${p.title}` : p.title, text: safeText(fixed ? p.problems.join(" ") : p.problems[0] ?? ""), fix: fixed ? p.fixes.join(" ") : "" }); // a warning in one sentence, as on the card

/** How much is open: errors, and the warnings and setup checks not dismissed. An update that failed counts as one. */
export const openCount = (r: HealthReading, checks: readonly ConfigCheck[]): number =>
  Math.max(r.env?.run?.status === "FAILED" ? 1 : 0, (r.health?.failing.length ?? 0) + (r.health?.warnings.length ?? 0) + checks.length);

/** The same in words, for the link the number is on: what is wrong first, then what is only worth a look. "" when nothing is open. */
export function openWords(r: HealthReading, checks: readonly ConfigCheck[]): string {
  const errors = r.health?.failing.length ?? 0, warnings = (r.health?.warnings.length ?? 0) + checks.length;
  const found = [errors ? plural(errors, "error") : "", warnings ? plural(warnings, "warning") : ""].filter(Boolean).join(", ");
  return [r.env?.run?.status === "FAILED" ? "update failed" : "", found ? `${found} open` : ""].filter(Boolean).join(", ");
}

/** `checks`: the setup checks still open that the page does not name itself. Null when there is nothing to say. */
export function calloutFor(r: HealthReading, checks: readonly ConfigCheck[]): Callout | null {
  const run = r.env?.run, warnings = r.health?.warnings ?? [];
  if (run?.status === "FAILED") return { tone: "late", title: FAILED_TITLE, lead: FAILED_LEAD, findings: [], rest: "", action: "See what happened", retry: true, key: null };
  const open = warnings.length + checks.length;
  if (run && r.env!.dq_failed) return { tone: "late", title: "Some figures may be wrong. Check them before relying on them.", lead: "",
    findings: r.health!.failing.map((c) => finding(plainCheck(c), true)), rest: open ? `Also ${plural(open, "warning")} to review.` : "", action: "See all checks", retry: false, key: `run:${run.run_id}` };
  if (!open) return null;
  const all = [...warnings.map((w) => finding(plainCheck(w.check), false)), ...checks.map((c) => finding(plainConfigCheck(c), false, c.subject))];
  return { tone: "due", title: `${plural(open, "warning")} to review`, lead: "", findings: all.slice(0, WARNINGS_NAMED),
    rest: all.length > WARNINGS_NAMED ? `And ${all.length - WARNINGS_NAMED} more.` : "", action: "Review warnings", retry: false,
    key: `open:${stableRef([...warnings.map(dqFingerprint), ...checks.map(configFingerprint)].sort().join("\n"))}` };
}

export function calloutView<N>(h: MakeEl<N>, c: Callout, on: { open: () => void; hide: () => void; retry: (button: HTMLButtonElement) => void }): N {
  return h("section", { class: `callout tone-${c.tone}`, "aria-label": "System warnings", role: c.tone === "late" ? "alert" : undefined },
    h("span", { class: "callout-mark", "aria-hidden": "true" }, "!"),
    h("div", { class: "callout-body" },
      h("strong", { class: "callout-title" }, c.title),
      c.lead ? h("p", null, c.lead) : null,
      c.findings.length ? h("ul", null, c.findings.map((f) => h("li", null, h("strong", null, `${f.title}.`), h("span", { class: "callout-text" }, ` ${f.text}`),
        f.fix ? h("div", { class: "callout-fix" }, h("strong", null, "How to fix: "), f.fix) : null))) : null,
      c.rest ? h("p", null, c.rest) : null),
    // what may help comes first and is the solid one; what explains it stands beside it
    c.retry ? h("button", { type: "button", class: "btn sm callout-go", onclick: (e: Event) => on.retry(e.currentTarget as HTMLButtonElement) }, TRY_AGAIN) : null,
    h("button", { type: "button", class: `btn sm callout-go${c.retry ? " callout-more" : ""}`, onclick: on.open }, c.action),
    c.key ? h("button", { type: "button", class: "callout-hide", "aria-label": "Hide until something changes", title: "Hide until something changes", onclick: on.hide }, "×") : null);
}
