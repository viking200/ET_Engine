"""Cycle settlement: ordered walk, Paid / Partially Paid / Unpaid, negative-balance credit rollover, credit limit."""

from __future__ import annotations

import csv
import io
from datetime import date

import duckdb
import pytest
from fastapi.testclient import TestClient

from cc_engine.api import create_app
from cc_engine.config_loader import init_schema, load_user_config, read_config, register_user, save_config, \
    stale_derived_tables
from cc_engine.settlement import (
    CycleTotals, PaymentEvent, available_credit, cycle_status, payment_status, settle,
)

from conftest import CSV_HEADER, FIXTURES_DIR, SQL_DIR, TEST_USER, build_all, fetch_dicts, txn

D = date.fromisoformat


# --- pure rules -----------------------------------------------------------------------------------
@pytest.mark.parametrize("net_due, paid, expected", [
    (0, 110_000, "PAID"),               # exact full payment
    (-40_000, 0, "PAID"),               # credit balance (refund after the bill was paid)
    (0, 0, "PAID"),                     # nothing billed
    (1, 109_999, "PARTIALLY_PAID"),     # one paisa short
    (109_999, 1, "PARTIALLY_PAID"),     # one paisa paid
    (110_000, 0, "UNPAID"),             # nothing paid
    (60_000, 0, "UNPAID"),              # carried credit reduced it, but no payment was made
])
def test_payment_status_rule(net_due, paid, expected):
    assert payment_status(net_due, paid) == expected


def test_payment_status_rejects_negative_payment():
    with pytest.raises(ValueError):
        payment_status(10, -1)


@pytest.mark.parametrize("limit, outstanding, expected", [
    (None, 50_000, None),
    (10_000_000, 2_500_000, 7_500_000),
    (10_000_000, -40_000, 10_000_000),  # a credit balance never lifts available credit above the limit
    (10_000_000, 0, 10_000_000),
    (10_000_000, 10_500_000, -500_000),  # over limit
])
def test_available_credit_is_clamped_at_the_limit(limit, outstanding, expected):
    assert available_credit(limit, outstanding) == expected


def _cyc(cycle, billed, refunds=0, last_refund=None, card="C"):
    return CycleTotals(card, cycle, billed, refunds, D(last_refund) if last_refund else None)


def _pay(d, amount, eid, card="C"):
    return PaymentEvent(card, eid, D(d), amount)


def test_settle_rolls_surplus_credit_forward_to_later_cycles():
    # March 1000 paid on Apr 5; Apr: 400 refund of a March purchase, nothing billed; May 1000 billed.
    s, unapplied = settle([_cyc("2026-03", 100_000), _cyc("2026-04", 0, 40_000, "2026-04-10"), _cyc("2026-05", 100_000)],
                          [_pay("2026-04-05", 100_000, "P1")])
    m, a, y = s[("C", "2026-03")], s[("C", "2026-04")], s[("C", "2026-05")]
    assert (m.payments_applied_paise, m.credit_applied_paise, m.net_due_paise, m.payment_status) == (100_000, 0, 0, "PAID")
    assert (a.net_due_paise, a.payment_status) == (-40_000, "PAID")
    assert (y.credit_applied_paise, y.payments_applied_paise, y.net_due_paise, y.payment_status) == (40_000, 0, 60_000, "UNPAID")
    assert unapplied == {"C": 0}


def test_settle_event_order_decides_payment_vs_credit_split():
    cycles = [_cyc("2026-03", 100_000), _cyc("2026-04", 0, 30_000, "2026-04-10"), _cyc("2026-05", 50_000)]
    early, _ = settle(cycles, [_pay("2026-04-05", 100_000, "P")])   # payment first -> credit rolls to May
    late, _ = settle(cycles, [_pay("2026-04-15", 100_000, "P")])    # credit first -> payment overflows to May
    assert (early[("C", "2026-03")].credit_applied_paise, early[("C", "2026-05")].payment_status) == (0, "UNPAID")
    assert (late[("C", "2026-03")].credit_applied_paise, late[("C", "2026-03")].payments_applied_paise) == (30_000, 70_000)
    assert (late[("C", "2026-05")].payments_applied_paise, late[("C", "2026-05")].payment_status) == (30_000, "PARTIALLY_PAID")
    # same day: refund credit (rank 1) before payment (rank 2); equal rank: event id ASC
    same, _ = settle(cycles, [_pay("2026-04-10", 100_000, "P")])
    assert same[("C", "2026-03")].credit_applied_paise == 30_000
    ids, _ = settle([_cyc("2026-03", 100_000)], [_pay("2026-04-01", 60_000, "B"), _pay("2026-04-01", 60_000, "A")])
    assert ids[("C", "2026-03")].payments_applied_paise == 100_000


def test_settle_is_independent_of_input_order_and_keeps_overpayment_as_card_credit():
    cycles = [_cyc("2026-03", 110_000), _cyc("2026-04", 20_000), _cyc("2026-02", 0, 5_000, "2026-02-20")]
    pays = [_pay("2026-04-12", 70_000, "P2"), _pay("2026-04-05", 40_000, "P1"), _pay("2026-05-03", 30_000, "P3")]
    a, ua = settle(cycles, pays)
    b, ub = settle(list(reversed(cycles)), list(reversed(pays)))
    assert {k: vars(v) for k, v in a.items()} == {k: vars(v) for k, v in b.items()} and ua == ub == {"C": 15_000}
    assert all(v.payment_status == "PAID" for v in a.values())


def test_settle_rejects_float_or_negative_amounts():
    with pytest.raises(ValueError):
        settle([_cyc("2026-03", 100.0)], [])  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        settle([_cyc("2026-03", 100)], [_pay("2026-04-01", -1, "P")])


def test_cycle_status_follows_payment_status_once_billed():
    s, _ = settle([_cyc("2026-03", 100_000)], [_pay("2026-04-05", 40_000, "P")])
    st = s[("C", "2026-03")]
    assert cycle_status(st, D("2026-03-31"), D("2026-03-31")) == "OPEN"
    assert cycle_status(st, D("2026-04-10"), D("2026-03-31")) == "PARTIAL"


# --- pipeline -> gold ------------------------------------------------------------------------------
def _gold(con, card="SLICE"):
    return {r["billing_cycle"]: r for r in fetch_dicts(
        con, "SELECT * FROM gold_cycle_summary WHERE user_id = ? AND card_id = ? ORDER BY billing_cycle",
        [TEST_USER, card])}


# SLICE: calendar-month cycles. March statement = 1,000 purchase + 100 fee = 110000 paise.
MARCH = [txn("SLICE", "2026-03-05", "1000", merchant="AMAZON", txn_ref="P1"),
         txn("SLICE", "2026-03-20", "100", "FEE", txn_ref="F1")]


@pytest.mark.parametrize("paid, expected, applied", [
    (None, "UNPAID", 0),
    ("0.01", "PARTIALLY_PAID", 1),
    ("1099.99", "PARTIALLY_PAID", 109_999),
    ("1100", "PAID", 110_000),
    ("1500", "PAID", 110_000),  # overpayment: the extra stays card credit (negative closing balance)
])
def test_gold_status_for_zero_partial_exact_and_over_payment(db, tmp_path, paid, expected, applied):
    rows = MARCH + ([txn("SLICE", "2026-04-05", paid, "PAYMENT", txn_ref="PAY")] if paid else [])
    build_all(db, tmp_path, rows, as_of="2026-04-20")
    march = _gold(db)["2026-03"]
    assert march["cycle_status"] != "OPEN" and march["as_of_date"] == D("2026-04-20")
    assert (march["billed_paise"], march["payments_applied_paise"], march["net_due_paise"], march["outstanding_paise"],
            march["payment_status"]) == (110_000, applied, 110_000 - applied, 110_000 - applied, expected)
    if paid == "1500":
        assert _gold(db)["2026-04"]["closing_balance_paise"] == -40_000


def test_negative_balance_after_post_bill_refund_rolls_credit_forward(db, tmp_path):
    rows = [
        txn("SLICE", "2026-03-05", "1000", merchant="AMAZON", txn_ref="P1"),
        txn("SLICE", "2026-04-05", "1000", "PAYMENT", txn_ref="PAY1"),             # March paid in full
        txn("SLICE", "2026-04-10", "400", "REFUND", ref_txn_id="P1", txn_ref="R1"),  # post-bill refund
        txn("SLICE", "2026-05-08", "1000", merchant="AMAZON", txn_ref="P2"),
    ]
    build_all(db, tmp_path, rows, as_of="2026-06-10")
    g = _gold(db)
    got = {k: (r["payment_status"], r["net_due_paise"], r["credit_applied_paise"], r["payments_applied_paise"])
           for k, r in g.items()}
    assert got == {"2026-03": ("PAID", 0, 0, 100_000),
                   "2026-04": ("PAID", -40_000, 0, 0),          # negative: credit carried forward
                   "2026-05": ("UNPAID", 60_000, 40_000, 0)}    # credit offsets May; no payment yet
    assert g["2026-04"]["closing_balance_paise"] == -40_000 and g["2026-05"]["closing_balance_paise"] == 60_000
    assert g["2026-03"]["cycle_status"] == "CLEARED" and g["2026-05"]["cycle_status"] == "BILLED"
    for r in g.values():  # SQL status mirrors the Python rule
        assert r["payment_status"] == payment_status(r["net_due_paise"], r["payments_applied_paise"])


def test_backdated_payment_lands_in_chronological_position_on_rebuild(db, tmp_path):
    base = [txn("SLICE", "2026-03-05", "1000", merchant="AMAZON", txn_ref="P1"),
            txn("SLICE", "2026-04-10", "300", "REFUND", ref_txn_id="P1", txn_ref="R1"),
            txn("SLICE", "2026-05-08", "500", merchant="AMAZON", txn_ref="P2")]
    late_pay = txn("SLICE", "2026-04-05", "1000", "PAYMENT", txn_ref="PAY")  # recorded later, dated before the refund
    build_all(db, tmp_path, base, as_of="2026-06-10")
    build_all(db, tmp_path, [late_pay], as_of="2026-06-10", name="backdated.csv")
    incremental = {k: (r["payments_applied_paise"], r["credit_applied_paise"], r["payment_status"])
                   for k, r in _gold(db).items()}
    # payment (Apr 5) settles March before the refund credit (Apr 10) exists -> credit rolls to May
    assert incremental["2026-03"] == (100_000, 0, "PAID")
    assert incremental["2026-05"] == (0, 30_000, "UNPAID")

    fresh = duckdb.connect(":memory:")
    init_schema(fresh, SQL_DIR)
    register_user(fresh, TEST_USER, "Test User")
    save_config(fresh, load_user_config(TEST_USER, FIXTURES_DIR, strict_labels=True))
    build_all(fresh, tmp_path, [late_pay, *reversed(base)], as_of="2026-06-10", name="oneshot.csv")
    assert {k: (r["payments_applied_paise"], r["credit_applied_paise"], r["payment_status"])
            for k, r in _gold(fresh).items()} == incremental
    fresh.close()


def test_payment_status_is_deterministic_across_rebuilds(db, tmp_path):
    rows = MARCH + [txn("SLICE", "2026-04-05", "600", "PAYMENT", txn_ref="PAY")]
    build_all(db, tmp_path, rows, as_of="2026-04-20")
    first = [{k: v for k, v in r.items() if k != "run_id"} for r in _gold(db).values()]
    build_all(db, tmp_path, rows, as_of="2026-04-20", name="again.csv")
    assert [{k: v for k, v in r.items() if k != "run_id"} for r in _gold(db).values()] == first


def test_gold_rejects_a_payment_status_that_contradicts_the_amounts(db, tmp_path):
    build_all(db, tmp_path, MARCH, as_of="2026-04-20")
    with pytest.raises(duckdb.ConstraintException):
        db.execute("UPDATE gold_cycle_summary SET payment_status = 'PAID' WHERE billing_cycle = '2026-03'")


# --- API --------------------------------------------------------------------------------------------
@pytest.fixture
def client(tmp_path):
    app = create_app(":memory:", sql_dir=SQL_DIR, inbox_dir=tmp_path / "inbox")
    with TestClient(app) as c:
        yield c


def _csv(rows):
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(CSV_HEADER)
    w.writerows(rows)
    return out.getvalue().encode()


CARD = {"card_id": "C1", "display_name": "My Card", "cycle_start_day": 1, "due_days_after_cycle_end": 15,
        "credit_limit_paise": 10_000_000, "emi": {"interest_rate_bps_annual": 0, "allowed_tenures_months": [3]}}


def _upload(c, rows, as_of, name="s.csv"):
    r = c.post("/users/alice/ingest/csv", files={"file": (name, _csv(rows), "text/csv")}, data={"as_of": as_of})
    assert r.status_code == 200 and r.json()["status"] in ("SUCCESS", "WARN"), r.text


def test_api_cycle_summary_statuses_available_credit_and_no_future_cycles(client):
    assert client.post("/users", json={"user_id": "alice", "display_name": "Alice"}).status_code == 201
    assert client.post("/users/alice/cards", json=CARD).status_code == 201
    assert client.get("/users/alice/cards/C1").json()["credit_limit_paise"] == 10_000_000
    _upload(client, [
        txn("C1", "2026-01-10", "1000", merchant="SHOP", txn_ref="J"),      # Jan 100000
        txn("C1", "2026-02-10", "500", merchant="SHOP", txn_ref="F"),       # Feb 50000
        txn("C1", "2026-03-10", "300", merchant="SHOP", txn_ref="M"),       # Mar 30000 + EMI installment 1
        txn("C1", "2026-03-15", "900", merchant="SHOP", txn_ref="E", emi="Y", tenure="3"),
        txn("C1", "2026-04-05", "200", merchant="SHOP", txn_ref="A"),       # Apr: open cycle
        txn("C1", "2026-02-12", "1000", "PAYMENT", txn_ref="PAY1"),          # Jan exactly paid
        txn("C1", "2026-03-12", "200", "PAYMENT", txn_ref="PAY2"),           # Feb part-paid (20000 of 50000)
    ], "2026-04-10")
    data = client.get("/users/alice/gold/cycle-summary").json()["data"]
    by = {d["billing_cycle"]: d for d in data}
    assert {k: d["payment_status"] for k, d in by.items()} == {
        "2026-01": "PAID", "2026-02": "PARTIALLY_PAID", "2026-03": "UNPAID", "2026-04": "UNPAID"}
    assert (by["2026-02"]["billed_paise"], by["2026-02"]["payments_applied_paise"], by["2026-02"]["net_due_paise"]) == (
        50_000, 20_000, 30_000)
    assert by["2026-04"]["cycle_status"] == "OPEN" and by["2026-04"]["as_of_date"] == "2026-04-10"
    # available = limit - (closing + EMI principal not billed yet)
    apr = by["2026-04"]
    assert apr["available_credit_paise"] == 10_000_000 - (apr["closing_balance_paise"] + apr["emi_outstanding_principal_paise"])
    # time-aware EMI: installment 3 posts on 2026-05-01 -> no May cycle yet; nothing starts after as_of
    assert all(d["cycle_start_date"] <= d["as_of_date"] for d in data) and "2026-05" not in by
    for status, cycles in (("PAID", ["2026-01"]), ("PARTIALLY_PAID", ["2026-02"]), ("UNPAID", ["2026-03", "2026-04"])):
        got = client.get("/users/alice/gold/cycle-summary", params={"payment_status": status}).json()["data"]
        assert [d["billing_cycle"] for d in got] == cycles
    assert client.get("/users/alice/gold/cycle-summary", params={"payment_status": "CLEARED"}).status_code == 422

    r = client.post("/users/alice/cycles/C1/2026-03/clear", json={"payment_date": "2026-04-10", "as_of": "2026-04-10"})
    assert r.status_code == 200, r.text
    by = {d["billing_cycle"]: d["payment_status"] for d in client.get("/users/alice/gold/cycle-summary").json()["data"]}
    assert by == {"2026-01": "PAID", "2026-02": "PAID", "2026-03": "PAID", "2026-04": "UNPAID"}


def _summary(c, uid):
    return {d["billing_cycle"]: d for d in c.get(f"/users/{uid}/gold/cycle-summary").json()["data"]}


def _payments(c, uid):
    return sorted(d["amount_paise"] for d in c.get(f"/users/{uid}/silver/transactions",
                                                    params={"txn_type": "PAYMENT"}).json()["data"])


def test_mark_cleared_settles_a_billed_cycle_in_one_payment(client):
    """Overview "Mark cleared": a billed unpaid statement is settled with exactly its remaining balance; the open
    cycle stays open and is not part of Amount due."""
    assert client.post("/users", json={"user_id": "alice", "display_name": "Alice"}).status_code == 201
    assert client.post("/users/alice/cards", json=CARD).status_code == 201
    _upload(client, [txn("C1", "2026-02-10", "500", merchant="SHOP", txn_ref="F"),
                     txn("C1", "2026-02-20", "120.50", merchant="SHOP", txn_ref="F2"),
                     txn("C1", "2026-03-04", "200", merchant="SHOP", txn_ref="M"),        # open March cycle
                     txn("C1", "2026-03-05", "100", "PAYMENT", txn_ref="PAY1")], "2026-03-10")
    by = _summary(client, "alice")
    feb, mar = by["2026-02"], by["2026-03"]
    assert (feb["cycle_status"], feb["payment_status"], feb["outstanding_paise"]) == ("PARTIAL", "PARTIALLY_PAID", 52_050)
    assert mar["cycle_status"] == "OPEN"
    assert mar["amount_due_paise"] == 52_050           # Amount due = billed statements only, not the open cycle

    r = client.post("/users/alice/cycles/C1/2026-02/clear", json={"payment_date": "2026-03-10", "as_of": "2026-03-10"})
    assert r.status_code == 200, r.text
    assert (r.json()["already_cleared"], r.json()["paid_paise"]) == (False, 52_050)
    assert _payments(client, "alice") == [10_000, 52_050]  # one exact settlement payment in the ledger
    by = _summary(client, "alice")
    assert (by["2026-02"]["cycle_status"], by["2026-02"]["payment_status"], by["2026-02"]["outstanding_paise"]) == (
        "CLEARED", "PAID", 0)
    assert (by["2026-03"]["cycle_status"], by["2026-03"]["amount_due_paise"]) == ("OPEN", 0)

    # already paid: nothing recorded again
    r = client.post("/users/alice/cycles/C1/2026-02/clear", json={"as_of": "2026-03-10"})
    assert r.status_code == 200 and r.json()["already_cleared"] is True
    assert _payments(client, "alice") == [10_000, 52_050]


def test_mark_cleared_refuses_the_open_cycle_and_amount_due_ignores_it(client):
    assert client.post("/users", json={"user_id": "bob", "display_name": "Bob"}).status_code == 201
    assert client.post("/users/bob/cards", json=CARD).status_code == 201
    r = client.post("/users/bob/ingest/csv", files={"file": ("s.csv", _csv([txn("C1", "2026-03-04", "200", merchant="SHOP",
                                                                                 txn_ref="M")]), "text/csv")},
                    data={"as_of": "2026-03-10"})
    assert r.status_code == 200, r.text
    mar = _summary(client, "bob")["2026-03"]
    # activity in an unbilled cycle: not due yet, so Amount due is 0 and the cycle reads as open, not as a due bill
    assert (mar["cycle_status"], mar["amount_due_paise"], mar["closing_balance_paise"]) == ("OPEN", 0, 20_000)
    r = client.post("/users/bob/cycles/C1/2026-03/clear", json={"as_of": "2026-03-10"})
    assert r.status_code == 409
    assert _payments(client, "bob") == []


def test_mark_cleared_on_a_credit_surplus_records_nothing(client):
    assert client.post("/users", json={"user_id": "cara", "display_name": "Cara"}).status_code == 201
    assert client.post("/users/cara/cards", json=CARD).status_code == 201
    r = client.post("/users/cara/ingest/csv", files={"file": ("s.csv", _csv([
        txn("C1", "2026-02-10", "100", merchant="SHOP", txn_ref="F"),
        txn("C1", "2026-03-02", "300", "PAYMENT", txn_ref="PAY")]), "text/csv")}, data={"as_of": "2026-03-10"})
    assert r.status_code == 200, r.text
    by = _summary(client, "cara")
    assert by["2026-02"]["outstanding_paise"] == 0 and by["2026-03"]["amount_due_paise"] == -20_000
    r = client.post("/users/cara/cycles/C1/2026-02/clear", json={"as_of": "2026-03-10"})
    assert r.status_code == 200 and r.json()["already_cleared"] is True
    assert _payments(client, "cara") == [30_000]


def test_api_credit_balance_keeps_available_credit_at_the_limit(client):
    assert client.post("/users", json={"user_id": "alice", "display_name": "Alice"}).status_code == 201
    assert client.post("/users/alice/cards", json={**CARD, "credit_limit_paise": 500_000}).status_code == 201
    _upload(client, [txn("C1", "2026-03-05", "1000", merchant="SHOP", txn_ref="P1"),
                     txn("C1", "2026-04-05", "1000", "PAYMENT", txn_ref="PAY"),
                     txn("C1", "2026-04-10", "400", "REFUND", ref_txn_id="P1", txn_ref="R1")], "2026-05-10")
    by = {d["billing_cycle"]: d for d in client.get("/users/alice/gold/cycle-summary").json()["data"]}
    assert (by["2026-04"]["net_due_paise"], by["2026-04"]["payment_status"], by["2026-04"]["closing_balance_paise"]) == (
        -40_000, "PAID", -40_000)
    assert by["2026-04"]["available_credit_paise"] == 500_000      # not 540000: clamped at the limit
    assert by["2026-03"]["available_credit_paise"] == 400_000
    # no limit -> no available credit reported
    body = client.get("/users/alice/cards/C1").json()
    body.pop("user_id", None)
    assert client.put("/users/alice/cards/C1", json={**body, "credit_limit_paise": None}).status_code == 200
    assert all(d["available_credit_paise"] is None for d in client.get("/users/alice/gold/cycle-summary").json()["data"])
    assert client.put("/users/alice/cards/C1", json={**body, "credit_limit_paise": 0}).status_code == 422


def test_rows_reconcile_with_statement_after_post_bill_refund_and_extra_payment(client):
    """1A/1B: March paid in full, then a post-bill refund and an extra payment in April -> -₹5,799.00 everywhere."""
    from cc_engine.settlement import amount_due
    assert client.post("/users", json={"user_id": "alice", "display_name": "Alice"}).status_code == 201
    assert client.post("/users/alice/cards", json={**CARD, "credit_limit_paise": 20_000_000}).status_code == 201
    assert client.post("/users/alice/reward-rules", json={"rule_id": "R", "card_id": "C1", "rule_name": "Base",
                                                          "match_type": "DEFAULT", "reward_rate_bps": 100}).status_code == 201
    _upload(client, [
        txn("C1", "2026-03-05", "1000", merchant="SHOP", txn_ref="P1"),
        txn("C1", "2026-04-05", "1000", "PAYMENT", txn_ref="PAY1"),               # March paid in full
        txn("C1", "2026-04-10", "400", "REFUND", ref_txn_id="P1", txn_ref="R1"),  # post-bill refund
        txn("C1", "2026-04-15", "5399", "PAYMENT", txn_ref="PAY2"),               # additional payment
    ], "2026-05-10")
    rows = client.get("/users/alice/gold/cycle-summary").json()["data"]
    by = {d["billing_cycle"]: d for d in rows}
    for d in rows:  # the row figures are the statement figures, in integer paise
        assert d["billed_paise"] == d["purchases_paise"] + d["emi_installments_paise"] + d["fees_paise"]
        assert d["closing_balance_paise"] == (d["opening_balance_paise"] + d["billed_paise"] - d["refunds_paise"]
                                              - d["payments_paise"])
    apr = by["2026-04"]
    assert (apr["opening_balance_paise"], apr["billed_paise"], apr["refunds_paise"], apr["payments_paise"],
            apr["closing_balance_paise"]) == (100_000, 0, 40_000, 639_900, -579_900)
    assert by["2026-03"]["payment_status"] == "PAID" and apr["payment_status"] == "PAID"
    assert apr["amount_due_paise"] == -579_900 == amount_due(apr["closing_balance_paise"], 0)
    assert by["2026-03"]["amount_due_paise"] == 0                 # paid by the as-of date
    assert apr["available_credit_paise"] == 20_000_000            # surplus never lifts the limit
    # clawback: the refund reverses 1% of 400 in April, booked as a clawback (not an unexplained negative)
    assert (apr["rewards_earned_paise"], apr["rewards_clawed_back_paise"], apr["net_rewards_paise"],
            apr["reward_units_clawed_back"]) == (0, 400, -400, 400)
    assert (by["2026-03"]["rewards_earned_paise"], by["2026-03"]["rewards_clawed_back_paise"]) == (1_000, 0)


def test_amount_due_sums_generated_statements_and_ignores_the_open_cycle(db, tmp_path):
    rows = MARCH + [txn("SLICE", "2026-04-05", "600", "PAYMENT", txn_ref="PAY"),
                    txn("SLICE", "2026-04-08", "200", merchant="AMAZON", txn_ref="P2"),   # April: open
                    txn("SLICE", "2026-04-30", "50", merchant="AMAZON", txn_ref="FUT")]   # posts after as_of
    build_all(db, tmp_path, rows, as_of="2026-04-20")
    g = _gold(db)
    assert g["2026-03"]["amount_due_paise"] == 50_000             # 110000 - 60000
    assert g["2026-04"]["amount_due_paise"] == 50_000             # April is still open: not due yet
    # time-aware: the 30 Apr purchase is not in the statement or the settlement until it posts
    assert (g["2026-04"]["purchases_paise"], g["2026-04"]["billed_paise"], g["2026-04"]["txn_count"]) == (20_000, 20_000, 2)
    from cc_engine.dq import check_statement_reconciliation
    assert check_statement_reconciliation(db, TEST_USER).passed
    build_all(db, tmp_path, rows, as_of="2026-05-01", name="later.csv")
    assert _gold(db)["2026-04"]["purchases_paise"] == 25_000      # posted now
    assert check_statement_reconciliation(db, TEST_USER).passed


@pytest.mark.parametrize("closing, outstanding, expected", [(-579_900, 0, -579_900), (0, 0, 0), (12_000, 50_000, 50_000)])
def test_amount_due_rule(closing, outstanding, expected):
    from cc_engine.settlement import amount_due
    assert amount_due(closing, outstanding) == expected


# --- schema upgrade -----------------------------------------------------------------------------------
def test_outdated_settlement_tables_are_recreated_and_rebuilt(tmp_path):
    from cc_engine.pipeline import run_pipeline

    from conftest import write_csv
    con = duckdb.connect(str(tmp_path / "old.duckdb"))
    init_schema(con, SQL_DIR)
    # the shapes an older file has: no ordered-settlement columns
    con.execute("DROP TABLE gold_cycle_summary")
    con.execute("CREATE TABLE gold_cycle_summary (user_id VARCHAR, card_id VARCHAR, billing_cycle VARCHAR,"
                " outstanding_paise BIGINT, payment_status VARCHAR)")
    con.execute("DROP TABLE silver_cycle_status")
    con.execute("CREATE TABLE silver_cycle_status (user_id VARCHAR, card_id VARCHAR, billing_cycle VARCHAR,"
                " as_of_date DATE, status VARCHAR, statement_due_paise BIGINT, paid_applied_paise BIGINT,"
                " outstanding_paise BIGINT, run_id VARCHAR)")
    register_user(con, TEST_USER, "Test User")
    save_config(con, load_user_config(TEST_USER, FIXTURES_DIR, strict_labels=True))
    assert stale_derived_tables(con) == ["silver_cycle_status", "gold_cycle_summary"]
    cfg_before = read_config(con, TEST_USER)

    init_schema(con, SQL_DIR)
    assert stale_derived_tables(con) == [] and read_config(con, TEST_USER) == cfg_before
    inbox = tmp_path / "inbox"
    inbox.mkdir()
    write_csv(inbox / "a.csv", MARCH + [txn("SLICE", "2026-04-05", "400", "PAYMENT", txn_ref="PAY")])
    assert run_pipeline(con, TEST_USER, inbox, as_of=date(2026, 4, 20)).status in ("SUCCESS", "WARN")
    assert _gold(con)["2026-03"]["payment_status"] == "PARTIALLY_PAID"
    init_schema(con, SQL_DIR)  # second init: no-op
    assert _gold(con)["2026-03"]["payment_status"] == "PARTIALLY_PAID"
    con.close()
