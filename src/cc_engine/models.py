"""Pydantic v2 models for user-scoped configuration.

Design rules (see CLAUDE.md):
  * Every persisted entity (User, Card, RewardRule, MerchantMapping) carries ``user_id``; ``UserConfig``
    refuses to hold entities of more than one user, so cross-user collisions cannot be built in memory.
  * Money / caps / rewards are strict ``int`` paise and rates are strict ``int`` bps. Floats, bools and
    numeric strings are rejected (``400000.0`` or ``"400000"`` in YAML is an error, never coerced).
  * Nothing here knows about any specific card, merchant or category.

Two layers of models:
  * ``*Spec``  - the shape of one entry in ``config/*.yaml`` (no ``user_id``; a ``user_id`` key in a file
                 is rejected so a file can never smuggle an entry into another user's scope).
  * ``Card`` / ``RewardRule`` / ``MerchantMapping`` - the same fields plus ``user_id`` (``Spec.bind``).
"""

from __future__ import annotations

import re
from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, StringConstraints, field_validator, model_validator

from .parsing import clean, normalize_text

INT64_MAX = 2**63 - 1

# --- strict scalar types ---------------------------------------------------------------------
# strict=True: float, bool and str are rejected for int fields (pydantic v2 strict mode).
Paise = Annotated[int, Field(strict=True, ge=0, le=INT64_MAX)]
PositivePaise = Annotated[int, Field(strict=True, gt=0, le=INT64_MAX)]
Bps = Annotated[int, Field(strict=True, ge=0, le=10_000)]  # 1% = 100 bps
StrictCount = Annotated[int, Field(strict=True, ge=0)]

UserId = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,64}$")]
EntityId = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_.-]{1,64}$")]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


def _as_in_statements(value: object) -> object:
    return normalize_text(value) if isinstance(value, str) else value


def _as_typed(value: object) -> object:
    return clean(value).upper() if isinstance(value, str) else value


# A merchant or category name of a mapping, written the way silver writes those of a statement. Put in that form first, so
# that the length checked is the length stored (a letter can be two in upper case). An accent stays as it was typed: names
# are told apart by ``normalize_text`` everywhere, and only matching (``parsing.match_key``) looks past that.
MatchKey = Annotated[str, StringConstraints(min_length=1, max_length=120), BeforeValidator(_as_in_statements)]
# The merchant or category a reward rule names. It matches as if it were a MatchKey, but the spaces typed inside it are kept:
# one card may hold two active rules that differ only in those (dq.py reports it when their MCCs disagree). Made equal here,
# the second would be refused as a duplicate, and a config that already holds such a pair could no longer be read.
RuleTarget = Annotated[str, StringConstraints(min_length=1, max_length=120), BeforeValidator(_as_typed)]

RewardUnit = Literal["CASHBACK", "POINTS"]
MatchType = Literal["MERCHANT", "CATEGORY", "DEFAULT"]
# CYCLE = billing cycle; BILLING_QUARTER = 3 billing cycles (silver.statement_quarter); MONTH / QUARTER / YEAR = calendar windows of txn_date; ROLLING_90D = 90 days ending on txn_date.
CapWindowType = Literal["NONE", "CYCLE", "BILLING_QUARTER", "MONTH", "QUARTER", "YEAR", "ROLLING_90D"]
MatchKind = Literal["EXACT", "PREFIX", "CONTAINS"]
# ISO 18245 merchant category code: a 4-digit string (a bare number is rejected, not coerced).
Mcc = Annotated[str, StringConstraints(pattern=r"^[0-9]{4}$")]


def blank_to_none(value: object) -> object:
    """An omitted optional code may arrive as '' from a form: store it as NULL."""
    return None if isinstance(value, str) and not value.strip() else value


# A reward rule may allow several MCCs, stored as one canonical string: "5311, 5411".
MccList = Annotated[str, StringConstraints(pattern=r"^[0-9]{4}(, [0-9]{4})*$")]


def split_mccs(value: str | None) -> list[str]:
    """The comma-separated entries of an MCC list, trimmed, empty ones left out."""
    return [t for t in (part.strip() for part in (value or "").split(",")) if t]


def canonical_mcc_list(value: object) -> object:
    """Normalise a rule's MCC input: split on commas, trim, de-duplicate in order; blank -> NULL. Nothing is dropped
    silently: every non-empty entry must be exactly 4 digits, or the whole value is refused and the entry named."""
    if not isinstance(value, str):
        return value  # e.g. a bare number: left for the str type to refuse
    codes = split_mccs(value)
    bad = [c for c in codes if not re.fullmatch(r"[0-9]{4}", c)]
    if bad:
        raise ValueError(f"MCC {', '.join(map(repr, bad))} {'is not a 4-digit code' if len(bad) == 1 else 'are not 4-digit codes'}")
    return ", ".join(dict.fromkeys(codes)) or None


_MODEL = ConfigDict(extra="forbid", frozen=True, strict=False, str_strip_whitespace=True)


class _Base(BaseModel):
    model_config = _MODEL


# --- users -----------------------------------------------------------------------------------
def profile_name_key(name: str) -> str:
    """Uniqueness key of a profile name: ``name.strip().casefold()`` ('Kabira', ' kabira ' and 'KABIRA' collide).

    Stored in ``user_name_keys.name_key`` (PRIMARY KEY), so the database enforces it too."""
    return name.strip().casefold()


class User(_Base):
    user_id: UserId
    display_name: Name
    created_at: datetime | None = None  # set by the database on registration


# --- cards -----------------------------------------------------------------------------------
class EmiTerms(_Base):
    processing_fee_bps: Bps = 0
    processing_fee_min_paise: Paise = 0
    # Alternative to the % fee: a fixed amount per EMI plan. Mutually exclusive with the % fee and its minimum.
    processing_fee_flat_paise: Paise = 0
    interest_rate_bps_annual: Bps = 0
    allowed_tenures_months: tuple[Annotated[int, Field(strict=True, gt=0, le=120)], ...] = ()

    @model_validator(mode="after")
    def _fee_kind_exclusive(self) -> EmiTerms:
        if self.processing_fee_flat_paise and (self.processing_fee_bps or self.processing_fee_min_paise):
            raise ValueError("processing fee is either flat or percentage (with optional minimum), not both")
        return self

    @field_validator("allowed_tenures_months")
    @classmethod
    def _unique_sorted(cls, v: tuple[int, ...]) -> tuple[int, ...]:
        if len(set(v)) != len(v):
            raise ValueError("allowed_tenures_months contains duplicates")
        return tuple(sorted(v))


class CardSpec(_Base):
    card_id: EntityId
    display_name: Name
    # issuer / network / currency / reward unit and unit value are not asked for in the UI; they default here.
    issuer: Name = "Unspecified"
    network: Name | None = None
    currency: Annotated[str, StringConstraints(pattern=r"^[A-Z]{3}$")] = "INR"
    # Cycle starts on cycle_start_day each month, ends the day before the next start. 29/30/31 are clamped to
    # the last day of shorter months (e.g. 31 -> Feb 28/29, Apr 30); see silver.cycle_start_date.
    cycle_start_day: Annotated[int, Field(strict=True, ge=1, le=31)]
    due_days_after_cycle_end: Annotated[int, Field(strict=True, ge=0, le=60)]
    reward_unit: RewardUnit = "CASHBACK"
    # 1 reward unit == unit_value_paise_num / unit_value_paise_den paise (integer ratio, no floats).
    unit_value_paise_num: PositivePaise = 1
    unit_value_paise_den: PositivePaise = 1
    emi: EmiTerms = EmiTerms()
    is_active: bool = True  # False = retired card: history stays, new transactions are refused by the API
    # Sanctioned credit limit (optional). Only used to report available credit; never changes balances.
    credit_limit_paise: PositivePaise | None = None

    def bind(self, user_id: str) -> Card:
        return Card(user_id=user_id, **self.model_dump())


class Card(CardSpec):
    user_id: UserId


# --- reward rules ----------------------------------------------------------------------------
# Deterministic rule precedence, derived from the rule's type only (no user-entered numbers):
#   excluded MERCHANT > excluded CATEGORY > MERCHANT > CATEGORY > DEFAULT   (lower rank wins)
# A DEFAULT rule always ranks last, even when excluded ("unmatched spend earns nothing"): an exclusion only
# outranks positive rules when it targets a merchant or category.
RULE_RANK_EXCLUDED_MERCHANT = 10
RULE_RANK_EXCLUDED_CATEGORY = 20
RULE_RANK_MERCHANT = 30
RULE_RANK_CATEGORY = 40
RULE_RANK_DEFAULT = 100


def rule_rank(match_type: str, is_excluded: bool) -> int:
    """Internal precedence rank of a reward rule (stored in cfg_reward_rules.priority; lower wins)."""
    if match_type == "DEFAULT":
        return RULE_RANK_DEFAULT
    if match_type == "MERCHANT":
        return RULE_RANK_EXCLUDED_MERCHANT if is_excluded else RULE_RANK_MERCHANT
    if match_type == "CATEGORY":
        return RULE_RANK_EXCLUDED_CATEGORY if is_excluded else RULE_RANK_CATEGORY
    raise ValueError(f"unknown match_type {match_type!r}")


class RewardRuleSpec(_Base):
    rule_id: EntityId
    card_id: EntityId
    rule_name: Name
    match_type: MatchType
    match_value: RuleTarget | None = None  # canonical merchant or category; None only for DEFAULT
    # Auto-assigned from (match_type, is_excluded) by ``rule_rank``; any value supplied by a client or an older
    # YAML file is accepted for compatibility and overwritten, so precedence never depends on user input.
    priority: Annotated[int, Field(strict=True, ge=0)] | None = None
    reward_rate_bps: Bps
    is_excluded: bool = False
    min_txn_paise: Paise = 0
    is_capped: bool = False
    cap_amount_paise: PositivePaise | None = None
    cap_window_type: CapWindowType = "NONE"
    cap_group: EntityId | None = None  # rules with the same cap_group (per card) share one cap bucket
    is_active: bool = True
    # Optional MCC(s) the user associates with this rule's merchant / category: one code or a comma-separated
    # allowlist. Informational: it never changes which rule matches; dq.py only reports purchases outside it.
    mcc_code: MccList | None = None

    _mcc_list = field_validator("mcc_code", mode="before")(canonical_mcc_list)

    @model_validator(mode="after")
    def _check_consistency(self) -> RewardRuleSpec:
        # Mirrors the CHECK constraints in sql/01_control_ddl.sql so bad data fails before the DB.
        if (self.match_type == "DEFAULT") != (self.match_value is None):
            raise ValueError("match_value must be set for MERCHANT/CATEGORY rules and omitted for DEFAULT")
        if self.is_capped:
            if self.cap_amount_paise is None or self.cap_window_type == "NONE" or self.cap_group is None:
                raise ValueError("is_capped requires cap_amount_paise, a cap_window_type other than NONE, and cap_group")
            if self.is_excluded:
                raise ValueError("an excluded rule cannot also be capped")
        elif (self.cap_amount_paise is not None or self.cap_window_type != "NONE" or self.cap_group is not None):
            raise ValueError("cap_amount_paise / cap_window_type / cap_group are only allowed when is_capped is true")
        if self.is_excluded and self.reward_rate_bps != 0:
            raise ValueError("an excluded rule must have reward_rate_bps == 0")
        # frozen model: set the derived rank directly (validation is the only place it is ever assigned)
        object.__setattr__(self, "priority", rule_rank(self.match_type, self.is_excluded))
        return self

    def bind(self, user_id: str) -> RewardRule:
        return RewardRule(user_id=user_id, **self.model_dump())


class RewardRule(RewardRuleSpec):
    user_id: UserId


# --- merchant mappings -----------------------------------------------------------------------
class MerchantMappingSpec(_Base):
    map_id: EntityId
    match_kind: MatchKind
    merchant_pattern: MatchKey
    canonical_merchant: MatchKey
    category: MatchKey
    # ISO 18245 merchant category code; quote it in YAML ("5411") - a bare number is rejected, not coerced.
    mcc_code: Mcc | None = None
    priority: Annotated[int, Field(strict=True, ge=0)]  # lower wins
    is_active: bool = True

    def bind(self, user_id: str) -> MerchantMapping:
        return MerchantMapping(user_id=user_id, **self.model_dump())


class MerchantMapping(MerchantMappingSpec):
    user_id: UserId


# --- file shapes (config/*.yaml and tests/fixtures/*.yaml) -----------------------------------
class CardsFile(_Base):
    cards: tuple[CardSpec, ...]


class RewardRulesFile(_Base):
    rules: tuple[RewardRuleSpec, ...]


class MerchantMapFile(_Base):
    mappings: tuple[MerchantMappingSpec, ...]


# --- a whole user's configuration ------------------------------------------------------------
class UserConfig(_Base):
    """All configuration of exactly one user. Cross-entity invariants are enforced here."""

    user_id: UserId
    cards: tuple[Card, ...] = ()
    rules: tuple[RewardRule, ...] = ()
    mappings: tuple[MerchantMapping, ...] = ()

    @model_validator(mode="after")
    def _check_scope_and_integrity(self) -> UserConfig:
        # 1. Strict user scoping: nothing belonging to another user may be in this bundle.
        for kind, items in (("card", self.cards), ("rule", self.rules), ("mapping", self.mappings)):
            foreign = sorted({i.user_id for i in items if i.user_id != self.user_id})
            if foreign:
                raise ValueError(f"{kind} entries belong to other user(s) {foreign}, expected {self.user_id!r}")

        # 2. Keys unique within the user (mirrors the (user_id, id) primary keys).
        _require_unique("card_id", [c.card_id for c in self.cards])
        _require_unique("rule_id", [r.rule_id for r in self.rules])
        _require_unique("map_id", [m.map_id for m in self.mappings])

        # 3. Rules reference an existing card of this user.
        card_ids = {c.card_id for c in self.cards}
        unknown = sorted({r.card_id for r in self.rules} - card_ids)
        if unknown:
            raise ValueError(f"rules reference unknown card_id(s) {unknown}")

        # 4. A shared (pooled) cap bucket is one bucket: every rule in the same (card, cap_group)
        #    must declare the identical cap amount and window.
        buckets: dict[tuple[str, str], set[tuple[int, str]]] = {}
        for r in self.rules:
            if r.is_capped:
                buckets.setdefault((r.card_id, r.cap_group), set()).add((r.cap_amount_paise, r.cap_window_type))
        for (card_id, group), defs in sorted(buckets.items()):
            if len(defs) > 1:
                raise ValueError(f"cap_group {group!r} on card {card_id!r} has conflicting cap definitions {sorted(defs)}")

        # 5. At most one active DEFAULT rule per card; no two active rules with identical match.
        seen: set[tuple[str, str, str | None]] = set()
        for r in self.rules:
            if not r.is_active:
                continue
            key = (r.card_id, r.match_type, r.match_value)
            if key in seen:
                raise ValueError(f"duplicate active rule for card {r.card_id!r}: {r.match_type} {r.match_value!r}")
            seen.add(key)
        return self


def _require_unique(label: str, values: list[str]) -> None:
    dupes = sorted({v for v in values if values.count(v) > 1})
    if dupes:
        raise ValueError(f"duplicate {label}(s): {dupes}")
