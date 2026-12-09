-- 02_bronze_ddl.sql : Bronze = raw, append-only landing of input files. No cleansing, no typing.
-- Amounts and dates stay as the raw strings from the source; silver parses them to BIGINT paise / DATE.
-- Scoped per user. Idempotency: (user_id, file_hash, source_row_number) is unique; row_hash dedupes rows.

CREATE TABLE IF NOT EXISTS bronze_transactions (
    user_id              VARCHAR  NOT NULL,
    file_hash            VARCHAR  NOT NULL,
    source_file          VARCHAR  NOT NULL,
    source_row_number    INTEGER  NOT NULL CHECK (source_row_number > 0),
    card_id_raw          VARCHAR,
    txn_date_raw         VARCHAR,
    posted_date_raw      VARCHAR,
    merchant_raw         VARCHAR,
    description_raw      VARCHAR,
    amount_raw           VARCHAR,                       -- e.g. '1,299.00'; never parsed as float
    txn_type_raw         VARCHAR,                       -- PURCHASE | REFUND | PAYMENT | FEE
    ref_txn_id_raw       VARCHAR,                       -- original txn reference for refunds
    is_emi_converted_raw VARCHAR,
    emi_tenure_months_raw VARCHAR,
    row_hash             VARCHAR  NOT NULL,             -- sha256 over user_id + normalized business columns
    run_id               VARCHAR  NOT NULL REFERENCES ctl_pipeline_runs (run_id),
    ingested_at          TIMESTAMP NOT NULL,
    PRIMARY KEY (user_id, file_hash, source_row_number),
    FOREIGN KEY (user_id, file_hash) REFERENCES ctl_file_ingest (user_id, file_hash)
);

CREATE INDEX IF NOT EXISTS idx_bronze_txn_row_hash ON bronze_transactions (user_id, row_hash);
