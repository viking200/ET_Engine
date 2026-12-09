-- 03_silver_ddl.sql : Silver = typed, conformed, deduplicated, scoped per user. Money is BIGINT paise.

-- Billing cycles derived purely from cfg_cards (cycle_start_day, due_days_after_cycle_end).
CREATE TABLE IF NOT EXISTS silver_billing_cycles (
    user_id             VARCHAR  NOT NULL,
    card_id             VARCHAR  NOT NULL,
    billing_cycle       VARCHAR  NOT NULL CHECK (regexp_matches(billing_cycle, '^[0-9]{4}-(0[1-9]|1[0-2])$')),
    cycle_start_date    DATE     NOT NULL,
    cycle_end_date      DATE     NOT NULL,
    due_date            DATE     NOT NULL,
    PRIMARY KEY (user_id, card_id, billing_cycle),
    FOREIGN KEY (user_id, card_id) REFERENCES cfg_cards (user_id, card_id),
    CHECK (cycle_start_date <= cycle_end_date),
    CHECK (due_date >= cycle_end_date)
);

CREATE TABLE IF NOT EXISTS silver_transactions (
    user_id             VARCHAR  NOT NULL,
    txn_id              VARCHAR  NOT NULL,              -- deterministic, derived from row_hash
    row_hash            VARCHAR  NOT NULL,              -- dedup key (includes user_id)
    card_id             VARCHAR  NOT NULL,
    txn_date            DATE     NOT NULL,
    posted_date         DATE,
    billing_cycle       VARCHAR  NOT NULL CHECK (regexp_matches(billing_cycle, '^[0-9]{4}-(0[1-9]|1[0-2])$')),
    merchant_raw        VARCHAR,
    merchant_canonical  VARCHAR  NOT NULL,
    category            VARCHAR  NOT NULL,
    txn_type            VARCHAR  NOT NULL CHECK (txn_type IN ('PURCHASE', 'REFUND', 'PAYMENT', 'FEE')),
    amount_paise        BIGINT   NOT NULL CHECK (amount_paise > 0),  -- magnitude only; direction comes from txn_type
    ref_txn_id          VARCHAR,                        -- REFUND -> original PURCHASE txn_id
    is_emi_converted    BOOLEAN  NOT NULL DEFAULT FALSE,
    emi_tenure_months   INTEGER  CHECK (emi_tenure_months IS NULL OR emi_tenure_months > 0),
    source_file         VARCHAR  NOT NULL,
    run_id              VARCHAR  NOT NULL,
    PRIMARY KEY (user_id, txn_id),
    UNIQUE (user_id, row_hash),
    FOREIGN KEY (user_id, card_id, billing_cycle) REFERENCES silver_billing_cycles (user_id, card_id, billing_cycle),
    CHECK (txn_type <> 'REFUND' OR ref_txn_id IS NOT NULL),
    CHECK (NOT is_emi_converted OR (txn_type = 'PURCHASE' AND emi_tenure_months IS NOT NULL))
);

-- One row per installment. Plan-level fields repeat on each row; remaining_principal_paise is the
-- outstanding principal AFTER that installment is paid (0 on the last one).
CREATE TABLE IF NOT EXISTS silver_emi_schedules (
    user_id                     VARCHAR  NOT NULL,
    emi_id                      VARCHAR  NOT NULL,      -- deterministic, derived from txn_id
    txn_id                      VARCHAR  NOT NULL,
    card_id                     VARCHAR  NOT NULL,
    installment_no              INTEGER  NOT NULL CHECK (installment_no >= 1),
    tenure_months               INTEGER  NOT NULL CHECK (tenure_months >= 1),
    billing_cycle               VARCHAR  NOT NULL CHECK (regexp_matches(billing_cycle, '^[0-9]{4}-(0[1-9]|1[0-2])$')),
    principal_paise             BIGINT   NOT NULL CHECK (principal_paise > 0),         -- total plan principal
    processing_fee_paise        BIGINT   NOT NULL CHECK (processing_fee_paise >= 0),   -- total plan fee
    monthly_installment_paise   BIGINT   NOT NULL CHECK (monthly_installment_paise > 0), -- this row's installment amount
    principal_component_paise   BIGINT   NOT NULL CHECK (principal_component_paise >= 0),
    interest_component_paise    BIGINT   NOT NULL CHECK (interest_component_paise >= 0),
    fee_component_paise         BIGINT   NOT NULL CHECK (fee_component_paise >= 0),
    remaining_principal_paise   BIGINT   NOT NULL CHECK (remaining_principal_paise >= 0),
    run_id                      VARCHAR  NOT NULL,
    PRIMARY KEY (user_id, emi_id, installment_no),
    FOREIGN KEY (user_id, txn_id) REFERENCES silver_transactions (user_id, txn_id),
    FOREIGN KEY (user_id, card_id, billing_cycle) REFERENCES silver_billing_cycles (user_id, card_id, billing_cycle),
    CHECK (installment_no <= tenure_months),
    CHECK (monthly_installment_paise = principal_component_paise + interest_component_paise + fee_component_paise)
);
