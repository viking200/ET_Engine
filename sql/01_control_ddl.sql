-- 01_control_ddl.sql : Users, config (cfg_*) and pipeline control (ctl_*) tables.
-- Conventions (see CLAUDE.md):
--   * The app starts as a BLANK SLATE: no users, cards, rules or merchant mappings are pre-loaded.
--   * Every user-owned table is scoped by user_id (local device user registration, no passwords).
--   * All money / caps / rewards are BIGINT paise (1 INR = 100 paise).
--   * All rates are INTEGER basis points (1% = 100 bps).
--   * billing_cycle keys are ISO 'YYYY-MM'.
-- cfg_* rows are created at runtime by the API/UI (or imported from YAML in the config/ schema).

CREATE TABLE IF NOT EXISTS users (
    user_id             VARCHAR  PRIMARY KEY,           -- generated locally on device registration
    display_name        VARCHAR  NOT NULL CHECK (length(trim(display_name)) > 0),
    created_at          TIMESTAMP NOT NULL
);

CREATE TABLE IF NOT EXISTS cfg_cards (
    user_id                    VARCHAR  NOT NULL REFERENCES users (user_id),
    card_id                    VARCHAR  NOT NULL,       -- unique per user, e.g. 'MY_CARD_1'
    display_name               VARCHAR  NOT NULL,
    issuer                     VARCHAR  NOT NULL,
    network                    VARCHAR,
    currency                   VARCHAR  NOT NULL DEFAULT 'INR',
    -- Billing window: cycle starts on cycle_start_day (1-28) of each month and ends the day
    -- before the next start. due_date = cycle_end_date + due_days_after_cycle_end.
    cycle_start_day            INTEGER  NOT NULL CHECK (cycle_start_day BETWEEN 1 AND 28),
    due_days_after_cycle_end   INTEGER  NOT NULL CHECK (due_days_after_cycle_end BETWEEN 0 AND 60),
    -- Reward unit conversion: 1 reward unit = unit_value_paise_num / unit_value_paise_den paise.
    reward_unit                VARCHAR  NOT NULL CHECK (reward_unit IN ('CASHBACK', 'POINTS')),
    unit_value_paise_num       BIGINT   NOT NULL CHECK (unit_value_paise_num > 0),
    unit_value_paise_den       BIGINT   NOT NULL CHECK (unit_value_paise_den > 0),
    -- EMI conversion terms.
    emi_processing_fee_bps       INTEGER NOT NULL DEFAULT 0 CHECK (emi_processing_fee_bps >= 0),
    emi_processing_fee_min_paise BIGINT  NOT NULL DEFAULT 0 CHECK (emi_processing_fee_min_paise >= 0),
    emi_interest_rate_bps_annual INTEGER NOT NULL DEFAULT 0 CHECK (emi_interest_rate_bps_annual >= 0),
    emi_allowed_tenures_months   INTEGER[] NOT NULL DEFAULT [],
    created_at                 TIMESTAMP NOT NULL DEFAULT current_timestamp,
    is_active                  BOOLEAN  NOT NULL DEFAULT TRUE,  -- FALSE = retired: history kept, API refuses new txns
    PRIMARY KEY (user_id, card_id)
);

CREATE TABLE IF NOT EXISTS cfg_reward_rules (
    user_id             VARCHAR  NOT NULL,
    rule_id             VARCHAR  NOT NULL,              -- unique per user
    card_id             VARCHAR  NOT NULL,
    rule_name           VARCHAR  NOT NULL,
    match_type          VARCHAR  NOT NULL CHECK (match_type IN ('MERCHANT', 'CATEGORY', 'DEFAULT')),
    match_value         VARCHAR,                        -- canonical merchant or category; NULL for DEFAULT
    priority            INTEGER  NOT NULL CHECK (priority >= 0),  -- lower value wins; DEFAULT should be highest number
    reward_rate_bps     INTEGER  NOT NULL CHECK (reward_rate_bps BETWEEN 0 AND 10000),
    is_excluded         BOOLEAN  NOT NULL DEFAULT FALSE, -- TRUE => earns nothing, cap_status = 'EXCLUDED'
    min_txn_paise       BIGINT   NOT NULL DEFAULT 0 CHECK (min_txn_paise >= 0),
    is_capped           BOOLEAN  NOT NULL DEFAULT FALSE,
    cap_amount_paise    BIGINT   CHECK (cap_amount_paise IS NULL OR cap_amount_paise > 0),
    cap_window_type     VARCHAR  NOT NULL DEFAULT 'NONE'
                        -- CYCLE = billing cycle, MONTH/QUARTER/YEAR = calendar month/quarter/year of txn_date,
                        -- ROLLING_90D = the 90 days ending on txn_date (inclusive)
                        CHECK (cap_window_type IN ('NONE', 'CYCLE', 'MONTH', 'QUARTER', 'YEAR', 'ROLLING_90D')),
    cap_group           VARCHAR,                        -- rules sharing a cap_group share one cap bucket
    is_active           BOOLEAN  NOT NULL DEFAULT TRUE,
    PRIMARY KEY (user_id, rule_id),
    FOREIGN KEY (user_id, card_id) REFERENCES cfg_cards (user_id, card_id),
    CHECK ((match_type = 'DEFAULT') = (match_value IS NULL)),
    CHECK (NOT is_capped OR (cap_amount_paise IS NOT NULL AND cap_window_type <> 'NONE' AND cap_group IS NOT NULL)),
    CHECK (is_capped OR (cap_amount_paise IS NULL AND cap_window_type = 'NONE')),
    CHECK (NOT is_excluded OR reward_rate_bps = 0)
);

CREATE TABLE IF NOT EXISTS cfg_merchant_map (
    user_id             VARCHAR  NOT NULL REFERENCES users (user_id),
    map_id              VARCHAR  NOT NULL,
    match_kind          VARCHAR  NOT NULL CHECK (match_kind IN ('EXACT', 'PREFIX', 'CONTAINS')),
    merchant_pattern    VARCHAR  NOT NULL,              -- compared against upper-cased, trimmed raw merchant
    canonical_merchant  VARCHAR  NOT NULL,
    category            VARCHAR  NOT NULL,
    mcc_code            VARCHAR  CHECK (mcc_code IS NULL OR regexp_full_match(mcc_code, '[0-9]{4}')),  -- ISO 18245 MCC
    priority            INTEGER  NOT NULL CHECK (priority >= 0),  -- lower value wins
    is_active           BOOLEAN  NOT NULL DEFAULT TRUE,
    PRIMARY KEY (user_id, map_id)
);

-- Pipeline control / audit ----------------------------------------------------------------

CREATE TABLE IF NOT EXISTS ctl_pipeline_runs (
    run_id              VARCHAR  PRIMARY KEY,
    user_id             VARCHAR  NOT NULL REFERENCES users (user_id),
    started_at          TIMESTAMP NOT NULL,
    finished_at         TIMESTAMP,
    -- SUCCESS: all DQ gates passed | WARN: only WARN-level checks failed | DQ_FAILED: an ERROR-level DQ gate failed
    -- (data written, flagged) | FAILED: the run raised before finishing.
    status              VARCHAR  NOT NULL CHECK (status IN ('RUNNING', 'SUCCESS', 'WARN', 'DQ_FAILED', 'FAILED')),
    config_hash         VARCHAR  NOT NULL,
    rows_bronze         BIGINT   NOT NULL DEFAULT 0,
    rows_silver         BIGINT   NOT NULL DEFAULT 0,
    rows_gold           BIGINT   NOT NULL DEFAULT 0,
    error_message       VARCHAR
);

CREATE TABLE IF NOT EXISTS ctl_file_ingest (
    user_id             VARCHAR  NOT NULL REFERENCES users (user_id),
    file_hash           VARCHAR  NOT NULL,              -- sha256 of file bytes; re-ingest of same file is a no-op
    source_file         VARCHAR  NOT NULL,
    first_run_id        VARCHAR  NOT NULL REFERENCES ctl_pipeline_runs (run_id),
    row_count           BIGINT   NOT NULL CHECK (row_count >= 0),
    ingested_at         TIMESTAMP NOT NULL,
    PRIMARY KEY (user_id, file_hash)
);

-- Data-quality results live in gold_dq_results (sql/04_gold_ddl.sql).
