# HANDOFF_STATE

## Status
Phase 1 scaffolding. DDLs, empty config starters, and test fixtures are in place. No `src/` logic yet.

## Tests
0 passing (test files are stubs). DDLs and fixtures were smoke-validated on in-memory DuckDB.

## Schema changes
- Blank-slate app: `config/*.yaml` are empty starters (`cards: []`, `rules: []`, `mappings: []`).
- Added `users` (`user_id`, `display_name`, `created_at`) in `01_control_ddl.sql`.
- All user-owned tables are scoped by `user_id` (composite PKs/FKs): `cfg_cards` PK `(user_id, card_id)`, cfg_*, ctl_*, bronze/silver/gold.
- 4 test card profiles (SLICE, FLIPKART_AXIS, AURORA_TRAVEL, NOVA_CASHBACK) live only in `tests/fixtures/`.

## Next task
Write `models.py` (Pydantic v2) and `config_loader.py` (user-scoped load/validate/import of YAML-shaped config into cfg_*), then `silver.py` cycle mapper with `tests/test_cycle_mapper.py`.
