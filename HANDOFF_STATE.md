# HANDOFF_STATE

## Status
Phase 1 in progress. Done: DDLs (user-scoped), empty `config/` starters, 4 test card profiles in `tests/fixtures/`,
`src/cc_engine/models.py`, `src/cc_engine/config_loader.py`. Not started: bronze.py, silver.py, gold.py, dq.py, pipeline.py.

## Tests
0 pytest tests written yet (test files are stubs). models/config_loader were smoke-checked with ad-hoc scripts
(outside the repo): blank-slate load, fixture load under 2 users with no DB collision, DB round-trip,
and 11 rejection cases (float/bool/str money, bad caps, foreign-user entry, unknown card, dup ids, pooled-cap conflict).

## Schema / API changes this step
- `models.py`: strict-int paise/bps types (floats, bools, numeric strings rejected); `*Spec` models mirror YAML
  entries (a `user_id` key in a file is rejected); `Card`/`RewardRule`/`MerchantMapping` add `user_id` via `.bind()`;
  `UserConfig` refuses mixed-user bundles, duplicate ids, rules for unknown cards, conflicting pooled-cap definitions
  (same `(card_id, cap_group)` must share amount+window), duplicate active rules.
- `config_loader.py`: `load_user_config(user_id, config_dir, strict_labels=False)`, `lint_config`, `init_schema`,
  `register_user`, `save_config` (insert-only, atomic, user-scoped), `read_config`. YAML duplicate keys are rejected.
- DuckDB limitation found: deletes earlier in the same transaction are invisible to FK checks, so no atomic
  "replace" in `save_config`; updates/deletes are deferred to the Phase 2 CRUD API.

## Fixture label audit (tests/fixtures) - findings
Verified against config (all OK): cycle start days 1/9/16/25; SLICE excludes FUEL/WALLET/RENT; SLICE FASHION cap
50000 paise per CYCLE; FLIPKART + MYNTRA pooled in `FK_5PCT` (same amount + QUARTER) while FOOD is a separate bucket
`FK_4PCT`; AURORA TRAVEL min gate 50000 + MONTH cap, DINING YEAR cap; AURORA POINTS at 25 paise/unit; NOVA CYCLE +
QUARTER caps, zero EMI fee; each card has exactly one DEFAULT rule.
Stale labels found and fixed:
1. SLICE section header said "per-CYCLE capped merchant bucket" - rule is a CATEGORY (FASHION) rule, not merchant.
2. `SLICE.FASHION_ONLINE` / "Online fashion boosted" - rule matches the whole FASHION category, nothing is
   online-specific. Renamed to `SLICE.FASHION` / "Fashion boosted".
3. `FLIPKART_AXIS.PARTNER_FOOD` / "Preferred partner food 4%" - rule matches the whole FOOD category, not a
   partner list. Renamed to `FLIPKART_AXIS.FOOD` / "Food 4%".
Automated lint (`LABEL_RATE/WINDOW/EXCLUDED/SHARED_CAP`) now guards rule_name vs rate/window/exclusion/pooling.
Header comments are not machine-readable; tests should assert the header claims (see test plan below).
Note: the "cap-boundary partial (CAPPED with 0 < capped < raw)" header item is a transaction scenario for tests,
not something encoded in the config.

## Next task
`silver.py` cycle mapper (`cycle_start_day` -> `billing_cycle`/dates/due_date) + `tests/test_cycle_mapper.py`,
then rewards/caps. Add a pytest that loads fixtures with `strict_labels=True` and asserts the header claims.
