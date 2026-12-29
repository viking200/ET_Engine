// What the web app relies on in the answers of /budget-plan and /merchant-map, checked when they arrive: a figure that is
// missing, or no longer a whole number, must stop the page and not be drawn, summed up or alerted on. The server's side
// is src/cc_engine/contracts.py; both are tested against the same real answers, contracts/*.json. Pure.
//
// The API may be older or newer than this page:
//   - a field this page does not know is ignored;
//   - one that an older API does not send is `optional` here, exactly where types.ts has a "?" (BudgetPlan.dataset);
//   - anything else that differs is a problem.
// The compiler holds every check to its type in types.ts, both ways: a field left out here, a null allowed only here or
// only there, or another list of codes does not build.
import type {
  BudgetCategory, BudgetDataset, BudgetMerchant, BudgetNote, BudgetPlan, BudgetTarget, BudgetTier, DqResult, IngestInfo, Mapping, RunPayload,
} from "./types";

interface Found {
  /** Where, and what was expected there. */
  problems: string[];
  /** Fields that are sent and not known here. */
  unknown: string[];
}
/** `is` is never there: it makes a check fit its own type only, not a wider or a narrower one. */
export interface Check<T> { (value: unknown, at: string, found: Found): void; is?: (value: T) => T }

const leaf = <T>(what: string, ok: (value: unknown) => boolean): Check<T> =>
  (value, at, { problems }) => { if (!ok(value)) problems.push(`${at || "the answer"}: expected ${what}`); };

const text = leaf<string>("text", (v) => typeof v === "string");
const flag = leaf<boolean>("true or false", (v) => typeof v === "boolean");
/** Amounts are whole paise. */
const whole = leaf<number>("a whole number", Number.isInteger);
const oneOf = <const T extends string>(...codes: T[]): Check<T> => leaf<T>(codes.join(" or "), (v) => (codes as unknown[]).includes(v));

const nullable = <T>(check: Check<T>): Check<T | null> => (value, at, found) => { if (value !== null) check(value, at, found); };
/** An older API may not send it. */
const optional = <T>(check: Check<T>): Check<T | undefined> => (value, at, found) => { if (value !== undefined) check(value, at, found); };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const list = <T>(item: Check<T>): Check<T[]> => (value, at, found) => {
  if (!Array.isArray(value)) { found.problems.push(`${at || "the answer"}: expected a list`); return; }
  value.forEach((v, i) => item(v, `${at}[${i}]`, found));
};
/** Names from the data (a merchant), each with the same kind of value. */
const byName = <T>(item: Check<T>): Check<Record<string, T>> => (value, at, found) => {
  if (!isObject(value)) { found.problems.push(`${at || "the answer"}: expected names with values`); return; }
  for (const [name, v] of Object.entries(value)) item(v, `${at}[${JSON.stringify(name)}]`, found);
};
const fields = <T extends object>(checks: { [K in keyof T]-?: Check<T[K]> }): Check<T> => (value, at, found) => {
  if (!isObject(value)) { found.problems.push(`${at || "the answer"}: expected fields`); return; }
  const path = (name: string): string => (at ? `${at}.${name}` : name);
  for (const name of Object.keys(checks) as (keyof T & string)[]) (checks[name] as Check<unknown>)(value[name], path(name), found);
  for (const name of Object.keys(value)) if (!Object.hasOwn(checks, name)) found.unknown.push(path(name));
};

/** Everything in `value` that differs from what `check` describes. */
export function compare<T>(check: Check<T>, value: unknown): Found {
  const found: Found = { problems: [], unknown: [] };
  check(value, "", found);
  return found;
}

// --- GET /budget-plan ------------------------------------------------------------------------------------------------
const tier = oneOf("HIGH", "MEDIUM", "LOW"); // never oneOf<BudgetTier>(…): a code left out would go unnoticed
const paise = whole, paiseOrNull = nullable(whole);
const spend = fields<{ month: string; spent_paise: number }>({ month: text, spent_paise: paise });

export const budgetPlan: Check<BudgetPlan> = fields<BudgetPlan>({
  // any status: one this page does not know holds the alerts back (notify.ts `pauseFor`), and the plan is still drawn
  run: nullable(fields<{ status: string; finished_at: string | null }>({ status: text, finished_at: nullable(text) })),
  dq_failed: flag,
  data_state: oneOf("NO_HISTORY", "PARTIAL_WINDOW", "READY", "REBUILD_FAILED"),
  as_of: text,
  dataset: optional(nullable(fields<BudgetDataset>({
    transaction_months: list(text), latest_period_id: nullable(text), merchant_categories: byName(text),
  }))),
  window: fields<BudgetPlan["window"]>({ months_requested: whole, complete_months: whole, used: list(text), excluded: list(text) }),
  months: list(fields<BudgetPlan["months"][number]>({ month: text, spent_paise: paise, emi_paise: paise, fees_paise: paise, included: flag })),
  current_month: fields<BudgetPlan["current_month"]>({ month: text, spent_paise: paiseOrNull, emi_paise: paiseOrNull, fees_paise: paiseOrNull }),
  target: nullable(fields<BudgetTarget>({ min_paise: paise, max_paise: paiseOrNull })),
  confidence: fields<BudgetPlan["confidence"]>({ level: oneOf("LOW", "MEDIUM", "HIGH") }),
  floor: fields<BudgetPlan["floor"]>({ state: oneOf("NOT_ENOUGH_HISTORY", "CALIBRATED"), paise: paiseOrNull, months_needed: whole }),
  totals: fields<BudgetPlan["totals"]>({ median_paise: paiseOrNull, months_over_target: nullable(whole), max_month: nullable(spend) }),
  committed: fields<BudgetPlan["committed"]>({ emi_paise: paiseOrNull, fees_paise: paiseOrNull }),
  categories: list(fields<BudgetCategory>({
    category: text, tier: nullable(tier), suggested_tier: nullable(tier), median_paise: paiseOrNull, lowest_paise: paiseOrNull,
    cap_room_paise: paiseOrNull, suggested_cap_paise: paiseOrNull, current_paise: paise, months: list(spend),
  })),
  recorded_categories: optional(list(text)),
  merchants: list(fields<BudgetMerchant>({ merchant: text, category: text, moved: flag, spent_paise: paise, current_paise: paise })),
  recommended: list(fields<{ category: string; tier: BudgetTier }>({ category: text, tier })),
  notes: list(fields<BudgetNote>({ code: oneOf("LOW_OUTLIER", "HIGH_SPIKE"), month: text, spent_paise: paise })),
  gap: fields<BudgetPlan["gap"]>({
    total_paise: paiseOrNull, covered_paise: paiseOrNull, remaining_uncovered_gap_paise: paiseOrNull, target_to_close_paise: paiseOrNull,
    culprits: list(fields<{ category: string; median_paise: number }>({ category: text, median_paise: paise })),
  }),
  savings: fields<BudgetPlan["savings"]>({ kind: oneOf("PAUSED", "OVER_BUDGET", "AVOIDED_OVERRUN", "WITHIN_TARGET"), amount_paise: paiseOrNull }),
});

// --- /merchant-map -----------------------------------------------------------------------------------------------------
export const mapping: Check<Mapping> = fields<Mapping>({
  map_id: text, match_kind: oneOf("EXACT", "PREFIX", "CONTAINS"), merchant_pattern: text, canonical_merchant: text, category: text,
  mcc_code: nullable(text), priority: whole, is_active: flag, user_id: optional(text),
});
export const mappings: Check<Mapping[]> = list(mapping);

/** Part of a run only when it was set off by a new transaction or a cleared cycle, never by a mapping. */
const anything = optional(nullable(byName(leaf<unknown>("anything", () => true))));
const run = fields<RunPayload>({
  run_id: nullable(text), status: nullable(oneOf("RUNNING", "SUCCESS", "WARN", "DQ_FAILED", "FAILED")), error: nullable(text), as_of: nullable(text),
  rows: nullable(fields<NonNullable<RunPayload["rows"]>>({ bronze: whole, silver: whole, gold: whole })),
  dq_results: list(fields<DqResult>({
    run_id: text, check_name: text, layer: oneOf("BRONZE", "SILVER", "GOLD"), severity: oneOf("ERROR", "WARN"), passed: flag, checked_rows: whole,
    failed_rows: whole, metric_bps: nullable(whole), threshold_bps: nullable(whole), detail: text, checked_at: text,
  })),
  ingest: optional(list(fields<IngestInfo>({
    source_file: text, status: text, rows_read: whole, rows_loaded: whole, rows_quarantined: whole, rows_duplicate: whole,
  }))),
  txn_ref: optional(text), transaction: anything, already_cleared: optional(flag), paid_paise: optional(whole), cycle_status: anything,
});

export interface MappingSaved { mapping: Mapping; lint_warnings: string[]; pipeline: RunPayload | null }
export const mappingSaved: Check<MappingSaved> = fields<MappingSaved>({ mapping, lint_warnings: list(text), pipeline: nullable(run) });

export interface MappingDeleted { deleted: string; pipeline: RunPayload | null }
export const mappingDeleted: Check<MappingDeleted> = fields<MappingDeleted>({ deleted: text, pipeline: nullable(run) });
