// Shapes mirror src/cc_engine/api.py + models.py exactly. Money is integer paise, rates integer bps.

export type RewardUnit = "CASHBACK" | "POINTS";
export type MatchType = "MERCHANT" | "CATEGORY" | "DEFAULT";
export type CapWindowType = "NONE" | "CYCLE" | "BILLING_QUARTER" | "MONTH" | "QUARTER" | "YEAR" | "ROLLING_90D";
export type MatchKind = "EXACT" | "PREFIX" | "CONTAINS";
/** Types accepted for a manually entered transaction. Bill payments use the dedicated payments endpoint. */
export type TxnType = "PURCHASE" | "REFUND" | "FEE";
export type CycleStatus = "OPEN" | "BILLED" | "PARTIAL" | "CLEARED";

export interface User { user_id: string; display_name: string; created_at?: string | null }

export interface EmiTerms {
  processing_fee_bps: number;
  processing_fee_min_paise: number;
  /** Fixed fee per EMI plan; mutually exclusive with the % fee (processing_fee_bps / _min_paise). */
  processing_fee_flat_paise: number;
  interest_rate_bps_annual: number;
  allowed_tenures_months: number[];
}

export interface Card {
  card_id: string;
  display_name: string;
  issuer: string;
  network: string | null;
  currency: string;
  cycle_start_day: number;
  due_days_after_cycle_end: number;
  reward_unit: RewardUnit;
  unit_value_paise_num: number;
  unit_value_paise_den: number;
  emi: EmiTerms;
  is_active: boolean;
  /** Optional sanctioned limit (paise); only used to report available credit. */
  credit_limit_paise?: number | null;
  user_id?: string;
}

export interface Rule {
  rule_id: string;
  card_id: string;
  rule_name: string;
  match_type: MatchType;
  match_value: string | null;
  /** Internal precedence rank, assigned by the server from the rule type (never entered by the user). */
  priority?: number;
  reward_rate_bps: number;
  is_excluded: boolean;
  min_txn_paise: number;
  is_capped: boolean;
  cap_amount_paise: number | null;
  cap_window_type: CapWindowType;
  cap_group: string | null;
  is_active: boolean;
  /** Optional 4-digit merchant category code; never affects which rule matches. */
  mcc_code?: string | null;
  user_id?: string;
}

export interface Mapping {
  map_id: string;
  match_kind: MatchKind;
  merchant_pattern: string;
  canonical_merchant: string;
  category: string;
  mcc_code: string | null;
  priority: number;
  is_active: boolean;
  user_id?: string;
}

export interface DqResult {
  run_id: string;
  check_name: string;
  layer: "BRONZE" | "SILVER" | "GOLD";
  severity: "ERROR" | "WARN";
  passed: boolean;
  checked_rows: number;
  failed_rows: number;
  metric_bps: number | null;
  threshold_bps: number | null;
  detail: string;
  checked_at: string;
}

export interface IngestInfo {
  source_file: string;
  status: string;
  rows_read: number;
  rows_loaded: number;
  rows_quarantined: number;
  rows_duplicate: number;
}

export interface RunPayload {
  run_id: string | null;
  status: "RUNNING" | "SUCCESS" | "WARN" | "DQ_FAILED" | "FAILED" | null;
  error: string | null;
  as_of: string | null;
  rows: { bronze: number; silver: number; gold: number } | null;
  dq_results: DqResult[];
  ingest?: IngestInfo[];
  txn_ref?: string;
  transaction?: Record<string, unknown> | null;
  already_cleared?: boolean;
  paid_paise?: number;
  cycle_status?: Record<string, unknown> | null;
}

export interface DeleteResult {
  deleted: string | null;
  deactivated: string | null;
  action: "deleted" | "deactivated";
  pipeline: RunPayload | null;
}

export interface Envelope<T> {
  user_id: string;
  run: { run_id: string; status: string; started_at: string; finished_at: string | null; error_message: string | null } | null;
  dq_failed: boolean;
  failing_checks: DqResult[];
  warnings: DqResult[];
  count: number;
  data: T[];
}

/** Server-computed: payments applied to the cycle (oldest first) vs what it billed, in exact paise. */
export type PaymentStatus = "UNPAID" | "PARTIALLY_PAID" | "PAID";

export interface CycleSummary {
  card_id: string; billing_cycle: string; cycle_start_date: string; cycle_end_date: string; due_date: string;
  cycle_status: CycleStatus;
  /** As-of date of the build: a cycle starting after it has not begun yet. */
  as_of_date: string;
  /** Server, all as of as_of_date: billed = purchases + EMI instalments + fees, so
   *  closing = opening + billed − refunds − payments (the Statement details math).
   *  Settlement: net_due = billed − refunds − credit_applied − payments_applied; outstanding = max(0, net_due). */
  billed_paise: number; payments_applied_paise: number; credit_applied_paise: number;
  net_due_paise: number; outstanding_paise: number; payment_status: PaymentStatus;
  /** Card amount due after this cycle: negative = credit that lowers the next bill. */
  amount_due_paise: number;
  /** Reward units reversed by refunds in this cycle (clawbacks). */
  reward_units_clawed_back: number;
  /** null when the card has no credit limit set. Clamped at the limit by the server. */
  credit_limit_paise: number | null; available_credit_paise: number | null;
  opening_balance_paise: number; purchases_paise: number; emi_installments_paise: number;
  refunds_paise: number; net_spend_paise: number; fees_paise: number; payments_paise: number;
  closing_balance_paise: number; total_due_paise: number; emi_outstanding_principal_paise: number;
  rewards_earned_paise: number; rewards_clawed_back_paise: number; net_rewards_paise: number;
  cleared_cycle_clawback_paise: number; net_reward_units: number; txn_count: number;
}

export interface LedgerRow {
  ledger_id: string; txn_id: string; card_id: string; billing_cycle: string; txn_date: string;
  entry_type: "ACCRUAL" | "CLAWBACK"; match_type: string; rule_id: string | null; eligible_spend_paise: number;
  reward_rate_bps: number; raw_reward_paise: number; capped_reward_paise: number; signed_reward_paise: number;
  cap_status: "APPLIED" | "PARTIAL_CAP" | "CAPPED" | "EXCLUDED"; cap_group: string | null;
  cap_window_type: string | null; cap_window_key: string | null; cap_amount_paise: number | null;
  cap_headroom_before_paise: number | null; reward_units: number; signed_reward_units: number;
  ref_txn_id: string | null; ref_billing_cycle: string | null; clawback_on_cleared_cycle: boolean;
  settlement_status: "UNSETTLED" | "SETTLED";
  /** Server-joined names; a clawback carries the reversed purchase's merchant / category. */
  merchant: string | null; category: string | null; txn_amount_paise: number | null; rule_name: string | null;
  /** Accruals only: the purchase's merchant category code (null when it has none). */
  mcc_code: string | null;
}

export interface CapUsage {
  card_id: string; cap_group: string; cap_window_type: string; cap_window_key: string; cap_amount_paise: number;
  accrued_paise: number; clawed_back_paise: number; used_paise: number; remaining_paise: number;
  rule_names: string[]; merchants: string[]; categories: string[];
}

/** One installment of an EMI plan's full schedule. It is billed (posted) only once its cycle has opened. */
export interface EmiRow {
  emi_id: string; txn_id: string; card_id: string; installment_no: number; tenure_months: number;
  billing_cycle: string; principal_paise: number; processing_fee_paise: number; monthly_installment_paise: number;
  principal_component_paise: number; interest_component_paise: number; fee_component_paise: number;
  remaining_principal_paise: number; posts_on: string; is_posted: boolean;
}

export type EmiPlanStatus = "OPEN" | "CLOSED";

/** OPEN while installments remain to post, CLOSED once all `tenure_months` have posted. */
export interface EmiPlan {
  emi_id: string; txn_id: string; card_id: string; tenure_months: number; principal_paise: number;
  processing_fee_paise: number; installments_posted: number; posted_paise: number; remaining_principal_paise: number;
  first_cycle: string; last_cycle: string; next_cycle: string | null; next_posts_on: string | null;
  plan_status: EmiPlanStatus; as_of_date: string;
}

export interface CycleStatusRow {
  card_id: string; billing_cycle: string; as_of_date: string; status: CycleStatus;
  statement_due_paise: number; paid_applied_paise: number; outstanding_paise: number;
}

/** A cleaned transaction (silver). `source_txn_ref` is what a refund's `ref_txn_id` points at. */
export interface SilverTxn {
  txn_id: string; card_id: string; txn_date: string; posted_date: string | null; billing_cycle: string;
  merchant_raw: string | null; merchant_key: string; category: string;
  /** Free-text description the row was entered with (null when blank). */
  description: string | null;
  /** When the row first landed ("YYYY-MM-DD HH:MM:SS.ffffff", UTC) and its row in that file: order within one date. */
  landed_at?: string | null; landed_row?: number | null;
  txn_type: "PURCHASE" | "REFUND" | "PAYMENT" | "FEE"; amount_paise: number;
  source_txn_ref: string | null; ref_txn_id: string | null;
  /** Refund added without an original purchase (ref_txn_id null); it changes no purchase's refundable amount. */
  is_unlinked_refund: boolean;
  is_emi_converted: boolean; emi_tenure_months: number | null; is_settled: boolean;
  /** EMI plan of an EMI-converted purchase (null otherwise). */
  emi_id: string | null; emi_status: EmiPlanStatus | null; emi_installments_posted: number | null;
  /** Refunds pointing at this purchase: it can only be deleted after them. */
  refund_count: number;
  /** Purchases only (null otherwise): refunds recorded against it, and what can still be refunded. */
  refunded_paise: number | null; refundable_paise: number | null;
}

/** DELETE /transactions/{txn_id}: the run that rebuilt everything, plus what was removed. */
export interface DeletePayload extends RunPayload {
  deleted: { txn_id: string; txn_type: SilverTxn["txn_type"]; amount_paise: number; bronze_rows_removed: number } | null;
}

/** Merchant suggestion; submit `entry_text` so the pipeline resolves the same merchant and category. */
export interface KnownMerchant {
  name: string;
  /** Blank for a merchant only a reward rule names (nothing has assigned it a category yet). */
  category: string;
  entry_text: string; uses: number; last_used: string | null; source: "HISTORY" | "MAPPING" | "RULE";
  /** Merchant category codes known for this merchant, for quick-pick (may be empty). */
  mcc_codes: string[];
}

export interface TransactionBody {
  card_id: string;
  txn_date: string;
  posted_date?: string | null;
  merchant?: string;
  description?: string;
  amount_paise: number;
  txn_type: TxnType;
  txn_ref?: string | null;
  ref_txn_id?: string | null;
  is_emi_converted?: boolean;
  emi_tenure_months?: number | null;
  mcc_code?: string | null;
  as_of?: string | null;
}


/** A config lint finding (System Health only; subject is a display name, never an id). */
export interface ConfigCheck { severity: string; code: string; subject: string; detail: string }

/** A row bronze refused (GET /quarantine). `raw_record`: JSON array of its cells as uploaded, without column names. */
export interface QuarantineRow {
  user_id: string; file_hash: string; source_file: string; source_row_number: number; raw_record: string;
  /** First failing check, and every failing check in words. DELETED_BY_USER is not a data problem. */
  reason_code: string; reason_detail: string;
  run_id: string; ingested_at: string;
}

// --- Budget Plotter (GET /budget-plan): advice only, every figure computed by the server -------------------------
export type BudgetTier = "HIGH" | "MEDIUM" | "LOW";
export type BudgetState = "NO_HISTORY" | "PARTIAL_WINDOW" | "READY" | "REBUILD_FAILED";

/** What a plan is asked for. None of it is stored: it shapes this one answer. */
export interface BudgetQuery {
  target_min?: number; target_max?: number; months: 3 | 6;
  priority_overrides: Record<string, BudgetTier>;
  /** merchant -> category, for the plan only (reward rules match on the recorded category). */
  category_overrides: Record<string, string>;
  exclude_months: string[];
}

export interface BudgetCategory {
  category: string;
  /** null until the user picks one or applies the suggestions. */
  tier: BudgetTier | null; suggested_tier: BudgetTier | null;
  median_paise: number | null; lowest_paise: number | null;
  /** The most a cap could take off a typical month without going below the lowest month in the window. */
  cap_room_paise: number | null; suggested_cap_paise: number | null; current_paise: number;
  months: { month: string; spent_paise: number }[];
}
export interface BudgetMerchant { merchant: string; category: string; moved: boolean; spent_paise: number; current_paise: number }
/** One monthly amount (`max_paise` null), or a range from `min_paise` up to `max_paise`. */
export interface BudgetTarget { min_paise: number; max_paise: number | null }
export interface BudgetNote { code: "LOW_OUTLIER" | "HIGH_SPIKE"; month: string; spent_paise: number }
/** What a saved draft is compared with (budgetBaseline.ts). It describes the data alone: nothing in a request changes it. */
export interface BudgetDataset {
  /** Every month with a transaction, each once and oldest first, whatever order the statements were imported in. */
  transaction_months: string[];
  /** The last of them; null before the first transaction. */
  latest_period_id: string | null;
  /** merchant -> the category of its latest purchase. */
  merchant_categories: Record<string, string>;
}

export interface BudgetPlan {
  run: { status: string; finished_at: string | null } | null; dq_failed: boolean;
  data_state: BudgetState; as_of: string;
  /** Null after a failed update, and missing from an API older than this page: then nothing is compared. */
  dataset?: BudgetDataset | null;
  window: { months_requested: number; complete_months: number; used: string[]; excluded: string[] };
  /** The months in use and the ones left out, oldest first. */
  months: { month: string; spent_paise: number; emi_paise: number; fees_paise: number; included: boolean }[];
  current_month: { month: string; spent_paise: number | null; emi_paise: number | null; fees_paise: number | null };
  target: BudgetTarget | null;
  confidence: { level: "LOW" | "MEDIUM" | "HIGH" };
  floor: { state: "NOT_ENOUGH_HISTORY" | "CALIBRATED"; paise: number | null; months_needed: number };
  totals: { median_paise: number | null; months_over_target: number | null; max_month: { month: string; spent_paise: number } | null };
  committed: { emi_paise: number | null; fees_paise: number | null };
  categories: BudgetCategory[]; merchants: BudgetMerchant[];
  /** Categories with stored spending in the latest six complete months or the one in progress. Like `dataset`, it is the
   *  same whatever is asked: 3 or 6 months, months left out, merchants sorted elsewhere. */
  recorded_categories?: string[];
  recommended: { category: string; tier: BudgetTier }[];
  notes: BudgetNote[];
  gap: {
    total_paise: number | null; covered_paise: number | null; remaining_uncovered_gap_paise: number | null;
    /** The target that would leave nothing uncovered (null when nothing is). */
    target_to_close_paise: number | null; culprits: { category: string; median_paise: number }[];
  };
  /** `amount_paise` is null while paused or when there is nothing to estimate, never 0. */
  savings: { kind: "PAUSED" | "OVER_BUDGET" | "AVOIDED_OVERRUN" | "WITHIN_TARGET"; amount_paise: number | null };
}

/** A purchase whose MCC is not on its merchant rule's list. */
export interface MccPurchase { txn_id: string; txn_date: string; amount_paise: number; merchant: string }

/** One rule and code behind the MCC warning (GET /mcc-mismatches). */
export interface MccMismatch {
  rule_id: string; rule_name: string; card_id: string; card_name: string; merchant: string;
  mcc_code: string; rule_mcc_code: string; purchases: MccPurchase[];
}

/** The answer to adding codes to a rule, or taking them back off. */
export interface MccChange {
  rule: Rule; previous_mcc_code: string | null; added: string[]; removed: string[];
  purchases: MccPurchase[]; pipeline: RunPayload | null;
}
