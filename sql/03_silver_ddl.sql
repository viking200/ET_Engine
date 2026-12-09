-- 03_silver_ddl.sql : Silver = typed, conformed, deduplicated, scoped per user. Money is BIGINT paise.
-- Silver is a deterministic rebuild of one user's bronze + cfg_* rows (see src/cc_engine/silver.py).

-- Billing cycles derived purely from cfg_cards (cycle_start_day, due_days_after_cycle_end).
-- billing_cycle = 'YYYY-MM' of the month in which the cycle STARTS. Cycles are contiguous per card.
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
    merchant_key        VARCHAR  NOT NULL,              -- cfg_merchant_map.canonical_merchant, else normalized raw
    category            VARCHAR  NOT NULL,              -- cfg_merchant_map.category, else 'OTHER'
    mcc_code            VARCHAR,                        -- cfg_merchant_map.mcc_code (NULL when unmapped)
    merchant_map_id     VARCHAR,                        -- winning cfg_merchant_map row (NULL when unmapped)
    txn_type            VARCHAR  NOT NULL CHECK (txn_type IN ('PURCHASE', 'REFUND', 'PAYMENT', 'FEE')),
    amount_paise        BIGINT   NOT NULL CHECK (amount_paise > 0),  -- magnitude only; direction comes from txn_type
    source_txn_ref      VARCHAR,                        -- source system's own reference (bronze.txn_ref_raw)
    ref_txn_id          VARCHAR,                        -- REFUND -> original PURCHASE txn_id
    is_emi_converted    BOOLEAN  NOT NULL DEFAULT FALSE,
    emi_tenure_months   INTEGER  CHECK (emi_tenure_months IS NULL OR emi_tenure_months > 0),
    is_settled          BOOLEAN  NOT NULL DEFAULT FALSE, -- synced from silver_cycle_status (see silver.py)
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

-- Statement status of every billing cycle as of a given date (rebuilt each run).
--   statement_due_paise = max(0, non-EMI purchases + fees + EMI installments billed in the cycle - refunds)
--   Payments (and any credit from a cycle whose refunds exceed its charges) are applied oldest-cycle-first.
--   OPEN    : as_of_date <= cycle_end_date (statement not generated yet)
--   BILLED  : statement generated, nothing applied yet, statement_due_paise > 0
--   PARTIAL : 0 < paid_applied_paise < statement_due_paise
--   CLEARED : paid_applied_paise = statement_due_paise (includes a zero statement)
CREATE TABLE IF NOT EXISTS silver_cycle_status (
    user_id                     VARCHAR  NOT NULL,
    card_id                     VARCHAR  NOT NULL,
    billing_cycle               VARCHAR  NOT NULL CHECK (regexp_matches(billing_cycle, '^[0-9]{4}-(0[1-9]|1[0-2])$')),
    as_of_date                  DATE     NOT NULL,
    status                      VARCHAR  NOT NULL CHECK (status IN ('OPEN', 'BILLED', 'PARTIAL', 'CLEARED')),
    statement_due_paise         BIGINT   NOT NULL CHECK (statement_due_paise >= 0),
    paid_applied_paise          BIGINT   NOT NULL CHECK (paid_applied_paise >= 0),
    outstanding_paise           BIGINT   NOT NULL CHECK (outstanding_paise >= 0),
    run_id                      VARCHAR  NOT NULL,
    PRIMARY KEY (user_id, card_id, billing_cycle),
    FOREIGN KEY (user_id, card_id, billing_cycle) REFERENCES silver_billing_cycles (user_id, card_id, billing_cycle),
    CHECK (paid_applied_paise <= statement_due_paise),
    CHECK (outstanding_paise = statement_due_paise - paid_applied_paise),
    CHECK (status <> 'CLEARED' OR outstanding_paise = 0),
    CHECK (status <> 'PARTIAL' OR (paid_applied_paise > 0 AND outstanding_paise > 0)),
    CHECK (status <> 'BILLED'  OR (paid_applied_paise = 0 AND outstanding_paise > 0))
);

-- Bronze rows that parse but cannot be conformed against the user's cfg_* (unknown card, EMI tenure not
-- offered, refund pointing at no purchase, ...). Rebuilt each run, so fixing config re-admits them.
CREATE TABLE IF NOT EXISTS silver_rejects (
    user_id             VARCHAR  NOT NULL,
    row_hash            VARCHAR  NOT NULL,
    file_hash           VARCHAR  NOT NULL,
    source_row_number   INTEGER  NOT NULL,
    reason_code         VARCHAR  NOT NULL,
    reason_detail       VARCHAR  NOT NULL,
    run_id              VARCHAR  NOT NULL,
    PRIMARY KEY (user_id, row_hash)
);
