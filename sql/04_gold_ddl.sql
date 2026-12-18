-- 04_gold_ddl.sql : Gold = business-facing ledgers, scoped per user, rebuilt deterministically from silver + cfg_*.
-- Two SEPARATE ledgers (CLAUDE.md rule 5):
--   gold_cycle_summary : spend / EMI / fee / payment liability. Rewards are reported alongside, never netted in.
--   gold_reward_ledger : reward accruals and clawbacks with numeric amounts and a separate cap_status flag.
-- cap_status (accruals):
--   APPLIED     : full reward granted (capped = raw); includes uncapped rules and the 0 bps no-rule fallback
--   PARTIAL_CAP : the cap boundary fell inside this transaction (0 < capped < raw)
--   CAPPED      : cap already exhausted (capped = 0 < raw)
--   EXCLUDED    : an is_excluded rule matched (capped = 0)

CREATE TABLE IF NOT EXISTS gold_reward_ledger (
    user_id                     VARCHAR  NOT NULL,
    ledger_id                   VARCHAR  NOT NULL,      -- deterministic: '<entry_type>:<txn_id>'
    txn_id                      VARCHAR  NOT NULL,      -- ACCRUAL: the purchase; CLAWBACK: the refund
    card_id                     VARCHAR  NOT NULL,
    billing_cycle               VARCHAR  NOT NULL CHECK (regexp_matches(billing_cycle, '^[0-9]{4}-(0[1-9]|1[0-2])$')),
    txn_date                    DATE     NOT NULL,
    entry_type                  VARCHAR  NOT NULL CHECK (entry_type IN ('ACCRUAL', 'CLAWBACK')),
    match_type                  VARCHAR  NOT NULL CHECK (match_type IN ('MERCHANT', 'CATEGORY', 'DEFAULT', 'NONE')),
    rule_id                     VARCHAR,                -- NULL only for match_type NONE (0 bps fallback)
    eligible_spend_paise        BIGINT   NOT NULL CHECK (eligible_spend_paise >= 0),  -- CLAWBACK: refunded amount applied
    reward_rate_bps             INTEGER  NOT NULL CHECK (reward_rate_bps BETWEEN 0 AND 10000),
    raw_reward_paise            BIGINT   NOT NULL CHECK (raw_reward_paise >= 0),      -- floor(eligible * bps / 10000)
    capped_reward_paise         BIGINT   NOT NULL CHECK (capped_reward_paise >= 0),   -- granted (ACCRUAL) / clawed back (CLAWBACK)
    signed_reward_paise         BIGINT   NOT NULL,      -- +capped for ACCRUAL, -capped for CLAWBACK
    cap_status                  VARCHAR  NOT NULL CHECK (cap_status IN ('APPLIED', 'PARTIAL_CAP', 'CAPPED', 'EXCLUDED')),
    cap_group                   VARCHAR,
    cap_window_type             VARCHAR  CHECK (cap_window_type IN ('CYCLE', 'BILLING_QUARTER', 'MONTH', 'QUARTER', 'YEAR', 'ROLLING_90D')),
    cap_window_key              VARCHAR,                -- '2026-03' (cycle/month), '2026-Q1', '2026', '2026-01-01..2026-03-31', billing quarter '2026-03-06..2026-06-05'
    cap_amount_paise            BIGINT   CHECK (cap_amount_paise IS NULL OR cap_amount_paise > 0),
    cap_headroom_before_paise   BIGINT   CHECK (cap_headroom_before_paise IS NULL OR cap_headroom_before_paise >= 0),
    reward_units                BIGINT   NOT NULL CHECK (reward_units >= 0),  -- native units: points, or cashback paise
    signed_reward_units         BIGINT   NOT NULL,
    ref_txn_id                  VARCHAR,                -- CLAWBACK: the original purchase txn_id (NULL: unlinked refund)
    ref_billing_cycle           VARCHAR,                -- CLAWBACK: the original purchase's billing cycle (NULL: unlinked)
    clawback_on_cleared_cycle   BOOLEAN  NOT NULL DEFAULT FALSE,  -- original cycle already CLEARED; booked in a later cycle
    settlement_status           VARCHAR  NOT NULL CHECK (settlement_status IN ('UNSETTLED', 'SETTLED')),
    run_id                      VARCHAR  NOT NULL,
    PRIMARY KEY (user_id, ledger_id),
    FOREIGN KEY (user_id, txn_id) REFERENCES silver_transactions (user_id, txn_id),
    FOREIGN KEY (user_id, rule_id) REFERENCES cfg_reward_rules (user_id, rule_id),
    CHECK ((match_type = 'NONE') = (rule_id IS NULL)),
    CHECK (match_type <> 'NONE' OR (reward_rate_bps = 0 AND capped_reward_paise = 0)),
    CHECK (signed_reward_paise = CASE WHEN entry_type = 'ACCRUAL' THEN capped_reward_paise ELSE -capped_reward_paise END),
    CHECK (signed_reward_units = CASE WHEN entry_type = 'ACCRUAL' THEN reward_units ELSE -reward_units END),
    CHECK (entry_type = 'CLAWBACK' OR ref_txn_id IS NULL),
    CHECK ((ref_txn_id IS NULL) = (ref_billing_cycle IS NULL)),
    CHECK (entry_type = 'CLAWBACK' OR NOT clawback_on_cleared_cycle),
    CHECK ((cap_group IS NULL) = (cap_window_type IS NULL)),
    CHECK ((cap_group IS NULL) = (cap_window_key IS NULL)),
    CHECK ((cap_group IS NULL) = (cap_amount_paise IS NULL)),
    CHECK (entry_type <> 'ACCRUAL' OR capped_reward_paise <= raw_reward_paise),
    CHECK (entry_type <> 'ACCRUAL' OR cap_status <> 'APPLIED'     OR capped_reward_paise = raw_reward_paise),
    CHECK (entry_type <> 'ACCRUAL' OR cap_status <> 'PARTIAL_CAP' OR (capped_reward_paise > 0 AND capped_reward_paise < raw_reward_paise)),
    CHECK (entry_type <> 'ACCRUAL' OR cap_status <> 'CAPPED'      OR (capped_reward_paise = 0 AND raw_reward_paise > 0)),
    CHECK (cap_status <> 'EXCLUDED' OR capped_reward_paise = 0)
);

-- Final consumption of every cap bucket window (accruals minus clawbacks of those accruals).
-- ROLLING_90D buckets get one row per distinct accrual date (the 90-day window ending on that date).
CREATE TABLE IF NOT EXISTS gold_cap_usage (
    user_id                     VARCHAR  NOT NULL,
    card_id                     VARCHAR  NOT NULL,
    cap_group                   VARCHAR  NOT NULL,
    cap_window_type             VARCHAR  NOT NULL CHECK (cap_window_type IN ('CYCLE', 'BILLING_QUARTER', 'MONTH', 'QUARTER', 'YEAR', 'ROLLING_90D')),
    cap_window_key              VARCHAR  NOT NULL,
    cap_amount_paise            BIGINT   NOT NULL CHECK (cap_amount_paise > 0),
    accrued_paise               BIGINT   NOT NULL CHECK (accrued_paise >= 0),
    clawed_back_paise           BIGINT   NOT NULL CHECK (clawed_back_paise >= 0),
    used_paise                  BIGINT   NOT NULL CHECK (used_paise >= 0),
    remaining_paise             BIGINT   NOT NULL CHECK (remaining_paise >= 0),
    run_id                      VARCHAR  NOT NULL,
    PRIMARY KEY (user_id, card_id, cap_group, cap_window_key),
    FOREIGN KEY (user_id, card_id) REFERENCES cfg_cards (user_id, card_id),
    CHECK (used_paise = accrued_paise - clawed_back_paise),
    CHECK (used_paise <= cap_amount_paise),
    CHECK (remaining_paise = cap_amount_paise - used_paise)
);

-- One row per silver billing cycle. Statement math (signed balances; a credit balance is negative):
--   net_spend_paise = purchases_paise (non-EMI) + emi_installments_paise (principal + interest) - refunds_paise
--   fees_paise      = FEE transactions + EMI processing-fee components billed in the cycle
--   closing         = opening + net_spend + fees - payments ; opening = previous cycle's closing (0 for the first)
-- Reward columns are informational only and never enter the balance (rule 5). A clawback is booked in the
-- refund's own cycle, so a CLEARED cycle's totals never change when a later refund arrives.
CREATE TABLE IF NOT EXISTS gold_cycle_summary (
    user_id                     VARCHAR  NOT NULL,
    card_id                     VARCHAR  NOT NULL,
    billing_cycle               VARCHAR  NOT NULL CHECK (regexp_matches(billing_cycle, '^[0-9]{4}-(0[1-9]|1[0-2])$')),
    cycle_start_date            DATE     NOT NULL,
    cycle_end_date              DATE     NOT NULL,
    due_date                    DATE     NOT NULL,
    cycle_status                VARCHAR  NOT NULL CHECK (cycle_status IN ('OPEN', 'BILLED', 'PARTIAL', 'CLEARED')),
    -- Every figure counts the transactions posted by as_of_date (the same ledger as silver_cycle_status), so the
    -- settlement view and the statement view reconcile: billed = purchases + EMI instalments + fees (CHECK below).
    -- Settlement (settlement.py, events in (effective_date, event_rank, id) order):
    --   net_due = billed - refunds - credit_applied - payments_applied   (negative = credit carried forward)
    --   PAID           : net_due_paise <= 0
    --   PARTIALLY_PAID : payments_applied_paise > 0 and net_due_paise > 0
    --   UNPAID         : payments_applied_paise = 0 and net_due_paise > 0
    -- amount_due = closing when it is a credit (< 0), else what generated statements up to this cycle still owe.
    -- available_credit = min(limit, limit - max(0, closing + EMI principal not yet billed)); NULL without a limit.
    as_of_date                  DATE     NOT NULL,
    billed_paise                BIGINT   NOT NULL CHECK (billed_paise >= 0),
    payments_applied_paise      BIGINT   NOT NULL CHECK (payments_applied_paise >= 0),
    credit_applied_paise        BIGINT   NOT NULL CHECK (credit_applied_paise >= 0),
    net_due_paise               BIGINT   NOT NULL,
    outstanding_paise           BIGINT   NOT NULL CHECK (outstanding_paise >= 0),
    payment_status              VARCHAR  NOT NULL CHECK (payment_status IN ('UNPAID', 'PARTIALLY_PAID', 'PAID')),
    amount_due_paise            BIGINT   NOT NULL,
    credit_limit_paise          BIGINT   CHECK (credit_limit_paise > 0),
    available_credit_paise      BIGINT,
    opening_balance_paise       BIGINT   NOT NULL,
    purchases_paise             BIGINT   NOT NULL CHECK (purchases_paise >= 0),
    emi_installments_paise      BIGINT   NOT NULL CHECK (emi_installments_paise >= 0),
    refunds_paise               BIGINT   NOT NULL CHECK (refunds_paise >= 0),
    net_spend_paise             BIGINT   NOT NULL,
    fees_paise                  BIGINT   NOT NULL CHECK (fees_paise >= 0),
    payments_paise              BIGINT   NOT NULL CHECK (payments_paise >= 0),
    closing_balance_paise       BIGINT   NOT NULL,
    total_due_paise             BIGINT   NOT NULL CHECK (total_due_paise >= 0),   -- max(closing, 0)
    emi_outstanding_principal_paise BIGINT NOT NULL CHECK (emi_outstanding_principal_paise >= 0),
    rewards_earned_paise        BIGINT   NOT NULL CHECK (rewards_earned_paise >= 0),
    rewards_clawed_back_paise   BIGINT   NOT NULL CHECK (rewards_clawed_back_paise >= 0),
    net_rewards_paise           BIGINT   NOT NULL,
    cleared_cycle_clawback_paise BIGINT  NOT NULL CHECK (cleared_cycle_clawback_paise >= 0),
    net_reward_units            BIGINT   NOT NULL,
    reward_units_clawed_back    BIGINT   NOT NULL CHECK (reward_units_clawed_back >= 0),  -- units reversed by refunds
    txn_count                   BIGINT   NOT NULL CHECK (txn_count >= 0),
    run_id                      VARCHAR  NOT NULL,
    PRIMARY KEY (user_id, card_id, billing_cycle),
    FOREIGN KEY (user_id, card_id) REFERENCES cfg_cards (user_id, card_id),
    CHECK (net_spend_paise = purchases_paise + emi_installments_paise - refunds_paise),
    CHECK (closing_balance_paise = opening_balance_paise + net_spend_paise + fees_paise - payments_paise),
    CHECK (total_due_paise = GREATEST(closing_balance_paise, 0)),
    CHECK (net_rewards_paise = rewards_earned_paise - rewards_clawed_back_paise),
    CHECK (cleared_cycle_clawback_paise <= rewards_clawed_back_paise),
    CHECK (billed_paise = purchases_paise + emi_installments_paise + fees_paise),
    CHECK (net_due_paise = billed_paise - refunds_paise - credit_applied_paise - payments_applied_paise),
    CHECK (amount_due_paise >= 0 OR amount_due_paise = closing_balance_paise),
    CHECK (outstanding_paise = GREATEST(net_due_paise, 0)),
    CHECK ((payment_status = 'PAID') = (net_due_paise <= 0)),
    CHECK ((payment_status = 'UNPAID') = (net_due_paise > 0 AND payments_applied_paise = 0)),
    CHECK ((credit_limit_paise IS NULL) = (available_credit_paise IS NULL)),
    CHECK (available_credit_paise <= credit_limit_paise)
);

-- Data-quality gate results, one row per (run, check). Append-only audit (not rebuilt).
CREATE TABLE IF NOT EXISTS gold_dq_results (
    user_id             VARCHAR  NOT NULL REFERENCES users (user_id),
    run_id              VARCHAR  NOT NULL REFERENCES ctl_pipeline_runs (run_id),
    check_name          VARCHAR  NOT NULL,
    layer               VARCHAR  NOT NULL CHECK (layer IN ('BRONZE', 'SILVER', 'GOLD')),
    severity            VARCHAR  NOT NULL CHECK (severity IN ('ERROR', 'WARN')),
    passed              BOOLEAN  NOT NULL,
    checked_rows        BIGINT   NOT NULL CHECK (checked_rows >= 0),
    failed_rows         BIGINT   NOT NULL CHECK (failed_rows >= 0),
    metric_bps          BIGINT,                         -- rate checks: failed / checked in bps
    threshold_bps       BIGINT,
    detail              VARCHAR  NOT NULL,
    checked_at          TIMESTAMP NOT NULL,
    PRIMARY KEY (run_id, check_name)
);
