"""Transaction history order: by date, and within a date the entry that landed last comes first (LIFO).
An import's last row counts as the newest; rebuilds and re-imports never reshuffle."""
from __future__ import annotations

from conftest import txn
from test_api import AS_OF, card_body, csv_bytes, mk_user, setup_card, upload  # noqa: F401  (client fixture below)
from test_api import client  # noqa: F401


def _add(client, ref: str, date: str = "2026-01-10", amount: int = 10_000):
    r = client.post("/users/alice/transactions", json={"card_id": "C1", "txn_date": date, "merchant": "Shop",
                                                      "amount_paise": amount, "txn_ref": ref, "as_of": AS_OF})
    assert r.status_code == 200, r.text
    return (r.json().get("transaction") or {}).get("txn_id")


def _refs(client, **params) -> list[str]:
    rows = client.get("/users/alice/silver/transactions", params={"limit": 1000, **params}).json()["data"]
    return [t["source_txn_ref"] for t in rows]


def _start(client):
    mk_user(client)
    setup_card(client)


def test_same_day_manual_adds_come_back_newest_first(client):
    _start(client)
    for ref in ("A", "B", "C", "D", "E", "F"):  # insertion order is the only difference between them
        _add(client, ref)
    assert _refs(client) == ["F", "E", "D", "C", "B", "A"]


def test_date_still_wins_over_landing_order(client):
    _start(client)
    _add(client, "OLD_DAY_LAST", "2026-01-05")
    _add(client, "NEW_DAY_FIRST", "2026-01-12")
    _add(client, "MID", "2026-01-08")
    assert _refs(client) == ["NEW_DAY_FIRST", "MID", "OLD_DAY_LAST"]


def test_rows_carry_when_and_where_they_landed(client):
    _start(client)
    _add(client, "A")
    _add(client, "B")
    a, b = sorted(client.get("/users/alice/silver/transactions").json()["data"], key=lambda t: t["source_txn_ref"])
    assert a["landed_at"] < b["landed_at"]  # fixed-width UTC text, sorts as time
    assert len(a["landed_at"]) == len("2026-01-01 00:00:00.000000") and a["landed_row"] == 1


def test_import_last_row_is_newest_within_a_date(client):
    _start(client)
    rows = [txn("C1", "2026-01-10", "10.00", txn_ref=f"R{i}", merchant="Shop") for i in range(1, 6)]
    assert upload(client, "alice", csv_bytes(rows)).status_code == 200
    assert _refs(client) == ["R5", "R4", "R3", "R2", "R1"]  # one file = one timestamp: the file's row order decides
    first, last = (client.get("/users/alice/silver/transactions").json()["data"][i] for i in (-1, 0))
    assert first["landed_at"] == last["landed_at"] and (first["landed_row"], last["landed_row"]) == (1, 5)


def test_a_later_manual_add_beats_an_earlier_import_on_the_same_day(client):
    _start(client)
    upload(client, "alice", csv_bytes([txn("C1", "2026-01-10", "10.00", txn_ref=f"R{i}", merchant="Shop") for i in (1, 2)]))
    _add(client, "MANUAL")
    assert _refs(client) == ["MANUAL", "R2", "R1"]


def test_reimporting_the_same_rows_does_not_reshuffle(client):
    _start(client)
    data = csv_bytes([txn("C1", "2026-01-10", "10.00", txn_ref=f"R{i}", merchant="Shop") for i in (1, 2, 3)])
    upload(client, "alice", data)
    _add(client, "MANUAL")
    before = _refs(client)
    upload(client, "alice", data)  # the same bytes: a recorded no-op
    upload(client, "alice", data, name="again.csv")
    assert _refs(client) == before == ["MANUAL", "R3", "R2", "R1"]


def test_a_rebuild_keeps_the_order(client):
    _start(client)
    for ref in ("A", "B", "C"):
        _add(client, ref)
    before = client.get("/users/alice/silver/transactions").json()["data"]
    assert client.post("/users/alice/pipeline/catch-up").status_code == 200
    _add(client, "D", "2026-01-02")  # another write rebuilds everything again
    after = client.get("/users/alice/silver/transactions").json()["data"]
    assert [t["source_txn_ref"] for t in after if t["txn_date"] == "2026-01-10"] == ["C", "B", "A"]
    assert {t["txn_id"]: (t["landed_at"], t["landed_row"]) for t in before} == \
        {t["txn_id"]: (t["landed_at"], t["landed_row"]) for t in after if t["source_txn_ref"] != "D"}


def test_a_restored_import_row_lands_again_and_is_the_newest_of_its_date(client):
    _start(client)
    data = csv_bytes([txn("C1", "2026-01-10", "10.00", txn_ref=f"R{i}", merchant="Shop") for i in (1, 2, 3)])
    upload(client, "alice", data)
    rows = client.get("/users/alice/silver/transactions").json()["data"]
    r1 = next(t["txn_id"] for t in rows if t["source_txn_ref"] == "R1")
    assert client.delete(f"/users/alice/transactions/{r1}").status_code == 200
    assert _refs(client) == ["R3", "R2"]
    r = client.post("/users/alice/ingest/csv", files={"file": ("stmt.csv", data, "text/csv")},
                    data={"as_of": AS_OF, "restore_deleted": "true"})
    assert r.status_code == 200
    assert _refs(client) == ["R1", "R3", "R2"]  # it landed again, so it is the newest; the others did not move


def test_paging_cuts_one_stable_order(client):
    _start(client)
    for ref in ("A", "B", "C", "D"):
        _add(client, ref)
    page = lambda off: [t["source_txn_ref"] for t in client.get(  # noqa: E731
        "/users/alice/silver/transactions", params={"limit": 2, "offset": off}).json()["data"]]
    assert page(0) + page(2) == ["D", "C", "B", "A"]
