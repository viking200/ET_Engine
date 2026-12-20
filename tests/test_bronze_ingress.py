"""Bronze ingress: hostile rows are quarantined with a reason, unreadable files are refused as a whole (422), and an
upload whose run fails leaves nothing behind."""

from __future__ import annotations

import json
from datetime import date

import pytest

from cc_engine import pipeline as pl
from cc_engine.bronze import (
    DEFAULT_MAX_ROWS, MAX_ROWS_ENV, BronzeFileError, file_sha256, ingest_file, max_upload_rows, read_tombstones,
    remove_landed_rows, rollback_ingestion,
)
from cc_engine.control import start_run
from cc_engine.pipeline import run_pipeline

from conftest import TEST_USER, fetch_dicts, snapshot, txn, write_csv
from test_api import AS_OF, csv_bytes, mk_user, setup_card, upload
from test_api import client  # noqa: F401  (fixture)

LANDED = ("bronze_transactions", "bronze_quarantine", "bronze_ingestion_runs", "ctl_file_ingest")
DAY = "2026-01-10"


def bronze_state(con, user=TEST_USER) -> dict[str, list[dict]]:
    """Every landing table in full, run_id and timestamps included: 'untouched' means exactly that."""
    return {t: fetch_dicts(con, f"SELECT * FROM {t} WHERE user_id = ? ORDER BY ALL", [user])
            for t in (*LANDED, "ctl_deleted_transactions")}


def store_state(c, user="alice"):
    with c.app.state.store.session() as con:
        return bronze_state(con, user)


def inbox_names(c, user="alice") -> list[str]:
    d = c.app.state.store.inbox(user)
    return sorted(f.name for f in d.glob("*.csv")) if d.is_dir() else []


def refs(c, user="alice") -> set[str]:
    return {t["source_txn_ref"] for t in c.get(f"/users/{user}/silver/transactions").json()["data"]}


def start(c, uid="alice"):
    mk_user(c, uid)
    setup_card(c, uid)


def buy(ref: str, d: str = DAY, amount: str = "10.00", **kw) -> list[str]:
    return txn("C1", d, amount, merchant=kw.pop("merchant", "Shop"), txn_ref=ref, **kw)


def fail_once(monkeypatch, stage: str):
    """The next run raises in ``stage`` (after bronze has committed); later runs work again."""
    real, calls = getattr(pl, stage), []

    def flaky(*a, **kw):
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("boom")
        return real(*a, **kw)
    monkeypatch.setattr(pl, stage, flaky)


# --- rows: quarantined with a reason, the good rows of the file still land ------------------------------------------
HOSTILE = [
    (txn("SLICE", "0001-01-01", "10"), "BAD_DATE"),
    (txn("SLICE", "1969-12-31", "10"), "BAD_DATE"),
    (txn("SLICE", "2100-01-01", "10"), "BAD_DATE"),
    (txn("SLICE", "9999-12-31", "10"), "BAD_DATE"),
    (txn("SLICE", "2099-12-31", "10", posted_date="2100-01-01"), "BAD_DATE"),
    (txn("SLICE", "2026-03-05", "10000000000.01"), "BAD_AMOUNT"),        # 1 paise above the limit
    (txn("SLICE", "2026-03-05", "92233720368547758.07"), "BAD_AMOUNT"),  # INT64 max: two of them overflowed a SUM
    (txn("SLICE", "2026-03-05", "9" * 5000), "BAD_AMOUNT"),              # int() itself refuses this many digits
    (txn("SLICE", "2026-03-05", "10", emi="Y", tenure="9" * 5000), "BAD_EMI"),
    (txn("SLICE", "2026-03-05", "10", merchant="Sh\x00op"), "BAD_TEXT"),
    (txn("SLICE", "2026-03-05", "10", description="\x00"), "BAD_TEXT"),
    (txn("SL\x00ICE", "2026-03-05", "10"), "BAD_TEXT"),
]


def test_hostile_rows_are_quarantined_and_the_rest_runs_to_gold(db, tmp_path):
    good = txn("SLICE", "2026-03-05", "100", merchant="AMAZON", txn_ref="OK")
    write_csv(tmp_path / "x.csv", [good, *(r for r, _ in HOSTILE)])
    result = run_pipeline(db, TEST_USER, tmp_path, as_of=date(2026, 5, 1))
    (ing,) = result.ingest
    assert result.status == "WARN" and (ing.rows_read, ing.rows_loaded, ing.rows_quarantined) == (13, 1, 12)
    assert ing.rows_read == ing.rows_loaded + ing.rows_quarantined
    q = fetch_dicts(db, "SELECT * FROM bronze_quarantine ORDER BY source_row_number")
    assert [x["reason_code"] for x in q] == [code for _, code in HOSTILE]
    assert [json.loads(x["raw_record"]) for x in q] == [r for r, _ in HOSTILE]  # verbatim, NULs included
    assert (result.silver.loaded, result.silver.rejected, result.gold.accruals) == (1, 0, 1)


@pytest.mark.parametrize("bad", [
    [buy("X", "9999-12-31")], [buy("X", "0001-01-01")],
    [buy("X1", amount="92233720368547758.07"), buy("X2", amount="92233720368547758.07")],
    [buy("X", amount="9" * 5000)],
])
def test_a_hostile_upload_never_blocks_the_next_entry(client, bad):
    start(client)
    r = upload(client, "alice", csv_bytes([buy("GOOD"), *bad]))
    assert r.status_code == 200 and r.json()["status"] == "WARN", r.text
    assert (r.json()["ingest"][0]["rows_loaded"], r.json()["ingest"][0]["rows_quarantined"]) == (1, len(bad))
    r = client.post("/users/alice/transactions", json={"card_id": "C1", "txn_date": DAY, "amount_paise": 500,
                                                       "txn_ref": "NEXT", "as_of": AS_OF})
    assert r.status_code == 200 and refs(client) == {"GOOD", "NEXT"}


def test_a_profile_already_blocked_by_a_landed_row_recovers(db, run_id, tmp_path):
    """A row an older version landed: silver types it with the same parser, so it is rejected instead of crashing."""
    ingest_file(db, TEST_USER, write_csv(tmp_path / "a.csv", [txn("SLICE", "2026-03-05", "10", txn_ref="A"),
                                                              txn("SLICE", "2026-03-06", "10", txn_ref="B")]), run_id)
    db.execute("UPDATE bronze_transactions SET txn_date_raw = '9999-12-31' WHERE txn_ref_raw = 'B'")
    result = run_pipeline(db, TEST_USER, tmp_path, as_of=date(2026, 5, 1))
    assert result.status == "WARN" and (result.silver.loaded, result.silver.rejected) == (1, 1)
    assert db.execute("SELECT reason_code FROM silver_rejects").fetchall() == [("PARSE_ERROR",)]


@pytest.mark.parametrize("body, text", [
    ({"txn_date": "9999-12-31", "amount_paise": 500}, "outside 1970-01-01..2099-12-31"),
    ({"txn_date": DAY, "amount_paise": 10**12 + 1}, "above the limit"),
    ({"txn_date": DAY, "amount_paise": 500, "merchant": "a\x00b"}, "NUL byte"),
])
def test_a_manual_entry_bronze_would_quarantine_is_422_and_stores_nothing(client, body, text):
    start(client)
    r = client.post("/users/alice/transactions", json={"card_id": "C1", "as_of": AS_OF, **body})
    assert r.status_code == 422 and text in r.json()["detail"]
    assert inbox_names(client) == [] and not any(store_state(client).values())


# --- files: refused as a whole ----------------------------------------------------------------------------------------
OVERSIZED_FIELD = [buy("X", merchant="m" * 140_000)]  # above the csv module's field limit: csv.Error


def test_csv_error_becomes_a_file_error_and_writes_nothing(db, run_id, tmp_path):
    with pytest.raises(BronzeFileError, match="not a readable CSV file"):
        ingest_file(db, TEST_USER, write_csv(tmp_path / "x.csv", OVERSIZED_FIELD), run_id)
    assert not any(bronze_state(db).values())


def test_row_cap_default_env_and_bad_env(monkeypatch):
    monkeypatch.delenv(MAX_ROWS_ENV, raising=False)
    assert max_upload_rows() == DEFAULT_MAX_ROWS == 1000
    monkeypatch.setenv(MAX_ROWS_ENV, "5000")
    assert max_upload_rows() == 5000
    for bad in ("", "0", "-1", "lots", "9" * 5000):  # a typo never removes the cap
        monkeypatch.setenv(MAX_ROWS_ENV, bad)
        assert max_upload_rows() == DEFAULT_MAX_ROWS


def test_row_cap_counts_data_rows_and_spares_files_already_landed(db, run_id, tmp_path, monkeypatch):
    monkeypatch.setenv(MAX_ROWS_ENV, "3")
    rows = [txn("SLICE", "2026-03-05", str(n)) for n in range(1, 5)]
    at_cap = write_csv(tmp_path / "3.csv", rows[:3])
    at_cap.write_bytes(at_cap.read_bytes() + b"\r\n,,,,,,,,,,\r\n")  # blank lines are not rows
    assert ingest_file(db, TEST_USER, at_cap, run_id).rows_loaded == 3
    before = bronze_state(db)
    with pytest.raises(BronzeFileError, match="more than 3 rows"):
        ingest_file(db, TEST_USER, write_csv(tmp_path / "4.csv", rows), run_id)
    assert bronze_state(db) == before
    monkeypatch.setenv(MAX_ROWS_ENV, "1")  # lowering it later does not break rebuilds over the same inbox
    assert ingest_file(db, TEST_USER, at_cap, run_id).status == "SKIPPED_DUPLICATE_FILE"


@pytest.mark.parametrize("data, text", [
    (csv_bytes(OVERSIZED_FIELD), "not a readable CSV file"),
    (csv_bytes([buy(f"R{i}") for i in range(4)]), "more than 3 rows"),
    (b"card_id,txn_date\nC1,2026-01-10\n", "missing required columns"),
    (b"\xff\xfe\x00", "not valid UTF-8"),
    (b"", "empty file"),
])
def test_a_refused_file_is_422_and_stores_nothing(client, monkeypatch, data, text):
    monkeypatch.setenv(MAX_ROWS_ENV, "3")
    start(client)
    r = upload(client, "alice", data)
    assert r.status_code == 422 and text in r.json()["detail"]
    assert inbox_names(client) == [] and not any(store_state(client).values())


# --- a run that fails after bronze committed ----------------------------------------------------------------------------
@pytest.mark.parametrize("stage", ["build_silver", "build_gold", "run_dq"])
def test_failed_upload_leaves_no_trace_and_can_be_uploaded_again(client, monkeypatch, stage):
    start(client)
    assert upload(client, "alice", csv_bytes([buy("OLD"), buy("BAD", "nope")])).status_code == 200
    before, files = store_state(client), inbox_names(client)
    # overlaps the earlier file (OLD), adds a row and a bad row
    data = csv_bytes([buy("OLD"), buy("NEW"), buy("BAD2", "nope")])
    fail_once(monkeypatch, stage)
    r = upload(client, "alice", data)
    assert r.status_code == 500 and r.json()["status"] == "FAILED" and "boom" in r.json()["error"]

    after = store_state(client)
    log = after["bronze_ingestion_runs"]  # nothing about the failed file; the failed run and the rebuild each
    assert file_sha256(data) not in {x["file_hash"] for x in log}  # recorded their no-op over the earlier one
    assert [x["status"] for x in log if x not in before["bronze_ingestion_runs"]] == ["SKIPPED_DUPLICATE_FILE"] * 2
    for t in ("bronze_transactions", "bronze_quarantine", "ctl_file_ingest", "ctl_deleted_transactions"):
        assert after[t] == before[t], t  # the earlier file, its row_hash values and timestamps: untouched
    assert inbox_names(client) == files
    assert refs(client) == {"OLD"}  # silver/gold were rebuilt without the failed file
    assert client.get("/users/alice/runs/latest").json()["status"] in ("SUCCESS", "WARN")

    r = upload(client, "alice", data)  # the very same bytes are not mistaken for a known file
    ing = next(i for i in r.json()["ingest"] if i["status"] == "LOADED")
    assert (ing["rows_read"], ing["rows_loaded"], ing["rows_quarantined"], ing["rows_duplicate"]) == (3, 2, 1, 1)
    assert refs(client) == {"OLD", "NEW"}


def test_failed_manual_entry_leaves_no_trace(client, monkeypatch):
    start(client)
    fail_once(monkeypatch, "build_silver")
    body = {"card_id": "C1", "txn_date": DAY, "amount_paise": 500, "txn_ref": "M1", "as_of": AS_OF}
    assert client.post("/users/alice/transactions", json=body).status_code == 500
    assert inbox_names(client) == [] and not any(store_state(client).values())
    assert client.post("/users/alice/transactions", json=body).status_code == 200 and refs(client) == {"M1"}


def test_failed_restore_puts_the_tombstones_back(client, monkeypatch):
    start(client)
    data = csv_bytes([buy("A"), buy("B")])
    upload(client, "alice", data)
    txn_id = next(t["txn_id"] for t in client.get("/users/alice/silver/transactions").json()["data"]
                  if t["source_txn_ref"] == "B")
    assert client.delete(f"/users/alice/transactions/{txn_id}").status_code == 200
    before = store_state(client)

    def restore():
        return client.post("/users/alice/ingest/csv", files={"file": ("s.csv", data, "text/csv")},
                           data={"as_of": AS_OF, "restore_deleted": "true"})
    fail_once(monkeypatch, "build_gold")
    assert restore().status_code == 500
    after = store_state(client)
    for t in ("bronze_transactions", "ctl_file_ingest", "ctl_deleted_transactions"):
        assert after[t] == before[t], t  # B is still deleted, and still known as deleted
    assert len(inbox_names(client)) == 1 and refs(client) == {"A"}  # the file was there before: it stays
    assert restore().status_code == 200 and refs(client) == {"A", "B"}


def test_rollback_is_limited_to_one_file_of_one_run(db, run_id, tmp_path):
    a = write_csv(tmp_path / "a.csv", [txn("SLICE", "2026-03-05", "10"), txn("SLICE", "nope", "10")])
    b = write_csv(tmp_path / "b.csv", [txn("SLICE", "2026-03-05", "10"), txn("SLICE", "nope", "20")])
    ingest_file(db, TEST_USER, a, run_id)
    before = bronze_state(db)
    ingest_file(db, TEST_USER, b, run_id)  # same run, other file
    rollback_ingestion(db, TEST_USER, run_id, file_sha256(b.read_bytes()))
    assert bronze_state(db) == before
    rollback_ingestion(db, TEST_USER, start_run(db, TEST_USER), file_sha256(a.read_bytes()))  # other run: no-op
    assert bronze_state(db) == before


def test_rollback_keeps_the_first_landing_of_a_revived_file(db, run_id, tmp_path):
    f = write_csv(tmp_path / "a.csv", [txn("SLICE", "2026-03-05", "10"), txn("SLICE", "2026-03-06", "20")])
    ingest_file(db, TEST_USER, f, run_id)
    gone = db.execute("SELECT row_hash FROM bronze_transactions WHERE source_row_number = 2").fetchone()[0]
    remove_landed_rows(db, TEST_USER, gone, {
        "txn_id": "t", "card_id": "SLICE", "txn_type": "PURCHASE", "txn_date": date(2026, 3, 6), "amount_paise": 2000,
        "merchant_raw": None, "source_txn_ref": None, "is_emi_converted": False})
    before, tombstones = bronze_state(db), read_tombstones(db, TEST_USER)
    second = start_run(db, TEST_USER)
    assert ingest_file(db, TEST_USER, f, second, revive=True).rows_loaded == 1
    assert read_tombstones(db, TEST_USER) == []
    rollback_ingestion(db, TEST_USER, second, file_sha256(f.read_bytes()), tombstones)
    assert bronze_state(db) == before


def test_a_rollback_cut_off_halfway_does_not_hide_the_file(db, run_id, tmp_path):
    f = write_csv(tmp_path / "a.csv", [txn("SLICE", "2026-03-05", "10")])
    ingest_file(db, TEST_USER, f, run_id)
    hashes = snapshot(db, "bronze_transactions", "row_hash", drop=("run_id", "ingested_at"))
    for t in ("bronze_transactions", "bronze_ingestion_runs"):  # first transaction done, ctl_file_ingest left behind
        db.execute(f"DELETE FROM {t}")
    again = ingest_file(db, TEST_USER, f, start_run(db, TEST_USER))
    assert (again.status, again.rows_loaded) == ("LOADED", 1)
    assert snapshot(db, "bronze_transactions", "row_hash", drop=("run_id", "ingested_at")) == hashes


# --- GET /users/{id}/quarantine -----------------------------------------------------------------------------------------
def test_quarantine_read_is_user_scoped_filterable_and_read_only(client):
    start(client)
    start(client, "bob")
    assert client.get("/users/alice/quarantine").json()["data"] == []
    bad = [buy("X1", "nope"), buy("X2", amount="abc"), buy("X3", merchant="a\x00b")]
    upload(client, "alice", csv_bytes([buy("OK"), *bad]))
    upload(client, "bob", csv_bytes([buy("BOB", "nope")]))
    before = store_state(client)

    env = client.get("/users/alice/quarantine").json()
    assert env["user_id"] == "alice" and env["count"] == 3 and env["run"]["status"] == "WARN"
    assert [(x["source_row_number"], x["reason_code"]) for x in env["data"]] == [
        (2, "BAD_DATE"), (3, "BAD_AMOUNT"), (4, "BAD_TEXT")]
    assert [json.loads(x["raw_record"]) for x in env["data"]] == bad
    assert all(x["user_id"] == "alice" and x["reason_detail"] for x in env["data"])
    (bobs,) = client.get("/users/bob/quarantine").json()["data"]
    assert bobs["user_id"] == "bob" and "BOB" in bobs["raw_record"]

    def get(**params):
        return client.get("/users/alice/quarantine", params=params)
    assert [x["source_row_number"] for x in get(reason_code="BAD_AMOUNT").json()["data"]] == [3]
    assert [x["source_row_number"] for x in get(limit=1, offset=1).json()["data"]] == [3]
    assert get(limit=0).status_code == 422
    assert client.get("/users/nobody/quarantine").status_code == 404
    for method in ("post", "put", "delete"):
        assert getattr(client, method)("/users/alice/quarantine").status_code == 405
    assert store_state(client) == before
