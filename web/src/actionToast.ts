// Plain-language action toasts. Pure (no DOM). A toast acknowledges what the user did; data-quality and config
// detail (check names such as UNMAPPED_MERCHANT_RATE, bps rates/thresholds, row counts) lives in System Health only.
import type { RunPayload } from "./types";

/** `removed` is a success too: something is gone, as asked. */
export type ToastKind = "ok" | "removed" | "warn" | "error" | "info";
export interface ToastSpec { kind: ToastKind; title: string; lines: string[]; ms?: number }

export const SEE_HEALTH = "Details are in System Health.";

/** "The purchase of ₹1,000.00" + "deleted" -> "The purchase of ₹1,000.00 is deleted successfully." */
export function done(subject: string, verb: string): string {
  return `${subject} is ${verb} successfully.`;
}

/** Whether `done()` was about a removal. A quoted name before the verb cannot pass for one. */
const isRemoval = (what: string): boolean => / is (deleted|removed)\b[^“”]* successfully\.$/.test(what);

/** Toast for a write and the pipeline run it triggered. `what` is the plain acknowledgement (see done()). */
export function runToast(run: Pick<RunPayload, "status"> | null | undefined, what: string): ToastSpec {
  switch (run?.status) {
    case "FAILED": return { kind: "error", title: "Your change could not be processed.", lines: [SEE_HEALTH], ms: 10000 };
    // SUCCESS, WARN (routine: System Health) and DQ_FAILED (the page banner carries that warning; one, not two)
    default: return { kind: isRemoval(what) ? "removed" : "ok", title: what, lines: [] };
  }
}

/** The toast for a run that failed, else null: a write that went through is acknowledged by what the page then
 *  shows (a receipt, say), so a second toast for it would only repeat that. */
export function failureToast(run: Pick<RunPayload, "status"> | null | undefined): ToastSpec | null {
  const t = runToast(run, "");
  return t.kind === "error" ? t : null;
}

/** An extra remark about a write (kept, not deleted; settings worth a look). */
export type ToastNote = Pick<ToastSpec, "kind" | "lines" | "ms">;

/** Only one banner shows at a time, so a remark about a write travels with its acknowledgement instead of in a
 *  second banner the acknowledgement would replace. A flagged or failed run keeps its own kind and text too. */
export function withNote(t: ToastSpec, note?: ToastNote | null): ToastSpec {
  if (!note) return t;
  const ms = Math.max(t.ms ?? 0, note.ms ?? 0);
  return { ...t, kind: t.kind === "ok" ? note.kind : t.kind, lines: [...note.lines, ...t.lines], ...(ms ? { ms } : {}) };
}

/** After a config save that raised lint warnings: one plain line, never the raw warnings. */
export function lintToast(count: number): ToastSpec | null {
  return count > 0 ? { kind: "info", title: "Worth a quick check", lines: [`Some settings may not match this item's name. ${SEE_HEALTH}`], ms: 7000 } : null;
}

const TECH = /\b[A-Z]{2,}(?:_[A-Z]+)+\b|\bbps\b|reward_rate|_id\b|\[WARN\]|\[ERROR\]/i;
/** True when text carries internal diagnostics (check codes, bps, field/ids) that must not reach a toast. */
export function looksTechnical(text: string): boolean {
  return TECH.test(text);
}
