# CLAUDE.md — Credit Card Expense & Rewards Data Engine

## Project Mission & Positioning
This is a **Data Engineering portfolio project**, not a CRUD frontend.
The core product is a config-driven, idempotent **Config -> Bronze -> Silver -> Gold** financial ledger and rewards pipeline built in Python + DuckDB. The web UI (`web/`) is a thin responsive web app over Gold tables and Config endpoints, tested on desktop first (Stage 3A). A PWA layer and Android emulator testing come later (Stage 3B), only after explicit go-ahead.

## Blank-Slate, User-Driven App
- The live app ships with **no users and no cards**. `config/*.yaml` are EMPTY starter files (`cards: []`, `rules: []`, `mappings: []`) that only define the import/export schema.
- **Local device user registration:** a user registers locally (`users`: `user_id`, `display_name`, `created_at`; no passwords/remote auth). Every user-owned table (`cfg_cards`, `cfg_reward_rules`, `cfg_merchant_map`, bronze/silver/gold, `ctl_*`) is scoped by `user_id`; `cfg_cards` PK is `(user_id, card_id)`.
- **Dynamic card creation:** users create cards, reward rules, and merchant mappings through the UI/API; these are stored in `cfg_*` tables, which are the runtime source of truth.
- **Test cards live only in `tests/fixtures/`:** the 4 profiles (`SLICE`, `FLIPKART_AXIS`, synthetic `AURORA_TRAVEL`, `NOVA_CASHBACK`) with their edge cases are loaded by `pytest` under a throwaway test user. Never load them into the live app or `config/` by default, and never reference them by name in `src/`.

## Non-Negotiable Engineering Rules
1. **Zero Card-Specific Branches in Code:** Never write `if card_id == "SLICE"` or `if merchant == "MYNTRA"` in `src/`. All billing windows, reward rates (`reward_rate_bps`), unit conversions, exclusions, and cap toggles (`is_capped`, `cap_amount_paise`, `cap_window_type`) MUST come from the user's `cfg_*` rows (created via UI/API or imported from the `config/` schema).
2. **Integer Minor Units Only (`paise`):** Store and compute all monetary values, fees, installments, caps, and rewards as `INT64` paise (`₹1.00 = 100 paise`). Never use `float` for money or reward math. Use integer basis points (`bps`, `1% = 100 bps`) for rates.
3. **Strict Column Typing:** Never mix status strings (e.g., `"CB LIMIT REACHED"`) into numeric reward columns. Keep `capped_reward_paise` strictly numeric (`0` when capped/excluded) and record status in `cap_status` (`APPLIED` = full/uncapped, `PARTIAL_CAP` = cap boundary inside the txn, `CAPPED`, `EXCLUDED`).
4. **Canonical Dates & Cycle Keys:** Use ISO `YYYY-MM` for `billing_cycle` keys (never `mm-yyyy`, which breaks sorting) alongside explicit `cycle_start_date`, `cycle_end_date`, and `due_date`.
5. **Separated Ledgers:** Never subtract unsettled cashback directly from transaction spend liability. Keep spend/EMI/payment balances (`gold_cycle_summary`) separate from reward accruals (`gold_reward_ledger`).
6. **EMI Amortization:** When `is_emi_converted = TRUE`, create a schedule in `silver_emi_schedules` tracking `principal_paise`, `processing_fee_paise`, `monthly_installment_paise`, `tenure_months`, and `remaining_principal_paise` rather than dumping total future tenure into single-day spend.
7. **Idempotency:** Re-running the pipeline on the same input file must produce zero duplicate rows in Silver/Gold (`row_hash` deduplication + deterministic rebuild).

## Tech Stack & Environment (Windows)
- **Backend / Pipeline:** Python 3.11+, DuckDB, Pydantic v2, Pytest, FastAPI
- **Frontend (Phase 3 only):** Stage 3A: plain responsive web app (Vite + TypeScript, minimal animations, light/dark toggle); no service worker, no web app manifest. Stage 3B (blocked): PWA layer.
- **Commands:**
  - Run tests: `pytest -v`
  - Run pipeline: `python -m cc_engine.pipeline --user-id <id> --input-dir data/fixtures [--config-dir config] [--display-name <name>] [--as-of YYYY-MM-DD]` (exit 0 SUCCESS/WARN, 2 DQ_FAILED, 1 FAILED)
  - Start read API: `uvicorn cc_engine.api:app --reload`

## Mandatory Build Sequence (Do Not Skip Ahead)
- **Phase 1 (Current):** `sql/` DDLs, empty `config/` YAML starter schemas, 4 test card profiles in `tests/fixtures/` (Slice, Flipkart Axis, 2 distinct synthetic cards), `bronze.py`, `silver.py`, `gold.py`, `dq.py`, `pipeline.py`, and full `pytest` suite. Do NOT create `web/` files until all Phase 1 tests pass.
- **Phase 2:** FastAPI thin read/config layer (`api.py`): local user registration, card/rule/merchant-mapping CRUD, and Gold reads, all user-scoped, + API contract tests.
- **Phase 3:** Frontend in `web/` consuming `api.py` (no business/reward/cycle math in frontend code). Split into two stages:
  - **Stage 3A — Core Responsive Web App (default Phase 3 target):** a clean, standard responsive web app only: register-user and create-card flows from a blank slate, then the other user flows over `api.py`; light/dark theme toggle; progressive disclosure (show essentials first, reveal detail on demand). **Zero service workers, zero PWA/web app manifests, zero Android emulator tasks.** Every user flow is tested on desktop first.
  - **Stage 3B — PWA Layer & Android Emulator Testing (deferred, BLOCKED):** service worker, web app manifest/installability, offline behaviour, Vercel deploy for device testing, external Android emulator testing. **Do not start any 3B work, or add any 3B file or dependency, until the user confirms Stage 3A is complete AND gives an explicit go-ahead for 3B.** Finishing 3A is not itself a go-ahead.

## Session & Token Discipline
- Before modifying architecture or adding dependencies, verify alignment with this file.
- Update `HANDOFF_STATE.md` at the end of each major milestone with passing test counts, schema changes, and the next concrete task.