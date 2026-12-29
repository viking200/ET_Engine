"""Loads, validates and persists user-scoped configuration.

Sources of config:
  * ``config/*.yaml``       - blank-slate starter files (``cards: []``, ``rules: []``, ``mappings: []``)
  * ``tests/fixtures/*.yaml`` - test card profiles
  Both share one schema; the YAML never contains ``user_id``. The caller supplies the ``user_id`` and every
  loaded entry is bound to it. Runtime source of truth is the ``cfg_*`` tables (see ``save_config``).

This module contains no card-, merchant- or category-specific logic.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any

import duckdb
import yaml
from pydantic import BaseModel, ValidationError

from .models import (
    RULE_RANK_CATEGORY,
    RULE_RANK_DEFAULT,
    RULE_RANK_EXCLUDED_CATEGORY,
    RULE_RANK_EXCLUDED_MERCHANT,
    RULE_RANK_MERCHANT,
    CardsFile,
    MerchantMapFile,
    RewardRulesFile,
    User,
    UserConfig,
    profile_name_key,
)
from .parsing import match_key

log = logging.getLogger(__name__)

# SQL mirror of models.rule_rank (used only to re-rank rows stored before precedence was auto-assigned).
_RANK_SQL = (
    f"(CASE WHEN match_type = 'DEFAULT' THEN {RULE_RANK_DEFAULT}"
    f" WHEN match_type = 'MERCHANT' THEN (CASE WHEN is_excluded THEN {RULE_RANK_EXCLUDED_MERCHANT} ELSE {RULE_RANK_MERCHANT} END)"
    f" ELSE (CASE WHEN is_excluded THEN {RULE_RANK_EXCLUDED_CATEGORY} ELSE {RULE_RANK_CATEGORY} END) END)"
)

CARDS_FILE = "cards.yaml"
RULES_FILE = "reward_rules.yaml"
MAPPINGS_FILE = "merchant_map.yaml"


class ConfigError(Exception):
    """Invalid or inconsistent configuration."""


class ConfigFileError(ConfigError):
    def __init__(self, path: Path, message: str) -> None:
        super().__init__(f"{path}: {message}")
        self.path = path


class ConfigLintError(ConfigError):
    def __init__(self, issues: list[ConfigIssue]) -> None:
        super().__init__("config label/definition mismatches:\n" + "\n".join(f"  {i}" for i in issues))
        self.issues = issues


@dataclass(frozen=True)
class ConfigIssue:
    severity: str  # 'WARN'
    code: str
    subject: str
    message: str

    def __str__(self) -> str:
        return f"[{self.severity}] {self.code} {self.subject}: {self.message}"


# --- YAML reading ----------------------------------------------------------------------------
class _UniqueKeyLoader(yaml.SafeLoader):
    """SafeLoader that rejects duplicate mapping keys instead of silently keeping the last one."""

    def construct_mapping(self, node: yaml.MappingNode, deep: bool = False) -> dict[Any, Any]:
        seen: set[Any] = set()
        for key_node, _ in node.value:
            key = self.construct_object(key_node, deep=True)
            if key in seen:
                raise yaml.constructor.ConstructorError(
                    None, None, f"duplicate key {key!r}", key_node.start_mark
                )
            seen.add(key)
        return super().construct_mapping(node, deep)


def _read_yaml_file(path: Path, model: type[BaseModel]) -> BaseModel:
    if not path.is_file():
        raise ConfigFileError(path, "file not found")
    try:
        data = yaml.load(path.read_text(encoding="utf-8-sig"), Loader=_UniqueKeyLoader)  # noqa: S506 (safe loader)
    except yaml.YAMLError as exc:
        raise ConfigFileError(path, f"invalid YAML: {exc}") from exc
    if not isinstance(data, dict):
        raise ConfigFileError(path, "top level must be a mapping")
    try:
        return model.model_validate(data)
    except ValidationError as exc:
        details = "; ".join(f"{'.'.join(map(str, e['loc']))}: {e['msg']}" for e in exc.errors())
        raise ConfigFileError(path, details) from exc


def load_user_config(user_id: str, config_dir: str | Path, *, strict_labels: bool = False) -> UserConfig:
    """Load cards/rules/mappings from ``config_dir`` and bind every entry to ``user_id``.

    Works for the empty blank-slate ``config/`` files and for ``tests/fixtures/``. With
    ``strict_labels=True`` any LABEL_* lint issue (rule name contradicting its definition) raises.
    """
    base = Path(config_dir)
    cards = _read_yaml_file(base / CARDS_FILE, CardsFile)
    rules = _read_yaml_file(base / RULES_FILE, RewardRulesFile)
    mappings = _read_yaml_file(base / MAPPINGS_FILE, MerchantMapFile)
    try:
        cfg = UserConfig(
            user_id=user_id,
            cards=tuple(c.bind(user_id) for c in cards.cards),
            rules=tuple(r.bind(user_id) for r in rules.rules),
            mappings=tuple(m.bind(user_id) for m in mappings.mappings),
        )
    except ValidationError as exc:
        details = "; ".join(e["msg"] for e in exc.errors())
        raise ConfigError(f"{base}: {details}") from exc
    if strict_labels:
        bad = [i for i in lint_config(cfg) if i.code.startswith("LABEL_")]
        if bad:
            raise ConfigLintError(bad)
    return cfg


# --- lint: names/labels vs actual definitions --------------------------------------------------
_PCT_RE = re.compile(r"(\d+(?:\.\d+)?)\s*%")
_WINDOW_WORDS = {
    "cycle": "CYCLE",
    "monthly": "MONTH",
    "month": "MONTH",
    "quarterly": "QUARTER",  # or BILLING_QUARTER, see _QUARTERS
    "quarter": "QUARTER",
    "yearly": "YEAR",
    "annual": "YEAR",
    "year": "YEAR",
    "rolling": "ROLLING_90D",
}
_QUARTERS = ("QUARTER", "BILLING_QUARTER")
_WINDOW_RE = re.compile(r"\b(" + "|".join(_WINDOW_WORDS) + r")\b", re.IGNORECASE)
_SHARES_RE = re.compile(r"\bshar(?:es|ed|ing)\b", re.IGNORECASE)
_EXCLUDED_RE = re.compile(r"\bexclu", re.IGNORECASE)


_WINDOW_PHRASE = {
    "CYCLE": "every billing cycle", "BILLING_QUARTER": "every billing quarter", "MONTH": "every calendar month",
    "QUARTER": "every calendar quarter", "YEAR": "every calendar year", "ROLLING_90D": "over a rolling 90 days",
}


def _percent(bps: int) -> str:
    """Integer basis points as a percentage: 150 -> '1.5%' (integer math only)."""
    whole, frac = divmod(bps, 100)
    return f"{whole}.{frac:02d}".rstrip("0").rstrip(".") + "%"


def lint_config(cfg: UserConfig) -> list[ConfigIssue]:
    """Flag rules whose human label contradicts the machine definition, plus dead/ambiguous rules.

    LABEL_* codes: the rule_name claims something (a percent, a cap window, 'excluded', 'shares ... cap')
    that the numeric/boolean fields do not say. Integer-only: percents are parsed with Decimal.
    ``message`` is shown to users (System Health), so it is plain English: no field names, ids or basis points.
    """
    issues: list[ConfigIssue] = []
    active = [r for r in cfg.rules if r.is_active]
    group_size: dict[tuple[str, str], int] = {}
    for r in active:
        if r.is_capped:
            group_size[(r.card_id, r.cap_group)] = group_size.get((r.card_id, r.cap_group), 0) + 1

    for r in cfg.rules:
        subject = f"rule {r.rule_id}"
        for m in _PCT_RE.finditer(r.rule_name):
            label_bps = Decimal(m.group(1)) * 100
            if label_bps != r.reward_rate_bps:
                issues.append(ConfigIssue("WARN", "LABEL_RATE", subject,
                                          f"The name says {m.group(1)}%, but the reward rate is "
                                          f"{_percent(r.reward_rate_bps)}."))
        for m in _WINDOW_RE.finditer(r.rule_name):
            claimed = _WINDOW_WORDS[m.group(1).lower()]
            allowed = _QUARTERS if claimed == "QUARTER" else (claimed,)
            if not r.is_capped or r.cap_window_type not in allowed:
                actual = f"the cap resets {_WINDOW_PHRASE[r.cap_window_type]}" if r.is_capped else "the rule has no cap"
                issues.append(ConfigIssue("WARN", "LABEL_WINDOW", subject,
                                          f"The name says “{m.group(1)}”, but {actual}."))
        if bool(_EXCLUDED_RE.search(r.rule_name)) != r.is_excluded:
            issues.append(ConfigIssue("WARN", "LABEL_EXCLUDED", subject,
                                      "The rule is set to earn nothing, but its name does not say it is excluded."
                                      if r.is_excluded else "The name says excluded, but the rule still applies."))
        if _SHARES_RE.search(r.rule_name) and (not r.is_capped or group_size.get((r.card_id, r.cap_group), 0) < 2):
            issues.append(ConfigIssue("WARN", "LABEL_SHARED_CAP", subject,
                                      "The name says it shares a cap, but no other active rule on this card shares it."))

    # A purchase no mapping covers keeps its own name and its statement's category, or gets OTHER (silver._resolve_merchants),
    # so a rule that no mapping mentions is not dead. One is when a mapping gives its merchant another name and none gives that
    # name back. Which categories the statements have is not known here, so of a category rule it cannot be said.
    from .silver import _HAS_PATTERN  # local: silver -> bronze -> control -> config_loader at import time

    mappings = [m for m in cfg.mappings if m.is_active]
    named = {match_key(m.canonical_merchant) for m in mappings}
    for r in active:
        name = match_key(r.match_value)
        if r.match_type != "MERCHANT" or name in named:
            continue
        renamed = [m for m in mappings if _HAS_PATTERN[m.match_kind](name, match_key(m.merchant_pattern))]
        if renamed:
            now = min(renamed, key=lambda m: (m.priority, m.map_id)).canonical_merchant
            issues.append(ConfigIssue("WARN", "DEAD_RULE", f"rule {r.rule_id}",
                                      f"Purchases at “{r.match_value}” get the merchant name “{now}” (Merchants in Setup), "
                                      "so this rule never sees them."))

    for card in cfg.cards:
        card_rules = [r for r in active if r.card_id == card.card_id]
        if not card_rules:
            continue
        # Precedence is derived from rule type (models.rule_rank), so DEFAULT is always evaluated last.
        if not any(r.match_type == "DEFAULT" for r in card_rules):
            issues.append(ConfigIssue("WARN", "NO_DEFAULT_RULE", f"card {card.card_id}",
                                      "This card has reward rules but no Base / Default rule, so any other spending "
                                      "earns nothing."))
    return issues


# --- persistence (cfg_* tables) ----------------------------------------------------------------
_CREATE_TABLE_RE = re.compile(r"CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+(\w+)", re.IGNORECASE)
# CHECKs relaxed since a database file may have been created (DuckDB cannot ALTER a CHECK in place):
# (table, constraint expression as an old file stores it).
_STALE_CHECKS = (("cfg_cards", "(cycle_start_day BETWEEN 1 AND 28)"),
                 # cap windows as listed before BILLING_QUARTER
                 ("cfg_reward_rules", "(cap_window_type IN ('NONE', 'CYCLE', 'MONTH', 'QUARTER', 'YEAR', 'ROLLING_90D'))"),
                 ("gold_reward_ledger", "(cap_window_type IN ('CYCLE', 'MONTH', 'QUARTER', 'YEAR', 'ROLLING_90D'))"),
                 ("gold_cap_usage", "(cap_window_type IN ('CYCLE', 'MONTH', 'QUARTER', 'YEAR', 'ROLLING_90D'))"),
                 # a rule held one MCC only, before it could hold a list
                 ("cfg_reward_rules", "((mcc_code IS NULL) OR regexp_full_match(mcc_code, '[0-9]{4}'))"))
# Derived (silver/gold) tables whose stored definition predates the current DDL, recognised by an FK they no longer
# have: (table, referenced table). silver_emi_schedules lost its FK to silver_billing_cycles when installments
# started posting only once their cycle opens (scheduled ones reference cycles that do not exist yet).
_STALE_DERIVED_FKS = (("silver_emi_schedules", "silver_billing_cycles"),)
# Derived tables created before a NOT NULL column was added, recognised by that column missing: (table, column).
# silver_cycle_status / gold_cycle_summary gained the ordered settlement split (net_due, payments vs credit
# applied) and gold the per-cycle payment status + available credit.
_STALE_DERIVED_COLUMNS = (("silver_cycle_status", "net_due_paise"), ("gold_cycle_summary", "net_due_paise"),
                          ("gold_cycle_summary", "available_credit_paise"), ("gold_cycle_summary", "amount_due_paise"))
# Columns added together with relaxed CHECKs, recognised by the column missing: (table, column). Upgraded with
# ``rebuild_schema`` (rows kept; the new columns take their default). Explicitly unlinked refunds brought
# bronze.category_raw / is_unlinked_refund_raw, silver_transactions.is_unlinked_refund and, in the same DDL
# generation, the relaxed refund-link CHECKs on silver_transactions and gold_reward_ledger.
_ADDED_COLUMNS = (("bronze_transactions", "category_raw"), ("bronze_transactions", "is_unlinked_refund_raw"),
                  ("silver_transactions", "is_unlinked_refund"),
                  # optional MCC on reward rules and transactions
                  ("cfg_reward_rules", "mcc_code"), ("bronze_transactions", "mcc_code_raw"),
                  ("silver_transactions", "txn_mcc_code"))


def _ddl_scripts(sql_dir: str | Path) -> list[str]:
    return [p.read_text(encoding="utf-8-sig") for p in sorted(Path(sql_dir).glob("[0-9][0-9]_*.sql"))]


def init_schema(con: duckdb.DuckDBPyConnection, sql_dir: str | Path,
                purge_files: Callable[[str], None] | None = None) -> None:
    """Run sql/01..04 DDL scripts in order (all statements are CREATE ... IF NOT EXISTS), then upgrade older files."""
    scripts = _ddl_scripts(sql_dir)
    for script in scripts:
        con.execute(script)
    # Databases created before cfg_cards.is_active existed: add the column in place (no-op otherwise).
    con.execute("ALTER TABLE cfg_cards ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE")
    stale = stale_derived_tables(con)
    if stale:
        from .silver import clear_derived  # local: silver -> bronze -> control -> config_loader at import time

        # Derived data only: empty every user's silver/gold (child-first), recreate the outdated tables from the
        # scripts; the next pipeline run (any write, or the API's catch-up) rebuilds them. Done before
        # rebuild_schema, which could not refill rows lacking the new NOT NULL columns.
        clear_derived(con, None)
        for t in stale:
            con.execute(f"DROP TABLE {t}")
        for script in scripts:
            con.execute(script)
    if stale_checks(con) or missing_columns(con):
        rebuild_schema(con, scripts)
    # Flat EMI processing fee (alternative to the % fee) was added later; existing cards keep 0 = no flat fee.
    con.execute("ALTER TABLE cfg_cards ADD COLUMN IF NOT EXISTS emi_processing_fee_flat_paise BIGINT DEFAULT 0")
    con.execute("UPDATE cfg_cards SET emi_processing_fee_flat_paise = 0 WHERE emi_processing_fee_flat_paise IS NULL")
    # Optional credit limit was added later; existing cards have none (NULL).
    con.execute("ALTER TABLE cfg_cards ADD COLUMN IF NOT EXISTS credit_limit_paise BIGINT")
    # Rule precedence is auto-assigned (models.rule_rank). Rows stored before that, with user-entered priorities,
    # are re-ranked in place (plain column: no FK trouble). gold orders by the derived rank regardless.
    con.execute(f"UPDATE cfg_reward_rules SET priority = {_RANK_SQL} WHERE priority <> {_RANK_SQL}")
    # A profile deletion interrupted by a crash is finished first (the user confirmed it; see delete_profile).
    resume_profile_deletions(con, purge_files)
    # Profile names are unique by strip().casefold(): resolve collisions left by older versions (removing only
    # profiles that own no data) and backfill user_name_keys. A no-op when everything is consistent.
    dedupe_profiles(con)


def stale_checks(con: duckdb.DuckDBPyConnection) -> list[tuple[str, str]]:
    """(table, expression) of every known-outdated CHECK constraint still present in this database."""
    found = []
    for table, expr in _STALE_CHECKS:
        hit = con.execute("SELECT 1 FROM duckdb_constraints() WHERE schema_name = 'main' AND table_name = ?"
                          " AND constraint_type = 'CHECK' AND expression = ?", [table, expr]).fetchone()
        if hit:
            found.append((table, expr))
    return found


def missing_columns(con: duckdb.DuckDBPyConnection) -> list[tuple[str, str]]:
    """(table, column) of every ``_ADDED_COLUMNS`` entry an existing table still lacks."""
    return [(t, c) for t, c in _ADDED_COLUMNS
            if con.execute("SELECT 1 FROM duckdb_tables() WHERE schema_name = 'main' AND table_name = ?", [t]).fetchone()
            and not con.execute("SELECT 1 FROM duckdb_columns() WHERE schema_name = 'main' AND table_name = ?"
                                " AND column_name = ?", [t, c]).fetchone()]


def stale_derived_tables(con: duckdb.DuckDBPyConnection) -> list[str]:
    """Derived tables whose stored definition is outdated: still carrying a foreign key the current DDL dropped
    (``_STALE_DERIVED_FKS``) or lacking a column it added (``_STALE_DERIVED_COLUMNS``)."""
    stale = [table for table, ref in _STALE_DERIVED_FKS if con.execute(
        "SELECT 1 FROM duckdb_constraints() WHERE schema_name = 'main' AND table_name = ?"
        " AND constraint_type = 'FOREIGN KEY' AND referenced_table = ?", [table, ref]).fetchone()]
    for table, column in _STALE_DERIVED_COLUMNS:
        exists = con.execute("SELECT 1 FROM duckdb_tables() WHERE schema_name = 'main' AND table_name = ?",
                             [table]).fetchone()
        has_col = con.execute("SELECT 1 FROM duckdb_columns() WHERE schema_name = 'main' AND table_name = ?"
                              " AND column_name = ?", [table, column]).fetchone()
        if exists and not has_col and table not in stale:
            stale.append(table)
    return stale


def rebuild_schema(con: duckdb.DuckDBPyConnection, scripts: list[str]) -> None:
    """Recreate every DDL table from the current scripts, keeping all rows, in ONE transaction.

    Used when a constraint must change (DuckDB cannot drop/alter a CHECK). Tables are copied to temp tables,
    dropped child-first (reverse DDL order, so FKs never dangle), recreated from the scripts and refilled
    parent-first by column name (columns the new table no longer has are dropped; new ones take their default).
    Any failure (e.g. an old row that violates a current constraint) rolls the whole upgrade back.
    """
    existing = {r[0] for r in con.execute(
        "SELECT table_name FROM duckdb_tables() WHERE schema_name = 'main'").fetchall()}
    order = [t for s in scripts for t in _CREATE_TABLE_RE.findall(s) if t in existing]
    con.begin()
    try:
        for t in order:
            con.execute(f"CREATE TEMP TABLE _upgrade_{t} AS SELECT * FROM main.{t}")
        for t in reversed(order):
            con.execute(f"DROP TABLE main.{t}")
        for script in scripts:
            con.execute(script)
        for t in order:
            new_cols = [r[0] for r in con.execute(
                "SELECT column_name FROM duckdb_columns() WHERE schema_name = 'main' AND table_name = ?"
                " ORDER BY column_index", [t]).fetchall()]
            old_cols = {r[0] for r in con.execute(
                "SELECT column_name FROM duckdb_columns() WHERE database_name = 'temp' AND table_name = ?",
                [f"_upgrade_{t}"]).fetchall()}
            cols = ", ".join(f'"{c}"' for c in new_cols if c in old_cols)
            con.execute(f"INSERT INTO main.{t} ({cols}) SELECT {cols} FROM _upgrade_{t}")
            con.execute(f"DROP TABLE _upgrade_{t}")
        con.commit()
    except Exception:
        con.rollback()
        raise


class ProfileNameTaken(ConfigError):
    """The (trimmed, case-insensitive) profile name already belongs to another profile."""

    def __init__(self, name: str, existing_user_id: str, existing_name: str) -> None:
        super().__init__(f"A profile named “{existing_name}” already exists. Select that profile instead of "
                         f"creating “{name}”.")
        self.existing_user_id, self.existing_name = existing_user_id, existing_name


def profile_owning_name(con: duckdb.DuckDBPyConnection, display_name: str) -> tuple[str, str] | None:
    """(user_id, display_name) of the profile whose name collides with ``display_name``, if any."""
    return con.execute("SELECT u.user_id, u.display_name FROM user_name_keys k JOIN users u USING (user_id)"
                       " WHERE k.name_key = ?", [profile_name_key(display_name)]).fetchone()


def register_user(con: duckdb.DuckDBPyConnection, user_id: str, display_name: str) -> User:
    """Create a profile. The name is stored trimmed; a case/whitespace collision raises ``ProfileNameTaken``."""
    user = User(user_id=user_id, display_name=display_name)
    if con.execute("SELECT 1 FROM users WHERE user_id = ?", [user.user_id]).fetchone():
        raise ConfigError(f"user {user.user_id!r} is already registered")
    if con.execute("SELECT 1 FROM profile_deletions WHERE user_id = ?", [user.user_id]).fetchone():
        # its journal row is still there (files not purged yet): the next open would delete the new profile
        raise ConfigError(f"user {user.user_id!r} is still being deleted")
    taken = profile_owning_name(con, user.display_name)
    if taken:
        raise ProfileNameTaken(user.display_name, *taken)
    created_at = datetime.now(timezone.utc).replace(tzinfo=None)
    con.execute("INSERT INTO users (user_id, display_name, created_at) VALUES (?, ?, ?)",
                [user.user_id, user.display_name, created_at])
    try:  # the PRIMARY KEY on name_key is the authoritative check
        con.execute("INSERT INTO user_name_keys (name_key, user_id) VALUES (?, ?)",
                    [profile_name_key(user.display_name), user.user_id])
    except duckdb.ConstraintException:
        con.execute("DELETE FROM users WHERE user_id = ?", [user.user_id])
        taken = profile_owning_name(con, user.display_name)
        raise ProfileNameTaken(user.display_name, *(taken or (user.user_id, user.display_name))) from None
    return user.model_copy(update={"created_at": created_at})


def rename_user(con: duckdb.DuckDBPyConnection, user_id: str, display_name: str) -> User:
    """Rename a profile (trimmed). Changing only case/spacing of its own name is allowed; another profile's is not."""
    _require_user(con, user_id)
    user = User(user_id=user_id, display_name=display_name)
    taken = profile_owning_name(con, user.display_name)
    if taken and taken[0] != user_id:
        raise ProfileNameTaken(user.display_name, *taken)
    new_key = profile_name_key(user.display_name)
    con.begin()
    try:
        if not taken:  # key changes: swap the key row (users.display_name is a plain, unindexed column)
            con.execute("DELETE FROM user_name_keys WHERE user_id = ?", [user_id])
            con.execute("INSERT INTO user_name_keys (name_key, user_id) VALUES (?, ?)", [new_key, user_id])
        con.execute("UPDATE users SET display_name = ? WHERE user_id = ?", [user.display_name, user_id])
        con.commit()
    except duckdb.ConstraintException:
        con.rollback()
        taken = profile_owning_name(con, user.display_name)
        raise ProfileNameTaken(user.display_name, *(taken or (user_id, user.display_name))) from None
    except Exception:
        con.rollback()
        raise
    created_at = con.execute("SELECT created_at FROM users WHERE user_id = ?", [user_id]).fetchone()[0]
    return user.model_copy(update={"created_at": created_at})


@dataclass(frozen=True)
class ProfileCleanup:
    """What ``dedupe_profiles`` did (or would do): removed empty duplicates, renamed duplicates that hold data,
    names that were only re-trimmed."""
    removed: tuple[tuple[str, str], ...] = ()             # (user_id, display_name)
    renamed: tuple[tuple[str, str, str], ...] = ()        # (user_id, old name, new name)
    trimmed: tuple[tuple[str, str, str], ...] = ()        # (user_id, old name, new name)

    @property
    def changed(self) -> bool:
        return bool(self.removed or self.renamed or self.trimmed)


def _tables_owning_user_rows(con: duckdb.DuckDBPyConnection) -> list[str]:
    return [t for (t,) in con.execute(
        "SELECT DISTINCT table_name FROM duckdb_columns() WHERE schema_name = 'main' AND column_name = 'user_id'"
        " AND table_name NOT IN ('users', 'user_name_keys', 'profile_deletions') ORDER BY table_name").fetchall()]


# --- permanent profile deletion ------------------------------------------------------------------
class ProfileNotFound(ConfigError):
    """No profile with that user_id."""


def profile_tables_child_first(con: duckdb.DuckDBPyConnection) -> list[str]:
    """Every table holding per-profile rows (it has a ``user_id`` column), ordered so that a table comes only after
    every table whose foreign keys reference it (children before parents; ``users`` last). Derived from the live
    FK graph, so a table added to sql/ later is covered without listing it here."""
    tables = {t for (t,) in con.execute(
        "SELECT DISTINCT table_name FROM duckdb_columns() WHERE schema_name = 'main' AND column_name = 'user_id'"
        " AND table_name <> 'profile_deletions'").fetchall()}
    children: dict[str, set[str]] = {t: set() for t in tables}
    for child, parent in con.execute(
            "SELECT table_name, referenced_table FROM duckdb_constraints() WHERE schema_name = 'main'"
            " AND constraint_type = 'FOREIGN KEY'").fetchall():
        if child in tables and parent in tables and child != parent:
            children[parent].add(child)
    order: list[str] = []
    remaining = set(tables)
    while remaining:
        ready = sorted(t for t in remaining if not children[t] & remaining)
        if not ready:
            raise ConfigError(f"foreign-key cycle among {sorted(remaining)}")
        order += ready
        remaining -= set(ready)
    return order


def _delete_rows_child_first(con: duckdb.DuckDBPyConnection, user_id: str, tables: list[str], done: list[str]) -> None:
    # DuckDB checks a foreign key against committed state, so a parent row can only be deleted once the deletion
    # of the rows referencing it is committed: one transaction per table, children first, each rolled back on error.
    for t in tables:
        con.begin()
        try:
            con.execute(f"DELETE FROM {t} WHERE user_id = ?", [user_id])
            con.commit()
        except Exception:
            con.rollback()
            raise
        done.append(t)


def _finish_deletion(con: duckdb.DuckDBPyConnection, user_id: str, purge_files: Callable[[str], None]) -> None:
    """Remove the profile's files, then its journal row. If the files cannot be removed the row stays, so the
    next open with a ``purge_files`` tries again."""
    try:
        purge_files(user_id)
    except OSError:
        log.warning("files of a deleted profile could not be removed; retrying on the next open", exc_info=True)
        return
    con.execute("DELETE FROM profile_deletions WHERE user_id = ?", [user_id])


def delete_profile(con: duckdb.DuckDBPyConnection, user_id: str,
                   purge_files: Callable[[str], None] | None = None) -> dict[str, int]:
    """Permanently delete one profile and every row it owns, touching no other profile. All-or-nothing.

    Every statement is ``DELETE FROM <table> WHERE user_id = ?`` (all 21 per-profile tables carry ``user_id``),
    children before parents (``profile_tables_child_first``). DuckDB cannot delete a parent and its children in one
    transaction, so atomicity comes from a journal instead:
      1. one transaction records ``profile_deletions(user_id)`` and snapshots the profile's rows into temp tables;
      2. one committed transaction per table deletes them;
      3. on any error, the tables already emptied are refilled from the snapshot (parent-first, one transaction)
         and the journal row is removed, so the profile is back exactly as it was; then the error is raised;
      4. if the process dies mid-way, the journal row survives and ``init_schema`` finishes the deletion on the
         next open (the user had confirmed it).
    Returns rows deleted per table (tables with none are omitted). Raises ``ProfileNotFound``.

    ``purge_files(user_id)`` removes what the profile owns outside the database (the API's inbox). It runs after
    the rows are gone, and the journal row is kept until it succeeds.
    """
    if not con.execute("SELECT 1 FROM users WHERE user_id = ?", [user_id]).fetchone():
        raise ProfileNotFound(f"profile {user_id!r} not found")
    tables = profile_tables_child_first(con)
    snap = {t: f"_profile_del_{t}" for t in tables}
    con.begin()
    try:
        con.execute("INSERT INTO profile_deletions (user_id, requested_at) VALUES (?, ?) ON CONFLICT DO NOTHING",
                    [user_id, datetime.now(timezone.utc).replace(tzinfo=None)])
        for t, s in snap.items():
            con.execute(f"CREATE OR REPLACE TEMP TABLE {s} AS SELECT * FROM main.{t} WHERE user_id = ?", [user_id])
        con.commit()
    except Exception:
        con.rollback()
        raise
    counts = {t: con.execute(f"SELECT count(*) FROM {snap[t]}").fetchone()[0] for t in tables}
    done: list[str] = []
    try:
        _delete_rows_child_first(con, user_id, tables, done)
        if purge_files is None:
            con.execute("DELETE FROM profile_deletions WHERE user_id = ?", [user_id])
    except Exception:
        con.begin()
        try:
            for t in reversed(done):  # parents first
                con.execute(f"INSERT INTO main.{t} BY NAME SELECT * FROM {snap[t]}")
            con.execute("DELETE FROM profile_deletions WHERE user_id = ?", [user_id])
            con.commit()
        except Exception:
            con.rollback()  # restore failed: the journal row stays and the next open completes the deletion
        raise
    finally:
        for s in snap.values():
            con.execute(f"DROP TABLE IF EXISTS {s}")
    if purge_files is not None:  # outside the try: the rows are gone for good, nothing to restore
        _finish_deletion(con, user_id, purge_files)
    return {t: n for t, n in counts.items() if n}


def resume_profile_deletions(con: duckdb.DuckDBPyConnection,
                             purge_files: Callable[[str], None] | None = None) -> list[str]:
    """Finish deletions a crash interrupted (journal rows left in ``profile_deletions``). Returns their user_ids.
    Without ``purge_files`` only the database rows go; the journal row is kept for an opener that knows the files."""
    pending = [u for (u,) in con.execute("SELECT user_id FROM profile_deletions ORDER BY user_id").fetchall()]
    for uid in pending:
        _delete_rows_child_first(con, uid, profile_tables_child_first(con), [])
        if purge_files is not None:
            _finish_deletion(con, uid, purge_files)
    return pending


def dedupe_profiles(con: duckdb.DuckDBPyConnection, *, apply: bool = True) -> ProfileCleanup:
    """Resolve profiles whose names collide under ``profile_name_key`` and backfill ``user_name_keys``.

    Never deletes anything a profile owns. Per collision group (oldest first, then user_id):
      * profiles owning no row in any user-scoped table (cards, rules, mappings, runs, bronze/silver/gold...) are
        removed, unless the whole group is empty, in which case the oldest is kept;
      * every profile that owns data is kept: the oldest keeps the name, the others get the first free
        "<name> (2)", "<name> (3)", ...
    Names stored with surrounding whitespace are trimmed. One transaction; ``apply=False`` only reports.
    """
    rows = con.execute("SELECT user_id, display_name FROM users ORDER BY created_at, user_id").fetchall()
    tables = _tables_owning_user_rows(con)

    def owns_data(uid: str) -> bool:
        return any(con.execute(f"SELECT 1 FROM {t} WHERE user_id = ? LIMIT 1", [uid]).fetchone() for t in tables)

    groups: dict[str, list[tuple[str, str]]] = {}
    for uid, name in rows:
        groups.setdefault(profile_name_key(name), []).append((uid, name))
    used = set(groups)
    removed, renamed, trimmed, final = [], [], [], {}
    for key, members in groups.items():
        keep = [m for m in members if owns_data(m[0])] if len(members) > 1 else members
        keep = keep or members[:1]
        removed += [m for m in members if m not in keep]
        base = keep[0][1].strip()
        for i, (uid, name) in enumerate(keep):
            new = base
            if i:
                n = 2
                while profile_name_key(f"{base} ({n})") in used:
                    n += 1
                new = f"{base} ({n})"
                used.add(profile_name_key(new))
                renamed.append((uid, name, new))
            elif new != name:
                trimmed.append((uid, name, new))
            final[uid] = new
    report = ProfileCleanup(tuple(removed), tuple(renamed), tuple(trimmed))
    stored = dict(con.execute("SELECT user_id, name_key FROM user_name_keys").fetchall())
    if not apply or (not report.changed and all(stored.get(u) == profile_name_key(n) for u, n in final.items())
                     and len(stored) == len(final)):
        return report
    con.begin()
    try:
        con.execute("DELETE FROM user_name_keys")  # rebuilt below; nothing references this table
        for uid, _ in removed:
            con.execute("DELETE FROM users WHERE user_id = ?", [uid])
        for uid, _, new in renamed + trimmed:
            con.execute("UPDATE users SET display_name = ? WHERE user_id = ?", [new, uid])
        con.executemany("INSERT INTO user_name_keys (name_key, user_id) VALUES (?, ?)",
                        [[profile_name_key(n), u] for u, n in final.items()])
        con.commit()
    except Exception:
        con.rollback()
        raise
    return report


def save_config(con: duckdb.DuckDBPyConnection, cfg: UserConfig) -> None:
    """Insert ``cfg`` into cfg_* for ``cfg.user_id`` only, atomically (insert-only).

    Existing keys raise a constraint error and roll everything back. Updates/deletes are Phase 2 (api.py).
    """
    _require_user(con, cfg.user_id)
    _insert_entities(con, cfg.user_id, cfg.cards, cfg.rules, cfg.mappings)


def import_config(con: duckdb.DuckDBPyConnection, cfg: UserConfig) -> dict[str, int]:
    """Idempotent import of a YAML bundle into cfg_* (used by the pipeline's ``--config-dir``).

    Entries whose id is new are inserted; entries identical to the stored row are skipped; an entry whose id
    exists with different content is refused (changes go through the Phase 2 CRUD API, never silently).
    The stored config plus the new entries is validated as one ``UserConfig`` before anything is written.
    Returns ``{"cards": n, "rules": n, "mappings": n, "unchanged": n}``.
    """
    uid = cfg.user_id
    _require_user(con, uid)
    stored = read_config(con, uid)
    new: dict[str, list] = {}
    unchanged = 0
    changed: list[str] = []
    for kind, key in (("cards", "card_id"), ("rules", "rule_id"), ("mappings", "map_id")):
        existing = {getattr(e, key): e for e in getattr(stored, kind)}
        new[kind] = []
        for entry in getattr(cfg, kind):
            old = existing.get(getattr(entry, key))
            if old is None:
                new[kind].append(entry)
            elif old == entry:
                unchanged += 1
            else:
                changed.append(f"{key}={getattr(entry, key)}")
    if changed:
        raise ConfigError(f"config entries differ from the stored config for user {uid!r}: {changed}; "
                          "update them through the API instead of re-importing")
    try:
        UserConfig(user_id=uid, cards=stored.cards + tuple(new["cards"]), rules=stored.rules + tuple(new["rules"]),
                   mappings=stored.mappings + tuple(new["mappings"]))
    except ValidationError as exc:
        raise ConfigError("; ".join(e["msg"] for e in exc.errors())) from exc
    _insert_entities(con, uid, new["cards"], new["rules"], new["mappings"])
    return {"cards": len(new["cards"]), "rules": len(new["rules"]), "mappings": len(new["mappings"]),
            "unchanged": unchanged}


def _require_user(con: duckdb.DuckDBPyConnection, uid: str) -> None:
    if not con.execute("SELECT 1 FROM users WHERE user_id = ?", [uid]).fetchone():
        raise ConfigError(f"user {uid!r} is not registered")


def _insert_entities(con: duckdb.DuckDBPyConnection, uid: str, cards, rules, mappings) -> None:
    """Insert already-validated entities for ``uid`` in one transaction."""
    con.begin()
    try:
        for c in cards:
            e = c.emi
            con.execute(
                "INSERT INTO cfg_cards (user_id, card_id, display_name, issuer, network, currency, cycle_start_day,"
                " due_days_after_cycle_end, reward_unit, unit_value_paise_num, unit_value_paise_den,"
                " emi_processing_fee_bps, emi_processing_fee_min_paise, emi_processing_fee_flat_paise,"
                " emi_interest_rate_bps_annual, emi_allowed_tenures_months, created_at, is_active, credit_limit_paise)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                [uid, c.card_id, c.display_name, c.issuer, c.network, c.currency, c.cycle_start_day,
                 c.due_days_after_cycle_end, c.reward_unit, c.unit_value_paise_num, c.unit_value_paise_den,
                 e.processing_fee_bps, e.processing_fee_min_paise, e.processing_fee_flat_paise,
                 e.interest_rate_bps_annual, list(e.allowed_tenures_months), datetime.now(timezone.utc).replace(tzinfo=None), c.is_active,
                 c.credit_limit_paise])
        for r in rules:
            con.execute(
                "INSERT INTO cfg_reward_rules (user_id, rule_id, card_id, rule_name, match_type, match_value,"
                " priority, reward_rate_bps, is_excluded, min_txn_paise, is_capped, cap_amount_paise,"
                " cap_window_type, cap_group, is_active, mcc_code) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                [uid, r.rule_id, r.card_id, r.rule_name, r.match_type, r.match_value, r.priority,
                 r.reward_rate_bps, r.is_excluded, r.min_txn_paise, r.is_capped, r.cap_amount_paise,
                 r.cap_window_type, r.cap_group, r.is_active, r.mcc_code])
        for m in mappings:
            con.execute(
                "INSERT INTO cfg_merchant_map (user_id, map_id, match_kind, merchant_pattern, canonical_merchant,"
                " category, mcc_code, priority, is_active) VALUES (?,?,?,?,?,?,?,?,?)",
                [uid, m.map_id, m.match_kind, m.merchant_pattern, m.canonical_merchant, m.category,
                 m.mcc_code, m.priority, m.is_active])
        con.commit()
    except Exception:
        con.rollback()
        raise


def _fetch_dicts(con: duckdb.DuckDBPyConnection, sql: str, params: list[Any]) -> list[dict[str, Any]]:
    cur = con.execute(sql, params)
    cols = [d[0] for d in cur.description]
    return [dict(zip(cols, row)) for row in cur.fetchall()]


def read_config(con: duckdb.DuckDBPyConnection, user_id: str) -> UserConfig:
    """Read one user's configuration back from cfg_* (every query filters on ``user_id``)."""
    p = [user_id]
    cards = []
    for row in _fetch_dicts(con, "SELECT * FROM cfg_cards WHERE user_id = ? ORDER BY card_id", p):
        row.pop("created_at")
        row["emi"] = {
            "processing_fee_bps": row.pop("emi_processing_fee_bps"),
            "processing_fee_min_paise": row.pop("emi_processing_fee_min_paise"),
            "processing_fee_flat_paise": row.pop("emi_processing_fee_flat_paise") or 0,
            "interest_rate_bps_annual": row.pop("emi_interest_rate_bps_annual"),
            "allowed_tenures_months": tuple(row.pop("emi_allowed_tenures_months")),
        }
        cards.append(row)
    rules = _fetch_dicts(con, "SELECT * FROM cfg_reward_rules WHERE user_id = ? ORDER BY rule_id", p)
    mappings = _fetch_dicts(con, "SELECT * FROM cfg_merchant_map WHERE user_id = ? ORDER BY map_id", p)
    return UserConfig.model_validate(
        {"user_id": user_id, "cards": cards, "rules": rules, "mappings": mappings}
    )
