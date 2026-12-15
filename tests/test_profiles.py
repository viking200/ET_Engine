"""Profile names are unique by ``name.strip().casefold()``: registration, rename, DB constraint, API errors, and the
cleanup of duplicates left by older versions (never deleting a profile that owns data)."""

from __future__ import annotations

from datetime import datetime, timedelta

import duckdb
import pytest
from fastapi.testclient import TestClient

from cc_engine.api import create_app
from cc_engine.config_loader import (
    ProfileNameTaken, dedupe_profiles, delete_profile, init_schema, read_config, register_user, rename_user,
    save_config,
)
from cc_engine.control import start_run
from cc_engine.models import CardSpec, UserConfig, profile_name_key

from conftest import SQL_DIR


def _names(con):
    return dict(con.execute("SELECT user_id, display_name FROM users").fetchall())


def _keys(con):
    return dict(con.execute("SELECT user_id, name_key FROM user_name_keys").fetchall())


def test_profile_name_key_is_strip_casefold():
    assert profile_name_key("  Kabira ") == profile_name_key("kabira") == profile_name_key("KABIRA") == "kabira"
    assert profile_name_key("Straße") == profile_name_key("STRASSE")  # casefold, not lower
    assert profile_name_key("Ka bira") != profile_name_key("Kabira")  # inner spaces are significant


@pytest.mark.parametrize("dup", ["Kabira", "kabira", " Kabira ", "KABIRA", "\tkaBIRA  "])
def test_register_rejects_case_and_whitespace_duplicates(con, dup):
    u = register_user(con, "u1", "  Kabira  ")
    assert u.display_name == "Kabira" and _names(con) == {"u1": "Kabira"}  # stored trimmed
    with pytest.raises(ProfileNameTaken) as exc:
        register_user(con, "u2", dup)
    assert (exc.value.existing_user_id, exc.value.existing_name) == ("u1", "Kabira")
    assert "already exists" in str(exc.value)
    assert _names(con) == {"u1": "Kabira"} and _keys(con) == {"u1": "kabira"}  # nothing half-written


def test_database_enforces_the_name_key(con):
    register_user(con, "u1", "Kabira")
    con.execute("INSERT INTO users VALUES ('u2', 'other', now()::TIMESTAMP)")
    with pytest.raises(duckdb.ConstraintException):
        con.execute("INSERT INTO user_name_keys VALUES ('kabira', 'u2')")


def test_rename_rules(con):
    register_user(con, "u1", "Kabira")
    register_user(con, "u2", "Asha")
    assert rename_user(con, "u1", " KABIRA ").display_name == "KABIRA"  # own name, new case: allowed
    assert _keys(con)["u1"] == "kabira"
    with pytest.raises(ProfileNameTaken):
        rename_user(con, "u2", "kabira")
    assert _names(con)["u2"] == "Asha"
    rename_user(con, "u1", "Kabir")
    assert _keys(con)["u1"] == "kabir"
    register_user(con, "u3", "kabira")  # the old name is free again


# --- API -------------------------------------------------------------------------------------------
@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(":memory:", sql_dir=SQL_DIR, inbox_dir=tmp_path / "inbox")) as c:
        yield c


def test_api_create_conflict_points_at_existing_profile(client):
    r = client.post("/users", json={"display_name": "  Kabira "})
    assert r.status_code == 201 and r.json()["display_name"] == "Kabira"
    uid = r.json()["user_id"]
    for dup in ("kabira", " KABIRA", "Kabira"):
        d = client.post("/users", json={"display_name": dup})
        assert d.status_code == 409, dup
        detail = d.json()["detail"]
        assert detail["code"] == "PROFILE_NAME_TAKEN" and "already exists" in detail["message"]
        assert detail["existing"] == {"user_id": uid, "display_name": "Kabira"}
    assert client.post("/users", json={"display_name": "Kabira B"}).status_code == 201


def test_api_rename(client):
    a = client.post("/users", json={"user_id": "a", "display_name": "Asha"}).json()
    client.post("/users", json={"user_id": "b", "display_name": "Ravi"})
    r = client.put("/users/b", json={"display_name": " asha "})
    assert r.status_code == 409 and r.json()["detail"]["existing"]["user_id"] == a["user_id"]
    r = client.put("/users/a", json={"display_name": " ASHA "})
    assert r.status_code == 200 and r.json()["display_name"] == "ASHA"
    assert client.get("/users/a").json()["display_name"] == "ASHA"
    assert client.put("/users/nobody", json={"display_name": "X"}).status_code == 404
    assert client.put("/users/a", json={"display_name": "   "}).status_code == 422


def test_name_is_reusable_after_permanent_deletion_of_its_holder(con):
    """Deleting a profile releases the name it held at that moment (its current name, not an earlier one)."""
    register_user(con, "u1", "Kabira")
    register_user(con, "u2", "Asha")
    rename_user(con, "u1", "Kabir")                        # u1 now holds "Kabir"; "Kabira" was released by the rename
    with pytest.raises(ProfileNameTaken):
        register_user(con, "u3", " KABIR ")                # still held, case/whitespace-insensitively
    delete_profile(con, "u1")
    assert "u1" not in _names(con) and "u1" not in _keys(con)
    reused = register_user(con, "u3", " KABIR ")           # the deleted profile's name is free again
    assert reused.display_name == "KABIR" and _keys(con)["u3"] == "kabir"
    with pytest.raises(ProfileNameTaken):                  # ...and is held by its new owner
        register_user(con, "u4", "kabir")
    assert _names(con)["u2"] == "Asha" and _keys(con)["u2"] == "asha"  # the other profile is untouched


def test_api_name_is_reusable_after_delete(client):
    uid = client.post("/users", json={"display_name": "Kabira"}).json()["user_id"]
    assert client.post("/users", json={"display_name": "kabira"}).status_code == 409
    assert client.delete(f"/users/{uid}").status_code == 200
    again = client.post("/users", json={"display_name": " KABIRA "})
    assert again.status_code == 201 and again.json()["display_name"] == "KABIRA"
    assert again.json()["user_id"] != uid


# --- cleanup of pre-existing duplicates ---------------------------------------------------------------
def _legacy_user(con, uid, name, minutes):
    """A profile row as an older version stored it: no uniqueness, no name key."""
    con.execute("INSERT INTO users VALUES (?, ?, ?)", [uid, name, datetime(2026, 12, 1) + timedelta(minutes=minutes)])


def _card(uid, card_id):
    return CardSpec(card_id=card_id, display_name="Card", issuer="Bank", cycle_start_day=1, due_days_after_cycle_end=15,
                    reward_unit="CASHBACK", unit_value_paise_num=1, unit_value_paise_den=1).bind(uid)


def _seed_duplicates(con):
    con.execute("DELETE FROM user_name_keys")
    _legacy_user(con, "k_empty_old", "kabira", 0)      # oldest, owns nothing
    _legacy_user(con, "k_data", "Kabira", 1)           # owns a card
    _legacy_user(con, "k_empty_new", " KABIRA ", 2)    # owns nothing
    _legacy_user(con, "a1", "Asha", 3)                 # both own data -> both kept
    _legacy_user(con, "a2", "asha ", 4)
    _legacy_user(con, "z1", "Zed", 5)                  # nobody owns data -> oldest kept
    _legacy_user(con, "z2", "zed", 6)
    _legacy_user(con, "solo", "  Solo  ", 7)           # no collision, just untrimmed
    for uid, card in (("k_data", "K1"), ("a1", "A1"), ("a2", "A2")):
        save_config(con, UserConfig(user_id=uid, cards=(_card(uid, card),)))
    start_run(con, "a2")  # a2 also owns a pipeline run


def test_dedupe_dry_run_then_apply_keeps_every_profile_that_owns_data(con):
    _seed_duplicates(con)
    before = _names(con)
    dry = dedupe_profiles(con, apply=False)
    assert _names(con) == before and _keys(con) == {}  # report only
    assert sorted(dry.removed) == [("k_empty_new", " KABIRA "), ("k_empty_old", "kabira"), ("z2", "zed")]
    assert dry.renamed == (("a2", "asha ", "Asha (2)"),)
    assert dry.trimmed == (("solo", "  Solo  ", "Solo"),)

    rep = dedupe_profiles(con)
    assert rep == dry
    assert _names(con) == {"k_data": "Kabira", "a1": "Asha", "a2": "Asha (2)", "z1": "Zed", "solo": "Solo"}
    assert _keys(con) == {u: profile_name_key(n) for u, n in _names(con).items()}
    # data untouched
    assert [c.card_id for c in read_config(con, "k_data").cards] == ["K1"]
    assert [c.card_id for c in read_config(con, "a2").cards] == ["A2"]
    assert con.execute("SELECT DISTINCT user_id FROM ctl_pipeline_runs").fetchall() == [("a2",)]
    # idempotent, and the invariant now holds for new registrations
    assert not dedupe_profiles(con).changed and len(_keys(con)) == 5
    with pytest.raises(ProfileNameTaken):
        register_user(con, "new", "asha (2)")


def test_dedupe_runs_on_open_for_an_older_database_file(tmp_path):
    path = str(tmp_path / "old.duckdb")
    con = duckdb.connect(path)
    init_schema(con, SQL_DIR)
    _seed_duplicates(con)
    con.close()
    con = duckdb.connect(path)
    init_schema(con, SQL_DIR)  # what the API / pipeline do on every open
    assert set(_names(con)) == {"k_data", "a1", "a2", "z1", "solo"}
    assert len(_keys(con)) == 5
    con.close()
