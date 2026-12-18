"""Phase 2 API contract tests: user scoping, strict paise/bps, config CRUD, ingest -> pipeline, Gold/Silver reads."""

from __future__ import annotations

import io
from datetime import date

import pytest
from fastapi.testclient import TestClient

from cc_engine.api import create_app
from cc_engine.config_loader import load_user_config
from conftest import CSV_HEADER, FIXTURES_DIR, SQL_DIR, txn

AS_OF = "2026-03-01"


@pytest.fixture
def client(tmp_path):
    app = create_app(":memory:", sql_dir=SQL_DIR, inbox_dir=tmp_path / "inbox")
    with TestClient(app) as c:
        c.inbox = tmp_path / "inbox"
        yield c


def card_body(card_id: str = "C1", **over) -> dict:
    body = {"card_id": card_id, "display_name": "My Card", "issuer": "Some Bank", "cycle_start_day": 1,
            "due_days_after_cycle_end": 15, "reward_unit": "CASHBACK", "unit_value_paise_num": 1,
            "unit_value_paise_den": 1, "emi": {"processing_fee_bps": 100, "processing_fee_min_paise": 9900,
                                                "interest_rate_bps_annual": 1500, "allowed_tenures_months": [3, 6]}}
    body.update(over)
    return body


def rule_body(rule_id: str, card_id: str = "C1", **over) -> dict:
    body = {"rule_id": rule_id, "card_id": card_id, "rule_name": "Base", "match_type": "DEFAULT",
            "priority": 100, "reward_rate_bps": 100}
    body.update(over)
    return body


def mk_user(c, uid="alice") -> str:
    r = c.post("/users", json={"user_id": uid, "display_name": uid.title()})
    assert r.status_code == 201, r.text
    return uid


def setup_card(c, uid="alice", card_id="C1", rate_bps=100) -> None:
    assert c.post(f"/users/{uid}/cards", json=card_body(card_id)).status_code == 201
    assert c.post(f"/users/{uid}/reward-rules", json=rule_body("R_DEF", card_id, reward_rate_bps=rate_bps)).status_code == 201


def csv_bytes(rows: list[list[str]], header: list[str] | None = None) -> bytes:
    out = io.StringIO()
    import csv
    w = csv.writer(out)
    w.writerow(header or CSV_HEADER)
    w.writerows(rows)
    return out.getvalue().encode()


def upload(c, uid, data: bytes, name="stmt.csv"):
    return c.post(f"/users/{uid}/ingest/csv", files={"file": (name, data, "text/csv")}, data={"as_of": AS_OF})


# --- users ------------------------------------------------------------------------------------
def test_blank_slate_and_user_registration(client):
    r = client.post("/users", json={"user_id": "alice", "display_name": "  Alice "})
    assert r.status_code == 201 and r.json()["display_name"] == "Alice" and r.json()["created_at"]
    assert client.get("/users/alice").json()["user_id"] == "alice"
    assert client.get("/users/alice/cards").json() == []
    assert client.get("/users/alice/reward-rules").json() == []
    assert client.get("/users/alice/merchant-map").json() == []


def test_user_errors_and_generated_id(client):
    mk_user(client)
    assert client.post("/users", json={"user_id": "alice", "display_name": "X"}).status_code == 409
    assert client.get("/users/nobody").status_code == 404
    assert client.get("/users/bad id!").status_code == 422
    assert client.post("/users", json={"user_id": "a/b", "display_name": "X"}).status_code == 422
    assert client.post("/users", json={"display_name": ""}).status_code == 422
    g = client.post("/users", json={"display_name": "Gen"})
    assert g.status_code == 201 and g.json()["user_id"].startswith("u_")


def test_cors_allows_local_frontend_only(client):
    for origin in ("http://localhost:5173", "http://127.0.0.1:5173"):
        r = client.options("/users", headers={"Origin": origin, "Access-Control-Request-Method": "POST",
                                              "Access-Control-Request-Headers": "content-type"})
        assert r.status_code == 200 and r.headers["access-control-allow-origin"] == origin
    r = client.options("/users", headers={"Origin": "http://evil.example", "Access-Control-Request-Method": "POST"})
    assert "access-control-allow-origin" not in r.headers


# --- cards ------------------------------------------------------------------------------------
def test_card_crud_roundtrip(client):
    mk_user(client)
    r = client.post("/users/alice/cards", json=card_body())
    assert r.status_code == 201 and r.json()["card"]["emi"]["allowed_tenures_months"] == [3, 6]
    assert r.json()["pipeline"] is None  # nothing uploaded yet -> nothing to rebuild
    assert client.post("/users/alice/cards", json=card_body()).status_code == 409
    assert [c["card_id"] for c in client.get("/users/alice/cards").json()] == ["C1"]

    upd = card_body(display_name="Renamed", cycle_start_day=5)
    r = client.put("/users/alice/cards/C1", json=upd)
    assert r.status_code == 200 and r.json()["card"]["cycle_start_day"] == 5
    assert client.get("/users/alice/cards/C1").json()["display_name"] == "Renamed"
    assert client.put("/users/alice/cards/C1", json=card_body("OTHER")).status_code == 422
    assert client.put("/users/alice/cards/NOPE", json=card_body("NOPE")).status_code == 404

    assert client.delete("/users/alice/cards/C1").json()["deleted"] == "C1"
    assert client.get("/users/alice/cards/C1").status_code == 404


@pytest.mark.parametrize("field,value", [("unit_value_paise_num", 1.5), ("unit_value_paise_num", "1"),
                                         ("unit_value_paise_den", 0), ("unit_value_paise_den", True),
                                         ("cycle_start_day", 32), ("cycle_start_day", 0),
                                         ("reward_unit", "MILES"),
                                         ("emi", {"processing_fee_bps": 10_001}),
                                         ("emi", {"processing_fee_min_paise": 99.5}), ("user_id", "bob")])
def test_card_rejects_non_integer_or_invalid(client, field, value):
    mk_user(client)
    assert client.post("/users/alice/cards", json=card_body(**{field: value})).status_code == 422


def test_card_delete_blocked_while_rules_exist(client):
    mk_user(client)
    setup_card(client)
    r = client.delete("/users/alice/cards/C1")
    assert r.status_code == 409 and "R_DEF" in r.json()["detail"]
    assert client.delete("/users/alice/reward-rules/R_DEF").status_code == 200
    assert client.delete("/users/alice/cards/C1").status_code == 200


# --- rules & mappings ---------------------------------------------------------------------------
def test_rule_validation_and_strict_bps(client):
    mk_user(client)
    assert client.post("/users/alice/reward-rules", json=rule_body("R1")).status_code == 422  # unknown card
    client.post("/users/alice/cards", json=card_body())
    for bad in (rule_body("R1", reward_rate_bps=100.5), rule_body("R1", reward_rate_bps="100"),
                rule_body("R1", reward_rate_bps=10_001), rule_body("R1", is_capped=True),  # cap fields missing
                rule_body("R1", match_type="MERCHANT"),                                   # needs match_value
                rule_body("R1", is_excluded=True)):                                       # excluded needs 0 bps
        assert client.post("/users/alice/reward-rules", json=bad).status_code == 422, bad
    ok = rule_body("R1", match_type="CATEGORY", match_value=" fashion ", priority=10, is_capped=True,
                   cap_amount_paise=50_000, cap_window_type="CYCLE", cap_group="G")
    r = client.post("/users/alice/reward-rules", json=ok)
    assert r.status_code == 201 and r.json()["rule"]["match_value"] == "FASHION"
    assert client.post("/users/alice/reward-rules", json=ok).status_code == 409
    # a second rule in the same cap_group must carry the identical cap
    clash = rule_body("R2", match_type="CATEGORY", match_value="FOOD", priority=11, is_capped=True,
                      cap_amount_paise=60_000, cap_window_type="CYCLE", cap_group="G")
    assert client.post("/users/alice/reward-rules", json=clash).status_code == 422


def test_mapping_crud(client):
    mk_user(client)
    m = {"map_id": "M1", "match_kind": "CONTAINS", "merchant_pattern": "swiggy", "canonical_merchant": "swiggy",
         "category": "food", "mcc_code": "5814", "priority": 10}
    r = client.post("/users/alice/merchant-map", json=m)
    assert r.status_code == 201 and r.json()["mapping"]["category"] == "FOOD"
    assert client.post("/users/alice/merchant-map", json=m).status_code == 409
    assert client.post("/users/alice/merchant-map", json={**m, "map_id": "M2", "mcc_code": 5814}).status_code == 422
    r = client.put("/users/alice/merchant-map/M1", json={**m, "is_active": False})
    assert r.status_code == 200 and client.get("/users/alice/merchant-map/M1").json()["is_active"] is False
    assert client.delete("/users/alice/merchant-map/M1").status_code == 200
    assert client.get("/users/alice/merchant-map").json() == []


def test_config_is_user_scoped(client):
    mk_user(client, "alice")
    mk_user(client, "bob")
    setup_card(client, "alice")
    assert client.get("/users/bob/cards").json() == []
    assert client.get("/users/bob/cards/C1").status_code == 404
    assert client.put("/users/bob/cards/C1", json=card_body()).status_code == 404
    assert client.delete("/users/bob/reward-rules/R_DEF").status_code == 404
    # same ids are independent per user
    setup_card(client, "bob")
    assert client.delete("/users/bob/reward-rules/R_DEF").status_code == 200
    assert client.get("/users/alice/reward-rules/R_DEF").status_code == 200
    # a body cannot smuggle another user's scope
    assert client.post("/users/bob/reward-rules", json={**rule_body("X"), "user_id": "alice"}).status_code == 422


# --- ingest + pipeline ----------------------------------------------------------------------------
def test_manual_transaction_runs_pipeline_and_reads_gold(client):
    mk_user(client)
    setup_card(client)
    r = client.post("/users/alice/transactions", json={
        "card_id": "C1", "txn_date": "2026-01-10", "merchant": "Some Shop", "amount_paise": 123_456, "as_of": AS_OF})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] in ("SUCCESS", "WARN")
    assert body["transaction"]["amount_paise"] == 123_456 and body["txn_ref"].startswith("api-")
    assert {d["check_name"] for d in body["dq_results"]} >= {"DUPLICATE_TXN", "STATEMENT_RECONCILIATION"}

    cs = client.get("/users/alice/gold/cycle-summary").json()
    assert cs["dq_failed"] is False and cs["run"]["status"] == body["status"] and cs["count"] == 1
    row = cs["data"][0]
    assert (row["billing_cycle"], row["purchases_paise"], row["cycle_status"]) == ("2026-01", 123_456, "BILLED")
    assert row["rewards_earned_paise"] == 1_234  # floor(123456 * 100 / 10000)
    led = client.get("/users/alice/gold/reward-ledger", params={"entry_type": "ACCRUAL"}).json()["data"]
    assert [(e["capped_reward_paise"], e["cap_status"]) for e in led] == [(1_234, "APPLIED")]
    assert all(isinstance(v, int) for v in (led[0]["capped_reward_paise"], led[0]["reward_rate_bps"]))
    assert client.get("/users/alice/gold/cycle-summary", params={"billing_cycle": "2026-02"}).json()["count"] == 0
    assert client.get("/users/alice/gold/cap-usage").json()["count"] == 0


def test_manual_transaction_validation(client):
    mk_user(client)
    setup_card(client)
    base = {"card_id": "C1", "txn_date": "2026-01-10", "amount_paise": 1000}
    for bad in ({**base, "amount_paise": 10.5}, {**base, "amount_paise": "1000"}, {**base, "amount_paise": 0},
                {**base, "amount_paise": -5}, {**base, "txn_type": "REFUND"}, {**base, "ref_txn_id": "X"},
                {**base, "is_emi_converted": True}, {**base, "emi_tenure_months": 3},
                {**base, "posted_date": "2026-01-01"}, {**base, "txn_date": "not-a-date"}):
        assert client.post("/users/alice/transactions", json=bad).status_code == 422, bad
    assert client.post("/users/alice/transactions", json={**base, "card_id": "NOPE"}).status_code == 422
    assert client.post("/users/ghost/transactions", json=base).status_code == 404
    assert not list(client.inbox.glob("*/*.csv"))  # nothing was written for rejected requests


def test_refund_and_emi_via_manual_entry(client):
    mk_user(client)
    setup_card(client)
    p = client.post("/users/alice/transactions", json={
        "card_id": "C1", "txn_date": "2026-01-05", "amount_paise": 500_000, "txn_ref": "P1", "as_of": AS_OF}).json()
    assert p["transaction"]["txn_type"] == "PURCHASE"
    r = client.post("/users/alice/transactions", json={
        "card_id": "C1", "txn_date": "2026-01-20", "amount_paise": 100_000, "txn_type": "REFUND",
        "ref_txn_id": "P1", "as_of": AS_OF}).json()
    assert r["transaction"]["ref_txn_id"] == p["transaction"]["txn_id"]
    claw = client.get("/users/alice/gold/reward-ledger", params={"entry_type": "CLAWBACK"}).json()["data"]
    assert [c["capped_reward_paise"] for c in claw] == [1_000]

    e = client.post("/users/alice/transactions", json={
        "card_id": "C1", "txn_date": "2026-01-25", "amount_paise": 120_000, "is_emi_converted": True,
        "emi_tenure_months": 6, "as_of": AS_OF}).json()
    assert e["transaction"]["is_emi_converted"] is True
    emi = client.get("/users/alice/silver/emi-schedules").json()["data"]
    assert len(emi) == 6 and emi[-1]["remaining_principal_paise"] == 0
    assert sum(x["principal_component_paise"] for x in emi) == 120_000


def test_transactions_read_lists_recent_purchases_per_card(client):
    mk_user(client)
    setup_card(client)
    assert client.post("/users/alice/cards", json=card_body("C2")).status_code == 201
    for ref, d, card in (("P1", "2026-01-05", "C1"), ("P2", "2026-01-09", "C1"), ("P3", "2026-01-07", "C2")):
        client.post("/users/alice/transactions", json={"card_id": card, "txn_date": d, "merchant": "Shop",
                                                       "amount_paise": 10_000, "txn_ref": ref, "as_of": AS_OF})
    client.post("/users/alice/cards/C1/payments", json={"amount_paise": 5_000, "payment_date": "2026-01-10",
                                                        "as_of": AS_OF})
    r = client.get("/users/alice/silver/transactions", params={"card_id": "C1", "txn_type": "PURCHASE"}).json()
    assert [t["source_txn_ref"] for t in r["data"]] == ["P2", "P1"]  # newest first, other card / payments excluded
    assert client.get("/users/alice/silver/transactions", params={"card_id": "C1"}).json()["count"] == 3
    assert client.get("/users/alice/silver/transactions", params={"txn_type": "REPAYMENT"}).status_code == 422
    mk_user(client, "bob")
    assert client.get("/users/bob/silver/transactions").json()["count"] == 0
    assert client.get("/users/ghost/silver/transactions").status_code == 404


def test_known_merchants_merge_history_and_mappings(client):
    mk_user(client)
    setup_card(client)
    assert client.get("/users/alice/merchants").json() == []
    client.post("/users/alice/merchant-map", json={
        "map_id": "M1", "match_kind": "CONTAINS", "merchant_pattern": "swiggy", "canonical_merchant": "swiggy",
        "category": "food", "priority": 10})
    client.post("/users/alice/merchant-map", json={
        "map_id": "M2", "match_kind": "PREFIX", "merchant_pattern": "myntra", "canonical_merchant": "myntra",
        "category": "fashion", "priority": 10, "is_active": False})
    client.post("/users/alice/transactions", json={"card_id": "C1", "txn_date": "2026-01-05",
                                                   "merchant": "Swiggy Bangalore", "amount_paise": 10_000})
    client.post("/users/alice/transactions", json={"card_id": "C1", "txn_date": "2026-01-06",
                                                   "merchant": "Corner Store", "amount_paise": 10_000})
    ms = {m["name"]: m for m in client.get("/users/alice/merchants").json()}
    assert set(ms) == {"SWIGGY", "CORNER STORE"}  # inactive mapping not suggested
    assert ms["SWIGGY"]["category"] == "FOOD" and ms["SWIGGY"]["source"] == "HISTORY"
    assert ms["CORNER STORE"]["category"] == "OTHER"
    # submitting a suggestion's entry_text resolves to the same merchant and category
    r = client.post("/users/alice/transactions", json={"card_id": "C1", "txn_date": "2026-01-07",
                                                       "merchant": ms["SWIGGY"]["entry_text"], "amount_paise": 500})
    assert (r.json()["transaction"]["merchant_key"], r.json()["transaction"]["category"]) == ("SWIGGY", "FOOD")


def merchant_rule(rule_id: str, merchant: str, card_id: str = "C1", **over) -> dict:
    return rule_body(rule_id, card_id, match_type="MERCHANT", match_value=merchant, rule_name=rule_id, **over)


def test_known_merchants_include_active_merchant_rules(client):
    mk_user(client)
    setup_card(client)
    assert client.post("/users/alice/reward-rules", json=merchant_rule("R_BB", "bigbasket")).status_code == 201
    assert client.post("/users/alice/reward-rules", json=merchant_rule("R_OFF", "croma", is_active=False)).status_code == 201
    assert client.post("/users/alice/reward-rules", json=rule_body(
        "R_CAT", match_type="CATEGORY", match_value="fuel")).status_code == 201
    ms = {m["name"]: m for m in client.get("/users/alice/merchants").json()}
    assert set(ms) == {"BIGBASKET"}  # no transaction yet; inactive and category rules name no merchant here
    assert ms["BIGBASKET"] == {"name": "BIGBASKET", "category": "", "entry_text": "BIGBASKET", "uses": 0,
                               "last_used": None, "source": "RULE", "mcc_codes": []}
    # once it has a transaction it is one entry, from history, that the rule still matches
    r = client.post("/users/alice/transactions", json={"card_id": "C1", "txn_date": "2026-01-05",
                                                       "merchant": ms["BIGBASKET"]["entry_text"], "amount_paise": 500})
    assert r.json()["transaction"]["merchant_key"] == "BIGBASKET"
    (only,) = client.get("/users/alice/merchants").json()
    assert (only["source"], only["uses"], only["category"]) == ("HISTORY", 1, "OTHER")


def test_known_merchant_mcc_codes_are_scoped_to_that_merchant(client):
    mk_user(client)
    setup_card(client)
    setup_card_2 = card_body("C2", display_name="Second")
    assert client.post("/users/alice/cards", json=setup_card_2).status_code == 201
    client.post("/users/alice/reward-rules", json=merchant_rule("R1", "swiggy", mcc_code="5814"))
    client.post("/users/alice/reward-rules", json=merchant_rule("R2", "swiggy", "C2", mcc_code="5814"))
    client.post("/users/alice/reward-rules", json=merchant_rule("R3", "croma", mcc_code="5732"))
    client.post("/users/alice/merchant-map", json={
        "map_id": "M1", "match_kind": "CONTAINS", "merchant_pattern": "swiggy", "canonical_merchant": "swiggy",
        "category": "food", "mcc_code": "5812", "priority": 10})
    for day, merchant, code in [("05", "Swiggy", "5499"), ("06", "Swiggy", None), ("07", "Corner Store", "5411")]:
        r = client.post("/users/alice/transactions", json={
            "card_id": "C1", "txn_date": f"2026-01-{day}", "merchant": merchant, "amount_paise": 500, "mcc_code": code})
        assert r.status_code == 200, r.text
    codes = {m["name"]: m["mcc_codes"] for m in client.get("/users/alice/merchants").json()}
    assert codes == {"SWIGGY": ["5814", "5812", "5499"],  # rules (once), mapping, then its own transactions
                     "CROMA": ["5732"], "CORNER STORE": ["5411"]}
    # a suggestion never restricts what can be entered: another code, or none, is accepted
    for code in ("1234", ""):
        r = client.post("/users/alice/transactions", json={
            "card_id": "C1", "txn_date": "2026-01-08", "merchant": "Swiggy", "amount_paise": 700, "mcc_code": code})
        assert r.status_code == 200 and r.json()["transaction"]["txn_mcc_code"] == (code or None), r.text
    mk_user(client, "bob")
    assert client.get("/users/bob/merchants").json() == []


def test_duplicate_active_merchant_rule_on_one_card_is_refused(client):
    mk_user(client)
    setup_card(client)
    assert client.post("/users/alice/cards", json=card_body("C2", display_name="Second")).status_code == 201
    assert client.post("/users/alice/reward-rules", json=merchant_rule("R1", "swiggy")).status_code == 201
    dup = client.post("/users/alice/reward-rules", json=merchant_rule("R2", " Swiggy ", is_excluded=True,
                                                                     reward_rate_bps=0))
    assert dup.status_code == 422 and "duplicate active rule" in dup.text
    assert client.post("/users/alice/reward-rules", json=merchant_rule("R3", "swiggy", "C2")).status_code == 201
    assert client.post("/users/alice/reward-rules", json=merchant_rule("R4", "swiggy", is_active=False)).status_code == 201
    revived = client.put("/users/alice/reward-rules/R4", json=merchant_rule("R4", "swiggy"))
    assert revived.status_code == 422 and "duplicate active rule" in revived.text


def test_manual_transaction_refuses_repayment_type(client):
    """Bill payments only go through the dedicated payments route, never as a 'standard' transaction."""
    mk_user(client)
    setup_card(client)
    r = client.post("/users/alice/transactions", json={
        "card_id": "C1", "txn_date": "2026-01-10", "amount_paise": 50_000, "txn_type": "PAYMENT", "as_of": AS_OF})
    assert r.status_code == 422
    for bad in ("REPAYMENT", "Repayment"):
        assert client.post("/users/alice/transactions", json={
            "card_id": "C1", "txn_date": "2026-01-10", "amount_paise": 50_000, "txn_type": bad}).status_code == 422
    assert not list(client.inbox.glob("*/*.csv"))  # nothing landed
    pay = client.post("/users/alice/cards/C1/payments", json={"amount_paise": 50_000, "payment_date": "2026-01-10",
                                                               "as_of": AS_OF})
    assert pay.status_code == 200 and pay.json()["transaction"]["txn_type"] == "PAYMENT"


def test_card_fee_never_earns_even_when_merchant_and_category_rules_match(client):
    mk_user(client)
    setup_card(client, rate_bps=200)  # DEFAULT 2%
    assert client.post("/users/alice/merchant-map", json={
        "map_id": "M1", "match_kind": "CONTAINS", "merchant_pattern": "BANK", "canonical_merchant": "BANK",
        "category": "FEES", "priority": 10}).status_code == 201
    assert client.post("/users/alice/reward-rules", json=rule_body("R_M", match_type="MERCHANT", match_value="BANK",
                                                                  reward_rate_bps=1000)).status_code == 201
    assert client.post("/users/alice/reward-rules", json=rule_body("R_C", match_type="CATEGORY", match_value="FEES",
                                                                  reward_rate_bps=500)).status_code == 201
    fee = client.post("/users/alice/transactions", json={
        "card_id": "C1", "txn_date": "2026-01-05", "amount_paise": 59_000, "txn_type": "FEE",
        "merchant": "BANK ANNUAL FEE", "as_of": AS_OF})
    assert fee.status_code == 200 and fee.json()["transaction"]["txn_type"] == "FEE"
    buy = client.post("/users/alice/transactions", json={
        "card_id": "C1", "txn_date": "2026-01-06", "amount_paise": 10_000, "merchant": "BANK STORE", "as_of": AS_OF})
    assert buy.status_code == 200
    ledger = client.get("/users/alice/gold/reward-ledger").json()["data"]
    assert [(x["txn_id"], x["rule_id"], x["capped_reward_paise"]) for x in ledger] == [
        (buy.json()["transaction"]["txn_id"], "R_M", 1_000)]  # only the purchase earns; the fee has no accrual
    cs = client.get("/users/alice/gold/cycle-summary").json()["data"][0]
    assert cs["fees_paise"] == 59_000 and cs["rewards_earned_paise"] == cs["net_rewards_paise"] == 1_000


def test_rule_priority_is_auto_assigned_from_type(client):
    mk_user(client)
    client.post("/users/alice/cards", json=card_body())
    cases = [  # user-entered priorities are ignored; rank comes from (match_type, is_excluded)
        (rule_body("R_D", priority=1), 100),
        (rule_body("R_C", match_type="CATEGORY", match_value="FOOD", priority=999, reward_rate_bps=300), 40),
        (rule_body("R_M", match_type="MERCHANT", match_value="SWIGGY", reward_rate_bps=500), 30),
        (rule_body("R_XC", match_type="CATEGORY", match_value="FUEL", reward_rate_bps=0, is_excluded=True), 20),
        (rule_body("R_XM", match_type="MERCHANT", match_value="WALLETCO", reward_rate_bps=0, is_excluded=True), 10),
    ]
    for body, rank in cases:
        if body["rule_id"] == "R_M":
            body.pop("priority")  # priority may be omitted entirely
        r = client.post("/users/alice/reward-rules", json=body)
        assert r.status_code == 201, r.text
        assert r.json()["rule"]["priority"] == rank
    # an update re-derives the rank: a category rule turned into an exclusion moves ahead of merchant rules
    upd = rule_body("R_C", match_type="CATEGORY", match_value="FOOD", priority=40, reward_rate_bps=0, is_excluded=True)
    assert client.put("/users/alice/reward-rules/R_C", json=upd).json()["rule"]["priority"] == 20
    assert client.get("/users/alice/reward-rules/R_C").json()["priority"] == 20


def test_card_cycle_start_day_31_is_accepted_and_clamped(client):
    mk_user(client)
    r = client.post("/users/alice/cards", json=card_body(cycle_start_day=31))
    assert r.status_code == 201 and r.json()["card"]["cycle_start_day"] == 31
    client.post("/users/alice/reward-rules", json=rule_body("R_DEF"))
    client.post("/users/alice/transactions", json={
        "card_id": "C1", "txn_date": "2025-02-28", "amount_paise": 10_000, "merchant": "S", "as_of": "2025-07-01"})
    cyc = client.get("/users/alice/gold/cycle-summary").json()["data"][0]
    assert (cyc["billing_cycle"], str(cyc["cycle_start_date"]), str(cyc["cycle_end_date"])) == (
        "2025-02", "2025-02-28", "2025-03-30")


def test_csv_upload_is_idempotent_and_returns_run_status(client):
    mk_user(client)
    setup_card(client)
    data = csv_bytes([txn("C1", "2026-01-03", "1500.00", txn_ref="A1", merchant="Shop"),
                      txn("C1", "2026-01-04", "250.50", txn_ref="A2", merchant="Shop")])
    r1 = upload(client, "alice", data)
    assert r1.status_code == 200 and r1.json()["status"] in ("SUCCESS", "WARN")
    assert r1.json()["ingest"][0]["rows_loaded"] == 2 and r1.json()["dq_results"]

    def snap():
        return (client.get("/users/alice/gold/cycle-summary").json()["data"],
                client.get("/users/alice/gold/reward-ledger").json()["data"])

    def strip(rows):
        return [{k: v for k, v in x.items() if k != "run_id"} for x in rows]
    first = snap()
    r2 = upload(client, "alice", data)
    assert r2.json()["ingest"][0]["status"] == "SKIPPED_DUPLICATE_FILE"
    second = snap()
    assert strip(first[0]) == strip(second[0]) and strip(first[1]) == strip(second[1])
    assert first[0][0]["purchases_paise"] == 175_050 and len(first[1]) == 2
    # an overlapping export adds only the new row
    upload(client, "alice", csv_bytes([txn("C1", "2026-01-04", "250.50", txn_ref="A2", merchant="Shop"),
                                       txn("C1", "2026-01-06", "10.00", txn_ref="A3", merchant="Shop")]))
    assert client.get("/users/alice/gold/cycle-summary").json()["data"][0]["purchases_paise"] == 176_050


def test_bad_csv_is_rejected_without_poisoning_the_inbox(client):
    mk_user(client)
    setup_card(client)
    bad = upload(client, "alice", b"foo,bar\n1,2\n")
    assert bad.status_code == 422 and "header" in bad.json()["detail"]
    assert upload(client, "alice", b"\xff\xfe\x00").status_code == 422
    assert not list(client.inbox.glob("*/*.csv"))
    # still healthy afterwards
    assert upload(client, "alice", csv_bytes([txn("C1", "2026-01-03", "10.00", txn_ref="A1")])).status_code == 200
    # upload to unknown user: 404 and nothing stored
    assert upload(client, "ghost", csv_bytes([txn("C1", "2026-01-03", "10.00")])).status_code == 404
    assert not (client.inbox / "ghost").exists()


def test_unknown_card_rows_are_rejects_not_a_crash(client):
    mk_user(client)
    setup_card(client)
    r = upload(client, "alice", csv_bytes([txn("C1", "2026-01-03", "10.00", txn_ref="A1"),
                                           txn("NOPE", "2026-01-03", "10.00", txn_ref="B1")]))
    assert r.status_code == 200
    checks = {d["check_name"]: d for d in r.json()["dq_results"]}
    assert checks["SILVER_REJECTS"]["passed"] is False and checks["SILVER_REJECTS"]["severity"] == "WARN"
    assert r.json()["status"] == "WARN"


def test_dq_failed_still_returns_gold_with_flag_and_details(client):
    mk_user(client)
    setup_card(client)
    # same card + same source reference on two different purchases -> ERROR gate DUPLICATE_TXN
    r = upload(client, "alice", csv_bytes([txn("C1", "2026-01-03", "100.00", txn_ref="DUP", merchant="S"),
                                           txn("C1", "2026-01-04", "200.00", txn_ref="DUP", merchant="S")]))
    assert r.status_code == 200 and r.json()["status"] == "DQ_FAILED"
    assert any(d["check_name"] == "DUPLICATE_TXN" and not d["passed"] for d in r.json()["dq_results"])

    cs = client.get("/users/alice/gold/cycle-summary").json()
    assert cs["dq_failed"] is True and cs["run"]["status"] == "DQ_FAILED"
    assert cs["count"] == 1 and cs["data"][0]["purchases_paise"] == 30_000  # data is NOT hidden
    assert [c["check_name"] for c in cs["failing_checks"]] == ["DUPLICATE_TXN"]
    assert cs["failing_checks"][0]["severity"] == "ERROR" and "duplicate_source_txn_ref" in cs["failing_checks"][0]["detail"]
    for path in ("gold/reward-ledger", "gold/cap-usage", "silver/emi-schedules", "silver/cycle-status"):
        env = client.get(f"/users/alice/{path}").json()
        assert env["dq_failed"] is True and env["failing_checks"], path
    dq = client.get("/users/alice/gold/dq-results", params={"only_failed": True}).json()
    assert dq["dq_failed"] is True and all(not d["passed"] for d in dq["data"])
    assert [d["check_name"] for d in dq["data"]][0] == "DUPLICATE_TXN"  # ERROR checks sort first
    assert {d["check_name"] for d in dq["data"]} == {"DUPLICATE_TXN"}  # unmapped merchants alone do not warn
    assert client.get("/users/alice/gold/dq-results", params={"run_id": "nope"}).status_code == 404
    assert client.get("/users/alice/runs/latest").json()["status"] == "DQ_FAILED"


def test_reads_are_user_scoped_and_empty_before_any_run(client):
    mk_user(client, "alice")
    mk_user(client, "bob")
    setup_card(client, "alice")
    upload(client, "alice", csv_bytes([txn("C1", "2026-01-03", "100.00", txn_ref="A1", merchant="S")]))
    env = client.get("/users/bob/gold/cycle-summary").json()
    assert env["count"] == 0 and env["run"] is None and env["dq_failed"] is False
    assert client.get("/users/bob/gold/dq-results").json()["data"] == []
    assert client.get("/users/bob/runs/latest").status_code == 404
    assert client.get("/users/ghost/gold/cycle-summary").status_code == 404
    assert client.get("/users/alice/gold/cycle-summary").json()["count"] == 1


def test_payments_and_clear_cycle(client):
    mk_user(client)
    setup_card(client)
    upload(client, "alice", csv_bytes([txn("C1", "2026-01-10", "1000.00", txn_ref="A1", merchant="S"),
                                       txn("C1", "2026-02-10", "500.00", txn_ref="A2", merchant="S")]))
    st = {s["billing_cycle"]: s for s in client.get("/users/alice/silver/cycle-status").json()["data"]}
    assert st["2026-01"]["status"] == "BILLED" and st["2026-01"]["outstanding_paise"] == 100_000

    # partial payment
    r = client.post("/users/alice/cards/C1/payments", json={
        "amount_paise": 40_000, "payment_date": "2026-02-01", "as_of": AS_OF})
    assert r.status_code == 200 and r.json()["transaction"]["txn_type"] == "PAYMENT"
    st = {s["billing_cycle"]: s for s in client.get("/users/alice/silver/cycle-status").json()["data"]}
    assert (st["2026-01"]["status"], st["2026-01"]["outstanding_paise"]) == ("PARTIAL", 60_000)

    # clearing the newer cycle pays everything older first, so both end up CLEARED
    r = client.post("/users/alice/cycles/C1/2026-02/clear", json={"payment_date": "2026-03-01", "as_of": AS_OF})
    assert r.status_code == 200, r.text
    assert r.json()["paid_paise"] == 60_000 + 50_000 and r.json()["cycle_status"]["status"] == "CLEARED"
    st = {s["billing_cycle"]: s["status"] for s in client.get("/users/alice/silver/cycle-status").json()["data"]}
    assert st["2026-01"] == st["2026-02"] == "CLEARED"  # (the payment's own 2026-03 cycle is still OPEN)
    gold = {g["billing_cycle"]: g for g in client.get("/users/alice/gold/cycle-summary").json()["data"]}
    assert gold["2026-01"]["cycle_status"] == gold["2026-02"]["cycle_status"] == "CLEARED"
    assert gold["2026-03"]["closing_balance_paise"] == 0  # payments are booked in the cycle of their own date
    # idempotent: nothing left to pay
    again = client.post("/users/alice/cycles/C1/2026-02/clear", json={"as_of": AS_OF})
    assert again.status_code == 200 and again.json()["already_cleared"] is True
    assert client.post("/users/alice/cycles/C1/2026-12/clear").status_code == 404


def test_open_cycle_cannot_be_cleared(client):
    mk_user(client)
    setup_card(client)
    upload(client, "alice", csv_bytes([txn("C1", "2026-02-20", "100.00", txn_ref="A1", merchant="S")]))
    # as_of 2026-03-01 is after Feb ends, so ask for a run with an earlier as_of
    client.post("/users/alice/pipeline/run", json={"as_of": "2026-02-21"})
    r = client.post("/users/alice/cycles/C1/2026-02/clear", json={"as_of": "2026-02-21"})
    assert r.status_code == 409 and "OPEN" in r.json()["detail"]


def test_config_change_rebuilds_gold(client):
    mk_user(client)
    setup_card(client, rate_bps=100)
    upload(client, "alice", csv_bytes([txn("C1", "2026-01-10", "1000.00", txn_ref="A1", merchant="S")]))
    assert client.get("/users/alice/gold/cycle-summary").json()["data"][0]["rewards_earned_paise"] == 1_000
    run_before = client.get("/users/alice/runs/latest").json()["run_id"]

    r = client.put("/users/alice/reward-rules/R_DEF", json=rule_body("R_DEF", reward_rate_bps=250))
    assert r.status_code == 200 and r.json()["pipeline"]["status"] in ("SUCCESS", "WARN")
    assert r.json()["pipeline"]["run_id"] != run_before
    assert client.get("/users/alice/gold/cycle-summary").json()["data"][0]["rewards_earned_paise"] == 2_500

    # rebuild=false: the rule is updated in place; gold stays as it was (stale) until an explicit run
    r = client.put("/users/alice/reward-rules/R_DEF", json=rule_body("R_DEF", reward_rate_bps=500),
                   params={"rebuild": False})
    assert r.json()["pipeline"] is None
    assert client.get("/users/alice/gold/cycle-summary").json()["data"][0]["rewards_earned_paise"] == 2_500
    assert client.post("/users/alice/pipeline/run", json={"as_of": AS_OF}).json()["status"] in ("SUCCESS", "WARN")
    assert client.get("/users/alice/gold/cycle-summary").json()["data"][0]["rewards_earned_paise"] == 5_000

    # card update (cycle day change) and deleting a rule also work with derived data present
    assert client.put("/users/alice/cards/C1", json=card_body(cycle_start_day=10)).status_code == 200
    assert client.get("/users/alice/gold/cycle-summary").json()["data"][0]["billing_cycle"] == "2026-01"
    assert client.delete("/users/alice/reward-rules/R_DEF").status_code == 200
    assert client.get("/users/alice/gold/reward-ledger").json()["data"][0]["cap_status"] == "APPLIED"  # 0 bps fallback


def test_capped_rule_end_to_end_from_api_config(client):
    mk_user(client)
    client.post("/users/alice/cards", json=card_body())
    client.post("/users/alice/merchant-map", json={
        "map_id": "M1", "match_kind": "CONTAINS", "merchant_pattern": "STYLE", "canonical_merchant": "STYLE",
        "category": "FASHION", "mcc_code": "5651", "priority": 10})
    client.post("/users/alice/reward-rules", json=rule_body("R_DEF"))
    client.post("/users/alice/reward-rules", json=rule_body(
        "R_FASH", match_type="CATEGORY", match_value="FASHION", priority=10, reward_rate_bps=1000, is_capped=True,
        cap_amount_paise=5_000, cap_window_type="CYCLE", cap_group="FASH"))
    r = upload(client, "alice", csv_bytes([txn("C1", "2026-01-05", "800.00", txn_ref="A1", merchant="Style Hub")]))
    assert r.json()["status"] in ("SUCCESS", "WARN")
    led = client.get("/users/alice/gold/reward-ledger").json()["data"][0]
    assert (led["raw_reward_paise"], led["capped_reward_paise"], led["cap_status"]) == (8_000, 5_000, "PARTIAL_CAP")
    usage = client.get("/users/alice/gold/cap-usage").json()["data"][0]
    assert (usage["used_paise"], usage["remaining_paise"]) == (5_000, 0)
    assert (led["merchant"], led["category"], led["txn_amount_paise"], led["rule_name"]) == (
        "STYLE", "FASHION", 80_000, "Base")
    assert (usage["rule_names"], usage["merchants"], usage["categories"]) == (["Base"], ["STYLE"], ["FASHION"])


def test_fixture_profiles_can_be_built_through_the_api(client):
    """The 4 fixture profiles (tests only) are accepted as-is through the config endpoints."""
    mk_user(client, "fx")
    cfg = load_user_config("fx", FIXTURES_DIR, strict_labels=True)
    for c in cfg.cards:
        assert client.post("/users/fx/cards", json=c.model_dump(mode="json", exclude={"user_id"})).status_code == 201
    for m in cfg.mappings:
        assert client.post("/users/fx/merchant-map", json=m.model_dump(mode="json", exclude={"user_id"})).status_code == 201
    for r in cfg.rules:
        resp = client.post("/users/fx/reward-rules", json=r.model_dump(mode="json", exclude={"user_id"}))
        assert resp.status_code == 201, resp.text
    assert len(client.get("/users/fx/cards").json()) == 4
    assert client.get("/users/fx/reward-rules", params={"card_id": "SLICE"}).json()
    assert date.fromisoformat(AS_OF)


# --- hardening: DuckDB file locking & concurrency ---------------------------------------------------
def test_db_path_comes_from_env_and_never_touches_the_warehouse(tmp_path, monkeypatch):
    from cc_engine.pipeline import DEFAULT_DB
    existed = DEFAULT_DB.exists()
    db_file = tmp_path / "isolated.duckdb"
    monkeypatch.setenv("CC_ENGINE_DB", str(db_file))
    monkeypatch.setenv("CC_ENGINE_INBOX", str(tmp_path / "in"))
    with TestClient(create_app(sql_dir=SQL_DIR)) as c:
        assert c.app.state.store.db_path == str(db_file)
        mk_user(c)
    assert db_file.exists()
    assert DEFAULT_DB.exists() == existed  # the real warehouse was not created / opened


def test_store_can_be_swapped_with_dependency_override(tmp_path):
    from cc_engine.api import Store, get_store
    app = create_app(str(tmp_path / "default.duckdb"), sql_dir=SQL_DIR, inbox_dir=tmp_path / "in1")
    other = Store(str(tmp_path / "override.duckdb"), SQL_DIR, tmp_path / "in2")
    app.dependency_overrides[get_store] = lambda: other
    with TestClient(app) as c:
        mk_user(c)
        assert (tmp_path / "override.duckdb").exists() and not (tmp_path / "default.duckdb").exists()
    other.close()


def test_concurrent_requests_on_a_file_db_are_serialised(tmp_path):
    from concurrent.futures import ThreadPoolExecutor
    db_file = tmp_path / "conc.duckdb"
    app = create_app(str(db_file), sql_dir=SQL_DIR, inbox_dir=tmp_path / "inbox")
    with TestClient(app) as c:
        mk_user(c, "shared")
        setup_card(c, "shared")

        def worker(i: int):
            out = []
            out.append(("new_user", c.post("/users", json={"user_id": f"user{i}", "display_name": f"U{i}"}).status_code))
            out.append(("dup_user", c.post("/users", json={"user_id": "race", "display_name": "R"}).status_code))
            out.append(("txn", c.post("/users/shared/transactions", json={
                "card_id": "C1", "txn_date": "2026-01-10", "amount_paise": 1_000 + i, "txn_ref": f"T{i}",
                "as_of": AS_OF}).status_code))
            out.append(("read", c.get("/users/shared/gold/cycle-summary").status_code))
            out.append(("cfg", c.put("/users/shared/reward-rules/R_DEF",
                                     json=rule_body("R_DEF", reward_rate_bps=100 + i), params={"rebuild": False}).status_code))
            return out

        with ThreadPoolExecutor(max_workers=12) as pool:
            results = [r for fut in [pool.submit(worker, i) for i in range(12)] for r in fut.result()]
        by = {}
        for kind, code in results:
            by.setdefault(kind, []).append(code)
        assert by["new_user"] == [201] * 12 and by["txn"] == [200] * 12
        assert by["read"] == [200] * 12 and by["cfg"] == [200] * 12
        assert sorted(by["dup_user"]) == [201] + [409] * 11  # exactly one racer wins
        final = c.get("/users/shared/gold/cycle-summary").json()
        assert final["data"][0]["purchases_paise"] == sum(1_000 + i for i in range(12))
        assert final["run"]["status"] in ("SUCCESS", "WARN")
    # the lock/connection were released cleanly: a fresh app opens the same file and sees everything
    with TestClient(create_app(str(db_file), sql_dir=SQL_DIR, inbox_dir=tmp_path / "inbox")) as c2:
        assert c2.get("/users/user11").status_code == 200
        assert c2.get("/users/shared/gold/cycle-summary").json()["count"] == 1


def test_failed_request_does_not_leave_a_transaction_open(tmp_path):
    app = create_app(str(tmp_path / "tx.duckdb"), sql_dir=SQL_DIR, inbox_dir=tmp_path / "in")
    with TestClient(app) as c:
        mk_user(c)
        setup_card(c)
        # a bad update (422 after partial work would be rolled back) followed by normal traffic
        assert c.put("/users/alice/reward-rules/R_DEF", json=rule_body("R_DEF", match_type="MERCHANT")).status_code == 422
        assert c.put("/users/alice/reward-rules/R_DEF", json=rule_body("R_DEF", reward_rate_bps=7)).status_code == 200
        assert c.get("/users/alice/reward-rules/R_DEF").json()["reward_rate_bps"] == 7


# --- hardening: foreign keys on UPDATE / DELETE, before and after ingestion ---------------------------
def history(c):
    upload(c, "alice", csv_bytes([txn("C1", "2026-01-10", "1000.00", txn_ref="A1", merchant="S")]))
    assert c.get("/users/alice/gold/reward-ledger").json()["count"] == 1


def test_card_update_before_ingestion_including_tenures(client):
    mk_user(client)
    setup_card(client)
    body = card_body(display_name="New", cycle_start_day=7, emi={"allowed_tenures_months": [3, 6, 12]})
    r = client.put("/users/alice/cards/C1", json=body)
    assert r.status_code == 200 and r.json()["card"]["emi"]["allowed_tenures_months"] == [3, 6, 12]
    assert [x["rule_id"] for x in client.get("/users/alice/reward-rules").json()] == ["R_DEF"]  # rules survived
    assert client.get("/users/alice/cards/C1").json()["cycle_start_day"] == 7


def test_card_update_after_ingestion_keeps_rules_and_rebuilds(client):
    mk_user(client)
    setup_card(client)
    history(client)
    # scalar-only change: in place, rules untouched, rebuilt
    r = client.put("/users/alice/cards/C1", json=card_body(cycle_start_day=10, emi={
        "processing_fee_bps": 100, "processing_fee_min_paise": 9900, "interest_rate_bps_annual": 1500,
        "allowed_tenures_months": [3, 6]}))
    assert r.status_code == 200 and r.json()["pipeline"]["status"] in ("SUCCESS", "WARN")
    assert client.get("/users/alice/gold/cycle-summary").json()["data"][0]["cycle_start_date"] == "2026-01-10"
    # tenure change (LIST column => detach-children path) with history present
    r = client.put("/users/alice/cards/C1", json=card_body(cycle_start_day=10, emi={"allowed_tenures_months": [12]}))
    assert r.status_code == 200 and r.json()["pipeline"]["status"] in ("SUCCESS", "WARN")
    assert client.get("/users/alice/cards/C1").json()["emi"]["allowed_tenures_months"] == [12]
    assert [x["rule_id"] for x in client.get("/users/alice/reward-rules").json()] == ["R_DEF"]
    assert client.get("/users/alice/gold/reward-ledger").json()["count"] == 1
    # EMI now only allows 12 months: a 6-month plan is a silver reject, not a crash
    e = client.post("/users/alice/transactions", json={"card_id": "C1", "txn_date": "2026-01-12", "amount_paise": 60_000,
                                                      "is_emi_converted": True, "emi_tenure_months": 6, "as_of": AS_OF})
    assert e.status_code == 200 and e.json()["transaction"] is None


def test_card_minimal_body_uses_defaults_and_flat_emi_fee(client):
    """The UI only sends name, billing days and EMI terms; issuer/unit/currency default server-side."""
    mk_user(client)
    body = {"card_id": "my-card", "display_name": "My Card", "cycle_start_day": 31, "due_days_after_cycle_end": 20,
            "emi": {"processing_fee_flat_paise": 49_900, "interest_rate_bps_annual": 1200,
                    "allowed_tenures_months": [12, 3, 6]}}
    r = client.post("/users/alice/cards", json=body)
    assert r.status_code == 201, r.text
    card = client.get("/users/alice/cards/my-card").json()
    assert (card["currency"], card["reward_unit"], card["unit_value_paise_num"], card["unit_value_paise_den"]) == ("INR", "CASHBACK", 1, 1)
    assert card["cycle_start_day"] == 31
    assert card["emi"]["processing_fee_flat_paise"] == 49_900 and card["emi"]["allowed_tenures_months"] == [3, 6, 12]
    # flat and percentage fees are mutually exclusive
    bad = {**body, "card_id": "c2", "emi": {"processing_fee_flat_paise": 100, "processing_fee_bps": 100}}
    assert client.post("/users/alice/cards", json=bad).status_code == 422
    # update path persists the flat fee too
    body["emi"] = {"processing_fee_flat_paise": 29_900, "allowed_tenures_months": [3, 6, 12]}
    assert client.put("/users/alice/cards/my-card", json=body).status_code == 200
    assert client.get("/users/alice/cards/my-card").json()["emi"]["processing_fee_flat_paise"] == 29_900


def test_card_delete_without_history_is_child_first_hard_delete(client):
    mk_user(client)
    setup_card(client)
    assert client.delete("/users/alice/cards/C1").status_code == 409  # rules first
    r = client.delete("/users/alice/reward-rules/R_DEF")
    assert r.json()["action"] == "deleted" and r.json()["deleted"] == "R_DEF"
    r = client.delete("/users/alice/cards/C1")
    assert r.json()["action"] == "deleted" and client.get("/users/alice/cards").json() == []


def test_card_with_history_is_deactivated_not_deleted(client):
    mk_user(client)
    setup_card(client)
    history(client)
    before = client.get("/users/alice/gold/cycle-summary").json()["data"]
    r = client.delete("/users/alice/cards/C1")
    assert r.status_code == 200 and r.json()["action"] == "deactivated" and r.json()["deleted"] is None
    assert r.json()["pipeline"]["status"] in ("SUCCESS", "WARN")
    assert client.get("/users/alice/cards/C1").json()["is_active"] is False
    assert [x["rule_id"] for x in client.get("/users/alice/reward-rules").json()] == ["R_DEF"]
    after = client.get("/users/alice/gold/cycle-summary").json()["data"]
    assert [(x["billing_cycle"], x["purchases_paise"], x["rewards_earned_paise"]) for x in after] == \
           [(x["billing_cycle"], x["purchases_paise"], x["rewards_earned_paise"]) for x in before]
    # retired card: no new purchases, but the bill can still be paid
    p = client.post("/users/alice/transactions", json={"card_id": "C1", "txn_date": "2026-01-11", "amount_paise": 100})
    assert p.status_code == 409 and "deactivated" in p.json()["detail"]
    pay = client.post("/users/alice/cards/C1/payments", json={"amount_paise": 100_000, "payment_date": "2026-02-01",
                                                              "as_of": AS_OF})
    assert pay.status_code == 200 and pay.json()["transaction"]["txn_type"] == "PAYMENT"
    # reactivate through PUT
    card = card_body()
    assert client.put("/users/alice/cards/C1", json={**card, "is_active": True}).json()["card"]["is_active"] is True
    assert client.post("/users/alice/transactions", json={"card_id": "C1", "txn_date": "2026-01-11",
                                                          "amount_paise": 100, "as_of": AS_OF}).status_code == 200


def test_rule_update_and_deactivate_with_ledger_rows(client):
    mk_user(client)
    setup_card(client)
    history(client)
    ledger = lambda: client.get("/users/alice/gold/reward-ledger").json()["data"]  # noqa: E731
    assert ledger()[0]["reward_rate_bps"] == 100
    # in-place update of a rule that the ledger references
    r = client.put("/users/alice/reward-rules/R_DEF", json=rule_body("R_DEF", reward_rate_bps=300, rule_name="Renamed"))
    assert r.status_code == 200 and ledger()[0]["reward_rate_bps"] == 300
    # delete of a referenced rule => deactivation; ledger rebuilt without it (0 bps fallback), rule still exists
    r = client.delete("/users/alice/reward-rules/R_DEF")
    assert r.json()["action"] == "deactivated"
    assert client.get("/users/alice/reward-rules/R_DEF").json()["is_active"] is False
    assert ledger()[0]["match_type"] == "NONE" and ledger()[0]["capped_reward_paise"] == 0
    # reactivate
    client.put("/users/alice/reward-rules/R_DEF", json=rule_body("R_DEF", reward_rate_bps=300))
    assert ledger()[0]["capped_reward_paise"] == 3_000


def test_rule_delete_without_ledger_rows_is_hard_and_stale_rule_ids_are_gone(client):
    mk_user(client)
    setup_card(client)
    client.post("/users/alice/reward-rules", json=rule_body("R_X", match_type="CATEGORY", match_value="FOOD", priority=5))
    history(client)  # ledger only references R_DEF
    r = client.delete("/users/alice/reward-rules/R_X", params={"rebuild": False})
    assert r.json()["action"] == "deleted" and client.get("/users/alice/reward-rules/R_X").status_code == 404
    assert client.get("/users/alice/gold/reward-ledger").json()["count"] == 1  # gold untouched (no clearing)


def test_mapping_update_delete_with_history(client):
    mk_user(client)
    setup_card(client)
    m = {"map_id": "M1", "match_kind": "CONTAINS", "merchant_pattern": "S", "canonical_merchant": "SHOP",
         "category": "FOOD", "mcc_code": "5814", "priority": 10}
    client.post("/users/alice/merchant-map", json=m)
    history(client)
    assert client.get("/users/alice/silver/cycle-status").json()["count"] >= 1
    r = client.put("/users/alice/merchant-map/M1", json={**m, "category": "TRAVEL"})
    assert r.status_code == 200 and r.json()["pipeline"]["status"] in ("SUCCESS", "WARN")
    assert client.delete("/users/alice/merchant-map/M1").json()["deleted"] == "M1"
    assert client.get("/users/alice/gold/reward-ledger").json()["count"] == 1

def test_rule_repointed_to_another_card_with_ledger_rows(client):
    mk_user(client)
    setup_card(client)
    client.post("/users/alice/cards", json=card_body("C2"))
    history(client)
    r = client.put("/users/alice/reward-rules/R_DEF", json=rule_body("R_DEF", card_id="C2", reward_rate_bps=200))
    assert r.status_code == 200 and client.get("/users/alice/reward-rules/R_DEF").json()["card_id"] == "C2"
    assert client.get("/users/alice/gold/reward-ledger").json()["data"][0]["match_type"] == "NONE"  # C1 has no rule now

# --- delete a transaction (cascading cleanup) -----------------------------------------------------------
def _add(c, uid="alice", **body):
    body = {"card_id": "C1", "as_of": AS_OF, **body}
    r = c.post(f"/users/{uid}/transactions", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _ids_by_ref(c, uid="alice") -> dict:
    return {t["source_txn_ref"]: t for t in c.get(f"/users/{uid}/silver/transactions").json()["data"]}


def test_delete_regular_capped_and_emi_purchases_via_api(client):
    mk_user(client)
    client.post("/users/alice/cards", json=card_body())
    client.post("/users/alice/merchant-map", json={
        "map_id": "M1", "match_kind": "CONTAINS", "merchant_pattern": "STYLE", "canonical_merchant": "STYLE",
        "category": "FASHION", "priority": 10})
    client.post("/users/alice/reward-rules", json=rule_body("R_DEF"))
    client.post("/users/alice/reward-rules", json=rule_body(
        "R_FASH", match_type="CATEGORY", match_value="FASHION", reward_rate_bps=1000, is_capped=True,
        cap_amount_paise=5_000, cap_window_type="CYCLE", cap_group="FASH"))
    _add(client, txn_date="2026-01-05", merchant="Style Hub", amount_paise=40_000, txn_ref="F1")  # 4000 APPLIED
    _add(client, txn_date="2026-01-06", merchant="Style Hub", amount_paise=30_000, txn_ref="F2")  # 1000 PARTIAL_CAP
    _add(client, txn_date="2026-01-07", merchant="Shop", amount_paise=100_000, txn_ref="N1")
    _add(client, txn_date="2026-01-08", merchant="Shop", amount_paise=120_000, txn_ref="E1",
         is_emi_converted=True, emi_tenure_months=6)
    ids = _ids_by_ref(client)
    led = lambda: {e["txn_id"]: e for e in client.get("/users/alice/gold/reward-ledger").json()["data"]}  # noqa: E731
    assert (led()[ids["F2"]["txn_id"]]["capped_reward_paise"], led()[ids["F2"]["txn_id"]]["cap_status"]) == (1_000, "PARTIAL_CAP")

    # regular purchase
    r = client.delete(f"/users/alice/transactions/{ids['N1']['txn_id']}")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["deleted"]["txn_id"] == ids["N1"]["txn_id"] and body["status"] in ("SUCCESS", "WARN")
    assert ids["N1"]["txn_id"] not in led() and "N1" not in _ids_by_ref(client)
    jan = client.get("/users/alice/gold/cycle-summary", params={"billing_cycle": "2026-01"}).json()["data"][0]
    assert jan["purchases_paise"] == 70_000  # F1 + F2 (the EMI principal is never spend)

    # capped purchase: F2 gets the headroom F1 consumed
    assert client.delete(f"/users/alice/transactions/{ids['F1']['txn_id']}").status_code == 200
    f2 = led()[ids["F2"]["txn_id"]]
    assert (f2["capped_reward_paise"], f2["cap_status"]) == (3_000, "APPLIED")
    usage = client.get("/users/alice/gold/cap-usage").json()["data"]
    assert [(u["used_paise"], u["remaining_paise"]) for u in usage] == [(3_000, 2_000)]

    # EMI purchase: plan and every installment go, with their cycles' EMI amounts
    e1 = ids["E1"]["txn_id"]
    assert client.get("/users/alice/silver/emi-schedules", params={"txn_id": e1}).json()["count"] == 6
    assert client.delete(f"/users/alice/transactions/{e1}").status_code == 200
    assert client.get("/users/alice/silver/emi-schedules").json()["count"] == 0
    assert client.get("/users/alice/silver/emi-plans").json()["count"] == 0
    cs = client.get("/users/alice/gold/cycle-summary").json()["data"]
    assert [c["billing_cycle"] for c in cs] == ["2026-01"] and cs[0]["emi_installments_paise"] == 0
    assert set(_ids_by_ref(client)) == {"F2"}

    assert client.delete("/users/alice/transactions/txn_nope").status_code == 404
    assert client.delete(f"/users/ghost/transactions/{e1}").status_code == 404


def test_delete_purchase_with_refund_is_refused_until_the_refund_is_deleted(client):
    mk_user(client)
    setup_card(client)
    _add(client, txn_date="2026-01-05", amount_paise=50_000, txn_ref="P1")
    _add(client, txn_date="2026-01-20", amount_paise=10_000, txn_type="REFUND", ref_txn_id="P1")
    ids = {t["txn_type"]: t for t in client.get("/users/alice/silver/transactions").json()["data"]}
    assert ids["PURCHASE"]["refund_count"] == 1 and ids["REFUND"]["refund_count"] == 0
    r = client.delete(f"/users/alice/transactions/{ids['PURCHASE']['txn_id']}")
    assert r.status_code == 409 and "refund" in r.json()["detail"]
    assert client.get("/users/alice/silver/transactions").json()["count"] == 2  # nothing changed
    assert client.delete(f"/users/alice/transactions/{ids['REFUND']['txn_id']}").status_code == 200
    assert client.get("/users/alice/gold/reward-ledger", params={"entry_type": "CLAWBACK"}).json()["count"] == 0
    assert client.delete(f"/users/alice/transactions/{ids['PURCHASE']['txn_id']}").status_code == 200
    assert client.get("/users/alice/gold/reward-ledger").json()["count"] == 0


def test_refund_dated_before_its_purchase_is_rejected_manually_and_on_upload(client):
    mk_user(client)
    setup_card(client)
    _add(client, txn_date="2026-01-10", amount_paise=50_000, txn_ref="P1")
    files = lambda: sorted(p.name for p in client.inbox.glob("alice/*.csv"))  # noqa: E731
    landed = files()
    r = client.post("/users/alice/transactions", json={"card_id": "C1", "txn_date": "2026-01-09", "amount_paise": 100,
                                                       "txn_type": "REFUND", "ref_txn_id": "P1", "as_of": AS_OF})
    assert r.status_code == 422 and "before its original purchase" in r.json()["detail"]
    assert files() == landed
    same_day = _add(client, txn_date="2026-01-10", amount_paise=100, txn_type="REFUND", ref_txn_id="P1")
    assert same_day["transaction"]["ref_txn_id"] is not None
    landed = files()

    # upload: the purchase in the same file, or one already recorded
    for rows in ([txn("C1", "2026-01-12", "10.00", txn_ref="X1"),
                  txn("C1", "2026-01-11", "5.00", "REFUND", ref_txn_id="X1")],
                 [txn("C1", "2026-01-01", "5.00", "REFUND", ref_txn_id="P1")]):
        r = upload(client, "alice", csv_bytes(rows))
        assert r.status_code == 422 and any("before its original purchase" in d for d in r.json()["detail"]), r.text
        assert files() == landed
    ok = upload(client, "alice", csv_bytes([txn("C1", "2026-01-12", "10.00", txn_ref="X1"),
                                            txn("C1", "2026-01-12", "5.00", "REFUND", ref_txn_id="X1")]))
    assert ok.status_code == 200 and ok.json()["status"] in ("SUCCESS", "WARN")


def test_transactions_carry_emi_status_and_catch_up_posts_opened_cycles(client):
    mk_user(client)
    setup_card(client)
    assert client.post("/users/alice/pipeline/catch-up").json()["ran"] is False  # nothing entered yet
    # card cycles start on the 1st: as of 2026-02-15 installments 1 (2026-01) and 2 (2026-02) have posted
    _add(client, txn_date="2026-01-25", amount_paise=120_000, txn_ref="E1", is_emi_converted=True,
         emi_tenure_months=6, as_of="2026-02-15")
    (t,) = client.get("/users/alice/silver/transactions").json()["data"]
    assert (t["emi_status"], t["emi_installments_posted"], t["refund_count"]) == ("OPEN", 2, 0)
    sched = client.get("/users/alice/silver/emi-schedules", params={"txn_id": t["txn_id"]}).json()["data"]
    assert [s["is_posted"] for s in sched] == [True, True, False, False, False, False]
    assert [s["posts_on"] for s in sched][1:3] == ["2026-02-01", "2026-03-01"]
    (plan,) = client.get("/users/alice/silver/emi-plans").json()["data"]
    assert (plan["plan_status"], plan["next_cycle"]) == ("OPEN", "2026-03")
    assert [c["billing_cycle"] for c in client.get("/users/alice/gold/cycle-summary").json()["data"]] == [
        "2026-01", "2026-02"]
    assert client.get("/users/alice/silver/emi-plans", params={"plan_status": "CLOSED"}).json()["count"] == 0

    # a later visit: catch-up re-runs as of today, the remaining cycles open and the plan closes
    r = client.post("/users/alice/pipeline/catch-up")
    assert r.status_code == 200 and r.json()["ran"] is True
    (plan,) = client.get("/users/alice/silver/emi-plans").json()["data"]
    assert (plan["installments_posted"], plan["plan_status"], plan["next_cycle"]) == (6, "CLOSED", None)
    cycles = [c["billing_cycle"] for c in client.get("/users/alice/gold/cycle-summary").json()["data"]]
    assert cycles[:6] == ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"]
    assert client.post("/users/alice/pipeline/catch-up").json()["ran"] is False  # already current


# --- refund bounds: 0 < amount <= remaining refundable ------------------------------------------------------
def _refundable(c, ref="P1", uid="alice"):
    t = _ids_by_ref(c, uid)[ref]
    return t["refunded_paise"], t["refundable_paise"]


def _refund(c, amount, ref="P1", d="2026-01-20", uid="alice"):
    return c.post(f"/users/{uid}/transactions", json={"card_id": "C1", "txn_date": d, "amount_paise": amount,
                                                       "txn_type": "REFUND", "ref_txn_id": ref, "as_of": AS_OF})


def test_refund_amount_bounds_and_partial_refunds(client):
    mk_user(client)
    setup_card(client)
    _add(client, txn_date="2026-01-05", amount_paise=100_000, txn_ref="P1", merchant="Shop")
    assert _refundable(client) == (0, 100_000)
    files = lambda: sorted(p.name for p in client.inbox.glob("alice/*.csv"))  # noqa: E731
    landed = files()

    for bad in (0, -5):  # zero / negative never reach the ledger
        assert _refund(client, bad).status_code == 422
    r = _refund(client, 100_001)  # remaining + 1
    assert r.status_code == 422
    assert r.json()["detail"] == ("a refund of ₹1,000.01 is more than the ₹1,000.00 still refundable on the original"
                                  " purchase (₹1,000.00, ₹0.00 already refunded)")
    assert files() == landed  # nothing stored for rejected refunds

    # multiple partial refunds: each is bounded by what the earlier ones left
    assert _refund(client, 30_000).status_code == 200
    assert _refundable(client) == (30_000, 70_000)
    assert _refund(client, 70_001).status_code == 422
    assert _refund(client, 70_000, d="2026-01-21").status_code == 200  # exactly the remaining amount
    assert _refundable(client) == (100_000, 0)
    r = _refund(client, 1, d="2026-01-22")
    assert r.status_code == 422 and "already fully refunded" in r.json()["detail"]
    for t in client.get("/users/alice/silver/transactions").json()["data"]:
        assert (t["refunded_paise"], t["refundable_paise"]) == ((100_000, 0) if t["txn_type"] == "PURCHASE" else (None, None))

    # deleting a refund frees exactly its amount again; the ledger claws back only what is still refunded
    first = next(t for t in client.get("/users/alice/silver/transactions", params={"txn_type": "REFUND"}).json()["data"]
                 if t["amount_paise"] == 30_000)
    assert client.delete(f"/users/alice/transactions/{first['txn_id']}").status_code == 200
    assert _refundable(client) == (70_000, 30_000)
    assert _refund(client, 30_001, d="2026-01-23").status_code == 422
    assert _refund(client, 30_000, d="2026-01-23").status_code == 200
    claw = client.get("/users/alice/gold/reward-ledger", params={"entry_type": "CLAWBACK"}).json()["data"]
    assert sum(c["capped_reward_paise"] for c in claw) == 1_000  # the whole 1% accrual, never more


def test_refund_needs_a_recorded_original_on_the_same_card(client):
    mk_user(client)
    setup_card(client)
    assert client.post("/users/alice/cards", json=card_body("C2")).status_code == 201
    _add(client, txn_date="2026-01-05", amount_paise=100_000, txn_ref="P1")
    for ref, card in (("NOPE", "C1"), ("P1", "C2")):
        r = client.post("/users/alice/transactions", json={"card_id": card, "txn_date": "2026-01-20", "amount_paise": 100,
                                                           "txn_type": "REFUND", "ref_txn_id": ref, "as_of": AS_OF})
        assert r.status_code == 422 and "original purchase was not found" in r.json()["detail"]


def test_refund_bounds_on_upload_count_same_file_and_recorded_refunds(client):
    mk_user(client)
    setup_card(client)
    _add(client, txn_date="2026-01-05", amount_paise=100_000, txn_ref="P1")
    _refund(client, 60_000)
    files = lambda: sorted(p.name for p in client.inbox.glob("alice/*.csv"))  # noqa: E731
    landed = files()

    over = upload(client, "alice", csv_bytes([txn("C1", "2026-01-10", "10.00", txn_ref="X1"),
                                              txn("C1", "2026-01-11", "6.00", "REFUND", ref_txn_id="X1"),
                                              txn("C1", "2026-01-12", "5.00", "REFUND", ref_txn_id="X1"),   # 6 + 5 > 10
                                              txn("C1", "2026-01-12", "400.01", "REFUND", ref_txn_id="P1")]))  # 400 left
    assert over.status_code == 422
    assert over.json()["detail"] == [
        "row 3: a refund of ₹5.00 is more than the ₹4.00 still refundable on the original purchase (₹10.00, ₹6.00"
        " already refunded)",
        "row 4: a refund of ₹400.01 is more than the ₹400.00 still refundable on the original purchase (₹1,000.00,"
        " ₹600.00 already refunded)"]
    assert files() == landed

    exact = csv_bytes([txn("C1", "2026-01-10", "10.00", txn_ref="X1"),
                       txn("C1", "2026-01-11", "6.00", "REFUND", ref_txn_id="X1"),
                       txn("C1", "2026-01-12", "-4.00", "REFUND", ref_txn_id="X1"),     # negative = refund of 4.00
                       txn("C1", "2026-01-12", "400.00", "REFUND", ref_txn_id="P1")])
    assert upload(client, "alice", exact).status_code == 200
    assert (_refundable(client, "X1"), _refundable(client, "P1")) == ((1_000, 0), (100_000, 0))
    # re-uploads and overlapping exports carry already-landed refunds: not counted twice
    assert upload(client, "alice", exact).status_code == 200
    overlap = csv_bytes([txn("C1", "2026-01-10", "10.00", txn_ref="X1"),
                         txn("C1", "2026-01-11", "6.00", "REFUND", ref_txn_id="X1"),
                         txn("C1", "2026-01-12", "-4.00", "REFUND", ref_txn_id="X1"),
                         txn("C1", "2026-01-13", "2.00", txn_ref="X2")])
    assert upload(client, "alice", overlap, name="overlap.csv").status_code == 200
    r = upload(client, "alice", csv_bytes([txn("C1", "2026-01-14", "0.01", "REFUND", ref_txn_id="X1")]), name="late.csv")
    assert r.status_code == 422 and "already fully refunded" in r.json()["detail"][0]


# --- refund form autofill: the purchase read carries what the form pre-fills ---------------------------------
def test_purchase_read_carries_description_for_refund_autofill(client):
    mk_user(client)
    setup_card(client)
    _add(client, txn_date="2026-01-05", amount_paise=100_000, txn_ref="P1", merchant="Swiggy", description=" Order 4411 ")
    _add(client, txn_date="2026-01-06", amount_paise=20_000, txn_ref="P2", merchant="Myntra")  # no description
    ids = _ids_by_ref(client)
    assert (ids["P1"]["merchant_raw"], ids["P1"]["description"], ids["P1"]["refundable_paise"]) == ("Swiggy", "Order 4411", 100_000)
    assert ids["P2"]["description"] is None  # blank -> null: the form leaves Description empty, no override note
    picker = client.get("/users/alice/silver/transactions", params={"card_id": "C1", "txn_type": "PURCHASE"}).json()["data"]
    assert {t["source_txn_ref"]: t["description"] for t in picker} == {"P1": "Order 4411", "P2": None}
    assert len(client.get("/users/alice/silver/transactions").json()["data"]) == 2  # the join adds no rows


def test_refund_with_edited_autofill_fields_keeps_strict_bounds_until_nothing_is_refundable(client):
    mk_user(client)
    setup_card(client)
    _add(client, txn_date="2026-01-05", amount_paise=100_000, txn_ref="P1", merchant="Swiggy", description="Order 4411")
    edited = {"card_id": "C1", "txn_date": "2026-01-20", "txn_type": "REFUND", "ref_txn_id": "P1", "as_of": AS_OF,
              "merchant": "Swiggy Instamart", "description": "Partial: 1 item"}
    # merchant/description overrides never relax the amount bound: 0 < amount <= remaining refundable
    for bad in (0, 100_001):
        assert client.post("/users/alice/transactions", json={**edited, "amount_paise": bad}).status_code == 422
    r = client.post("/users/alice/transactions", json={**edited, "amount_paise": 40_000})
    assert r.status_code == 200, r.text
    (ref,) = client.get("/users/alice/silver/transactions", params={"txn_type": "REFUND"}).json()["data"]
    assert (ref["merchant_raw"], ref["description"], ref["amount_paise"]) == ("Swiggy Instamart", "Partial: 1 item", 40_000)
    assert _refundable(client) == (40_000, 60_000)  # what the next autofill pre-fills
    assert client.post("/users/alice/transactions", json={**edited, "amount_paise": 60_001}).status_code == 422
    assert client.post("/users/alice/transactions", json={**edited, "amount_paise": 60_000}).status_code == 200
    # nothing refundable left: the read says 0 (the form locks), and the API refuses any amount
    assert _refundable(client) == (100_000, 0)
    r = client.post("/users/alice/transactions", json={**edited, "amount_paise": 1})
    assert r.status_code == 422 and "already fully refunded" in r.json()["detail"]


# --- config checks: lint detail for System Health, by name, never by internal id ------------------------------
def test_config_checks_list_lint_by_display_name_not_id(client):
    mk_user(client)
    setup_card(client)
    assert client.get("/users/alice/config-checks").json() == []
    r = client.post("/users/alice/reward-rules", json=rule_body("r_dining_9f3", match_type="CATEGORY", match_value="DINING",
                                                                rule_name="Dining 5%", priority=10, reward_rate_bps=150))
    assert r.status_code == 201 and r.json()["lint_warnings"]  # the save response still carries it for the client
    checks = client.get("/users/alice/config-checks").json()
    rate = next(c for c in checks if c["code"] == "LABEL_RATE")
    assert rate["subject"] == "Rule “Dining 5%”" and rate["severity"] == "WARN"
    assert all("r_dining_9f3" not in c["subject"] for c in checks)
    assert client.get("/users/ghost/config-checks").status_code == 404


def test_config_check_wording_is_plain_english(client):
    mk_user(client)
    setup_card(client)
    client.post("/users/alice/reward-rules", json=rule_body("r1", match_type="CATEGORY", match_value="DINING",
                                                            rule_name="Excluded 5% monthly shared", priority=10,
                                                            reward_rate_bps=150))
    checks = client.get("/users/alice/config-checks").json()
    assert {c["code"] for c in checks} >= {"LABEL_RATE", "LABEL_WINDOW", "LABEL_EXCLUDED", "LABEL_SHARED_CAP"}
    text = " ".join(c["detail"] for c in checks)
    assert "The name says 5%, but the reward rate is 1.5%." in text
    for jargon in ("bps", "reward_rate", "is_excluded", "cap_group", "DEFAULT"):
        assert jargon not in text
