// What System Health dismisses and counts. Pure (no DOM). The two sections share ONE dismissal engine
// (dismissals.ts) and each has its own instance, state and storage key, so neither can hide the other's warnings.
// Dismissals are kept per profile in the browser; the receipts of applied rule fixes (mccFix.ts) are another store.
import { stableRef } from "./csvImport";
import { browserStore, createDismissals } from "./dismissals";
import { RUN_STATUS_LABEL } from "./healthText";
import { withoutExamples } from "./mccFix";
import type { ConfigCheck, DqResult, MccMismatch } from "./types";

export const LATEST_UPDATE_LABEL = "Latest update";
export const SETUP_CHECKS_LABEL = "Setup checks";
export const setupHeading = (active: number): string => `${SETUP_CHECKS_LABEL} (${active})`;

/** The check that looks at purchase MCCs; the purchases it found are what identify it. */
export const MCC_CHECK = "UNMAPPED_MERCHANT_RATE";

/** A failed data check, with the mismatches behind it when it is the MCC check. */
export interface DqWarning { check: DqResult; mismatches: MccMismatch[] }

export const dqWarnings = (checks: readonly DqResult[], mismatches: readonly MccMismatch[]): DqWarning[] =>
  checks.map((check) => ({ check, mismatches: check.check_name === MCC_CHECK ? [...mismatches] : [] }));

/** Only a warning can be dismissed: an error means figures may be wrong, so it stays until it is fixed. */
export const canDismiss = (severity: string): boolean => severity !== "ERROR";

/** What a data warning is about: the check, what it found, and (MCC) each rule, code and exact set of purchases (as
 *  their count and a digest, so the key stays short however many there are). The same findings give the same
 *  fingerprint, whatever their order; a new purchase, rule or count gives a new one, so a dismissed warning that
 *  returns with something new in it is shown again. The run is not part of it: every change makes a run, and that
 *  must not undo a dismissal. */
export function dqFingerprint({ check, mismatches }: DqWarning): string {
  const found = mismatches.map((m) => {
    const ids = m.purchases.map((p) => p.txn_id).sort();
    return `${m.rule_id}:${m.mcc_code}:${ids.length}:${stableRef(ids.join(","))}`;
  }).sort();
  return ["dq", check.check_name, withoutExamples(check.detail).trim(), ...found].join("|");
}

/** A setup check: its kind, what it is about, and what it says (which names the values that are off). */
export const configFingerprint = (c: ConfigCheck): string => ["config", c.code, c.subject, c.detail].join("|");

const isText = (x: unknown): x is string => typeof x === "string";
/** What a stored dismissal must look like to be read back (anything else in storage is dropped). */
const isDqWarning = (x: unknown): x is DqWarning => {
  const w = x as Partial<DqWarning> | null;
  return !!w && typeof w === "object" && !!w.check && typeof w.check === "object" && isText(w.check.check_name) && isText(w.check.detail)
    && isText(w.check.severity) && Array.isArray(w.mismatches);
};
const isConfigCheck = (x: unknown): x is ConfigCheck => {
  const c = x as Partial<ConfigCheck> | null;
  return !!c && typeof c === "object" && isText(c.code) && isText(c.subject) && isText(c.detail) && isText(c.severity);
};

// One engine, two instances: the state, the keys and the storage of each section are its own. A data warning is kept
// without its purchases (the fingerprint already stands for them), so what is stored stays small.
export const latestUpdate = createDismissals<DqWarning>("latest-update", dqFingerprint, {
  store: browserStore, snapshot: (w) => ({ check: w.check, mismatches: [] }), isItem: isDqWarning,
});
export const setupChecks = createDismissals<ConfigCheck>("setup-checks", configFingerprint, { store: browserStore, isItem: isConfigCheck });

/** A deleted profile's dismissals go with it. */
export function forgetDismissals(userId: string): void {
  latestUpdate.forget(userId);
  setupChecks.forget(userId);
}

/** The badge on the Latest update panel. A run that only warns reads "<N> Warnings", N being the warnings not
 *  dismissed, and "All good" when none are left. */
export function runBadge(status: string, activeWarnings: number): { label: string; kind: string } {
  if (status === "WARN") {
    return activeWarnings > 0
      ? { label: `${activeWarnings} ${activeWarnings === 1 ? "Warning" : "Warnings"}`, kind: "warn" }
      : { label: RUN_STATUS_LABEL.SUCCESS!, kind: "success" };
  }
  return { label: RUN_STATUS_LABEL[status] ?? "Unknown", kind: status.toLowerCase().replace(/_/g, "-") };
}

/** The footer's count: the latest update's warnings not dismissed. `mismatches` is read only for the MCC check. */
export async function activeWarningCount(userId: string, warnings: readonly DqResult[], mismatches: () => Promise<MccMismatch[]>): Promise<number> {
  if (!warnings.length) return 0;
  const found = warnings.some((w) => w.check_name === MCC_CHECK) ? await mismatches().catch(() => [] as MccMismatch[]) : [];
  return latestUpdate.active(userId, dqWarnings(warnings, found)).length;
}
