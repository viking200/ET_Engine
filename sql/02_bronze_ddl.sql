-- 02_bronze_ddl.sql : Bronze = raw, append-only landing of input files. No cleansing, no typing.
-- Amounts and dates stay as the raw strings from the source; silver parses them to BIGINT paise / DATE.
-- Scoped per user. Idempotency:
--   * file level : (user_id, file_hash) in ctl_file_ingest; re-ingesting the same bytes is a recorded no-op.
--   * row level  : row_hash = sha256(user_id + normalized business columns + occurrence number of that
--                  identical tuple inside its file). Overlapping exports yield the same row_hash, so silver
--                  dedupes them, while two genuinely identical purchases in one file stay distinct.
-- Structurally malformed rows never enter bronze_transactions; they land in bronze_quarantine.
-- User-deleted transactions: their bronze rows are removed and tombstoned in ctl_deleted_transactions; the same
-- row met again in a later file is quarantined with reason DELETED_BY_USER (not counted as a DQ problem).

-- One row per ingestion attempt of one file (including skipped re-ingests). Append-only.
CREATE TABLE IF NOT EXISTS bronze_ingestion_runs (
    user_id              VARCHAR  NOT NULL REFERENCES users (user_id),
    ingestion_id         VARCHAR  NOT NULL,             -- deterministic: '<run_id>:<attempt no. within run>'
    run_id               VARCHAR  NOT NULL REFERENCES ctl_pipeline_runs (run_id),
    file_hash            VARCHAR  NOT NULL,
    source_file          VARCHAR  NOT NULL,
    status               VARCHAR  NOT NULL CHECK (status IN ('LOADED', 'SKIPPED_DUPLICATE_FILE')),
    rows_read            BIGINT   NOT NULL CHECK (rows_read >= 0),
    rows_loaded          BIGINT   NOT NULL CHECK (rows_loaded >= 0),
    rows_quarantined     BIGINT   NOT NULL CHECK (rows_quarantined >= 0),
    rows_duplicate       BIGINT   NOT NULL CHECK (rows_duplicate >= 0),  -- loaded rows whose row_hash already existed
    started_at           TIMESTAMP NOT NULL,
    finished_at          TIMESTAMP NOT NULL,
    PRIMARY KEY (user_id, ingestion_id),
    CHECK (rows_read = rows_loaded + rows_quarantined),
    CHECK (rows_duplicate <= rows_loaded),
    CHECK (status <> 'SKIPPED_DUPLICATE_FILE' OR rows_read = 0)
);

CREATE TABLE IF NOT EXISTS bronze_transactions (
    user_id              VARCHAR  NOT NULL,
    file_hash            VARCHAR  NOT NULL,
    source_file          VARCHAR  NOT NULL,
    source_row_number    INTEGER  NOT NULL CHECK (source_row_number > 0),  -- 1 = first data row after header
    card_id_raw          VARCHAR,
    txn_date_raw         VARCHAR,
    posted_date_raw      VARCHAR,
    merchant_raw         VARCHAR,
    description_raw      VARCHAR,
    amount_raw           VARCHAR,                       -- e.g. '1,299.00'; never parsed as float
    txn_type_raw         VARCHAR,                       -- PURCHASE | REFUND | PAYMENT | FEE
    txn_ref_raw          VARCHAR,                       -- source system's own reference for this txn (optional)
    ref_txn_id_raw       VARCHAR,                       -- REFUND: txn_ref_raw of the original purchase
    is_emi_converted_raw VARCHAR,
    emi_tenure_months_raw VARCHAR,
    category_raw         VARCHAR,                       -- statement's own category (optional; fallback when unmapped)
    is_unlinked_refund_raw VARCHAR,                     -- REFUND explicitly booked without an original purchase
    mcc_code_raw         VARCHAR,                       -- MCC given with the transaction (optional)
    row_hash             VARCHAR  NOT NULL,             -- sha256 over user_id + normalized business columns
    run_id               VARCHAR  NOT NULL REFERENCES ctl_pipeline_runs (run_id),
    ingested_at          TIMESTAMP NOT NULL,
    PRIMARY KEY (user_id, file_hash, source_row_number),
    FOREIGN KEY (user_id, file_hash) REFERENCES ctl_file_ingest (user_id, file_hash)
);

CREATE INDEX IF NOT EXISTS idx_bronze_txn_row_hash ON bronze_transactions (user_id, row_hash);

-- Rows rejected at landing (wrong field count, missing required field, unparseable amount/date, ...).
CREATE TABLE IF NOT EXISTS bronze_quarantine (
    user_id              VARCHAR  NOT NULL,
    file_hash            VARCHAR  NOT NULL,
    source_file          VARCHAR  NOT NULL,
    source_row_number    INTEGER  NOT NULL CHECK (source_row_number > 0),
    raw_record           VARCHAR  NOT NULL,             -- JSON array of the raw CSV fields, verbatim
    reason_code          VARCHAR  NOT NULL,             -- first failing check, e.g. 'BAD_AMOUNT'
    reason_detail        VARCHAR  NOT NULL,             -- every failing check, '; '-separated
    run_id               VARCHAR  NOT NULL REFERENCES ctl_pipeline_runs (run_id),
    ingested_at          TIMESTAMP NOT NULL,
    PRIMARY KEY (user_id, file_hash, source_row_number),
    FOREIGN KEY (user_id, file_hash) REFERENCES ctl_file_ingest (user_id, file_hash)
);
