"""Loads, validates and persists user-scoped configuration.

Sources of config:
  * ``config/*.yaml``       - blank-slate starter files (``cards: []``, ``rules: []``, ``mappings: []``)
  * ``tests/fixtures/*.yaml`` - test card profiles
  Both share one schema; the YAML never contains ``user_id``. The caller supplies the ``user_id`` and every
  loaded entry is bound to it. Runtime source of truth is the ``cfg_*`` tables (see ``save_config``).

This module contains no card-, merchant- or category-specific logic.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any

import duckdb
import yaml
from pydantic import BaseModel, ValidationError

from .models import (
    CardsFile,
    MerchantMapFile,
    RewardRulesFile,
    User,
    UserConfig,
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
    "quarterly": "QUARTER",
    "quarter": "QUARTER",
    "yearly": "YEAR",
    "annual": "YEAR",
    "year": "YEAR",
    "rolling": "ROLLING_90D",
}
_WINDOW_RE = re.compile(r"\b(" + "|".join(_WINDOW_WORDS) + r")\b", re.IGNORECASE)
_SHARES_RE = re.compile(r"\bshar(?:es|ed|ing)\b", re.IGNORECASE)
_EXCLUDED_RE = re.compile(r"\bexclu", re.IGNORECASE)


def lint_config(cfg: UserConfig) -> list[ConfigIssue]:
    """Flag rules whose human label contradicts the machine definition, plus dead/ambiguous rules.

    LABEL_* codes: the rule_name claims something (a percent, a cap window, 'excluded', 'shares ... cap')
    that the numeric/boolean fields do not say. Integer-only: percents are parsed with Decimal.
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
                                          f"name says {m.group(1)}% but reward_rate_bps is {r.reward_rate_bps}"))
        for m in _WINDOW_RE.finditer(r.rule_name):
            claimed = _WINDOW_WORDS[m.group(1).lower()]
            if not r.is_capped or r.cap_window_type != claimed:
                issues.append(ConfigIssue("WARN", "LABEL_WINDOW", subject,
                                          f"name says {m.group(1)!r} ({claimed}) but cap is "
                                          f"{r.cap_window_type if r.is_capped else 'absent'}"))
        if bool(_EXCLUDED_RE.search(r.rule_name)) != r.is_excluded:
            issues.append(ConfigIssue("WARN", "LABEL_EXCLUDED", subject,
                                      f"name {'does not say' if r.is_excluded else 'says'} 'excluded' "
                                      f"but is_excluded={r.is_excluded}"))
        if _SHARES_RE.search(r.rule_name) and (not r.is_capped or group_size.get((r.card_id, r.cap_group), 0) < 2):
            issues.append(ConfigIssue("WARN", "LABEL_SHARED_CAP", subject,
                                      "name says it shares a cap but no other active rule on the card uses its cap_group"))

    categories = {m.category for m in cfg.mappings if m.is_active}
    merchants = {m.canonical_merchant for m in cfg.mappings if m.is_active}
    if cfg.mappings:
        for r in active:
            if r.match_type == "CATEGORY" and r.match_value not in categories:
                issues.append(ConfigIssue("WARN", "DEAD_RULE", f"rule {r.rule_id}",
                                          f"no active merchant mapping yields category {r.match_value!r}"))
            if r.match_type == "MERCHANT" and r.match_value not in merchants:
                issues.append(ConfigIssue("WARN", "DEAD_RULE", f"rule {r.rule_id}",
                                          f"no active merchant mapping yields merchant {r.match_value!r}"))

    for card in cfg.cards:
        card_rules = [r for r in active if r.card_id == card.card_id]
        if not card_rules:
            continue
        defaults = [r for r in card_rules if r.match_type == "DEFAULT"]
        if not defaults:
            issues.append(ConfigIssue("WARN", "NO_DEFAULT_RULE", f"card {card.card_id}",
                                      "has active rules but no DEFAULT rule; unmatched spend would earn nothing"))
        elif any(r.priority >= defaults[0].priority for r in card_rules if r.match_type != "DEFAULT"):
            issues.append(ConfigIssue("WARN", "DEFAULT_NOT_LAST", f"card {card.card_id}",
                                      "DEFAULT rule priority must be higher (lower precedence) than all other rules"))
    return issues


# --- persistence (cfg_* tables) ----------------------------------------------------------------
def init_schema(con: duckdb.DuckDBPyConnection, sql_dir: str | Path) -> None:
    """Run sql/01..04 DDL scripts in order (all statements are CREATE ... IF NOT EXISTS)."""
    for script in sorted(Path(sql_dir).glob("[0-9][0-9]_*.sql")):
        con.execute(script.read_text(encoding="utf-8-sig"))
    # Databases created before cfg_cards.is_active existed: add the column in place (no-op otherwise).
    con.execute("ALTER TABLE cfg_cards ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE")


def register_user(con: duckdb.DuckDBPyConnection, user_id: str, display_name: str) -> User:
    user = User(user_id=user_id, display_name=display_name)
    if con.execute("SELECT 1 FROM users WHERE user_id = ?", [user.user_id]).fetchone():
        raise ConfigError(f"user {user.user_id!r} is already registered")
    created_at = datetime.now(timezone.utc).replace(tzinfo=None)
    con.execute("INSERT INTO users (user_id, display_name, created_at) VALUES (?, ?, ?)",
                [user.user_id, user.display_name, created_at])
    return user.model_copy(update={"created_at": created_at})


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
                " emi_processing_fee_bps, emi_processing_fee_min_paise, emi_interest_rate_bps_annual,"
                " emi_allowed_tenures_months, created_at, is_active) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                [uid, c.card_id, c.display_name, c.issuer, c.network, c.currency, c.cycle_start_day,
                 c.due_days_after_cycle_end, c.reward_unit, c.unit_value_paise_num, c.unit_value_paise_den,
                 e.processing_fee_bps, e.processing_fee_min_paise, e.interest_rate_bps_annual,
                 list(e.allowed_tenures_months), datetime.now(timezone.utc).replace(tzinfo=None), c.is_active])
        for r in rules:
            con.execute(
                "INSERT INTO cfg_reward_rules (user_id, rule_id, card_id, rule_name, match_type, match_value,"
                " priority, reward_rate_bps, is_excluded, min_txn_paise, is_capped, cap_amount_paise,"
                " cap_window_type, cap_group, is_active) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                [uid, r.rule_id, r.card_id, r.rule_name, r.match_type, r.match_value, r.priority,
                 r.reward_rate_bps, r.is_excluded, r.min_txn_paise, r.is_capped, r.cap_amount_paise,
                 r.cap_window_type, r.cap_group, r.is_active])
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
            "interest_rate_bps_annual": row.pop("emi_interest_rate_bps_annual"),
            "allowed_tenures_months": tuple(row.pop("emi_allowed_tenures_months")),
        }
        cards.append(row)
    rules = _fetch_dicts(con, "SELECT * FROM cfg_reward_rules WHERE user_id = ? ORDER BY rule_id", p)
    mappings = _fetch_dicts(con, "SELECT * FROM cfg_merchant_map WHERE user_id = ? ORDER BY map_id", p)
    return UserConfig.model_validate(
        {"user_id": user_id, "cards": cards, "rules": rules, "mappings": mappings}
    )
