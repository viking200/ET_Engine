// Plain-language action toasts. Pure (no DOM). A toast acknowledges what the user did; data-quality and config
// detail (check names such as UNMAPPED_MERCHANT_RATE, bps rates/thresholds, row counts) lives in System Health only.
import type { RunPayload } from "./types";

export type ToastKind = "ok" | "warn" | "error" | "info";
export interface ToastSpec { kind: ToastKind; title: string; lines: string[]; ms?: number }

export const SEE_HEALTH = "Details are in System Health.";

/** "The purchase of ₹1,000.00" + "deleted" -> "The purchase of ₹1,000.00 is deleted successfully." */
export function done(subject: string, verb: string): string {
  return `${subject} is ${verb} successfully.`;
}

/** Toast for a write and the pipeline run it triggered. `what` is the plain acknowledgement (see done()). */
export function runToast(run: Pick<RunPayload, "status"> | null | undefined, what: string): ToastSpec {
  switch (run?.status) {
    case "DQ_FAILED": return { kind: "warn", title: what, lines: [`Some of your data needs a look. ${SEE_HEALTH}`], ms: 8000 };
    case "FAILED": return { kind: "error", title: "Your change could not be processed.", lines: [SEE_HEALTH], ms: 10000 };
    default: return { kind: "ok", title: what, lines: [] };  // SUCCESS, WARN (warnings are routine: System Health)
  }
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
