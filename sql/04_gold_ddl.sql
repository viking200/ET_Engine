-- 04_gold_ddl.sql : Gold = business-facing ledgers, scoped per user. Two SEPARATE ledgers (CLAUDE.md rule 5):
--   gold_cycle_summary : spend / EMI / payment liability. Never reduced by unsettled rewards.
--   gold_reward_ledger : reward accruals with numeric amounts and a separate cap_status flag.

CREATE TABLE IF NOT EXISTS gold_cycle_summary (
    user_id                     VARCHAR  NOT NULL,
    card_id                     VARCHAR  NOT NULL,
    billing_cycle               VARCHAR  NOT NULL CHECK (regexp_matches(billing_cycle, '^[0-9]{4}-(0[1-9]|1[0-2])$')),
    cycle_start_date            DATE     NOT NULL,
    cycle_end_date              DATE     NOT NULL,
    due_date                    DATE     NOT NULL,
    opening_balance_paise       BIGINT   NOT NULL,      -- prior cycle closing balance (signed: credit balance < 0)
    purchases_paise             BIGINT   NOT NULL CHECK (purchases_paise >= 0),   -- non-EMI purchases
    emi_installments_paise      BIGINT   NOT NULL CHECK (emi_installments_paise >= 0),
    fees_paise                  BIGINT   NOT NULL CHECK (fees_paise >= 0),
    refunds_paise               BIGINT   NOT NULL CHECK (refunds_paise >= 0),
    payments_paise              BIGINT   NOT NULL CHECK (payments_paise >= 0),
    closing_balance_paise       BIGINT   NOT NULL,      -- opening + purchases + emi + fees - refunds - payments
    total_due_paise             BIGINT   NOT NULL CHECK (total_due_paise >= 0),   -- max(closing, 0)
    emi_outstanding_principal_paise BIGINT NOT NULL CHECK (emi_outstanding_principal_paise >= 0),
    txn_count                   BIGINT   NOT NULL CHECK (txn_count >= 0),
    run_id                      VARCHAR  NOT NULL,
    PRIMARY KEY (user_id, card_id, billing_cycle),
    FOREIGN KEY (user_id, card_id) REFERENCES cfg_cards (user_id, card_id),
    CHECK (closing_balance_paise = opening_balance_paise + purchases_paise + emi_installments_paise
                                   + fees_paise - refunds_paise - payments_paise)
);

CREATE TABLE IF NOT EXISTS gold_reward_ledger (
    user_id                     VARCHAR  NOT NULL,
    ledger_id                   VARCHAR  NOT NULL,      -- deterministic: txn_id + entry_type
    txn_id                      VARCHAR  NOT NULL,
    card_id                     VARCHAR  NOT NULL,
    billing_cycle               VARCHAR  NOT NULL CHECK (regexp_matches(billing_cycle, '^[0-9]{4}-(0[1-9]|1[0-2])$')),
    rule_id                     VARCHAR  NOT NULL,
    entry_type                  VARCHAR  NOT NULL CHECK (entry_type IN ('ACCRUAL', 'REVERSAL')),  -- REVERSAL for refunds
    eligible_spend_paise        BIGINT   NOT NULL CHECK (eligible_spend_paise >= 0),
    reward_rate_bps             INTEGER  NOT NULL CHECK (reward_rate_bps >= 0),
    raw_reward_paise            BIGINT   NOT NULL CHECK (raw_reward_paise >= 0),      -- before cap: eligible * bps / 10000
    capped_reward_paise         BIGINT   NOT NULL CHECK (capped_reward_paise >= 0),   -- strictly numeric; 0 when fully capped/excluded
    cap_status                  VARCHAR  NOT NULL CHECK (cap_status IN ('APPLIED', 'CAPPED', 'EXCLUDED')),
    cap_group                   VARCHAR,
    cap_window_key              VARCHAR,                -- e.g. '2026-03' (cycle/month), '2026-Q1', '2026'
    reward_units                BIGINT   NOT NULL CHECK (reward_units >= 0),          -- native units (points / cashback paise)
    settlement_status           VARCHAR  NOT NULL DEFAULT 'UNSETTLED' CHECK (settlement_status IN ('UNSETTLED', 'SETTLED')),
    run_id                      VARCHAR  NOT NULL,
    PRIMARY KEY (user_id, ledger_id),
    FOREIGN KEY (user_id, txn_id) REFERENCES silver_transactions (user_id, txn_id),
    FOREIGN KEY (user_id, rule_id) REFERENCES cfg_reward_rules (user_id, rule_id),
    -- APPLIED: reward fully granted. CAPPED: cap bound the reward (capped < raw, may be 0 or partial).
    -- EXCLUDED: rule/category excluded (capped = 0).
    CHECK (cap_status <> 'APPLIED'  OR capped_reward_paise = raw_reward_paise),
    CHECK (cap_status <> 'CAPPED'   OR capped_reward_paise < raw_reward_paise),
    CHECK (cap_status <> 'EXCLUDED' OR capped_reward_paise = 0)
);

-- Cap consumption per user / card / cap bucket / window (rebuilt deterministically each run).
CREATE TABLE IF NOT EXISTS gold_cap_usage (
    user_id                     VARCHAR  NOT NULL,
    card_id                     VARCHAR  NOT NULL,
    cap_group                   VARCHAR  NOT NULL,
    cap_window_type             VARCHAR  NOT NULL CHECK (cap_window_type IN ('CYCLE', 'MONTH', 'QUARTER', 'YEAR')),
    cap_window_key              VARCHAR  NOT NULL,
    cap_amount_paise            BIGINT   NOT NULL CHECK (cap_amount_paise > 0),
    used_paise                  BIGINT   NOT NULL CHECK (used_paise >= 0),
    remaining_paise             BIGINT   NOT NULL CHECK (remaining_paise >= 0),
    run_id                      VARCHAR  NOT NULL,
    PRIMARY KEY (user_id, card_id, cap_group, cap_window_key),
    FOREIGN KEY (user_id, card_id) REFERENCES cfg_cards (user_id, card_id),
    CHECK (used_paise <= cap_amount_paise),
    CHECK (remaining_paise = cap_amount_paise - used_paise)
);

-- Reward balance per card/cycle, kept apart from gold_cycle_summary liability.
CREATE TABLE IF NOT EXISTS gold_reward_summary (
    user_id                     VARCHAR  NOT NULL,
    card_id                     VARCHAR  NOT NULL,
    billing_cycle               VARCHAR  NOT NULL CHECK (regexp_matches(billing_cycle, '^[0-9]{4}-(0[1-9]|1[0-2])$')),
    accrued_reward_paise        BIGINT   NOT NULL CHECK (accrued_reward_paise >= 0),
    reversed_reward_paise       BIGINT   NOT NULL CHECK (reversed_reward_paise >= 0),
    net_reward_paise            BIGINT   NOT NULL,
    net_reward_units            BIGINT   NOT NULL,
    unsettled_reward_paise      BIGINT   NOT NULL,
    run_id                      VARCHAR  NOT NULL,
    PRIMARY KEY (user_id, card_id, billing_cycle),
    FOREIGN KEY (user_id, card_id) REFERENCES cfg_cards (user_id, card_id),
    CHECK (net_reward_paise = accrued_reward_paise - reversed_reward_paise)
);
