"""What /budget-plan and /merchant-map answer with: every field, its type and whether it may be null.

The routes in api.py are held to these models (``response_model``), so an answer that does not match one is never sent:
the request fails with a 500 instead of handing the web app a figure it would misread (a change it made stays made).
Nothing is converted on the way. An amount is an ``int`` of paise; a float, a bool or a numeric string is refused, and so
is a field no model names.

The other side is ``web/src/contracts.ts``. Both are tested against the same real answers, ``web/src/contracts/*.json``
(tests/test_contracts.py writes and checks them). The web app may be older or newer than the API, so:
  * a new field is safe: the web app ignores what it does not know;
  * a removed or renamed field, another type, a new null or a new code (tier, state, kind) breaks the web app in use.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, StringConstraints

from .models import MerchantMapping

Month = Annotated[str, StringConstraints(pattern=r"^[0-9]{4}-(0[1-9]|1[0-2])$")]
Day = Annotated[str, StringConstraints(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")]
RunStatus = Literal["RUNNING", "SUCCESS", "WARN", "DQ_FAILED", "FAILED"]
Tier = Literal["HIGH", "MEDIUM", "LOW"]


class _Out(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


# --- GET /budget-plan (budget_advisor.plan_budget, plus the state of the latest run) ---------------------------
class PlanRun(_Out):
    status: RunStatus
    finished_at: datetime | None


class Dataset(_Out):
    transaction_months: list[Month]
    latest_period_id: Month | None
    merchant_categories: dict[str, str]


class Window(_Out):
    months_requested: int
    complete_months: int
    used: list[Month]
    excluded: list[Month]


class MonthSpend(_Out):
    month: Month
    spent_paise: int


class PlanMonth(MonthSpend):
    emi_paise: int
    fees_paise: int
    included: bool


class CurrentMonth(_Out):
    month: Month
    spent_paise: int | None
    emi_paise: int | None
    fees_paise: int | None


class Target(_Out):
    min_paise: int
    max_paise: int | None


class Confidence(_Out):
    level: Literal["LOW", "MEDIUM", "HIGH"]


class Floor(_Out):
    state: Literal["NOT_ENOUGH_HISTORY", "CALIBRATED"]
    paise: int | None
    months_needed: int


class Totals(_Out):
    median_paise: int | None
    months_over_target: int | None
    max_month: MonthSpend | None


class Committed(_Out):
    emi_paise: int | None
    fees_paise: int | None


class PlanCategory(_Out):
    category: str
    tier: Tier | None
    suggested_tier: Tier | None
    median_paise: int | None
    lowest_paise: int | None
    cap_room_paise: int | None
    suggested_cap_paise: int | None
    current_paise: int
    months: list[MonthSpend]


class PlanMerchant(_Out):
    merchant: str
    category: str
    moved: bool
    spent_paise: int
    current_paise: int


class Recommended(_Out):
    category: str
    tier: Tier


class Note(_Out):
    code: Literal["LOW_OUTLIER", "HIGH_SPIKE"]
    month: Month
    spent_paise: int


class Culprit(_Out):
    category: str
    median_paise: int


class Gap(_Out):
    total_paise: int | None
    covered_paise: int | None
    remaining_uncovered_gap_paise: int | None
    target_to_close_paise: int | None
    culprits: list[Culprit]


class Savings(_Out):
    kind: Literal["PAUSED", "OVER_BUDGET", "AVOIDED_OVERRUN", "WITHIN_TARGET"]
    amount_paise: int | None


class BudgetPlan(_Out):
    run: PlanRun | None
    dq_failed: bool
    data_state: Literal["NO_HISTORY", "PARTIAL_WINDOW", "READY", "REBUILD_FAILED"]
    as_of: Day
    dataset: Dataset | None
    window: Window
    months: list[PlanMonth]
    current_month: CurrentMonth
    target: Target | None
    confidence: Confidence
    floor: Floor
    totals: Totals
    committed: Committed
    categories: list[PlanCategory]
    recorded_categories: list[str]
    merchants: list[PlanMerchant]
    recommended: list[Recommended]
    notes: list[Note]
    gap: Gap
    savings: Savings


# --- /merchant-map: a mapping itself is models.MerchantMapping -----------------------------------------------
class RunRows(_Out):
    bronze: int
    silver: int
    gold: int


class RunCheck(_Out):
    user_id: str
    run_id: str
    check_name: str
    layer: Literal["BRONZE", "SILVER", "GOLD"]
    severity: Literal["ERROR", "WARN"]
    passed: bool
    checked_rows: int
    failed_rows: int
    metric_bps: int | None
    threshold_bps: int | None
    detail: str
    checked_at: datetime


class RunFile(_Out):
    ingestion_id: str
    file_hash: str
    source_file: str
    status: Literal["LOADED", "SKIPPED_DUPLICATE_FILE"]
    rows_read: int
    rows_loaded: int
    rows_quarantined: int
    rows_duplicate: int


class RunSilver(_Out):
    bronze_rows: int
    unique_rows: int
    loaded: int
    rejected: int
    emi_plans: int
    emi_installments: int
    cycles: int


class RunGold(_Out):
    accruals: int
    clawbacks: int
    cap_usage_rows: int
    cycle_summaries: int
    rows: int


class Run(_Out):
    """The rebuild a change set off. One that failed has an ``error`` and none of the last three fields: the routes
    leave out what is not set (``response_model_exclude_unset``) rather than sending null."""
    run_id: str | None
    status: RunStatus | None
    error: str | None
    as_of: date | None
    rows: RunRows | None
    dq_results: list[RunCheck]
    ingest: list[RunFile] = []
    silver: RunSilver | None = None
    gold: RunGold | None = None


class MappingSaved(_Out):
    mapping: MerchantMapping
    lint_warnings: list[str]
    pipeline: Run | None  # null: there was nothing to rebuild, or ?rebuild=false


class MappingDeleted(_Out):
    deleted: str
    pipeline: Run | None
