// What is said, and what can be done, while the last update of the figures has failed. An update first clears the statements and rewards
// it is about to work out anew (silver.py), so after one that failed they may be whole, older than the entries or gone, and nothing tells
// which: what is said here is true of all three. What was saved before stays on the server, and the next update that works brings
// everything back. One place for all of it, so that the callout, the card, System Health and the pages cannot say different things. No DOM.
import { SEE_HEALTH, type ToastKind } from "./actionToast";
import { ApiError } from "./api";

/** A run that is still open was cut off half way: the server answers between runs only (budget_advisor.py and notify.ts go by the same). */
export const updateFailed = (run: { status: string | null } | null | undefined): boolean => run?.status === "FAILED" || run?.status === "RUNNING";

/** The run a request set off failed: it comes back as HTTP 500 with the run itself. Any other failure is the server's or the line's. */
export const isFailedRun = (e: unknown): boolean => e instanceof ApiError && e.status === 500 && updateFailed(e.body as { status: string | null } | null);

export const TRY_AGAIN = "Try again";
export const FAILED_TITLE = "Your figures could not be updated.";
export const FAILED_LEAD = "Statements and rewards may be missing or out of date until an update works. Nothing you saved before is lost.";
/** On the card under a page; the callout above it has said the rest. */
export const FAILED_CARD = `${FAILED_TITLE} They may be missing or out of date.`;

/** In the place of what is missing, where a page would else say that there is nothing yet. The button is in the callout above the page. */
const missing = (what: string, cannot = "shown"): string => `Your ${what} cannot be ${cannot}, because the last update failed. Press “${TRY_AGAIN}” above.`;
export const NO_STATEMENTS = missing("statements"), NO_REWARDS = missing("rewards"), NO_TRANSACTIONS = missing("transactions", "listed");
/** The same in a list to choose from. */
export const NO_PURCHASES = "Your purchases cannot be listed until an update works.";

/** Drawing the page anew would take what is being typed on it along. */
export const retryDiscards = {
  title: "Discard unsaved changes?",
  body: "You have edits on this page that are not saved. Trying again draws the page anew, which throws them away. Saving them tries again as well.",
  confirm: "Discard and try again",
};

export interface RetryUi { toast(kind: ToastKind, title: string, lines?: string[]): void; refresh(): Promise<void> }

/** Works all figures out again from what is saved, as every save does, and says how it went. No answer at all is for the caller to say. */
export async function tryAgain(api: { runPipeline(userId: string): Promise<{ status: string | null }> }, userId: string, ui: RetryUi): Promise<void> {
  let failed: boolean;
  try { failed = updateFailed(await api.runPipeline(userId)); } catch (e) { if (!isFailedRun(e)) throw e; failed = true; }
  if (failed) ui.toast("error", "The update failed again.", [SEE_HEALTH]); else ui.toast("ok", "Your figures are up to date again.");
  await ui.refresh();
}
