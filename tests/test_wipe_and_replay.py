"""Wipe-and-replay: silver/gold are disposable. Emptying them and rebuilding from bronze gives back exactly the same
rows, keeps deleted transactions deleted, leaves the landing records alone and never touches another user."""

from __future__ import annotations

from datetime import date
from pathlib import Path

import pytest

from cc_engine.config_loader import load_user_config, register_user, save_config
from cc_engine.pipeline import delete_transaction, run_pipeline
from cc_engine.silver import DERIVED_TIERS, _clear_tier, clear_derived, txn_id_for

from conftest import CSV_HEADER, FIXTURES_DIR, OTHER_USER, TEST_USER, fetch_dicts, txn, write_csv

AS_OF = date(2026, 4, 10)  # mid-tenure for the EMI plan: posted and scheduled installments both exist
VOLATILE = ("run_id", "checked_at")
LANDED = ("bronze_transactions", "bronze_quarantine", "ctl_file_ingest", "ctl_deleted_transactions")


def buy(d, amount, merchant, ref="", card="SLICE", **kw):
    return txn(card, d, amount, merchant=merchant, txn_ref=ref, **kw)


# Overlapping files, rows tied on date inside one capped window, identical twins, an EMI plan, linked and unlinked
# refunds, quarantined rows and a silver reject: everything whose order or identity could drift between rebuilds.
FILE_1 = [
    buy("2026-03-05", "8,000", "AJIO", "S-F1"),
    buy("2026-03-05", "2,000", "AJIO", "S-DEL"),         # deleted below; it used up part of the cap
    buy("2026-03-07", "150", "Corner Cafe"),             # twins: same business key, occurrences 1 and 2
    buy("2026-03-07", "150", "Corner Cafe"),             # (one of them is deleted below)
    buy("2026-01-20", "24,000", "Flipkart", "F-EMI", card="FLIPKART_AXIS", emi="Y", tenure="6"),
    txn("FLIPKART_AXIS", "2026-01-25", "500", "FEE", txn_ref="F-FEE"),
    txn("SLICE", "2026-04-05", "5,000", "PAYMENT", txn_ref="S-PAY"),
    buy("2026-13-01", "10", "AMAZON"),                   # quarantined: BAD_DATE
]
FILE_2 = [
    buy("05/03/2026", "8000.00", "ajio", "S-F1"),        # overlap: same row, other formatting
    buy("2026-03-05", "4,000", "AJIO", "S-F2"),          # same day and cap window as S-F1 and S-DEL
    txn("SLICE", "2026-03-15", "1,000", "REFUND", txn_ref="S-R1", ref_txn_id="S-F1"),
    buy("2026-03-08", "99", "AMAZON", "X-1", card="NO_SUCH_CARD"),  # silver reject: UNKNOWN_CARD
    buy("2026-03-09", "abc", "AMAZON"),                  # quarantined: BAD_AMOUNT
]
EXTRA_HEADER = [*CSV_HEADER, "category", "is_unlinked_refund", "mcc_code"]
FILE_3 = [
    [*txn("SLICE", "2026-03-20", "300", "REFUND", merchant="AMAZON", txn_ref="S-U1"), "", "true", ""],
    [*buy("2026-03-21", "700", "Some New Shop", "S-N1"), "Hobby", "", "5945"],
]


def land(con, inbox: Path, user: str = TEST_USER):
    """Land the three files in three runs, then delete S-DEL and one twin. Returns the last run's result."""
    inbox.mkdir()
    for name, rows, header in (("01.csv", FILE_1, None), ("02.csv", FILE_2, None), ("03.csv", FILE_3, EXTRA_HEADER)):
        write_csv(inbox / name, rows, header)
        run_pipeline(con, user, inbox, as_of=AS_OF)
    for where in ("source_txn_ref = 'S-DEL'", "merchant_raw = 'Corner Cafe'"):
        txn_id = con.execute(f"SELECT min(txn_id) FROM silver_transactions WHERE user_id = ? AND {where}",
                             [user]).fetchone()[0]
        _, result = delete_transaction(con, user, txn_id, inbox, as_of=AS_OF)
    return result


def tables(con, *prefixes: str) -> list[str]:
    """Every per-user table of the live schema with one of the prefixes, so a new table is covered by default."""
    return [t for (t,) in con.execute(
        "SELECT table_name FROM information_schema.columns WHERE column_name = 'user_id' ORDER BY table_name").fetchall()
        if t.startswith(prefixes)]


def rows_of(con, table: str, user: str, drop: tuple[str, ...] = ()) -> list[dict]:
    rows = fetch_dicts(con, f"SELECT * FROM {table} WHERE user_id = ?", [user])
    return sorted(({k: v for k, v in r.items() if k not in drop} for r in rows), key=repr)


def derived(con, user: str = TEST_USER) -> dict[str, list[dict]]:
    """All silver and gold rows but for run_id and timestamps. gold_dq_results keeps one set per run: the last one,
    without BRONZE_QUARANTINE, which by design reports on what that run itself landed, not on the rebuilt state."""
    out = {t: rows_of(con, t, user, VOLATILE) for t in tables(con, "silver_", "gold_") if t != "gold_dq_results"}
    out["gold_dq_results"] = [{k: v for k, v in r.items() if k not in VOLATILE} for r in fetch_dicts(
        con, "SELECT * FROM gold_dq_results WHERE user_id = ? AND run_id = (SELECT arg_max(run_id, started_at)"
             " FROM ctl_pipeline_runs WHERE user_id = ?) AND check_name <> 'BRONZE_QUARANTINE' ORDER BY check_name",
        [user, user])]
    return out


def landed(con, user: str = TEST_USER) -> dict[str, list[dict]]:
    """What bronze and the control tables hold, in full: run_id and timestamps must not move either."""
    return {t: rows_of(con, t, user) for t in LANDED}


def wipe(con, user: str = TEST_USER) -> None:
    clear_derived(con, user)
    con.execute("DELETE FROM gold_dq_results WHERE user_id = ?", [user])
    left = {t: len(rows_of(con, t, user)) for t in tables(con, "silver_", "gold_")}
    assert not any(left.values()), left  # really a full wipe


def wipe_bronze(con, user: str = TEST_USER) -> None:
    """Forget every landed file but keep the tombstones."""
    for t in (*tables(con, "bronze_"), "ctl_file_ingest"):  # one transaction each: DuckDB's FK check needs it
        con.execute(f"DELETE FROM {t} WHERE user_id = ?", [user])


@pytest.fixture
def inbox(tmp_path):
    return tmp_path / "inbox"


@pytest.fixture
def no_files(tmp_path):
    """An empty input dir: a replay from here can only be using bronze."""
    d = tmp_path / "no_files"
    d.mkdir()
    return d


# --- silver/gold come back identical ----------------------------------------------------------------------------------
def test_repeated_wipe_and_replay_gives_identical_silver_and_gold(db, inbox, no_files):
    first = land(db, inbox)
    before, bronze = derived(db), landed(db)

    # the scenario is what it claims to be, so equality below is not equality of nothing
    assert all(before.values()), {t: len(v) for t, v in before.items()}
    assert (first.silver.bronze_rows, first.silver.unique_rows, first.silver.loaded, first.silver.rejected) == (
        11, 10, 9, 1)
    assert [r["reason_code"] for r in before["silver_rejects"]] == ["UNKNOWN_CARD"]
    assert sorted(r["reason_code"] for r in bronze["bronze_quarantine"]) == ["BAD_AMOUNT", "BAD_DATE"]
    assert {r["is_posted"] for r in before["silver_emi_schedules"]} == {True, False}
    assert {r["entry_type"] for r in before["gold_reward_ledger"]} == {"ACCRUAL", "CLAWBACK"}
    assert "PARTIAL_CAP" in {r["cap_status"] for r in before["gold_reward_ledger"]}
    assert sum(r["amount_paise"] for r in before["silver_transactions"]) == 4_365_000  # 43,650.00
    assert all(r["txn_id"] == txn_id_for(r["row_hash"]) for r in before["silver_transactions"])

    for source in (no_files, inbox, no_files):  # from bronze alone, and with the files met again
        wipe(db)
        assert landed(db) == bronze
        again = run_pipeline(db, TEST_USER, source, as_of=AS_OF)
        assert derived(db) == before
        assert landed(db) == bronze
        assert (again.status, again.silver, again.gold) == (first.status, first.silver, first.gold)
        for t in tables(db, "silver_", "gold_"):  # nothing left over from an earlier build
            runs = {r["run_id"] for r in rows_of(db, t, TEST_USER) if "run_id" in r}
            assert runs <= {again.run_id}, t


@pytest.mark.parametrize("tiers", [1, 2])
def test_replay_after_an_interrupted_wipe_is_identical(db, inbox, no_files, tiers):
    """The wipe is one transaction per tier, so it can be cut off between two of them."""
    land(db, inbox)
    before = derived(db)
    for tier in DERIVED_TIERS[:tiers]:
        _clear_tier(db, TEST_USER, tier)
    assert derived(db) != before
    run_pipeline(db, TEST_USER, no_files, as_of=AS_OF)
    assert derived(db) == before


def test_replay_does_not_depend_on_physical_row_order_or_threads(db, inbox, no_files):
    land(db, inbox)
    before, bronze = derived(db), landed(db)
    physical = db.execute("SELECT row_hash, file_hash FROM bronze_transactions ORDER BY rowid").fetchall()
    db.execute("CREATE TEMP TABLE b AS SELECT * FROM bronze_transactions ORDER BY rowid")
    db.execute("DELETE FROM bronze_transactions")
    db.execute("INSERT INTO bronze_transactions SELECT * FROM b ORDER BY b.rowid DESC")
    assert db.execute("SELECT row_hash, file_hash FROM bronze_transactions ORDER BY rowid").fetchall() == physical[::-1]
    for threads in (1, 4):
        db.execute(f"SET threads = {threads}")
        wipe(db)
        run_pipeline(db, TEST_USER, no_files, as_of=AS_OF)
        assert derived(db) == before and landed(db) == bronze


# --- deleted rows stay deleted ------------------------------------------------------------------------------------------
def test_tombstones_survive_replay_and_block_every_reingest(db, inbox):
    land(db, inbox)
    before, tombstones = derived(db), rows_of(db, "ctl_deleted_transactions", TEST_USER)
    gone = {t["row_hash"] for t in tombstones}
    assert len(gone) == 2

    def still_gone():
        assert rows_of(db, "ctl_deleted_transactions", TEST_USER) == tombstones
        for t in ("bronze_transactions", "silver_transactions", "silver_rejects"):
            assert not gone & {r["row_hash"] for r in rows_of(db, t, TEST_USER)}, t
        # the other twin has its own occurrence number, hence its own hash: it is not taken along
        assert len([r for r in rows_of(db, "silver_transactions", TEST_USER) if r["merchant_raw"] == "Corner Cafe"]) == 1

    def deleted_rows():
        return [(r["source_file"], r["source_row_number"]) for r in rows_of(db, "bronze_quarantine", TEST_USER)
                if r["reason_code"] == "DELETED_BY_USER"]

    wipe(db)
    run_pipeline(db, TEST_USER, inbox, as_of=AS_OF)
    still_gone()
    assert derived(db) == before and deleted_rows() == []  # known files are skipped, not read again

    # a new export repeats the deleted rows: quarantined, and a later replay does not bring them back either
    write_csv(inbox / "04.csv", FILE_1[1:4])
    result = run_pipeline(db, TEST_USER, inbox, as_of=AS_OF)
    (ing,) = [i for i in result.ingest if i.status == "LOADED"]
    assert (ing.rows_read, ing.rows_loaded, ing.rows_quarantined, ing.rows_duplicate) == (3, 1, 2, 1)
    still_gone()
    quarantined = deleted_rows()
    assert len(quarantined) == 2 and {f for f, _ in quarantined} == {"04.csv"}
    after_overlap = derived(db)
    wipe(db)
    run_pipeline(db, TEST_USER, inbox, as_of=AS_OF)
    still_gone()
    assert derived(db) == after_overlap and deleted_rows() == quarantined


def test_relanding_every_file_from_scratch_keeps_deleted_rows_out(db, inbox):
    """The hardest replay: bronze is lost too and the original files, which still hold the deleted rows, land again."""
    land(db, inbox)
    before, bronze = derived(db), landed(db)
    wipe(db)
    wipe_bronze(db)
    result = run_pipeline(db, TEST_USER, inbox, as_of=AS_OF)
    assert [(i.rows_read, i.rows_loaded, i.rows_quarantined, i.rows_duplicate) for i in result.ingest] == [
        (8, 5, 3, 0), (5, 4, 1, 1), (2, 2, 0, 0)]
    assert all(i.rows_read == i.rows_loaded + i.rows_quarantined for i in result.ingest)

    after, relanded = derived(db), landed(db)
    assert relanded["ctl_deleted_transactions"] == bronze["ctl_deleted_transactions"]
    assert sorted(r["reason_code"] for r in relanded["bronze_quarantine"]) == [
        "BAD_AMOUNT", "BAD_DATE", "DELETED_BY_USER", "DELETED_BY_USER"]
    assert {(r["file_hash"], r["source_row_number"], r["row_hash"]) for r in relanded["bronze_transactions"]} == {
        (r["file_hash"], r["source_row_number"], r["row_hash"]) for r in bronze["bronze_transactions"]}
    assert after == before


# --- landing records ----------------------------------------------------------------------------------------------------
def test_file_idempotency_and_overlap_counts_are_the_same_after_replay(db, inbox, tmp_path):
    land(db, inbox)
    log = rows_of(db, "bronze_ingestion_runs", TEST_USER)
    loaded = {r["source_file"]: (r["rows_read"], r["rows_loaded"], r["rows_quarantined"], r["rows_duplicate"])
              for r in log if r["status"] == "LOADED"}
    assert loaded == {"01.csv": (8, 7, 1, 0), "02.csv": (5, 4, 1, 1), "03.csv": (2, 2, 0, 0)}
    files = rows_of(db, "ctl_file_ingest", TEST_USER)
    assert sorted((f["source_file"], f["row_count"]) for f in files) == [("01.csv", 8), ("02.csv", 5), ("03.csv", 2)]

    wipe(db)
    result = run_pipeline(db, TEST_USER, inbox, as_of=AS_OF)
    assert [i.status for i in result.ingest] == ["SKIPPED_DUPLICATE_FILE"] * 3
    assert rows_of(db, "ctl_file_ingest", TEST_USER) == files
    now = rows_of(db, "bronze_ingestion_runs", TEST_USER)
    added = [r for r in now if r not in log]
    assert [r for r in now if r in log] == log  # history kept; the replay only logged its three skips
    assert [(r["run_id"], r["status"], r["rows_read"]) for r in added] == [
        (result.run_id, "SKIPPED_DUPLICATE_FILE", 0)] * 3

    # after a replay a known file is still known under a new name, and a new overlap is still counted as one
    before = derived(db)
    (inbox / "05_copy.csv").write_bytes((inbox / "02.csv").read_bytes())
    write_csv(inbox / "06_overlap.csv", [FILE_1[0], FILE_2[1], FILE_1[4]])
    by_name = {i.source_file: i for i in run_pipeline(db, TEST_USER, inbox, as_of=AS_OF).ingest}
    assert by_name["05_copy.csv"].status == "SKIPPED_DUPLICATE_FILE"
    overlap = by_name["06_overlap.csv"]
    assert (overlap.status, overlap.rows_loaded, overlap.rows_duplicate) == ("LOADED", 3, 3)
    assert derived(db) == before


# --- isolation ----------------------------------------------------------------------------------------------------------
def test_wipe_and_replay_of_one_user_leaves_the_other_untouched(db, tmp_path):
    register_user(db, OTHER_USER, "Other User")
    save_config(db, load_user_config(OTHER_USER, FIXTURES_DIR, strict_labels=True))
    inboxes = {u: tmp_path / u for u in (TEST_USER, OTHER_USER)}
    for user, box in inboxes.items():  # the very same files, deletions included, for both
        land(db, box, user)

    def everything(user):  # every per-user table in full, run_id and timestamps included
        return {t: rows_of(db, t, user) for t in tables(db, "")}

    for user, other in ((TEST_USER, OTHER_USER), (OTHER_USER, TEST_USER)):
        theirs, mine = everything(other), derived(db, user)
        for t in ("bronze_transactions", "bronze_quarantine", "ctl_deleted_transactions", "silver_transactions",
                  "gold_reward_ledger"):
            assert theirs[t], t
        assert not {r["row_hash"] for r in theirs["bronze_transactions"]} & {
            r["row_hash"] for r in rows_of(db, "bronze_transactions", user)}  # user_id is part of the hash
        wipe(db, user)
        assert everything(other) == theirs
        run_pipeline(db, user, inboxes[user], as_of=AS_OF)
        assert everything(other) == theirs and derived(db, user) == mine
        wipe(db, user)
        wipe_bronze(db, user)
        run_pipeline(db, user, inboxes[user], as_of=AS_OF)
        assert everything(other) == theirs
