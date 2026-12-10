// Shapes mirror src/cc_engine/api.py + models.py exactly. Money is integer paise, rates integer bps.

export type RewardUnit = "CASHBACK" | "POINTS";
export type MatchType = "MERCHANT" | "CATEGORY" | "DEFAULT";
export type CapWindowType = "NONE" | "CYCLE" | "MONTH" | "QUARTER" | "YEAR" | "ROLLING_90D";
export type MatchKind = "EXACT" | "PREFIX" | "CONTAINS";
export type TxnType = "PURCHASE" | "REFUND" | "PAYMENT" | "FEE";
export type CycleStatus = "OPEN" | "BILLED" | "PARTIAL" | "CLEARED";

export interface User { user_id: string; display_name: string; created_at?: string | null }

export interface EmiTerms {
  processing_fee_bps: number;
  processing_fee_min_paise: number;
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
  user_id?: string;
}

export interface Rule {
  rule_id: string;
  card_id: string;
  rule_name: string;
  match_type: MatchType;
  match_value: string | null;
  priority: number;
  reward_rate_bps: number;
  is_excluded: boolean;
  min_txn_paise: number;
  is_capped: boolean;
  cap_amount_paise: number | null;
  cap_window_type: CapWindowType;
  cap_group: string | null;
  is_active: boolean;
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

export interface CycleSummary {
  card_id: string; billing_cycle: string; cycle_start_date: string; cycle_end_date: string; due_date: string;
  cycle_status: CycleStatus; opening_balance_paise: number; purchases_paise: number; emi_installments_paise: number;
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
}

export interface CapUsage {
  card_id: string; cap_group: string; cap_window_type: string; cap_window_key: string; cap_amount_paise: number;
  accrued_paise: number; clawed_back_paise: number; used_paise: number; remaining_paise: number;
}

export interface EmiRow {
  emi_id: string; txn_id: string; card_id: string; installment_no: number; tenure_months: number;
  billing_cycle: string; principal_paise: number; processing_fee_paise: number; monthly_installment_paise: number;
  principal_component_paise: number; interest_component_paise: number; fee_component_paise: number;
  remaining_principal_paise: number;
}

export interface CycleStatusRow {
  card_id: string; billing_cycle: string; as_of_date: string; status: CycleStatus;
  statement_due_paise: number; paid_applied_paise: number; outstanding_paise: number;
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
  as_of?: string | null;
}

