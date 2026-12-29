// How the checks on the data stand: one reading of them per drawing of a page, and the System Health card that every page
// shows of it. On Setup the card stands beside the coverage; on the other pages the shell puts it under the content (main.ts).
// Pure: elements are made through the `h` passed in and requests go through `source`, so all of this runs in tests.
import { safeText } from "./api";
import type { Tone } from "./cycleView";
import { FAILED_CARD, updateFailed } from "./failedUpdate";
import { localDateTime, plainCheck } from "./healthText";
import { type DqWarning, dqWarnings, latestUpdate, MCC_CHECK, runBadge } from "./healthWarnings";
import type { MakeEl } from "./mccFix";
import type { ConfigCheck, DqResult, Envelope, MccMismatch } from "./types";

/** The latest update and its warnings not dismissed, counted as System Health counts them. */
export interface Health { run: Envelope<DqResult>["run"]; failing: readonly DqResult[]; warnings: readonly DqWarning[] }

export interface HealthReading {
  /** The latest update as the server has it, but that one that was cut off has failed like any other; null when it could not be read,
   *  and `error` is why. */
  env: Envelope<DqResult> | null;
  error: unknown;
  /** The same for the card; null with `env`. */
  health: Health | null;
  /** Settings that look inconsistent, dismissed ones too. None when they could not be read: they are only a remark. */
  checks: ConfigCheck[];
}

export interface HealthSource {
  dqResults(userId: string): Promise<Envelope<DqResult>>;
  mccMismatches(userId: string): Promise<MccMismatch[]>;
  configChecks(userId: string): Promise<ConfigCheck[]>;
}

/** One reading for everything that is drawn together: the callout above the page, the card, Setup's coverage and System Health
 *  itself. Each drawing of a page has a feed of its own; all in it get the same reading, also while it is still on its way. */
export function createHealthFeed(source: HealthSource) {
  let now: { userId: string; reading: Promise<HealthReading> } | null = null;
  async function latest(userId: string): Promise<Omit<HealthReading, "checks">> {
    try {
      const said = await source.dqResults(userId), env = said.run && updateFailed(said.run) ? { ...said, run: { ...said.run, status: "FAILED" } } : said;
      // the purchases behind the MCC warning only tell one that was dismissed from a new one, so they are asked for only then
      const compare = env.warnings.some((w) => w.check_name === MCC_CHECK) && latestUpdate.log(userId).length > 0;
      const mismatches = compare ? await source.mccMismatches(userId).catch(() => [] as MccMismatch[]) : [];
      return { env, error: null, health: { run: env.run, failing: env.failing_checks, warnings: latestUpdate.active(userId, dqWarnings(env.warnings, mismatches)) } };
    } catch (error) { return { env: null, error, health: null }; }
  }
  return {
    read(userId: string): Promise<HealthReading> {
      if (now?.userId !== userId) {
        const reading = Promise.all([latest(userId), source.configChecks(userId).catch(() => [] as ConfigCheck[])]).then(([update, checks]) => ({ ...update, checks }));
        now = { userId, reading };
      }
      return now.reading;
    },
  };
}

const HEALTH_TONE: Record<string, Tone> = { success: "clear", warn: "due", running: "now" };
/** The colour of a badge of `runBadge`. */
export const badgeTone = (kind: string): Tone => HEALTH_TONE[kind] ?? "late";
/** When the last update was; one that failed has updated nothing. */
export const updatedAt = (run: NonNullable<Health["run"]>): string => `${run.status === "FAILED" ? "Last tried" : "Updated"} ${localDateTime(run.finished_at ?? run.started_at)}`;
/** Findings named on the card; the page behind its button has all of them, with how to fix each. */
export const FOUND_SHOWN = 2;

/** `health` is null when it could not be read. `others`: setup checks still open that the page does not name itself. */
export function healthCard<N>(h: MakeEl<N>, health: Health | null, others: number, open: () => void): N {
  const run = health?.run ?? null, status = run ? runBadge(run.status, health!.warnings.length) : null;
  const tone: Tone = status ? badgeTone(status.kind) : "", found = [...(health?.failing ?? []), ...(health?.warnings ?? []).map((w) => w.check)].map(plainCheck);
  const line = !health ? "The latest checks could not be read. Open System Health to try again."
    : !run ? "Nothing to check yet. Add a transaction and the checks run by themselves."
      : run.status === "FAILED" ? FAILED_CARD
        : found.length ? null : run.status === "SUCCESS" ? "Every check on your data passed." : "No active warnings.";
  return h("section", { class: `panel health-card${tone ? ` tone-${tone}` : ""}` },
    h("div", { class: "health-body" },
      h("div", { class: "health-head" }, h("h2", null, "System Health"), status ? h("span", { class: `badge tone-badge${tone ? ` tone-${tone}` : ""}` }, status.label) : null),
      line ? h("p", null, line) : h("ul", { class: "health-found" }, found.slice(0, FOUND_SHOWN).map((f) => h("li", null, h("strong", null, f.title), safeText(f.problems[0] ?? "")))),
      !line && found.length > FOUND_SHOWN ? h("p", null, `And ${found.length - FOUND_SHOWN} more.`) : null,
      others ? h("p", null, `${others} setup ${others === 1 ? "check" : "checks"} to review.`) : null,
      run ? h("p", { class: "muted" }, updatedAt(run)) : null),
    h("button", { type: "button", class: "btn sm outlined health-open", onclick: open }, "Open System Health"));
}
