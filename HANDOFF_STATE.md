# HANDOFF_STATE

## Status
Phase 1 in progress. Done: DDLs (user-scoped), empty `config/` starters, 4 test card profiles in `tests/fixtures/`,
`models.py`, `config_loader.py`, **`control.py`, `parsing.py`, `bronze.py`, `silver.py`**.
Not started: `gold.py`, `dq.py`, `pipeline.py`. **Paused before gold.py for review.**

## Tests
`pytest -v` -> **119 passed** (Python 3.13, duckdb 2.0.1, pydantic 2.14, pytest 9.2; deps installed in a local
`.venv`, gitignored: `python -m venv .venv; .\.venv\Scripts\python -m pip install -e .`).
- `test_cycle_mapper.py` (58): fixtures loaded with `strict_labels=True` + every header claim asserted; 15 hand-checked
  boundary dates over the 4 cards (leap day, Feb 28/29 due dates, 9th->8th across year end, last-day/start-day
  flips); exhaustive property test for start days 1..28 over 2023-2025 (contiguous, no gap/overlap, ISO key sorts);
  invalid start days; due-day bounds 0/60; key arithmetic; DB integration incl. posted_date anchor + gap cycles.
- `test_bronze.py` (38): amount/date parsers, verbatim raw landing, same-file no-op, overlap `rows_duplicate`,
  identical-rows-in-one-file, 12 quarantine reason codes, bad header writes nothing, user scoping, run ownership.
- `test_silver.py` (8): dedup + byte-identical rebuild, user scoping, merchant/MCC resolution + priority tie-break,
  UNKNOWN_CARD reject re-admitted after config change, refund linking, OPEN->BILLED->PARTIAL->CLEARED walk with
  `is_settled`, refresh == rebuild, refund credit FIFO.
- `test_refunds_and_emi.py` (15): EMI invariants, independent Decimal cross-check, processing fee, DB schedule.
- `test_rewards_and_caps.py`, `test_pipeline_idempotency.py`: still stubs (gold / pipeline).

## Schema / API changes this step
- `cfg_merchant_map.mcc_code` (nullable, 4 digits) + `MerchantMappingSpec.mcc_code` (quoted string in YAML; a bare
  number is rejected). Fixture mappings now carry MCCs (M017 has none on purpose).
- Bronze: `bronze_transactions.txn_ref_raw` (source system's own reference); new `bronze_ingestion_runs`
  (per file attempt: LOADED | SKIPPED_DUPLICATE_FILE, rows_read/loaded/quarantined/duplicate) and
  `bronze_quarantine` (raw JSON record, reason_code, reason_detail).
- Silver: `silver_transactions.merchant_canonical` renamed **`merchant_key`**; added `mcc_code`, `merchant_map_id`,
  `source_txn_ref`, `is_settled`. New `silver_cycle_status` and `silver_rejects`.
- CSV input contract: required `card_id, txn_date, amount, txn_type`; optional `posted_date, merchant, description,
  txn_ref, ref_txn_id, is_emi_converted, emi_tenure_months`. Unknown/duplicate header -> whole file rejected.
- New modules: `control.py` (start/finish/require run, config hash), `parsing.py` (shared float-free parsers).

## Decisions to review
1. **row_hash** = sha256(user_id + normalized business columns + occurrence no. of that tuple in its file).
   `description` is excluded (free text varies between exports). Two identical coffees in one file stay two rows.
2. **Bronze vs silver checks**: bronze quarantines only structural problems; referential ones (unknown card, EMI
   tenure not offered, refund ref unresolved/ambiguous, principal < tenure) go to `silver_rejects`, rebuilt every
   run, so a later config change re-admits rows without re-ingesting.
3. **Cycle anchor** = `COALESCE(posted_date, txn_date)` (statements are cut on posting).
4. **EMI**: principal never hits its purchase cycle; installment k bills in purchase cycle + (k-1); full processing
   fee (`max(round_half_up(P*bps/1e4), min)`) on installment 1; reducing balance with exact `Fraction` math, EMI and
   interest rounded half-up to paise, last installment absorbs rounding. Refunds link via `ref_txn_id` ->
   purchase `txn_ref` on the same card.
5. **Cycle status** (SQL, `as_of` explicit; default today): due = max(0, non-EMI purchases + fees + installments -
   refunds); credit pool (payments + refund-heavy surplus, posted <= as_of) applied oldest cycle first.
   `is_settled`: PAYMENT once posted; EMI purchase when its last installment's cycle is CLEARED; else own cycle CLEARED.
6. **Rebuild & DuckDB FK limitation**: a child+parent delete in one transaction fails, so `build_silver` clears in
   tiers (gold_* + emi/status, then transactions/rejects, then cycles+inserts atomically). A crash mid-way leaves
   that user's silver empty (derived data), never inconsistent. Silver therefore also clears that user's gold rows.

## Phase plan (updated: Phase 3 split, see CLAUDE.md)
- Phase 1 (current): pipeline + pytest. Remaining: `gold.py`, `dq.py`, `pipeline.py`.
- Phase 2: `api.py` (user-scoped registration, cfg CRUD, Gold reads) + API contract tests.
- **Stage 3A (default Phase 3 target):** plain responsive web app in `web/` with light/dark toggle and progressive
  disclosure; zero service workers, zero web app manifests, zero Android emulator tasks; every flow tested on desktop.
- **Stage 3B (deferred, BLOCKED):** PWA layer (service worker, manifest, offline/install), Vercel device deploy,
  Android emulator testing. Starts only after the user confirms 3A is complete AND explicitly says go for 3B.
- `web/` today is only a skeleton (`package.json` name/version, `web/src/.gitkeep`); it has no PWA artefacts.

## Next task
`gold.py`: reward rule resolution (lowest priority match on merchant_key/category, DEFAULT fallback), min_txn gate,
pooled caps per (card, cap_group, window key) with CAPPED partials, POINTS conversion, refund REVERSALs,
`gold_cycle_summary` (opening/closing chain from silver cycles + EMI installments) kept apart from
`gold_reward_ledger`; settlement_status synced from `silver_transactions.is_settled`. Then `dq.py`, `pipeline.py`.
