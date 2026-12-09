# HANDOFF_STATE

## Status
**Phase 1 complete.** Done: DDLs (user-scoped), empty `config/` starters, 4 test card profiles in `tests/fixtures/`,
`models.py`, `config_loader.py`, `control.py`, `parsing.py`, `bronze.py`, `silver.py`, **`gold.py`, `dq.py`,
`pipeline.py`**. **Paused before Phase 2 (`api.py`) for review.**

## Tests
`.\.venv\Scripts\python -m pytest -v` -> **154 passed** (~36 s; Python 3.13, duckdb 2.0.1, pydantic 2.14, pytest 9.2;
deps in a gitignored `.venv`: `python -m venv .venv; .\.venv\Scripts\python -m pip install -e .`).
- `test_cycle_mapper.py` (58): strict-label fixture load + header claims; cycle boundaries; exhaustive properties.
- `test_bronze.py` (39): parsers, landing, idempotency, quarantine codes, negative-amount refunds, scoping.
- `test_silver.py` (8): dedup/determinism, merchant+MCC, rejects, refund links, cycle status walk, FIFO credit.
- `test_refunds_and_emi.py` (15): EMI amortization invariants + DB schedules.
- `test_rewards_and_caps.py` (17): rule precedence (priority -> specificity -> min_txn fall-through), 0 bps
  fallback, all 4 cards (SLICE exclusions + CYCLE cap; FLIPKART/MYNTRA pooled QUARTER cap with FOOD separate and
  calendar-quarter vs billing-cycle; AURORA POINTS, min gate, MONTH + YEAR caps; NOVA CYCLE-not-month reset +
  QUARTER), user-created ROLLING_90D rule sliding window, proportional/partial/over-refund clawbacks, headroom
  restore without retro re-grant, PARTIAL_CAP clawback, negative-amount reversal, cross-cycle refund on a
  CLEARED cycle leaves history intact, EMI billing in the summary, settlement sync, deterministic rebuild.
- `test_pipeline_idempotency.py` (17): full 4-card run SUCCESS, same-input re-run changes only run_id, overlapping
  export adds nothing, incremental == one-shot rebuild, user isolation, DQ gates (orphan refund, duplicate source
  ref, unmapped-rate WARN + threshold, quarantine WARN, tampered statement / over-cap / oversized clawback),
  FAILED run on exception, unregistered user, changed config refused, blank-slate `config/`, CLI exit codes.

## Schema / API changes this step
- `cfg_reward_rules.cap_window_type` (+ models, lint word "rolling"): added **`ROLLING_90D`** (90 days ending on
  txn_date, inclusive). Window names kept as-is; mapping to the names used in the request:
  `CYCLE` = BILLING_CYCLE, `QUARTER` = CALENDAR_QUARTER, `YEAR` = ANNUAL (calendar year), `MONTH` = calendar month.
- `ctl_pipeline_runs.status`: `RUNNING | SUCCESS | WARN | DQ_FAILED | FAILED`. `ctl_dq_results` removed ->
  **`gold_dq_results`** (per run/check: layer, severity, passed, checked/failed rows, metric/threshold bps, detail).
- `gold_reward_ledger` redesigned: `entry_type ACCRUAL | CLAWBACK`, `match_type` (incl. `NONE`, nullable
  `rule_id`), `signed_reward_paise/units`, `cap_window_type`, `cap_amount_paise`, `cap_headroom_before_paise`,
  `ref_txn_id`, `ref_billing_cycle`, `clawback_on_cleared_cycle`. cap_status adds **`PARTIAL_CAP`** (APPLIED is the
  "uncapped/full" status per CLAUDE.md rule 3, which was updated to list PARTIAL_CAP).
- `gold_cap_usage`: accrued / clawed_back / used / remaining per bucket window (rolling: one row per accrual date).
- `gold_cycle_summary`: + `cycle_status`, `net_spend_paise`, reward columns (earned / clawed back / net /
  cleared-cycle clawback / net units, informational only), CHECKs for the balance formula. `gold_reward_summary`
  dropped (folded into the cycle summary).
- Bronze: a leading `-` is accepted on REFUND rows and on PURCHASE rows with `ref_txn_id` (normalized to REFUND).
- `config_loader.import_config`: idempotent YAML import (new ids inserted, identical skipped, changed refused).
- `pipeline.py` CLI: `--user-id` is required (CLAUDE.md command updated).

## Decisions to review
Earlier (bronze/silver): row_hash includes occurrence-in-file; structural vs referential rejects; cycle anchor =
posted_date else txn_date; EMI installment 1 in the purchase cycle with the whole fee; FIFO cycle status; tiered
rebuild for the DuckDB FK limitation. New in gold/dq/pipeline:
1. **Rewards on EMI purchases** are earned once on the principal at purchase time (no config flag exists to exclude
   EMI conversions; add one if a card needs it).
2. **Rounding**: raw reward and points are floored per transaction; clawbacks are floored on the cumulative refunded
   amount, so a full refund always claws back exactly what was granted; refunds beyond the purchase claw back 0.
3. **min_txn_paise** gates a rule out and falls through to the next rule (e.g. DEFAULT), rather than earning 0.
4. **Window dates**: CYCLE uses the silver billing_cycle; MONTH/QUARTER/YEAR/ROLLING_90D use txn_date.
5. **Clawbacks** are booked in the refund's cycle; restored headroom helps only later transactions (no retroactive
   re-grant). `clawback_on_cleared_cycle` = original cycle CLEARED (as of the run's as_of) and refund in a later cycle.
6. **DQ gates do not roll back**: on an ERROR failure gold stays written and the run is DQ_FAILED (CLI exit 2);
   Phase 2 should decide whether to serve gold from a DQ_FAILED run.
7. `refresh_cycle_status` (silver) changes `is_settled`; gold `settlement_status` follows only after `build_gold`.

## Phase plan
- Phase 1: **done**.
- Phase 2 (next, awaiting go-ahead): `api.py` (user-scoped registration, cfg CRUD, Gold reads) + API contract tests.
- **Stage 3A (default Phase 3 target):** plain responsive web app in `web/` with light/dark toggle and progressive
  disclosure; zero service workers, zero web app manifests, zero Android emulator tasks; every flow tested on desktop.
- **Stage 3B (deferred, BLOCKED):** PWA layer (service worker, manifest, offline/install), Vercel device deploy,
  Android emulator testing. Starts only after the user confirms 3A is complete AND explicitly says go for 3B.
- `web/` today is only a skeleton (`package.json` name/version, `web/src/.gitkeep`); it has no PWA artefacts.

## Next task
Phase 2 `api.py` (FastAPI): local user registration; card / rule / merchant-mapping CRUD (updates and deletes must
clear dependent gold/silver for that user first because of the DuckDB same-transaction FK limitation); trigger a
pipeline run; user-scoped reads of `gold_cycle_summary`, `gold_reward_ledger`, `gold_cap_usage`, `gold_dq_results`,
latest run status. Plus API contract tests.
