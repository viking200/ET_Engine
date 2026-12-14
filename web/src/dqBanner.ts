// When the red "Data-quality check FAILED" banner shows. Pure: main.ts re-evaluates it from the latest run after
// every write (import, delete, payment...) and on every navigation, so it always describes the latest run.
import type { DqResult, Envelope } from "./types";

/** Shown while the latest run is DQ_FAILED, unless the user dismissed (×) that very run. A later run that fails
 *  again shows it again; a later run that passes hides it. */
export function showDqBanner(env: Pick<Envelope<DqResult>, "run" | "dq_failed"> | null, dismissedRunId: string | null): boolean {
  return !!env?.run && env.dq_failed && env.run.run_id !== dismissedRunId;
}
