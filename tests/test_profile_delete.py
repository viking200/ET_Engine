"""Permanent profile deletion: every row the profile owns goes (cards, rules, mappings, bronze, transactions,
refunds, payments, fees, EMI schedules/plans, cycles, rewards, caps, runs, DQ, tombstones), no other profile is
touched, the last profile can go, failures restore everything, and an interrupted deletion finishes on reopen."""

from __future__ import annotations

from datetime import date

import duckdb
import pytest
from fastapi.testclient import TestClient

from cc_engine import config_loader as cl
from cc_engine.api import create_app
from cc_engine.config_loader import (
    ProfileNotFound, delete_profile, init_schema, load_user_config, profile_tables_child_first, register_user,
    save_config,
)
from cc_engine.pipeline import delete_transaction, run_pipeline

from conftest import FIXTURES_DIR, OTHER_USER, SQL_DIR, TEST_USER, txn, write_csv

AS_OF = date(2026, 5, 1)
# Rows that populate every per-profile table: capped + partially capped purchases, a refund (clawback), an EMI
# conversion, a fee, a payment, an unknown card (silver reject) and a malformed amount (bronze quarantine).
ROWS = [
    txn("SLICE", "2026-03-05", "6,000", merchant="Myntra", txn_ref="S1"),
    txn("SLICE", "2026-03-06", "5,000", merchant="AJIO", txn_ref="S2"),
    txn("SLICE", "2026-03-08", "1,000", "REFUND", txn_ref="S3", ref_txn_id="S1"),
    txn("SLICE", "2026-03-09", "250", merchant="Corner Cafe", txn_ref="S4"),
    txn("FLIPKART_AXIS", "2026-01-20", "24,000", merchant="FLIPKART", emi="Y", tenure="6", txn_ref="E1"),
    txn("FLIPKART_AXIS", "2026-01-25", "500", "FEE", txn_ref="F1"),
    txn("SLICE", "2026-04-05", "2,000", "PAYMENT", txn_ref="P1"),
    txn("NO_SUCH_CARD", "2026-03-05", "100", merchant="X", txn_ref="R1"),
    txn("SLICE", "2026-03-05", "abc", merchant="Bad", txn_ref="Q1"),
]
MUST_HAVE_ROWS = (
    "users", "user_name_keys", "cfg_cards", "cfg_reward_rules", "cfg_merchant_map", "ctl_pipeline_runs",
    "ctl_file_ingest", "ctl_deleted_transactions", "bronze_ingestion_runs", "bronze_transactions",
    "bronze_quarantine", "silver_billing_cycles", "silver_transactions", "silver_emi_schedules", "silver_emi_plans",
    "silver_cycle_status", "silver_rejects", "gold_reward_ledger", "gold_cap_usage", "gold_cycle_summary",
    "gold_dq_results",
)


def _tables(con) -> list[str]:
    return profile_tables_child_first(con)


def _rows(con, uid: str) -> dict[str, list[tuple]]:
    """Every row a profile owns, per table, in a stable order (run_ids included: nothing may change)."""
    return {t: con.execute(f"SELECT * FROM {t} WHERE user_id = ? ORDER BY ALL", [uid]).fetchall() for t in _tables(con)}


def _profile(con, tmp_path, uid: str, name: str) -> None:
    register_user(con, uid, name)
    save_config(con, load_user_config(uid, FIXTURES_DIR, strict_labels=True))
    inbox = tmp_path / f"inbox_{uid}"
    inbox.mkdir()
    write_csv(inbox / "stmt.csv", ROWS)
    run_pipeline(con, uid, inbox, as_of=AS_OF)
    txn_id = con.execute("SELECT txn_id FROM silver_transactions WHERE user_id = ? AND source_txn_ref = 'S4'",
                         [uid]).fetchone()[0]
    delete_transaction(con, uid, txn_id, inbox, as_of=AS_OF)  # leaves a tombstone


@pytest.fixture
def two(tmp_path):
    con = duckdb.connect(":memory:")
    init_schema(con, SQL_DIR)
    _profile(con, tmp_path, TEST_USER, "Test User")
    _profile(con, tmp_path, OTHER_USER, "Other")
    yield con
    con.close()


def test_child_first_order_covers_every_profile_table(two):
    order = _tables(two)
    assert order[-1] == "users" and set(MUST_HAVE_ROWS) <= set(order) and "profile_deletions" not in order
    pos = {t: i for i, t in enumerate(order)}
    for child, parent in two.execute("SELECT table_name, referenced_table FROM duckdb_constraints()"
                                     " WHERE constraint_type = 'FOREIGN KEY'").fetchall():
        assert pos[child] < pos[parent], (child, parent)


def test_delete_removes_every_row_of_the_profile(two):
    before = _rows(two, TEST_USER)
    assert [t for t in MUST_HAVE_ROWS if not before[t]] == []  # the fixture really populates every table
    kinds = {k for (k,) in two.execute("SELECT DISTINCT txn_type FROM silver_transactions WHERE user_id = ?",
                                       [TEST_USER]).fetchall()}
    assert kinds == {"PURCHASE", "REFUND", "FEE", "PAYMENT"}
    assert two.execute("SELECT count(*) FROM gold_reward_ledger WHERE user_id = ? AND entry_type = 'CLAWBACK'",
                       [TEST_USER]).fetchone()[0] > 0

    report = delete_profile(two, TEST_USER)

    assert report == {t: len(r) for t, r in before.items() if r}
    assert {t: r for t, r in _rows(two, TEST_USER).items() if r} == {}
    assert two.execute("SELECT count(*) FROM profile_deletions").fetchone()[0] == 0
    with pytest.raises(ProfileNotFound):
        delete_profile(two, TEST_USER)
    register_user(two, "again", "test user")  # the name is free again


def test_other_profile_is_untouched(two, tmp_path):
    other_before = _rows(two, OTHER_USER)
    money_before = two.execute(
        "SELECT sum(closing_balance_paise), sum(total_due_paise), sum(rewards_earned_paise), sum(net_rewards_paise)"
        " FROM gold_cycle_summary WHERE user_id = ?", [OTHER_USER]).fetchone()
    caps_before = two.execute("SELECT sum(used_paise), sum(remaining_paise) FROM gold_cap_usage WHERE user_id = ?",
                              [OTHER_USER]).fetchone()
    dq_before = two.execute("SELECT status FROM ctl_pipeline_runs WHERE user_id = ? ORDER BY started_at DESC LIMIT 1",
                            [OTHER_USER]).fetchone()

    delete_profile(two, TEST_USER)

    assert _rows(two, OTHER_USER) == other_before  # byte-for-byte, run_ids included
    assert two.execute(
        "SELECT sum(closing_balance_paise), sum(total_due_paise), sum(rewards_earned_paise), sum(net_rewards_paise)"
        " FROM gold_cycle_summary WHERE user_id = ?", [OTHER_USER]).fetchone() == money_before
    assert two.execute("SELECT sum(used_paise), sum(remaining_paise) FROM gold_cap_usage WHERE user_id = ?",
                       [OTHER_USER]).fetchone() == caps_before
    assert two.execute("SELECT status FROM ctl_pipeline_runs WHERE user_id = ? ORDER BY started_at DESC LIMIT 1",
                       [OTHER_USER]).fetchone() == dq_before
    assert all(isinstance(v, int) for v in money_before + caps_before)  # integer paise
    # the surviving profile still runs the pipeline normally (its inbox was not touched either)
    assert run_pipeline(two, OTHER_USER, tmp_path / f"inbox_{OTHER_USER}", as_of=AS_OF).status in ("SUCCESS", "WARN")


def test_deleting_the_last_profile_leaves_a_healthy_empty_database(tmp_path):
    con = duckdb.connect(str(tmp_path / "solo.duckdb"))
    init_schema(con, SQL_DIR)
    _profile(con, tmp_path, TEST_USER, "Test User")
    schema = con.execute("SELECT table_name, constraint_type, constraint_text FROM duckdb_constraints() ORDER BY ALL").fetchall()
    delete_profile(con, TEST_USER)
    assert {t: n for t in _tables(con) if (n := con.execute(f"SELECT count(*) FROM {t}").fetchone()[0])} == {}
    assert con.execute("SELECT table_name, constraint_type, constraint_text FROM duckdb_constraints() ORDER BY ALL").fetchall() == schema
    con.close()
    # reopen (init_schema runs: no pending deletions, nothing to dedupe) and start over with the same name
    con = duckdb.connect(str(tmp_path / "solo.duckdb"))
    init_schema(con, SQL_DIR)
    inbox = tmp_path / "fresh"
    inbox.mkdir()
    register_user(con, "new_user", "Test User")
    save_config(con, load_user_config("new_user", FIXTURES_DIR, strict_labels=True))
    write_csv(inbox / "stmt.csv", ROWS[:4])
    assert run_pipeline(con, "new_user", inbox, as_of=AS_OF).status in ("SUCCESS", "WARN")
    con.close()


def test_a_failure_midway_restores_the_profile_exactly(two, monkeypatch):
    before, other = _rows(two, TEST_USER), _rows(two, OTHER_USER)
    real = cl._delete_rows_child_first

    def fail_halfway(con, uid, tables, done):
        real(con, uid, tables[: len(tables) // 2], done)  # half the tables really are deleted and committed
        raise RuntimeError("disk full")

    monkeypatch.setattr(cl, "_delete_rows_child_first", fail_halfway)
    with pytest.raises(RuntimeError, match="disk full"):
        delete_profile(two, TEST_USER)
    assert _rows(two, TEST_USER) == before and _rows(two, OTHER_USER) == other
    assert two.execute("SELECT count(*) FROM profile_deletions").fetchone()[0] == 0
    assert two.execute("SELECT count(*) FROM duckdb_tables() WHERE temporary").fetchone()[0] == 0


def test_an_interrupted_deletion_is_finished_on_the_next_open(tmp_path):
    path = str(tmp_path / "crash.duckdb")
    con = duckdb.connect(path)
    init_schema(con, SQL_DIR)
    _profile(con, tmp_path, TEST_USER, "Test User")
    _profile(con, tmp_path, OTHER_USER, "Other")
    other = _rows(con, OTHER_USER)
    # what a crash after step 1 and part of step 2 leaves behind: the journal row, some tables already emptied
    con.execute("INSERT INTO profile_deletions VALUES (?, now()::TIMESTAMP)", [TEST_USER])
    cl._delete_rows_child_first(con, TEST_USER, _tables(con)[:5], [])
    con.close()
    con = duckdb.connect(path)
    init_schema(con, SQL_DIR, purge_files=lambda uid: None)
    assert {t: r for t, r in _rows(con, TEST_USER).items() if r} == {}
    assert _rows(con, OTHER_USER) == other
    assert con.execute("SELECT count(*) FROM profile_deletions").fetchone()[0] == 0
    con.close()


def test_the_journal_outlives_the_rows_until_the_files_are_purged(tmp_path):
    path = str(tmp_path / "files.duckdb")
    con = duckdb.connect(path)
    init_schema(con, SQL_DIR)
    register_user(con, TEST_USER, "Test User")
    con.execute("INSERT INTO profile_deletions VALUES (?, now()::TIMESTAMP)", [TEST_USER])
    pending = "SELECT count(*) FROM profile_deletions"

    init_schema(con, SQL_DIR)  # an opener that knows no inbox (the pipeline CLI): rows go, the journal stays
    assert _rows(con, TEST_USER)["users"] == [] and con.execute(pending).fetchone()[0] == 1
    with pytest.raises(cl.ConfigError, match="still being deleted"):
        register_user(con, TEST_USER, "Someone New")  # or the next open would delete the new profile

    def locked(uid):
        raise PermissionError("file in use")

    init_schema(con, SQL_DIR, purge_files=locked)  # does not block the open; retried next time
    assert con.execute(pending).fetchone()[0] == 1

    purged = []
    init_schema(con, SQL_DIR, purge_files=purged.append)
    assert purged == [TEST_USER] and con.execute(pending).fetchone()[0] == 0
    con.close()


# --- API ---------------------------------------------------------------------------------------------
def test_api_startup_removes_the_files_of_an_interrupted_deletion(tmp_path):
    db, inbox = str(tmp_path / "api.duckdb"), tmp_path / "inbox"
    con = duckdb.connect(db)
    init_schema(con, SQL_DIR)
    register_user(con, "alice", "Alice")
    con.execute("INSERT INTO profile_deletions VALUES ('alice', now()::TIMESTAMP)")
    con.close()
    for uid in ("alice", "bob"):
        (inbox / uid).mkdir(parents=True)
        write_csv(inbox / uid / "stmt.csv", ROWS[:1])

    with TestClient(create_app(db, sql_dir=SQL_DIR, inbox_dir=inbox)) as c:
        assert c.get("/users/alice").status_code == 404
    assert not (inbox / "alice").exists() and (inbox / "bob").is_dir()


def test_api_delete_keeps_the_journal_when_the_files_cannot_be_removed(tmp_path, monkeypatch):
    db, inbox = str(tmp_path / "api.duckdb"), tmp_path / "inbox"
    (inbox / "alice").mkdir(parents=True)
    write_csv(inbox / "alice" / "stmt.csv", ROWS[:1])

    def locked(path, *a, **k):
        raise PermissionError("file in use")

    with TestClient(create_app(db, sql_dir=SQL_DIR, inbox_dir=inbox)) as c:
        assert c.post("/users", json={"user_id": "alice", "display_name": "Alice"}).status_code == 201
        with monkeypatch.context() as m:
            m.setattr("shutil.rmtree", locked)
            r = c.delete("/users/alice")
        assert r.status_code == 200 and r.json()["inbox_files_pending"] is True
        assert r.json()["inbox_files_deleted"] == 0 and (inbox / "alice").is_dir()

    with TestClient(create_app(db, sql_dir=SQL_DIR, inbox_dir=inbox)) as c:  # restart finishes the job
        assert c.get("/users/alice").status_code == 404
    assert not (inbox / "alice").exists()


def test_api_delete_profile_route(tmp_path):
    with TestClient(create_app(":memory:", sql_dir=SQL_DIR, inbox_dir=tmp_path / "inbox")) as c:
        card = {"card_id": "C1", "display_name": "My Card", "cycle_start_day": 1, "due_days_after_cycle_end": 15}
        for uid, name in (("alice", "Alice"), ("bob", "Bob")):
            assert c.post("/users", json={"user_id": uid, "display_name": name}).status_code == 201
            assert c.post(f"/users/{uid}/cards", json=card).status_code == 201
            r = c.post(f"/users/{uid}/transactions", json={"card_id": "C1", "txn_date": "2026-03-05",
                                                         "amount_paise": 10_000, "merchant": "Shop", "as_of": "2026-05-01"})
            assert r.status_code == 200, r.text
        bob_summary = c.get("/users/bob/gold/cycle-summary").json()["data"]
        assert (tmp_path / "inbox" / "alice").is_dir()

        r = c.delete("/users/alice")
        assert r.status_code == 200 and r.json()["deleted"] is True
        assert r.json()["rows_deleted"]["users"] == 1 and r.json()["inbox_files_deleted"] >= 1
        assert not (tmp_path / "inbox" / "alice").exists() and (tmp_path / "inbox" / "bob").is_dir()
        assert c.get("/users/alice").status_code == 404
        assert c.get("/users/alice/gold/cycle-summary").status_code == 404
        assert c.get("/users/bob/gold/cycle-summary").json()["data"] == bob_summary

        assert c.delete("/users/alice").status_code == 404      # already gone
        assert c.delete("/users/nobody").status_code == 404     # never existed
        assert c.delete("/users/bad id!").status_code == 422
        assert c.delete("/users/bob").status_code == 200        # the last profile
        assert c.post("/users", json={"display_name": "Alice"}).status_code == 201  # empty DB still works
