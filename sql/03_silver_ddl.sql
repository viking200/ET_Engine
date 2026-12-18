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
    category            VARCHAR  NOT NULL,              -- cfg_merchant_map.category, else the file's category, else 'OTHER'
    mcc_code            VARCHAR,                        -- cfg_merchant_map.mcc_code (NULL when unmapped)
    merchant_map_id     VARCHAR,                        -- winning cfg_merchant_map row (NULL when unmapped)
    txn_mcc_code        VARCHAR,                        -- MCC given with the transaction itself (NULL when omitted)
    txn_type            VARCHAR  NOT NULL CHECK (txn_type IN ('PURCHASE', 'REFUND', 'PAYMENT', 'FEE')),
    amount_paise        BIGINT   NOT NULL CHECK (amount_paise > 0),  -- magnitude only; direction comes from txn_type
    source_txn_ref      VARCHAR,                        -- source system's own reference (bronze.txn_ref_raw)
    ref_txn_id          VARCHAR,                        -- REFUND -> original PURCHASE txn_id (NULL when unlinked)
    is_unlinked_refund  BOOLEAN  NOT NULL DEFAULT FALSE, -- REFUND the user booked without an original purchase
    is_emi_converted    BOOLEAN  NOT NULL DEFAULT FALSE,
    emi_tenure_months   INTEGER  CHECK (emi_tenure_months IS NULL OR emi_tenure_months > 0),
    is_settled          BOOLEAN  NOT NULL DEFAULT FALSE, -- synced from silver_cycle_status (see silver.py)
    source_file         VARCHAR  NOT NULL,
    run_id              VARCHAR  NOT NULL,
    PRIMARY KEY (user_id, txn_id),
    UNIQUE (user_id, row_hash),
    FOREIGN KEY (user_id, card_id, billing_cycle) REFERENCES silver_billing_cycles (user_id, card_id, billing_cycle),
    -- a refund names its purchase, or is explicitly unlinked: never both, never neither
    CHECK (txn_type <> 'REFUND' OR (ref_txn_id IS NOT NULL) <> is_unlinked_refund),
    CHECK (NOT is_unlinked_refund OR txn_type = 'REFUND'),
    CHECK (NOT is_emi_converted OR (txn_type = 'PURCHASE' AND emi_tenure_months IS NOT NULL))
);

-- One row per installment of the FULL schedule, computed when the purchase is converted. Plan-level fields
-- repeat on each row; remaining_principal_paise is the outstanding principal AFTER that installment is paid
-- (0 on the last one). An installment is POSTED (billed in its cycle) only once that cycle has started:
-- posts_on = the cycle's start date (installment 1: the purchase's own posting date), is_posted =
-- posts_on <= the run's as-of date. Scheduled (future) installments reference cycles that are not
-- materialized in silver_billing_cycles yet, so billing_cycle carries no FK; the cycle appears when it opens.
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
    posts_on                    DATE     NOT NULL,      -- date the installment is billed (its cycle opens)
    is_posted                   BOOLEAN  NOT NULL,      -- posts_on <= as-of date of the run
    run_id                      VARCHAR  NOT NULL,
    PRIMARY KEY (user_id, emi_id, installment_no),
    FOREIGN KEY (user_id, txn_id) REFERENCES silver_transactions (user_id, txn_id),
    CHECK (installment_no <= tenure_months),
    CHECK (monthly_installment_paise = principal_component_paise + interest_component_paise + fee_component_paise)
);

-- One row per EMI plan (EMI-converted purchase), derived from silver_emi_schedules as of the run's date.
--   OPEN   : installments remain (installments_posted < tenure_months)
--   CLOSED : every installment has posted (installments_posted = tenure_months)
CREATE TABLE IF NOT EXISTS silver_emi_plans (
    user_id                     VARCHAR  NOT NULL,
    emi_id                      VARCHAR  NOT NULL,
    txn_id                      VARCHAR  NOT NULL,
    card_id                     VARCHAR  NOT NULL,
    tenure_months               INTEGER  NOT NULL CHECK (tenure_months >= 1),
    principal_paise             BIGINT   NOT NULL CHECK (principal_paise > 0),
    processing_fee_paise        BIGINT   NOT NULL CHECK (processing_fee_paise >= 0),
    installments_posted         INTEGER  NOT NULL CHECK (installments_posted >= 0),
    posted_paise                BIGINT   NOT NULL CHECK (posted_paise >= 0),  -- sum of posted installments
    remaining_principal_paise   BIGINT   NOT NULL CHECK (remaining_principal_paise >= 0),  -- after the last posted one
    first_cycle                 VARCHAR  NOT NULL,
    last_cycle                  VARCHAR  NOT NULL,
    next_cycle                  VARCHAR,                -- cycle of the next scheduled installment (NULL when CLOSED)
    next_posts_on               DATE,
    plan_status                 VARCHAR  NOT NULL CHECK (plan_status IN ('OPEN', 'CLOSED')),
    as_of_date                  DATE     NOT NULL,
    run_id                      VARCHAR  NOT NULL,
    PRIMARY KEY (user_id, emi_id),
    UNIQUE (user_id, txn_id),
    FOREIGN KEY (user_id, txn_id) REFERENCES silver_transactions (user_id, txn_id),
    CHECK (installments_posted <= tenure_months),
    CHECK (remaining_principal_paise <= principal_paise),
    CHECK ((plan_status = 'CLOSED') = (installments_posted = tenure_months)),
    CHECK ((plan_status = 'CLOSED') = (next_cycle IS NULL))
);

-- Statement status of every billing cycle as of a given date (rebuilt each run).
--   billed_paise        = non-EMI purchases + fees + EMI installments posted in the cycle (as of as_of_date)
--   refunds_paise       = refunds posted in the cycle; statement_due_paise = max(0, billed - refunds)
--   Payments and surplus credit (a cycle whose refunds exceed its charges) are walked in
--   (effective_date, event_rank, id) order and each settles the oldest cycle with a due first (settlement.py);
--   paid_applied = payments_applied + credit_applied; net_due = billed - refunds - credit_applied - payments_applied
--   (negative = credit the cycle released to other cycles); outstanding = max(0, net_due).
--   OPEN    : as_of_date <= cycle_end_date (statement not generated yet)
--   BILLED  : statement generated, no payment applied, net_due_paise > 0 (carried credit may have reduced it)
--   PARTIAL : payments_applied_paise > 0 and net_due_paise > 0
--   CLEARED : net_due_paise <= 0 (includes a zero statement and a credit)
CREATE TABLE IF NOT EXISTS silver_cycle_status (
    user_id                     VARCHAR  NOT NULL,
    card_id                     VARCHAR  NOT NULL,
    billing_cycle               VARCHAR  NOT NULL CHECK (regexp_matches(billing_cycle, '^[0-9]{4}-(0[1-9]|1[0-2])$')),
    as_of_date                  DATE     NOT NULL,
    status                      VARCHAR  NOT NULL CHECK (status IN ('OPEN', 'BILLED', 'PARTIAL', 'CLEARED')),
    statement_due_paise         BIGINT   NOT NULL CHECK (statement_due_paise >= 0),
    paid_applied_paise          BIGINT   NOT NULL CHECK (paid_applied_paise >= 0),
    outstanding_paise           BIGINT   NOT NULL CHECK (outstanding_paise >= 0),
    billed_paise                BIGINT   NOT NULL CHECK (billed_paise >= 0),
    refunds_paise               BIGINT   NOT NULL CHECK (refunds_paise >= 0),
    payments_applied_paise      BIGINT   NOT NULL CHECK (payments_applied_paise >= 0),
    credit_applied_paise        BIGINT   NOT NULL CHECK (credit_applied_paise >= 0),
    net_due_paise               BIGINT   NOT NULL,
    run_id                      VARCHAR  NOT NULL,
    PRIMARY KEY (user_id, card_id, billing_cycle),
    FOREIGN KEY (user_id, card_id, billing_cycle) REFERENCES silver_billing_cycles (user_id, card_id, billing_cycle),
    CHECK (statement_due_paise = GREATEST(billed_paise - refunds_paise, 0)),
    CHECK (paid_applied_paise = payments_applied_paise + credit_applied_paise),
    CHECK (paid_applied_paise <= statement_due_paise),
    CHECK (net_due_paise = billed_paise - refunds_paise - credit_applied_paise - payments_applied_paise),
    CHECK (outstanding_paise = GREATEST(net_due_paise, 0)),
    CHECK (outstanding_paise = statement_due_paise - paid_applied_paise),
    CHECK (status <> 'CLEARED' OR net_due_paise <= 0),
    CHECK (status <> 'PARTIAL' OR (payments_applied_paise > 0 AND net_due_paise > 0)),
    CHECK (status <> 'BILLED'  OR (payments_applied_paise = 0 AND net_due_paise > 0))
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
