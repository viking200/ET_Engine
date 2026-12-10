"""Phase 2: FastAPI thin config / ingest / read layer over the pipeline. No business math lives here.

    uvicorn cc_engine.api:app --reload          (DB: $CC_ENGINE_DB or data/warehouse/cc_engine.duckdb)

Everything is scoped by ``/users/{user_id}``. Money is integer paise (``*_paise``), rates integer bps; JSON
floats / numeric strings for those fields are rejected (the pydantic models are strict).

Derived data (silver/gold) is only ever written by the pipeline. A user's uploaded / manually entered
transactions are kept as CSV files in a per-user inbox (``data/inbox/<user_id>/``) and every run re-reads the
whole inbox, so runs are idempotent (file-hash + row-hash dedup) and a config edit can rebuild silver/gold.

Config mutations (cards / rules / mappings) validate the *whole* resulting config first, then touch DuckDB
only in ways its foreign-key handling tolerates: plain columns are updated in place; an UPDATE of an FK or LIST
column (rule.card_id, card.emi_allowed_tenures_months) is executed by DuckDB as delete+insert, so children
(derived tables, rules) are detached first in separate transactions. DELETE of a card / rule that history
references becomes a soft deactivation (``is_active = FALSE``); unreferenced ones are hard-deleted child-first.
Unless ``?rebuild=false`` the pipeline is then re-run over the inbox (if it holds any file).

Concurrency: one DuckDB connection per app, every use guarded by ``Store.session()`` (a ``threading.Lock``;
rolled back on error). The DB path is ``create_app(db_path)`` > ``$CC_ENGINE_DB`` > data/warehouse; swap the whole
Store in tests with ``app.dependency_overrides[get_store]``. A file locked by another process yields HTTP 503.

Reads return ``{user_id, run, dq_failed, failing_checks, warnings, count, data}``. When the latest run is
``DQ_FAILED`` the Gold data is still returned, with ``dq_failed: true`` and the failing ERROR checks.
"""

from __future__ import annotations

import csv
import hashlib
import io
import os
import threading
import uuid
from contextlib import asynccontextmanager, contextmanager
from datetime import date
from pathlib import Path
from typing import Annotated, Any, Iterator, Literal

import duckdb
from fastapi import Body, Depends, FastAPI, File, Form, HTTPException, Path as PathParam, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError, model_validator

from .bronze import ALL_COLUMNS, BronzeFileError, _read_csv
from .config_loader import ConfigError, _insert_entities, init_schema, lint_config, read_config, register_user
from .models import (
    CardSpec, EntityId, MerchantMappingSpec, Name, PositivePaise, RewardRuleSpec, UserConfig, UserId,
)
from .pipeline import DEFAULT_DB, DEFAULT_SQL_DIR, PROJECT_ROOT, PipelineError, PipelineResult, run_pipeline
from .silver import _clear_tier

CORS_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"]
DEFAULT_INBOX = PROJECT_ROOT / "data" / "inbox"
MAX_UPLOAD_BYTES = 5 * 1024 * 1024

UserPath = Annotated[str, PathParam(pattern=r"^[A-Za-z0-9_-]{1,64}$")]
IdPath = Annotated[str, PathParam(pattern=r"^[A-Za-z0-9_.-]{1,64}$")]
CyclePath = Annotated[str, PathParam(pattern=r"^[0-9]{4}-(0[1-9]|1[0-2])$")]
Limit = Annotated[int, Query(ge=1, le=1000)]
Offset = Annotated[int, Query(ge=0)]


# --- request models -----------------------------------------------------------------------------
class _In(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class UserIn(_In):
    user_id: UserId | None = None  # generated when omitted
    display_name: Name


class TransactionIn(_In):
    """One manually entered transaction. ``amount_paise`` is a positive magnitude; direction = txn_type."""

    card_id: EntityId
    txn_date: date
    posted_date: date | None = None
    merchant: Annotated[str, StringConstraints(max_length=200)] = ""
    description: Annotated[str, StringConstraints(max_length=400)] = ""
    amount_paise: PositivePaise
    txn_type: Literal["PURCHASE", "REFUND", "PAYMENT", "FEE"] = "PURCHASE"
    txn_ref: Annotated[str, StringConstraints(min_length=1, max_length=64)] | None = None  # generated if omitted
    ref_txn_id: Annotated[str, StringConstraints(min_length=1, max_length=64)] | None = None  # REFUND: original txn_ref
    is_emi_converted: bool = False
    emi_tenure_months: Annotated[int, Field(strict=True, gt=0, le=120)] | None = None
    as_of: date | None = None

    @model_validator(mode="after")
    def _consistent(self) -> TransactionIn:
        if (self.txn_type == "REFUND") != (self.ref_txn_id is not None):
            raise ValueError("ref_txn_id is required for (and only valid on) a REFUND")
        if self.is_emi_converted and (self.txn_type != "PURCHASE" or self.emi_tenure_months is None):
            raise ValueError("is_emi_converted needs txn_type PURCHASE and emi_tenure_months")
        if not self.is_emi_converted and self.emi_tenure_months is not None:
            raise ValueError("emi_tenure_months given but is_emi_converted is false")
        if self.posted_date and self.posted_date < self.txn_date:
            raise ValueError("posted_date is before txn_date")
        return self


class PaymentIn(_In):
    amount_paise: PositivePaise
    payment_date: date | None = None  # default: today
    txn_ref: Annotated[str, StringConstraints(min_length=1, max_length=64)] | None = None
    as_of: date | None = None


class ClearCycleIn(_In):
    payment_date: date | None = None  # default: today
    as_of: date | None = None


class RunIn(_In):
    as_of: date | None = None


# --- store: one DuckDB connection, serialised by a lock ---------------------------------------------
class Store:
    def __init__(self, db_path: str, sql_dir: str | Path, inbox_dir: str | Path) -> None:
        self.db_path, self.sql_dir, self.inbox_dir = db_path, Path(sql_dir), Path(inbox_dir)
        self._lock = threading.Lock()
        self._con: duckdb.DuckDBPyConnection | None = None

    @contextmanager
    def session(self) -> Iterator[duckdb.DuckDBPyConnection]:
        with self._lock:
            if self._con is None:
                if self.db_path != ":memory:":
                    Path(self.db_path).parent.mkdir(parents=True, exist_ok=True)
                self._con = duckdb.connect(self.db_path)
                init_schema(self._con, self.sql_dir)
            try:
                yield self._con
            except BaseException:
                # never leave a half-finished transaction behind for the next request
                try:
                    self._con.rollback()
                except duckdb.Error:
                    pass
                raise

    def close(self) -> None:
        with self._lock:
            if self._con is not None:
                self._con.close()
                self._con = None

    def inbox(self, user_id: str) -> Path:
        return self.inbox_dir / user_id


def get_store(request: Request) -> Store:
    """FastAPI dependency: the app's Store. Override with ``app.dependency_overrides[get_store]`` in tests."""
    return request.app.state.store


StoreDep = Annotated[Store, Depends(get_store)]


def create_app(db_path: str | None = None, *, sql_dir: str | Path = DEFAULT_SQL_DIR,
               inbox_dir: str | Path | None = None) -> FastAPI:
    store = Store(db_path or os.environ.get("CC_ENGINE_DB") or str(DEFAULT_DB), sql_dir,
                  inbox_dir or os.environ.get("CC_ENGINE_INBOX") or DEFAULT_INBOX)
    @asynccontextmanager
    async def lifespan(_: FastAPI):
        yield
        store.close()

    app = FastAPI(title="cc-engine API", version="0.2.0", lifespan=lifespan)
    app.state.store = store

    @app.exception_handler(duckdb.IOException)
    async def _db_unavailable(_: Request, exc: duckdb.IOException) -> JSONResponse:
        # e.g. another process (the pipeline CLI) holds the database file lock
        return JSONResponse({"detail": f"database unavailable: {exc}"}, status_code=503)
    app.add_middleware(CORSMiddleware, allow_origins=CORS_ORIGINS, allow_methods=["*"], allow_headers=["*"])

    _register_routes(app)
    return app


# --- helpers ------------------------------------------------------------------------------------
def _rows(con: duckdb.DuckDBPyConnection, sql: str, params: list[Any] | None = None) -> list[dict[str, Any]]:
    cur = con.execute(sql, params or [])
    cols = [d[0] for d in cur.description]
    return [dict(zip(cols, r)) for r in cur.fetchall()]


def _require_user(con: duckdb.DuckDBPyConnection, user_id: str) -> dict[str, Any]:
    rows = _rows(con, "SELECT user_id, display_name, created_at FROM users WHERE user_id = ?", [user_id])
    if not rows:
        raise HTTPException(404, f"user {user_id!r} not found")
    return rows[0]


def _validation_detail(exc: ValidationError) -> list[dict[str, str]]:
    return [{"loc": ".".join(map(str, e["loc"])), "msg": e["msg"]} for e in exc.errors()]


def _validated(uid: str, cards, rules, mappings) -> UserConfig:
    """The whole config as it would be after the change; any invariant violation is a 422."""
    try:
        return UserConfig(user_id=uid, cards=tuple(cards), rules=tuple(rules), mappings=tuple(mappings))
    except ValidationError as exc:
        raise HTTPException(422, _validation_detail(exc)) from exc


def _clear_derived(con: duckdb.DuckDBPyConnection, uid: str) -> None:
    """Empty the user's silver/gold (FK parents of cfg_*), tier by tier. The next pipeline run rebuilds them."""
    _clear_tier(con, uid, ["gold_reward_ledger", "gold_cycle_summary", "gold_cap_usage",
                           "silver_emi_schedules", "silver_cycle_status"])
    _clear_tier(con, uid, ["silver_transactions", "silver_rejects"])
    _clear_tier(con, uid, ["silver_billing_cycles"])


def _purge_card_derived(con: duckdb.DuckDBPyConnection, uid: str, card_id: str) -> None:
    """Delete one card's silver/gold rows child-first, one transaction per tier (DuckDB FK limitation)."""
    for tier in (["gold_reward_ledger", "gold_cycle_summary", "gold_cap_usage", "silver_emi_schedules",
                  "silver_cycle_status"], ["silver_transactions"], ["silver_billing_cycles"]):
        _in_tx(con, lambda tier=tier: [con.execute(f"DELETE FROM {t} WHERE user_id = ? AND card_id = ?", [uid, card_id])
                                       for t in tier])


def _card_has_history(con: duckdb.DuckDBPyConnection, uid: str, card_id: str) -> bool:
    """Any landed transaction (bronze is the source of truth) or derived row refers to the card."""
    for table, col in (("bronze_transactions", "card_id_raw"), ("silver_transactions", "card_id"),
                       ("silver_billing_cycles", "card_id"), ("gold_reward_ledger", "card_id")):
        if con.execute(f"SELECT 1 FROM {table} WHERE user_id = ? AND {col} = ? LIMIT 1", [uid, card_id]).fetchone():
            return True
    return False


def _in_tx(con: duckdb.DuckDBPyConnection, fn) -> None:
    con.begin()
    try:
        fn()
        con.commit()
    except Exception:
        con.rollback()
        raise


def _inbox_files(store: Store, uid: str) -> list[Path]:
    d = store.inbox(uid)
    return sorted(d.glob("*.csv")) if d.is_dir() else []


def _latest_run(con: duckdb.DuckDBPyConnection, uid: str) -> dict[str, Any] | None:
    rows = _rows(con, "SELECT * FROM ctl_pipeline_runs WHERE user_id = ? ORDER BY started_at DESC, run_id DESC LIMIT 1",
                 [uid])
    return rows[0] if rows else None


def _dq_rows(con: duckdb.DuckDBPyConnection, uid: str, run_id: str) -> list[dict[str, Any]]:
    return _rows(con, "SELECT * FROM gold_dq_results WHERE user_id = ? AND run_id = ?"
                      " ORDER BY (CASE severity WHEN 'ERROR' THEN 0 ELSE 1 END), check_name", [uid, run_id])


def _run_payload(con: duckdb.DuckDBPyConnection, uid: str, result: PipelineResult | None = None,
                 error: PipelineError | None = None) -> dict[str, Any]:
    """Run status + gold_dq_results of a run (``result``, the run of a failed ``error``, or the latest run)."""
    run_id = result.run_id if result else (error.run_id if error else None)
    run = (_rows(con, "SELECT * FROM ctl_pipeline_runs WHERE run_id = ? AND user_id = ?", [run_id, uid]) or [None])[0] \
        if run_id else (None if error else _latest_run(con, uid))
    out: dict[str, Any] = {
        "run_id": run["run_id"] if run else None,
        "status": run["status"] if run else ("FAILED" if error else None),
        "error": (run["error_message"] if run and run["error_message"] else str(error)) if error else None,
        "as_of": result.as_of if result else None,
        "rows": {"bronze": run["rows_bronze"], "silver": run["rows_silver"], "gold": run["rows_gold"]} if run else None,
        "dq_results": _dq_rows(con, uid, run["run_id"]) if run else [],
    }
    if result:
        out["ingest"] = [vars(i) for i in result.ingest]
        out["silver"] = vars(result.silver) if result.silver else None
        out["gold"] = {**vars(result.gold), "rows": result.gold.rows} if result.gold else None
    return out


def _execute_run(store: Store, con: duckdb.DuckDBPyConnection, uid: str, as_of: date | None) -> tuple[dict[str, Any], int]:
    store.inbox(uid).mkdir(parents=True, exist_ok=True)
    try:
        result = run_pipeline(con, uid, store.inbox(uid), as_of=as_of)
    except PipelineError as exc:
        return _run_payload(con, uid, error=exc), 500
    return _run_payload(con, uid, result), 200


def _maybe_rebuild(store: Store, con: duckdb.DuckDBPyConnection, uid: str, rebuild: bool) -> dict[str, Any] | None:
    if not rebuild or not _inbox_files(store, uid):
        return None
    return _execute_run(store, con, uid, None)[0]


def _money(paise: int) -> str:
    return f"{paise // 100}.{paise % 100:02d}"


def _write_inbox_csv(store: Store, uid: str, name_prefix: str, rows: list[list[str]]) -> Path:
    buf = io.StringIO(newline="")
    w = csv.writer(buf)
    w.writerow(ALL_COLUMNS)
    w.writerows(rows)
    data = buf.getvalue().encode("utf-8")
    return _store_inbox_bytes(store, uid, name_prefix, data)[0]


def _store_inbox_bytes(store: Store, uid: str, prefix: str, data: bytes) -> tuple[Path, bool]:
    d = store.inbox(uid)
    d.mkdir(parents=True, exist_ok=True)
    path = d / f"{prefix}-{hashlib.sha256(data).hexdigest()[:16]}.csv"
    created = not path.exists()
    if created:
        path.write_bytes(data)
    return path, created


def _record_transaction(store: Store, con: duckdb.DuckDBPyConnection, uid: str, t: TransactionIn) -> tuple[dict[str, Any], int]:
    if not con.execute("SELECT 1 FROM cfg_cards WHERE user_id = ? AND card_id = ?", [uid, t.card_id]).fetchone():
        raise HTTPException(422, f"card {t.card_id!r} does not exist for user {uid!r}")
    if t.txn_type == "PURCHASE" and not con.execute(
            "SELECT is_active FROM cfg_cards WHERE user_id = ? AND card_id = ?", [uid, t.card_id]).fetchone()[0]:
        raise HTTPException(409, f"card {t.card_id!r} is deactivated; reactivate it before adding purchases")
    txn_ref = t.txn_ref or f"api-{uuid.uuid4().hex[:16]}"
    row_by_col = {
        "card_id": t.card_id, "txn_date": t.txn_date.isoformat(),
        "posted_date": t.posted_date.isoformat() if t.posted_date else "", "merchant": t.merchant,
        "description": t.description, "amount": _money(t.amount_paise), "txn_type": t.txn_type,
        "txn_ref": txn_ref, "ref_txn_id": t.ref_txn_id or "",
        "is_emi_converted": "true" if t.is_emi_converted else "", "emi_tenure_months": str(t.emi_tenure_months or ""),
    }
    path = _write_inbox_csv(store, uid, "manual", [[row_by_col[c] for c in ALL_COLUMNS]])
    payload, code = _execute_run(store, con, uid, t.as_of)
    if code == 500:
        path.unlink(missing_ok=True)  # never leave a file that fails to land in the inbox
    payload["txn_ref"] = txn_ref
    tx = _rows(con, "SELECT * FROM silver_transactions WHERE user_id = ? AND card_id = ? AND source_txn_ref = ?",
               [uid, t.card_id, txn_ref])
    payload["transaction"] = tx[0] if tx else None  # None: rejected in silver (see dq_results / silver_rejects)
    return payload, code


def _envelope(con: duckdb.DuckDBPyConnection, uid: str, data: list[dict[str, Any]]) -> dict[str, Any]:
    """Wrap a read with the latest run status. DQ_FAILED never hides the data: it flags it."""
    run = _latest_run(con, uid)
    failed = _dq_rows(con, uid, run["run_id"]) if run else []
    failed = [d for d in failed if not d["passed"]]
    return {
        "user_id": uid,
        "run": {k: run[k] for k in ("run_id", "status", "started_at", "finished_at", "error_message")} if run else None,
        "dq_failed": bool(run and run["status"] == "DQ_FAILED"),
        "failing_checks": [d for d in failed if d["severity"] == "ERROR"],
        "warnings": [d for d in failed if d["severity"] == "WARN"],
        "count": len(data),
        "data": data,
    }


def _filtered_read(con: duckdb.DuckDBPyConnection, uid: str, table: str, order: str,
                   filters: dict[str, Any], limit: int, offset: int) -> dict[str, Any]:
    _require_user(con, uid)
    where, params = ["user_id = ?"], [uid]
    for col, val in filters.items():
        if val is not None:
            where.append(f"{col} = ?")
            params.append(val)
    sql = f"SELECT * FROM {table} WHERE {' AND '.join(where)} ORDER BY {order} LIMIT ? OFFSET ?"
    return _envelope(con, uid, _rows(con, sql, params + [limit, offset]))


def _dump(model: Any) -> dict[str, Any]:
    return model.model_dump(mode="json")


# --- routes -------------------------------------------------------------------------------------
def _register_routes(app: FastAPI) -> None:  # noqa: C901 (flat route table)

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    # -- users --
    @app.post("/users", status_code=201)
    def create_user(store: StoreDep, body: UserIn) -> dict[str, Any]:
        uid = body.user_id or f"u_{uuid.uuid4().hex[:12]}"
        with store.session() as con:
            try:
                user = register_user(con, uid, body.display_name)
            except ConfigError as exc:
                raise HTTPException(409, str(exc)) from exc
            return _dump(user)

    @app.get("/users/{user_id}")
    def get_user(store: StoreDep, user_id: UserPath) -> dict[str, Any]:
        with store.session() as con:
            return _require_user(con, user_id)

    # -- cards --
    @app.post("/users/{user_id}/cards", status_code=201)
    def create_card(store: StoreDep, user_id: UserPath, body: CardSpec, rebuild: bool = True) -> dict[str, Any]:
        with store.session() as con:
            _require_user(con, user_id)
            cfg = read_config(con, user_id)
            if any(c.card_id == body.card_id for c in cfg.cards):
                raise HTTPException(409, f"card {body.card_id!r} already exists")
            card = body.bind(user_id)
            new = _validated(user_id, cfg.cards + (card,), cfg.rules, cfg.mappings)
            _insert_entities(con, user_id, [card], [], [])
            return _config_response(store, con, user_id, card, new, rebuild, "card", card.card_id)

    @app.get("/users/{user_id}/cards")
    def list_cards(store: StoreDep, user_id: UserPath) -> list[dict[str, Any]]:
        with store.session() as con:
            _require_user(con, user_id)
            return [_dump(c) for c in read_config(con, user_id).cards]

    @app.get("/users/{user_id}/cards/{card_id}")
    def get_card(store: StoreDep, user_id: UserPath, card_id: IdPath) -> dict[str, Any]:
        with store.session() as con:
            _require_user(con, user_id)
            return _dump(_find(read_config(con, user_id).cards, "card_id", card_id, "card"))

    @app.put("/users/{user_id}/cards/{card_id}")
    def update_card(store: StoreDep, user_id: UserPath, card_id: IdPath, body: CardSpec, rebuild: bool = True) -> dict[str, Any]:
        if body.card_id != card_id:
            raise HTTPException(422, "card_id in the body must match the path")
        with store.session() as con:
            _require_user(con, user_id)
            cfg = read_config(con, user_id)
            _find(cfg.cards, "card_id", card_id, "card")
            card = body.bind(user_id)
            new = _validated(user_id, [card if c.card_id == card_id else c for c in cfg.cards], cfg.rules, cfg.mappings)
            e = card.emi
            old = next(c for c in cfg.cards if c.card_id == card_id)
            scalar_sql = (
                "UPDATE cfg_cards SET display_name=?, issuer=?, network=?, currency=?, cycle_start_day=?,"
                " due_days_after_cycle_end=?, reward_unit=?, unit_value_paise_num=?, unit_value_paise_den=?,"
                " emi_processing_fee_bps=?, emi_processing_fee_min_paise=?, emi_interest_rate_bps_annual=?,"
                " is_active=? WHERE user_id=? AND card_id=?")
            scalar_args = [card.display_name, card.issuer, card.network, card.currency, card.cycle_start_day,
                           card.due_days_after_cycle_end, card.reward_unit, card.unit_value_paise_num,
                           card.unit_value_paise_den, e.processing_fee_bps, e.processing_fee_min_paise,
                           e.interest_rate_bps_annual, card.is_active, user_id, card_id]
            # Scalar columns are updated in place (no FK trouble). DuckDB runs an UPDATE of the LIST column
            # emi_allowed_tenures_months as delete+insert, which trips every FK that references the card; so
            # that column is only touched when it changed, and then children go first: derived data is
            # cleared and the card's rules detached (separate transactions), the list updated on its own,
            # and the rules restored in `finally` so a failure never loses them.
            _in_tx(con, lambda: con.execute(scalar_sql, scalar_args))
            if old.emi.allowed_tenures_months != e.allowed_tenures_months:
                card_rules = [r for r in cfg.rules if r.card_id == card_id]
                _clear_derived(con, user_id)
                _in_tx(con, lambda: con.execute("DELETE FROM cfg_reward_rules WHERE user_id=? AND card_id=?",
                                                [user_id, card_id]))
                try:
                    _in_tx(con, lambda: con.execute(
                        "UPDATE cfg_cards SET emi_allowed_tenures_months=? WHERE user_id=? AND card_id=?",
                        [list(e.allowed_tenures_months), user_id, card_id]))
                finally:
                    _insert_entities(con, user_id, [], card_rules, [])
            return _config_response(store, con, user_id, card, new, rebuild, "card", card_id)

    @app.delete("/users/{user_id}/cards/{card_id}")
    def delete_card(store: StoreDep, user_id: UserPath, card_id: IdPath, rebuild: bool = True) -> dict[str, Any]:
        with store.session() as con:
            _require_user(con, user_id)
            cfg = read_config(con, user_id)
            _find(cfg.cards, "card_id", card_id, "card")
            if _card_has_history(con, user_id, card_id):
                # history references the card: retire it (soft delete) instead of orphaning that history
                _in_tx(con, lambda: con.execute("UPDATE cfg_cards SET is_active=FALSE WHERE user_id=? AND card_id=?",
                                                [user_id, card_id]))
                return {"deleted": None, "deactivated": card_id, "action": "deactivated",
                        "pipeline": _maybe_rebuild(store, con, user_id, rebuild)}
            rule_ids = sorted(r.rule_id for r in cfg.rules if r.card_id == card_id)
            if rule_ids:
                raise HTTPException(409, f"card {card_id!r} still has reward rules {rule_ids}; delete them first")
            _purge_card_derived(con, user_id, card_id)  # child-first, then the card itself
            _in_tx(con, lambda: con.execute("DELETE FROM cfg_cards WHERE user_id=? AND card_id=?", [user_id, card_id]))
            return {"deleted": card_id, "deactivated": None, "action": "deleted",
                    "pipeline": _maybe_rebuild(store, con, user_id, rebuild)}

    # -- reward rules --
    @app.post("/users/{user_id}/reward-rules", status_code=201)
    def create_rule(store: StoreDep, user_id: UserPath, body: RewardRuleSpec, rebuild: bool = True) -> dict[str, Any]:
        with store.session() as con:
            _require_user(con, user_id)
            cfg = read_config(con, user_id)
            if any(r.rule_id == body.rule_id for r in cfg.rules):
                raise HTTPException(409, f"rule {body.rule_id!r} already exists")
            rule = body.bind(user_id)
            new = _validated(user_id, cfg.cards, cfg.rules + (rule,), cfg.mappings)
            _insert_entities(con, user_id, [], [rule], [])
            return _config_response(store, con, user_id, rule, new, rebuild, "rule", rule.rule_id)

    @app.get("/users/{user_id}/reward-rules")
    def list_rules(store: StoreDep, user_id: UserPath, card_id: str | None = None) -> list[dict[str, Any]]:
        with store.session() as con:
            _require_user(con, user_id)
            return [_dump(r) for r in read_config(con, user_id).rules if card_id in (None, r.card_id)]

    @app.get("/users/{user_id}/reward-rules/{rule_id}")
    def get_rule(store: StoreDep, user_id: UserPath, rule_id: IdPath) -> dict[str, Any]:
        with store.session() as con:
            _require_user(con, user_id)
            return _dump(_find(read_config(con, user_id).rules, "rule_id", rule_id, "rule"))

    @app.put("/users/{user_id}/reward-rules/{rule_id}")
    def update_rule(store: StoreDep, user_id: UserPath, rule_id: IdPath, body: RewardRuleSpec, rebuild: bool = True) -> dict[str, Any]:
        if body.rule_id != rule_id:
            raise HTTPException(422, "rule_id in the body must match the path")
        with store.session() as con:
            _require_user(con, user_id)
            cfg = read_config(con, user_id)
            _find(cfg.rules, "rule_id", rule_id, "rule")
            rule = body.bind(user_id)
            new = _validated(user_id, cfg.cards, [rule if r.rule_id == rule_id else r for r in cfg.rules], cfg.mappings)
            # Plain columns are updated in place. card_id is an FK column: DuckDB turns an update of it into
            # delete+insert of the (ledger-referenced) rule row, so a re-pointed rule first has the derived
            # tables that reference it cleared (child-first) and is then updated on its own.
            old = next(r for r in cfg.rules if r.rule_id == rule_id)
            _in_tx(con, lambda: con.execute(
                "UPDATE cfg_reward_rules SET rule_name=?, match_type=?, match_value=?, priority=?,"
                " reward_rate_bps=?, is_excluded=?, min_txn_paise=?, is_capped=?, cap_amount_paise=?,"
                " cap_window_type=?, cap_group=?, is_active=? WHERE user_id=? AND rule_id=?",
                [rule.rule_name, rule.match_type, rule.match_value, rule.priority,
                 rule.reward_rate_bps, rule.is_excluded, rule.min_txn_paise, rule.is_capped,
                 rule.cap_amount_paise, rule.cap_window_type, rule.cap_group, rule.is_active, user_id, rule_id]))
            if old.card_id != rule.card_id:
                _clear_derived(con, user_id)
                _in_tx(con, lambda: con.execute("UPDATE cfg_reward_rules SET card_id=? WHERE user_id=? AND rule_id=?",
                                                [rule.card_id, user_id, rule_id]))
            return _config_response(store, con, user_id, rule, new, rebuild, "rule", rule_id)

    @app.delete("/users/{user_id}/reward-rules/{rule_id}")
    def delete_rule(store: StoreDep, user_id: UserPath, rule_id: IdPath, rebuild: bool = True) -> dict[str, Any]:
        with store.session() as con:
            _require_user(con, user_id)
            _find(read_config(con, user_id).rules, "rule_id", rule_id, "rule")
            if con.execute("SELECT 1 FROM gold_reward_ledger WHERE user_id=? AND rule_id=? LIMIT 1",
                           [user_id, rule_id]).fetchone():
                # ledger rows reference the rule: deactivate in place rather than delete a referenced parent
                _in_tx(con, lambda: con.execute("UPDATE cfg_reward_rules SET is_active=FALSE"
                                                " WHERE user_id=? AND rule_id=?", [user_id, rule_id]))
                return {"deleted": None, "deactivated": rule_id, "action": "deactivated",
                        "pipeline": _maybe_rebuild(store, con, user_id, rebuild)}
            _in_tx(con, lambda: con.execute("DELETE FROM cfg_reward_rules WHERE user_id=? AND rule_id=?",
                                            [user_id, rule_id]))
            return {"deleted": rule_id, "deactivated": None, "action": "deleted",
                    "pipeline": _maybe_rebuild(store, con, user_id, rebuild)}

    # -- merchant mappings --
    @app.post("/users/{user_id}/merchant-map", status_code=201)
    def create_mapping(store: StoreDep, user_id: UserPath, body: MerchantMappingSpec, rebuild: bool = True) -> dict[str, Any]:
        with store.session() as con:
            _require_user(con, user_id)
            cfg = read_config(con, user_id)
            if any(m.map_id == body.map_id for m in cfg.mappings):
                raise HTTPException(409, f"mapping {body.map_id!r} already exists")
            m = body.bind(user_id)
            new = _validated(user_id, cfg.cards, cfg.rules, cfg.mappings + (m,))
            _insert_entities(con, user_id, [], [], [m])
            return _config_response(store, con, user_id, m, new, rebuild, "mapping", m.map_id)

    @app.get("/users/{user_id}/merchant-map")
    def list_mappings(store: StoreDep, user_id: UserPath) -> list[dict[str, Any]]:
        with store.session() as con:
            _require_user(con, user_id)
            return [_dump(m) for m in read_config(con, user_id).mappings]

    @app.get("/users/{user_id}/merchant-map/{map_id}")
    def get_mapping(store: StoreDep, user_id: UserPath, map_id: IdPath) -> dict[str, Any]:
        with store.session() as con:
            _require_user(con, user_id)
            return _dump(_find(read_config(con, user_id).mappings, "map_id", map_id, "mapping"))

    @app.put("/users/{user_id}/merchant-map/{map_id}")
    def update_mapping(store: StoreDep, user_id: UserPath, map_id: IdPath, body: MerchantMappingSpec, rebuild: bool = True) -> dict[str, Any]:
        if body.map_id != map_id:
            raise HTTPException(422, "map_id in the body must match the path")
        with store.session() as con:
            _require_user(con, user_id)
            cfg = read_config(con, user_id)
            _find(cfg.mappings, "map_id", map_id, "mapping")
            m = body.bind(user_id)
            new = _validated(user_id, cfg.cards, cfg.rules, [m if x.map_id == map_id else x for x in cfg.mappings])
            _in_tx(con, lambda: con.execute(
                "UPDATE cfg_merchant_map SET match_kind=?, merchant_pattern=?, canonical_merchant=?, category=?,"
                " mcc_code=?, priority=?, is_active=? WHERE user_id=? AND map_id=?",
                [m.match_kind, m.merchant_pattern, m.canonical_merchant, m.category, m.mcc_code, m.priority,
                 m.is_active, user_id, map_id]))
            return _config_response(store, con, user_id, m, new, rebuild, "mapping", map_id)

    @app.delete("/users/{user_id}/merchant-map/{map_id}")
    def delete_mapping(store: StoreDep, user_id: UserPath, map_id: IdPath, rebuild: bool = True) -> dict[str, Any]:
        with store.session() as con:
            _require_user(con, user_id)
            _find(read_config(con, user_id).mappings, "map_id", map_id, "mapping")
            _in_tx(con, lambda: con.execute("DELETE FROM cfg_merchant_map WHERE user_id=? AND map_id=?",
                                            [user_id, map_id]))
            return {"deleted": map_id, "pipeline": _maybe_rebuild(store, con, user_id, rebuild)}

    # -- ingestion / pipeline --
    @app.post("/users/{user_id}/transactions")
    def add_transaction(store: StoreDep, user_id: UserPath, body: TransactionIn) -> JSONResponse:
        with store.session() as con:
            _require_user(con, user_id)
            payload, code = _record_transaction(store, con, user_id, body)
            return JSONResponse(_json(payload), status_code=code)

    @app.post("/users/{user_id}/ingest/csv")
    def ingest_csv(store: StoreDep, user_id: UserPath, file: Annotated[UploadFile, File()],
                         as_of: Annotated[date | None, Form()] = None) -> JSONResponse:
        data = file.file.read(MAX_UPLOAD_BYTES + 1)
        if len(data) > MAX_UPLOAD_BYTES:
            raise HTTPException(413, f"file larger than {MAX_UPLOAD_BYTES} bytes")
        try:
            _read_csv(data, file.filename or "upload.csv")  # header / encoding check before anything is stored
        except BronzeFileError as exc:
            raise HTTPException(422, str(exc)) from exc
        return _ingest_sync(store, user_id, data, as_of)

    def _ingest_sync(store: Store, user_id: str, data: bytes, as_of: date | None) -> JSONResponse:
        with store.session() as con:
            _require_user(con, user_id)
            path, created = _store_inbox_bytes(store, user_id, "upload", data)
            payload, code = _execute_run(store, con, user_id, as_of)
            if code == 500 and created:
                path.unlink(missing_ok=True)
            return JSONResponse(_json(payload), status_code=code)

    @app.post("/users/{user_id}/pipeline/run")
    def run_now(store: StoreDep, user_id: UserPath, body: RunIn | None = None) -> JSONResponse:
        with store.session() as con:
            _require_user(con, user_id)
            payload, code = _execute_run(store, con, user_id, body.as_of if body else None)
            return JSONResponse(_json(payload), status_code=code)

    @app.get("/users/{user_id}/runs/latest")
    def latest_run(store: StoreDep, user_id: UserPath) -> dict[str, Any]:
        with store.session() as con:
            _require_user(con, user_id)
            run = _latest_run(con, user_id)
            if run is None:
                raise HTTPException(404, "no pipeline run yet")
            return _run_payload(con, user_id)

    # -- payments / clearing --
    @app.post("/users/{user_id}/cards/{card_id}/payments")
    def record_payment(store: StoreDep, user_id: UserPath, card_id: IdPath, body: PaymentIn) -> JSONResponse:
        with store.session() as con:
            _require_user(con, user_id)
            t = TransactionIn(card_id=card_id, txn_date=body.payment_date or date.today(), amount_paise=body.amount_paise,
                              txn_type="PAYMENT", txn_ref=body.txn_ref, as_of=body.as_of)
            payload, code = _record_transaction(store, con, user_id, t)
            return JSONResponse(_json(payload), status_code=code)

    @app.post("/users/{user_id}/cycles/{card_id}/{billing_cycle}/clear")
    def clear_cycle(store: StoreDep, user_id: UserPath, card_id: IdPath, billing_cycle: CyclePath,
                    body: ClearCycleIn | None = None) -> JSONResponse:
        """Record a PAYMENT for everything outstanding on this card up to and including the cycle (payments
        apply oldest-cycle-first), then rebuild. A cycle whose statement is not generated yet cannot be cleared."""
        body = body or ClearCycleIn()
        with store.session() as con:
            _require_user(con, user_id)
            status = _rows(con, "SELECT * FROM silver_cycle_status WHERE user_id=? AND card_id=? AND billing_cycle=?",
                           [user_id, card_id, billing_cycle])
            if not status:
                raise HTTPException(404, f"no cycle {billing_cycle} for card {card_id!r} (run the pipeline first?)")
            if status[0]["status"] == "OPEN":
                raise HTTPException(409, f"cycle {billing_cycle} is still OPEN (statement not generated yet)")
            owed = int(con.execute(
                "SELECT coalesce(sum(outstanding_paise), 0) FROM silver_cycle_status"
                " WHERE user_id=? AND card_id=? AND billing_cycle <= ?", [user_id, card_id, billing_cycle]).fetchone()[0])
            if owed == 0:
                return JSONResponse(_json({"already_cleared": True, "cycle_status": status[0]}))
            t = TransactionIn(card_id=card_id, txn_date=body.payment_date or date.today(), amount_paise=owed,
                              txn_type="PAYMENT", as_of=body.as_of)
            payload, code = _record_transaction(store, con, user_id, t)
            after = _rows(con, "SELECT * FROM silver_cycle_status WHERE user_id=? AND card_id=? AND billing_cycle=?",
                          [user_id, card_id, billing_cycle])
            payload.update(already_cleared=False, paid_paise=owed, cycle_status=after[0] if after else None)
            return JSONResponse(_json(payload), status_code=code)

    # -- gold / silver reads --
    @app.get("/users/{user_id}/gold/cycle-summary")
    def gold_cycle_summary(store: StoreDep, user_id: UserPath, card_id: str | None = None, billing_cycle: str | None = None,
                           limit: Limit = 500, offset: Offset = 0) -> dict[str, Any]:
        with store.session() as con:
            return _filtered_read(con, user_id, "gold_cycle_summary", "card_id, billing_cycle",
                                  {"card_id": card_id, "billing_cycle": billing_cycle}, limit, offset)

    @app.get("/users/{user_id}/gold/reward-ledger")
    def gold_reward_ledger(store: StoreDep, user_id: UserPath, card_id: str | None = None, billing_cycle: str | None = None,
                           entry_type: Literal["ACCRUAL", "CLAWBACK"] | None = None, cap_status: str | None = None,
                           limit: Limit = 500, offset: Offset = 0) -> dict[str, Any]:
        with store.session() as con:
            return _filtered_read(con, user_id, "gold_reward_ledger", "txn_date, ledger_id",
                                  {"card_id": card_id, "billing_cycle": billing_cycle, "entry_type": entry_type,
                                   "cap_status": cap_status}, limit, offset)

    @app.get("/users/{user_id}/gold/cap-usage")
    def gold_cap_usage(store: StoreDep, user_id: UserPath, card_id: str | None = None, limit: Limit = 500,
                       offset: Offset = 0) -> dict[str, Any]:
        with store.session() as con:
            return _filtered_read(con, user_id, "gold_cap_usage", "card_id, cap_group, cap_window_key",
                                  {"card_id": card_id}, limit, offset)

    @app.get("/users/{user_id}/silver/emi-schedules")
    def silver_emi_schedules(store: StoreDep, user_id: UserPath, card_id: str | None = None, txn_id: str | None = None,
                             limit: Limit = 500, offset: Offset = 0) -> dict[str, Any]:
        with store.session() as con:
            return _filtered_read(con, user_id, "silver_emi_schedules", "card_id, emi_id, installment_no",
                                  {"card_id": card_id, "txn_id": txn_id}, limit, offset)

    @app.get("/users/{user_id}/silver/cycle-status")
    def silver_cycle_status(store: StoreDep, user_id: UserPath, card_id: str | None = None,
                            status: Literal["OPEN", "BILLED", "PARTIAL", "CLEARED"] | None = None,
                            limit: Limit = 500, offset: Offset = 0) -> dict[str, Any]:
        with store.session() as con:
            return _filtered_read(con, user_id, "silver_cycle_status", "card_id, billing_cycle",
                                  {"card_id": card_id, "status": status}, limit, offset)

    @app.get("/users/{user_id}/gold/dq-results")
    def gold_dq(store: StoreDep, user_id: UserPath, run_id: str | None = None, only_failed: bool = False) -> dict[str, Any]:
        """DQ checks of one run (default: the latest run)."""
        with store.session() as con:
            _require_user(con, user_id)
            run = (_rows(con, "SELECT * FROM ctl_pipeline_runs WHERE user_id=? AND run_id=?", [user_id, run_id]) or [None])[0] \
                if run_id else _latest_run(con, user_id)
            if run_id and run is None:
                raise HTTPException(404, f"run {run_id!r} not found")
            rows = _dq_rows(con, user_id, run["run_id"]) if run else []
            if only_failed:
                rows = [r for r in rows if not r["passed"]]
            env = _envelope(con, user_id, rows)
            env["run"] = ({k: run[k] for k in ("run_id", "status", "started_at", "finished_at", "error_message")}
                          if run else None)
            env["dq_failed"] = bool(run and run["status"] == "DQ_FAILED")
            return env


def _find(items, key: str, value: str, label: str):
    for i in items:
        if getattr(i, key) == value:
            return i
    raise HTTPException(404, f"{label} {value!r} not found")


def _config_response(store: Store, con: duckdb.DuckDBPyConnection, uid: str, entity: Any, cfg: UserConfig,
                     rebuild: bool, kind: str, entity_id: str) -> dict[str, Any]:
    subject = f"{kind} {entity_id}"
    return {
        kind: _dump(entity),
        "lint_warnings": [str(i) for i in lint_config(cfg) if i.subject == subject],
        "pipeline": _maybe_rebuild(store, con, uid, rebuild),
    }


def _json(payload: dict[str, Any]) -> Any:
    from fastapi.encoders import jsonable_encoder

    return jsonable_encoder(payload)


app = create_app()
