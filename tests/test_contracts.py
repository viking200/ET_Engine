"""The answers of /budget-plan and /merchant-map, and names, as one contract for both sides.

``budget-plan.json`` and ``merchant-map.json`` in ``web/src/contracts`` are real answers of the real API. Here they are
built again and any difference fails; ``web/src/contracts.test.ts`` holds the same files against what the web app relies
on. So neither side can change an answer without a test on the other side seeing it.

After a wanted change, write those two again and look at what changed in them:

    python tests/test_contracts.py

``names.json`` is written by hand. Each row is two names and what it shows:
  * ``stored``: a name as typed, and as ``normalize_text`` stores it. That alone says which names are one.
  * ``alike`` / ``different``: two stored names, so always two categories. The web app words its question about a category
    that changed its name by whether they are one name written in two ways (``plain`` in budgetBaseline.ts).
Both sides run every row; the web app does in budgetBaseline.test.ts and mcc.test.ts.
"""

from __future__ import annotations

import copy
import difflib
import json
import re
import tempfile
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import date, datetime
from typing import Any, get_args
from unittest.mock import patch

import pytest
from fastapi.exceptions import ResponseValidationError
from fastapi.testclient import TestClient
from pydantic import BaseModel, ValidationError

from cc_engine import api as api_module, contracts
from cc_engine.api import create_app
from cc_engine.budget_advisor import TIERS
from cc_engine.contracts import BudgetPlan
from cc_engine.parsing import normalize_text
from conftest import ROOT, SQL_DIR

CONTRACTS_DIR = ROOT / "web" / "src" / "contracts"
NAMES_FILE = CONTRACTS_DIR / "names.json"
NAMES: dict[str, list[list[str]]] = json.loads(NAMES_FILE.read_text(encoding="utf-8"))
REWRITE = "python tests/test_contracts.py"
PLANNER, SORTER, RENAMER = "/users/planner", "/users/sorter", "/users/renamer"
HEADER = "card_id,txn_date,amount,txn_type,merchant,category,txn_ref,ref_txn_id,is_emi_converted,emi_tenure_months"


class _Today(date):
    @classmethod
    def today(cls):
        return cls(2026, 12, 15)


# --- the real answers -------------------------------------------------------------------------------------------
def _ok(response, code: int = 200) -> Any:
    assert response.status_code == code, response.text
    return response.json()


def _import(client: TestClient, user: str, *rows: str) -> str:
    """Uploads the rows as one statement and says how the run went."""
    body = "\n".join([HEADER, *rows])
    return _ok(client.post(f"{user}/ingest/csv", files={"file": ("s.csv", body, "text/csv")}))["status"]


@contextmanager
def _api() -> Iterator[TestClient]:
    """The app on an empty database, with three profiles that have a card each, on a fixed day."""
    with tempfile.TemporaryDirectory() as inbox:
        app = create_app(":memory:", sql_dir=SQL_DIR, inbox_dir=inbox)  # before the day is fixed: routes read their annotations
        with patch("cc_engine.api.date", _Today), patch("cc_engine.pipeline.date", _Today), TestClient(app) as client:
            for user in (PLANNER, SORTER, RENAMER):
                name = user.rsplit("/", 1)[1]
                _ok(client.post("/users", json={"user_id": name, "display_name": name.title()}), 201)
                _ok(client.post(f"{user}/cards", json={
                    "card_id": "C1", "display_name": "Card", "cycle_start_day": 15, "due_days_after_cycle_end": 20,
                    "emi": {"allowed_tenures_months": [3]}}), 201)
            yield client


@contextmanager
def _broken_rebuild() -> Iterator[None]:
    with patch("cc_engine.pipeline.build_gold", side_effect=RuntimeError("boom")):
        yield


def _budget_plans(client: TestClient) -> dict[str, Any]:
    """Every ``data_state``, a run that failed its data quality checks, and a renamed category in both windows."""
    def plan(user: str = PLANNER, **query: Any) -> Any:
        return _ok(client.get(f"{user}/budget-plan", params={
            k: json.dumps(v) if isinstance(v, dict) else v for k, v in query.items()}))

    out = {"no_history": plan()}

    assert _import(client, PLANNER,
                   "C1,2026-10-05,15000,PURCHASE,City Homes,Rent,rent-10,,,", "C1,2026-10-09,8200.50,PURCHASE,Corner Cafe,Dining,cafe-10,,,",
                   "C1,2026-11-05,15000,PURCHASE,City Homes,Rent,rent-11,,,", "C1,2026-11-09,9100,PURCHASE,Corner Cafe,Dining,cafe-11,,,",
                   "C1,2026-12-05,15000,PURCHASE,City Homes,Rent,rent-12,,,", "C1,2026-12-06,640,PURCHASE,,,none-12,,,") == "SUCCESS"
    out["partial_window"] = plan()

    # April to September: a month that is nearly empty (July), a very high one (September), an instalment plan, a card
    # fee, and a refund in a later month than its purchase (so a category can go below zero)
    earlier = [f"C1,2026-{m:02}-05,15000,PURCHASE,City Homes,Rent,rent-{m},,," for m in (4, 5, 6, 8, 9)]
    earlier += [f"C1,2026-{m:02}-09,{a},PURCHASE,Corner Cafe,Dining,cafe-{m},,," for m, a in ((4, 7000), (5, 9400), (6, 8800), (7, 3100), (8, 12600), (9, 15200))]
    earlier += [f"C1,2026-{m:02}-18,{a},PURCHASE,Style Shop,Shopping,style-{m},,," for m, a in ((4, 4200), (5, 6100), (6, 5000), (8, 7700), (9, 30999.99), (10, 6400), (11, 8300))]
    earlier += [f"C1,2026-{m:02}-21,{a},PURCHASE,Quick Pump,Fuel,pump-{m},,," for m, a in ((4, 2100), (8, 2600), (9, 1900), (10, 2400), (11, 2200))]
    earlier += ["C1,2026-08-11,9000,PURCHASE,Travel Desk,Travel,trip-8,,,", "C1,2026-11-20,9000,REFUND,Travel Desk,,trip-back,trip-8,,",
                "C1,2026-09-20,12000,PURCHASE,Gadget Store,Electronics,emi-9,,true,3", "C1,2026-10-13,499,FEE,,,fee-10,,,",
                "C1,2026-11-14,2750,PURCHASE,Weekly Market,,market-11,,,"]
    assert _import(client, PLANNER, *earlier) == "SUCCESS"
    out["ready"] = plan(months=6, target_min=1_800_000, target_max=2_000_000, exclude_months="2026-06",
                        priority_overrides={"RENT": "HIGH", "FUEL": "MEDIUM", "DINING": "LOW", "SHOPPING": "LOW"},
                        category_overrides={"WEEKLY MARKET": "GROCERIES"})

    # a refund whose purchase is nowhere to be found
    assert _import(client, PLANNER, "C1,2026-12-08,700,REFUND,Corner Cafe,,lost,no-such-purchase,,") == "DQ_FAILED"
    out["dq_failed"] = plan(target_min=6_000_000)

    with _broken_rebuild():
        assert client.post(f"{PLANNER}/pipeline/run").status_code == 500
    out["rebuild_failed"] = plan(target_min=6_000_000)

    # the statements say Dining until August and Restaurants after it: only the 6-month view still shows the old name
    cafe = ((7, 7400, "Dining"), (8, 8100, "Dining"), (9, 7900, "Restaurants"), (10, 8600, "Restaurants"), (11, 8300, "Restaurants"))
    assert _import(client, RENAMER, *(f"C1,2026-{m:02}-09,{a},PURCHASE,Corner Cafe,{c},cafe-{m},,," for m, a, c in cafe)) == "SUCCESS"
    for months in (3, 6):
        out[f"renamed_{months}_months"] = plan(RENAMER, months=months)
    return out


def _merchant_maps(client: TestClient) -> dict[str, Any]:
    """Every call on merchant mappings: before there is anything to rebuild, with a rebuild, and with one that fails."""
    url = f"{SORTER}/merchant-map"
    cafe = {"map_id": "M1", "match_kind": "CONTAINS", "merchant_pattern": "corner cafe", "canonical_merchant": "Corner Cafe",
            "category": "Dining", "mcc_code": "5814", "priority": 10}
    pump = {"map_id": "M2", "match_kind": "PREFIX", "merchant_pattern": "quick", "canonical_merchant": "Quick Pump",
            "category": "Fuel", "priority": 20, "is_active": False}
    out = {"create": _ok(client.post(url, json=cafe), 201)}
    _ok(client.post(url, json=pump), 201)
    out["list"] = _ok(client.get(url))
    out["get"] = _ok(client.get(f"{url}/M1"))
    assert _import(client, SORTER, "C1,2026-11-09,820.50,PURCHASE,Corner Cafe 24,,P1,,,", "C1,2026-11-12,1500,PURCHASE,Quick Fill,,P2,,,") == "SUCCESS"
    out["update"] = _ok(client.put(f"{url}/M1", json={**cafe, "category": "Restaurants", "mcc_code": None}))
    with _broken_rebuild():
        out["update_failed_rebuild"] = _ok(client.put(f"{url}/M2", json={**pump, "is_active": True}))
    out["delete"] = _ok(client.delete(f"{url}/M1"))
    return out


# --- the files ----------------------------------------------------------------------------------------------------
# What no two runs share: it must look as it should, then gives way to a stand-in.
RUN, _TIME = "0123456789abcdef" * 2, (r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{6})?", "2026-12-15T09:30:00.123456")
CHANGING = {"run_id": (r"[0-9a-f]{32}", RUN), "ingestion_id": (r"[0-9a-f]{32}:\d+", f"{RUN}:1"),
            "finished_at": _TIME, "checked_at": _TIME}


def _settled(value: Any, key: str = "") -> Any:
    if isinstance(value, dict):
        return {k: _settled(v, k) for k, v in value.items()}
    if isinstance(value, list):
        return [_settled(v) for v in value]
    if key in CHANGING and value is not None:
        pattern, stand_in = CHANGING[key]
        assert re.fullmatch(pattern, value), f"{key}: {value!r}"
        return stand_in
    return value


def answers() -> dict[str, dict[str, Any]]:
    """file name -> case -> the answer."""
    with _api() as client:
        return _settled({"budget-plan": _budget_plans(client), "merchant-map": _merchant_maps(client)})


def _text(cases: dict[str, Any]) -> str:
    return json.dumps(cases, indent=1, ensure_ascii=False) + "\n"


def _lines(value: Any) -> list[str]:
    """Sorted by name, as text: 1, 1.0 and true are equal in Python and must not be here."""
    return json.dumps(value, indent=1, ensure_ascii=False, sort_keys=True).splitlines()


# --- the files are what the API answers -------------------------------------------------------------------------------
@pytest.fixture(scope="module")
def sent() -> dict[str, dict[str, Any]]:
    return answers()


@pytest.mark.parametrize("name", ["budget-plan", "merchant-map"])
def test_the_files_are_what_the_api_answers(sent, name):
    kept = json.loads((CONTRACTS_DIR / f"{name}.json").read_text(encoding="utf-8"))
    assert list(kept) == list(sent[name])
    for case, answer in sent[name].items():
        changes = list(difflib.unified_diff(_lines(kept[case]), _lines(answer), "kept", "sent", lineterm="", n=2))
        assert not changes, "\n".join([f"{name}.json, {case}: if this is wanted, run `{REWRITE}` and check the web app too", *changes])


def test_there_is_no_file_that_is_not_checked(sent):
    built = [f"{name}.json" for name in sent]
    assert sorted(p.name for p in CONTRACTS_DIR.iterdir()) == sorted([*built, NAMES_FILE.name])
    assert list(NAMES) == ["stored", "alike", "different"]  # nor a group of names: these are run below


def test_the_cases_are_the_ones_worth_keeping(sent):
    plans, maps = sent["budget-plan"], sent["merchant-map"]
    assert {p["data_state"] for p in plans.values()} == {"NO_HISTORY", "PARTIAL_WINDOW", "READY", "REBUILD_FAILED"}
    assert {name: p["run"] and (p["run"]["status"], p["dq_failed"]) for name, p in plans.items()} == {
        "no_history": None, "partial_window": ("SUCCESS", False), "ready": ("SUCCESS", False),
        "dq_failed": ("DQ_FAILED", True), "rebuild_failed": ("FAILED", False),
        "renamed_3_months": ("SUCCESS", False), "renamed_6_months": ("SUCCESS", False)}
    assert plans["dq_failed"]["data_state"] == "READY"  # flagged, never hidden
    assert plans["rebuild_failed"]["dataset"] is None and plans["no_history"]["dataset"]["transaction_months"] == []
    # one figure, or a range; a gap the caps do not close; a category below zero after a late refund
    assert (plans["dq_failed"]["target"]["max_paise"], plans["ready"]["target"]["max_paise"]) == (None, 2_000_000)
    assert plans["ready"]["gap"]["target_to_close_paise"] > plans["ready"]["target"]["max_paise"]
    assert any(m["spent_paise"] < 0 for c in plans["ready"]["categories"] for m in c["months"])
    # the old name of a renamed category: on screen in the longer window only, and in use in both
    short, long = plans["renamed_3_months"], plans["renamed_6_months"]
    assert [[c["category"] for c in p["categories"]] for p in (short, long)] == [["RESTAURANTS"], ["RESTAURANTS", "DINING"]]
    assert short["recorded_categories"] == long["recorded_categories"] == ["DINING", "RESTAURANTS"]
    # nothing to rebuild, a rebuild, and one that failed: that run never got as far as the last three fields
    ran = {"ingest", "silver", "gold"}
    assert maps["create"]["pipeline"] is None and ran <= set(maps["update"]["pipeline"]) and ran <= set(maps["delete"]["pipeline"])
    assert maps["update_failed_rebuild"]["pipeline"]["status"] == "FAILED" and not ran & set(maps["update_failed_rebuild"]["pipeline"])


# --- names: the same rows run in the web app's tests -------------------------------------------------------------------
def _rows(*groups: str) -> list:
    return [pytest.param(a, b, id=f"{group}: {shows}") for group in groups for a, b, shows in NAMES[group]]


@pytest.mark.parametrize("typed, stored", _rows("stored"))
def test_a_name_is_stored_as_the_file_says(typed, stored):
    assert normalize_text(typed) == stored
    assert normalize_text(stored) == stored  # sent back by the web app, it is still that name


@pytest.mark.parametrize("a, b", _rows("alike", "different"))
def test_two_names_stay_two_however_alike(a, b):
    """``row_hash`` is made with this rule too: were it to take two ways to write a name for one, rows that were imported
    before would no longer be recognised, and would come in a second time."""
    assert a != b and (normalize_text(a), normalize_text(b)) == (a, b)


def test_a_priority_lands_on_the_name_it_was_given_to_and_on_none_like_it():
    """The same names as the real API has them: typed in a statement, named in its answers, and sent back to it."""
    names = {name: name for group in ("alike", "different") for a, b, _ in NAMES[group] for name in (a, b)}
    names |= {typed: stored for typed, stored, _ in NAMES["stored"]}
    with _api() as client:
        rows = [f"C1,2026-12-01,100,PURCHASE,Shop {i},{typed},n{i},,," for i, typed in enumerate(names)]
        assert _import(client, SORTER, *rows) == "SUCCESS"
        for typed, stored in names.items():
            plan = _ok(client.get(f"{SORTER}/budget-plan", params={"priority_overrides": json.dumps({typed: "LOW"})}))
            assert plan["recorded_categories"] == sorted(set(names.values()))
            assert plan["dataset"]["merchant_categories"] == {f"SHOP {i}": name for i, name in enumerate(names.values())}
            assert [c["category"] for c in plan["categories"] if c["tier"]] == [stored]


# --- an answer that breaks the contract is not sent -------------------------------------------------------------------
def _spots(value: Any, path: tuple = ()) -> Iterator[tuple]:
    """Every place in an answer that has a field name."""
    items = value.items() if isinstance(value, dict) else enumerate(value) if isinstance(value, list) else ()
    for key, inner in items:
        if isinstance(key, str):
            yield (*path, key)
        yield from _spots(inner, (*path, key))


def _changed(answer: Any, path: tuple, change: Callable[[dict, str], None]) -> Any:
    out = copy.deepcopy(answer)
    parent = out
    for key in path[:-1]:
        parent = parent[key]
    change(parent, path[-1])
    return out


def _free(path: tuple) -> bool:
    """Named by the data (merchant -> category), not by the contract."""
    return path[-2:-1] == ("merchant_categories",)


def _drop(parent: dict, key: str) -> None:
    del parent[key]


def _rename(parent: dict, key: str) -> None:
    parent[f"{key}_new"] = parent.pop(key)


def _add(parent: dict, key: str) -> None:
    parent[f"{key}_too"] = parent[key]


def _retype(parent: dict, key: str) -> None:
    """The nearest wrong type: what a careless change would send."""
    v = parent[key]
    parent[key] = (int(v) if isinstance(v, bool) else float(v) if isinstance(v, int) else 7 if isinstance(v, str)
                   else {"0": v} if isinstance(v, list) else [v])


@pytest.fixture(scope="module")
def plans(sent) -> dict[str, Any]:
    """The plans as the route has them (a time is a datetime there, not text). Each is a good one, so that whatever is
    refused below is refused for the change made to it."""
    out = copy.deepcopy(sent["budget-plan"])
    for answer in out.values():
        if answer["run"]:
            answer["run"]["finished_at"] = datetime.fromisoformat(answer["run"]["finished_at"])
        BudgetPlan.model_validate(answer)
    return out


@pytest.mark.parametrize("change", [_drop, _rename, _add, _retype], ids=lambda f: f.__name__.strip("_"))
def test_any_field_dropped_renamed_added_or_of_another_type_is_refused(plans, change):
    for case, answer in plans.items():
        for path in _spots(answer):
            if _free(path) and change is not _retype:
                continue
            with pytest.raises(ValidationError):
                BudgetPlan.model_validate(_changed(answer, path, change))
                pytest.fail(f"{case}: {path} went through")


@pytest.mark.parametrize("path, wrong", [
    (("data_state",), "ALMOST_READY"), (("savings", "kind"), "SAVED"), (("notes", 0, "code"), "ODD"),
    (("categories", 0, "tier"), "low"), (("run", "status"), "DONE"),
    (("current_month", "month"), "12-2026"), (("dataset", "latest_period_id"), "2026-13"), (("as_of",), "15/12/2026"),
    (("dq_failed",), None), (("months", 0, "spent_paise"), None), (("months", 0, "spent_paise"), "3050000"),
])
def test_an_unknown_code_a_new_null_or_another_date_format_is_refused(plans, path, wrong):
    def put(parent: dict, key: str) -> None:
        parent[key] = wrong

    with pytest.raises(ValidationError):
        BudgetPlan.model_validate(_changed(plans["ready"], path, put))


def test_the_routes_send_nothing_that_breaks_the_contract(monkeypatch):
    real = api_module.get_budget_plan
    with _api() as client:
        monkeypatch.setattr(api_module, "get_budget_plan", lambda *a, **kw: {**real(*a, **kw), "target": {"min_paise": 1.5, "max_paise": None}})
        with pytest.raises(ResponseValidationError):
            client.get(f"{PLANNER}/budget-plan")
        body = {"map_id": "M1", "match_kind": "EXACT", "merchant_pattern": "A", "canonical_merchant": "A", "category": "B", "priority": 1}
        url = f"{SORTER}/merchant-map"
        monkeypatch.setattr(api_module, "_dump", lambda m: {**m.model_dump(mode="json"), "priority": "1"})
        for call in (lambda: client.post(url, json=body), lambda: client.put(f"{url}/M1", json=body),
                     lambda: client.get(url), lambda: client.get(f"{url}/M1")):
            with pytest.raises(ResponseValidationError):
                call()
        monkeypatch.setattr(api_module, "_maybe_rebuild", lambda *a: {"status": "SUCCESS"})
        with pytest.raises(ResponseValidationError):
            client.delete(f"{url}/M1")


def test_the_contract_knows_every_code_the_database_can_hold():
    """Refusing one of these would turn an ordinary answer into a 500."""
    ddl = "\n".join(p.read_text(encoding="utf-8") for p in sorted(SQL_DIR.glob("*.sql")))

    def codes(table: str, column: str) -> set[str]:
        body = re.search(rf"CREATE TABLE IF NOT EXISTS {table} \((.*?)\n\);", ddl, re.S)[1]
        return set(re.findall(r"'(\w+)'", re.search(rf"\b{column} IN \(([^)]*)\)", body)[1]))

    def known(model: type[BaseModel], field: str) -> set[str]:
        return set(get_args(model.model_fields[field].annotation))

    assert codes("ctl_pipeline_runs", "status") == set(get_args(contracts.RunStatus)) == known(contracts.PlanRun, "status")
    assert codes("gold_dq_results", "layer") == known(contracts.RunCheck, "layer")
    assert codes("gold_dq_results", "severity") == known(contracts.RunCheck, "severity")
    assert codes("bronze_ingestion_runs", "status") == known(contracts.RunFile, "status")
    assert set(TIERS) == set(get_args(contracts.Tier))


if __name__ == "__main__":
    CONTRACTS_DIR.mkdir(exist_ok=True)
    for name, cases in answers().items():
        (CONTRACTS_DIR / f"{name}.json").write_text(_text(cases), encoding="utf-8", newline="\n")
        print(f"wrote {name}.json: {', '.join(cases)}")
