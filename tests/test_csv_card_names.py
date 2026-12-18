"""A CSV row may name its card by the display name Setup shows instead of its ID: the upload route turns the name into
the card's ID before anything else looks at the row. Exercised with sampleTransactionsTesting.csv, whose 12 rows all
name the card F_AXIS (a card Setup stores under the generated ID f-axis)."""

from __future__ import annotations

import csv
import io
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from cc_engine.api import create_app

SAMPLE = Path(__file__).parent / "fixtures" / "sampleTransactionsTesting.csv"
AS_OF = "2026-12-31"
U = "/users/alice"


@pytest.fixture
def client(tmp_path):
    app = create_app(":memory:", inbox_dir=tmp_path / "inbox")
    with TestClient(app) as c:
        c.inbox = tmp_path / "inbox"
        assert c.post("/users", json={"user_id": "alice", "display_name": "Alice"}).status_code == 201
        yield c


def add_card(c, card_id: str, display_name: str) -> None:
    card = {"card_id": card_id, "display_name": display_name, "cycle_start_day": 1, "due_days_after_cycle_end": 20}
    assert c.post(f"{U}/cards", json=card).status_code == 201


def upload(c, data: bytes | str, name: str = "s.csv"):
    return c.post(f"{U}/ingest/csv", files={"file": (name, data if isinstance(data, bytes) else data.encode(), "text/csv")},
                  data={"as_of": AS_OF})


def silver(c) -> list[dict]:
    return c.get(f"{U}/silver/transactions?limit=100").json()["data"]


def rejects(c) -> str:
    """What the SILVER_REJECTS check of the latest run says ('ok' when nothing was rejected)."""
    return next(d["detail"] for d in c.get(f"{U}/runs/latest").json()["dq_results"] if d["check_name"] == "SILVER_REJECTS")


def one_row(card_cell: str) -> str:
    return f"card_id,txn_date,amount,txn_type,merchant\n{card_cell},2026-12-01,100,PURCHASE,SHOP\n"


def stored(c) -> list[Path]:
    return sorted(c.inbox.rglob("*.csv"))


# --- the file the user tried ---------------------------------------------------------------------------
def test_the_sample_csv_imports_when_its_rows_name_the_card_by_display_name(client):
    add_card(client, "f-axis", "F_AXIS")
    res = upload(client, SAMPLE.read_bytes(), SAMPLE.name)
    assert res.status_code == 200, res.text
    rows = silver(client)
    assert len(rows) == 12
    assert {r["card_id"] for r in rows} == {"f-axis"}
    assert sum(r["amount_paise"] for r in rows) == 2_159_400
    assert {r["txn_mcc_code"] for r in rows} == {"5999"} and {r["txn_type"] for r in rows} == {"PURCHASE"}
    assert rejects(client) == "ok"  # nothing reported as an unknown card


def test_before_the_fix_every_row_was_dropped_as_an_unknown_card(client):
    """The same file against a card Setup shows under another name: nothing matches, as before."""
    add_card(client, "f-axis", "Some Other Card")
    assert upload(client, SAMPLE.read_bytes(), SAMPLE.name).status_code == 200
    assert silver(client) == [] and rejects(client) == "UNKNOWN_CARD=12"


def test_the_stored_file_carries_the_id_and_nothing_else_changed(client):
    add_card(client, "f-axis", "F_AXIS")
    upload(client, SAMPLE.read_bytes(), SAMPLE.name)
    [path] = stored(client)
    got = list(csv.reader(io.StringIO(path.read_text(encoding="utf-8"), newline="")))
    want = list(csv.reader(io.StringIO(SAMPLE.read_text(encoding="utf-8"), newline="")))
    assert got[0] == want[0] and len(got) == len(want) == 13
    at = want[0].index("card_id")
    assert [r[at] for r in got[1:]] == ["f-axis"] * 12
    assert [[c for i, c in enumerate(r) if i != at] for r in got] == [[c for i, c in enumerate(r) if i != at] for r in want]


# --- how a card may be named ---------------------------------------------------------------------------
@pytest.mark.parametrize("cell", ["F_AXIS", " F_AXIS ", "f_axis", "F_Axis", "f-axis", "F-AXIS"])
def test_a_card_may_be_named_by_id_or_display_name_in_any_case_and_padding(client, cell):
    add_card(client, "f-axis", "F_AXIS")
    assert upload(client, one_row(cell)).status_code == 200
    assert [r["card_id"] for r in silver(client)] == ["f-axis"]
    assert rejects(client) == "ok"


def test_spaces_inside_a_name_are_collapsed(client):
    add_card(client, "slice", "Slice  Super Card")
    assert upload(client, one_row('"  slice super   CARD "')).status_code == 200
    assert [r["card_id"] for r in silver(client)] == ["slice"]


def test_an_exact_id_wins_over_another_cards_display_name(client):
    add_card(client, "x", "y")
    add_card(client, "y", "z")
    assert upload(client, one_row("y")).status_code == 200
    assert [r["card_id"] for r in silver(client)] == ["y"]


def test_a_card_that_does_not_exist_is_still_reported_not_guessed(client):
    add_card(client, "f-axis", "F_AXIS")
    assert upload(client, one_row("F_AXI")).status_code == 200
    assert silver(client) == [] and rejects(client) == "UNKNOWN_CARD=1"


def test_a_name_that_fits_two_cards_is_left_alone(client):
    add_card(client, "a", "Twin")
    add_card(client, "b", "TWIN")
    assert upload(client, one_row("Twin")).status_code == 200
    assert silver(client) == [] and rejects(client) == "UNKNOWN_CARD=1"


# --- everything downstream sees the ID ----------------------------------------------------------------
def test_naming_the_card_by_name_or_by_id_is_the_same_import(client):
    add_card(client, "f-axis", "F_AXIS")
    assert upload(client, SAMPLE.read_bytes(), "by-name.csv").status_code == 200
    by_id = SAMPLE.read_text(encoding="utf-8").replace("F_AXIS", "f-axis")
    assert upload(client, by_id, "by-id.csv").status_code == 200
    assert len(silver(client)) == 12  # the same rows again add nothing


def test_a_file_that_needs_no_rewriting_is_stored_byte_for_byte(client):
    add_card(client, "f-axis", "F_AXIS")
    data = SAMPLE.read_text(encoding="utf-8").replace("F_AXIS", "f-axis").encode()
    assert upload(client, data).status_code == 200
    [path] = stored(client)
    assert path.read_bytes() == data


def test_refund_checks_see_the_card_id_even_when_the_file_names_it(client):
    add_card(client, "f-axis", "F_AXIS")
    rows = ("card_id,txn_date,amount,txn_type,txn_ref,ref_txn_id\n"
            "F_AXIS,2026-12-01,100,PURCHASE,P1,\n"
            "F_AXIS,2026-12-02,500,REFUND,R1,P1\n")
    res = upload(client, rows)
    assert res.status_code == 422 and "still refundable" in str(res.json()["detail"])
    assert silver(client) == []  # nothing stored
