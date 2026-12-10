# HANDOFF_STATE

## Status
**Phase 1, Phase 2 and Stage 3A complete.** Stage 3A = `web/` (Vite + TypeScript, no framework). **Stage 3B is NOT
started and stays blocked** until the user confirms 3A is complete and explicitly says go.

## Stage 3A (`web/`)
Run: `cd web; npm install; npm run dev` (http://127.0.0.1:5173, strict port: the API's CORS allows only
`localhost:5173`/`127.0.0.1:5173`) with `uvicorn cc_engine.api:app` on :8000 (override with `VITE_API_BASE`).
Checks: `npm run build` (= `tsc --noEmit && vite build`, 0 errors), `npm test` -> **43 vitest tests** (money parsing/format).
Backend suite untouched: 196 pytest (not re-run this step; no `src/`/`sql/` changes).
- `src/money.ts`: ₹/% text -> integer paise/bps by string/BigInt digit handling only (no floats; max 2 decimals;
  rate <= 100%), Indian-grouped `formatPaise`. `src/api.ts`: typed client + `describeError` (404/409/413/422/503/500).
  Strips server-added `user_id` from PUT/POST bodies (models are `extra=forbid`; this was a real bug caught in smoke test).
- Users: local registry in `localStorage` (the API has no list-users route); verified via `GET /users/{id}` on load.
  Register, switch, forget-on-device, reconnect by id. Theme toggle persisted (`cc.theme`).
- Tabs: Overview (cycle summary per card, mark-cleared, EMI schedules), Transactions (manual entry incl. refund/EMI,
  payment, CSV upload, manual pipeline re-run), Rewards (cap usage, filterable ledger with per-row breakdown),
  Setup (cards / reward rules incl. caps + cap_group + min txn + excluded / merchant mappings: create, edit via PUT,
  activate/deactivate, delete with soft-delete explanation), Data quality (latest run checks).
- `dq_failed` / FAILED runs show a persistent red banner with failing checks on every tab; Gold tables stay visible.
- Smoke-tested against a live API on a temp DB (register -> card -> capped rule -> mapping -> txns incl. EMI and refund ->
  clear cycle -> deactivate/reactivate -> 409 card-with-rules, 409 purchase-on-inactive, 422 bad MCC, rule soft-delete).
- Not verified end-to-end: DQ_FAILED banner and 503 DB-lock toast (code paths only). No frontend component tests beyond money.
- No service worker, manifest, offline cache or Android work (3B boundary respected).

## Tests
`.\.venv\Scripts\python -m pytest -v` -> **196 passed** (154 Phase 1 + 42 API; ~70 s; Python 3.13, duckdb 2.0.1,
pydantic 2.14, fastapi 0.166, pytest 9.2; deps in a gitignored `.venv`:
`python -m venv .venv; .\.venv\Scripts\python -m pip install -e .`).
- `test_api.py` (42, incl. 12 hardening tests: env/override DB path on a tmp file, 12-thread concurrent run, rollback,
  FK update/delete/deactivate before and after ingestion): registration, CORS, card/rule/mapping CRUD + strict int paise/bps (floats, numeric strings,
  bools -> 422), per-user isolation, manual txn / refund / EMI / payment, CSV upload idempotency + bad-CSV handling,
  DQ_FAILED still serves gold with `dq_failed: true`, clear-cycle, config edit -> rebuild, fixtures loadable via API.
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

## Phase 2 API (`src/cc_engine/api.py`; `uvicorn cc_engine.api:app`, DB `$CC_ENGINE_DB`, inbox `$CC_ENGINE_INBOX`)
No schema changes. New deps: `python-multipart` (upload), `httpx` (TestClient). `create_app(db_path, sql_dir, inbox_dir)`
is the factory; one DuckDB connection serialised by a lock. CORS: `http://localhost:5173`, `http://127.0.0.1:5173`.
All routes are under `/users/{user_id}` (404 for unknown user):
- `POST /users`, `GET /users/{id}`; id generated (`u_<hex>`) when omitted; duplicate -> 409.
- CRUD (`POST` create, `GET` list/one, `PUT` full replace, `DELETE`) on `/cards`, `/reward-rules`, `/merchant-map`.
  Deactivate = `PUT` with `is_active=false` (rules, mappings; cards have no flag). Each write validates the *whole*
  resulting `UserConfig` (422), returns `{card|rule|mapping, lint_warnings, pipeline}`. Deleting a card with rules -> 409.
- `POST /transactions` (single entry, auto `txn_ref` `api-<hex>` if omitted), `POST /ingest/csv` (multipart `file`,
  optional form `as_of`), `POST /pipeline/run`, `GET /runs/latest`, `POST /cards/{card}/payments`,
  `POST /cycles/{card}/{YYYY-MM}/clear`. Run response: `status`, `dq_results` (gold_dq_results rows), ingest/silver/gold
  counts; HTTP 200 for SUCCESS/WARN/DQ_FAILED, **500 with the same body for FAILED**.
- Reads (envelope `{run, dq_failed, failing_checks, warnings, count, data}`, `limit`/`offset`): `/gold/cycle-summary`,
  `/gold/reward-ledger`, `/gold/cap-usage`, `/silver/emi-schedules`, `/silver/cycle-status`, `/gold/dq-results`.

## Phase 2 design decisions to review
1. **Inbox**: uploads and manual entries are stored as CSVs in `data/inbox/<user_id>/` (gitignored); every run
   re-ingests the whole inbox (file-hash dedup => idempotent). A CSV that fails header/UTF-8 validation is rejected
   with 422 before being stored; a stored file whose run FAILED is deleted again.
2. **Config edits (FK-safe, hardened)**: plain columns are updated in place and derived data is NOT cleared (it is stale
   until the rebuild, which runs automatically if the inbox has files; `?rebuild=false` skips it). DuckDB runs an UPDATE
   of an FK column or LIST column as delete+insert, so only two cases detach children (separate transactions, never
   same-transaction): `PUT` card with changed `emi.allowed_tenures_months` (derived cleared, the card's rules removed
   and restored in `finally`) and `PUT` rule with a changed `card_id` (derived cleared first).
   `DELETE` card/rule is **soft** when history references it: card = any bronze/silver/gold row for it; rule = any
   `gold_reward_ledger` row. Response `{deleted, deactivated, action: "deleted"|"deactivated", pipeline}`. Unreferenced
   ones are hard-deleted child-first (card with rules -> 409; its derived rows purged tier by tier). Mappings have no
   FKs (plain update/delete).
   **Schema change**: `cfg_cards.is_active BOOLEAN NOT NULL DEFAULT TRUE` (+ `CardSpec.is_active`; `init_schema` adds the
   column to older DBs with `ALTER ... IF NOT EXISTS`). A deactivated card keeps its history and still builds silver/gold;
   the API refuses new PURCHASEs on it (409) but accepts payments/refunds/fees; `PUT is_active=true` reactivates.
   Deactivating a rule changes gold on rebuild (inactive rules are ignored), as the pipeline always did.
2b. **Concurrency**: one connection per app behind `Store.session()` (`threading.Lock`, rollback on error); upload and all
   routes are sync (thread pool). DB path: `create_app(db_path)` > `$CC_ENGINE_DB` > `data/warehouse/cc_engine.duckdb`;
   `get_store` dependency is overridable; a DB file locked by another process (e.g. the CLI) -> HTTP 503.
3. **Payments / "mark CLEARED"** are modelled as `PAYMENT` transactions (no direct status write; silver status stays
   derived). `clear` pays everything outstanding on the card up to and including that cycle (payments apply
   oldest-first), 409 if the cycle is OPEN. Gold books a payment in the cycle of its own date, so the paid cycle's
   `cycle_status` flips to CLEARED while its `closing_balance_paise` is settled in the payment's cycle.
4. **DQ_FAILED reads** return the data plus `dq_failed: true` + `failing_checks` (ERROR) and `warnings` (WARN).
   A FAILED latest run is visible via `run.status` / `run.error_message`; the data then is whatever the last
   successful rebuild left (possibly empty).

## Phase plan
- Phase 1: **done**. Phase 2: **done**. Stage 3A: **done, awaiting user confirmation**.
- **Stage 3A (default Phase 3 target):** plain responsive web app in `web/` with light/dark toggle and progressive
  disclosure; zero service workers, zero web app manifests, zero Android emulator tasks; every flow tested on desktop.
- **Stage 3B (deferred, BLOCKED):** PWA layer (service worker, manifest, offline/install), Vercel device deploy,
  Android emulator testing. Starts only after the user confirms 3A is complete AND explicitly says go for 3B.
- `web/` has no PWA artefacts.

## Next task
User review of Stage 3A on desktop. Nothing else is queued; 3B needs the user's explicit go-ahead.
