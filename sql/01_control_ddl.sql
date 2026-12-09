-- 01_control_ddl.sql : Config (cfg_*) and pipeline control (ctl_*) tables.
-- Conventions (see CLAUDE.md):
--   * All money / caps / rewards are BIGINT paise (1 INR = 100 paise).
--   * All rates are INTEGER basis points (1% = 100 bps).
--   * billing_cycle keys are ISO 'YYYY-MM'.
-- cfg_* tables are loaded from config/*.yaml by config_loader.py (full reload per run).

CREATE TABLE IF NOT EXISTS cfg_cards (
    card_id                    VARCHAR  PRIMARY KEY,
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
    emi_processing_fee_bps     INTEGER  NOT NULL DEFAULT 0 CHECK (emi_processing_fee_bps >= 0),
    emi_processing_fee_min_paise BIGINT NOT NULL DEFAULT 0 CHECK (emi_processing_fee_min_paise >= 0),
    emi_interest_rate_bps_annual INTEGER NOT NULL DEFAULT 0 CHECK (emi_interest_rate_bps_annual >= 0),
    emi_allowed_tenures_months INTEGER[] NOT NULL DEFAULT []
);

CREATE TABLE IF NOT EXISTS cfg_reward_rules (
    rule_id             VARCHAR  PRIMARY KEY,           -- e.g. 'FLIPKART_AXIS.FLIPKART_MYNTRA'
    card_id             VARCHAR  NOT NULL REFERENCES cfg_cards (card_id),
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
                        CHECK (cap_window_type IN ('NONE', 'CYCLE', 'MONTH', 'QUARTER', 'YEAR')),
    cap_group           VARCHAR,                        -- rules sharing a cap_group share one cap bucket
    is_active           BOOLEAN  NOT NULL DEFAULT TRUE,
    CHECK ((match_type = 'DEFAULT') = (match_value IS NULL)),
    CHECK (NOT is_capped OR (cap_amount_paise IS NOT NULL AND cap_window_type <> 'NONE' AND cap_group IS NOT NULL)),
    CHECK (is_capped OR (cap_amount_paise IS NULL AND cap_window_type = 'NONE')),
    CHECK (NOT is_excluded OR reward_rate_bps = 0)
);

CREATE TABLE IF NOT EXISTS cfg_merchant_map (
    map_id              VARCHAR  PRIMARY KEY,
    match_kind          VARCHAR  NOT NULL CHECK (match_kind IN ('EXACT', 'PREFIX', 'CONTAINS')),
    merchant_pattern    VARCHAR  NOT NULL,              -- compared against upper-cased, trimmed raw merchant
    canonical_merchant  VARCHAR  NOT NULL,
    category            VARCHAR  NOT NULL,
    priority            INTEGER  NOT NULL CHECK (priority >= 0),  -- lower value wins
    is_active           BOOLEAN  NOT NULL DEFAULT TRUE
);

-- Pipeline control / audit ----------------------------------------------------------------

CREATE TABLE IF NOT EXISTS ctl_pipeline_runs (
    run_id              VARCHAR  PRIMARY KEY,
    started_at          TIMESTAMP NOT NULL,
    finished_at         TIMESTAMP,
    status              VARCHAR  NOT NULL CHECK (status IN ('RUNNING', 'SUCCESS', 'FAILED')),
    config_hash         VARCHAR  NOT NULL,
    rows_bronze         BIGINT   NOT NULL DEFAULT 0,
    rows_silver         BIGINT   NOT NULL DEFAULT 0,
    rows_gold           BIGINT   NOT NULL DEFAULT 0,
    error_message       VARCHAR
);

CREATE TABLE IF NOT EXISTS ctl_file_ingest (
    file_hash           VARCHAR  PRIMARY KEY,           -- sha256 of file bytes; re-ingest of same file is a no-op
    source_file         VARCHAR  NOT NULL,
    first_run_id        VARCHAR  NOT NULL REFERENCES ctl_pipeline_runs (run_id),
    row_count           BIGINT   NOT NULL CHECK (row_count >= 0),
    ingested_at         TIMESTAMP NOT NULL
);

CREATE TABLE IF NOT EXISTS ctl_dq_results (
    run_id              VARCHAR  NOT NULL REFERENCES ctl_pipeline_runs (run_id),
    check_name          VARCHAR  NOT NULL,
    layer               VARCHAR  NOT NULL CHECK (layer IN ('CONFIG', 'BRONZE', 'SILVER', 'GOLD')),
    severity            VARCHAR  NOT NULL CHECK (severity IN ('ERROR', 'WARN')),
    passed              BOOLEAN  NOT NULL,
    failed_rows         BIGINT   NOT NULL DEFAULT 0 CHECK (failed_rows >= 0),
    detail              VARCHAR,
    PRIMARY KEY (run_id, check_name)
);
