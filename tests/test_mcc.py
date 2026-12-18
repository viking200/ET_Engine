"""Optional MCC on reward rules and transactions, and the MCC-inconsistency meaning of UNMAPPED_MERCHANT_RATE."""

from __future__ import annotations

import duckdb
import pytest
from fastapi.testclient import TestClient

from cc_engine.api import create_app
from cc_engine.bronze import ingest_file, parse_record
from cc_engine.config_loader import init_schema, missing_columns, read_config, register_user, stale_checks
from cc_engine.control import start_run
from cc_engine.dq import run_dq
from cc_engine.silver import build_silver

from conftest import CSV_HEADER, SQL_DIR, TEST_USER, build_all, fetch_dicts, txn, write_csv

U = "/users/alice"
AS_OF = "2026-04-01"


@pytest.fixture
def client(tmp_path):
    app = create_app(":memory:", inbox_dir=tmp_path / "inbox")
    with TestClient(app) as c:
        assert c.post("/users", json={"user_id": "alice", "display_name": "Alice"}).status_code == 201
        card = {"card_id": "C1", "display_name": "Card", "cycle_start_day": 1, "due_days_after_cycle_end": 20}
        assert c.post(f"{U}/cards", json=card).status_code == 201
        yield c


def rule(rule_id="R1", value="Corner Cafe", **kw):
    return {"rule_id": rule_id, "card_id": "C1", "rule_name": rule_id, "match_type": "MERCHANT",
            "match_value": value, "reward_rate_bps": 500, **kw}


def purchase(ref, merchant="Corner Cafe", amount_paise=10_000, **kw):
    return {"card_id": "C1", "txn_date": "2026-03-05", "merchant": merchant, "amount_paise": amount_paise,
            "txn_ref": ref, "as_of": AS_OF, **kw}


def mcc_check(payload):
    return next(d for d in payload["dq_results"] if d["check_name"] == "UNMAPPED_MERCHANT_RATE")


def post_txn(client, body):
    res = client.post(f"{U}/transactions", json=body)
    assert res.status_code == 200, res.text
    return res.json()


# --- rules and transactions accept an optional MCC -------------------------------------------------
def test_rule_mcc_is_optional_stored_and_editable(client):
    assert client.post(f"{U}/reward-rules", json=rule()).json()["rule"]["mcc_code"] is None
    for blank in ("", "  ", None):
        assert client.put(f"{U}/reward-rules/R1", json=rule(mcc_code=blank)).json()["rule"]["mcc_code"] is None
    assert client.put(f"{U}/reward-rules/R1", json=rule(mcc_code="5814")).status_code == 200
    assert client.get(f"{U}/reward-rules/R1").json()["mcc_code"] == "5814"
    created = client.post(f"{U}/reward-rules", json=rule("R2", "Book Shop", mcc_code="0742"))
    assert created.json()["rule"]["mcc_code"] == "0742"


@pytest.mark.parametrize("bad", ["581", "58144", "58a4", 5814])
def test_bad_mcc_is_rejected_on_rules_and_transactions(client, bad):
    assert client.post(f"{U}/reward-rules", json=rule(mcc_code=bad)).status_code == 422
    assert client.post(f"{U}/transactions", json=purchase("T1", mcc_code=bad)).status_code == 422


@pytest.mark.parametrize("extra", [{}, {"mcc_code": ""}, {"mcc_code": None}])
def test_transaction_without_mcc_or_mapping_flows_to_gold(client, extra):
    assert client.post(f"{U}/reward-rules", json=rule()).status_code == 201
    out = post_txn(client, purchase("T1", **extra))
    assert out["status"] == "SUCCESS"
    assert out["transaction"]["txn_mcc_code"] is None and out["transaction"]["mcc_code"] is None
    ledger = client.get(f"{U}/gold/reward-ledger").json()["data"]
    assert [(r["rule_id"], r["capped_reward_paise"]) for r in ledger] == [("R1", 500)]


@pytest.mark.parametrize("rule_mcc,txn_mcc", [(None, "5814"), ("5814", None), ("5814", "5814")])
def test_one_sided_or_matching_mcc_is_not_an_inconsistency(client, rule_mcc, txn_mcc):
    client.post(f"{U}/reward-rules", json=rule(mcc_code=rule_mcc))
    out = post_txn(client, purchase("T1", mcc_code=txn_mcc))
    assert out["status"] == "SUCCESS" and mcc_check(out)["passed"]
    assert out["transaction"]["txn_mcc_code"] == txn_mcc


# --- the two inconsistency triggers -------------------------------------------------------------------
def test_transaction_mcc_contradicting_its_merchant_rule_warns_but_still_earns(client):
    client.post(f"{U}/reward-rules", json=rule(mcc_code="5814"))
    out = post_txn(client, purchase("T1", mcc_code="5411"))
    d = mcc_check(out)
    assert out["status"] == "WARN" and not d["passed"]
    assert d["detail"] == "txn_mcc_contradicts_rule=1; mcc_mismatch=5411|5814|CORNER CAFE"
    assert client.get(f"{U}/gold/reward-ledger").json()["data"][0]["capped_reward_paise"] == 500


def test_contradiction_needs_the_rule_to_match_the_purchase(client):
    client.post(f"{U}/reward-rules", json=rule(mcc_code="5814", min_txn_paise=50_000))
    client.post(f"{U}/reward-rules", json=rule("R2", "Elsewhere", mcc_code="4121"))
    out = post_txn(client, purchase("T1", mcc_code="5411"))  # below R1's minimum, not R2's merchant
    assert mcc_check(out)["passed"]


def test_conflicting_rule_mccs_for_one_merchant_on_a_card_warn(client):
    mapping = {"map_id": "M1", "match_kind": "CONTAINS", "merchant_pattern": "CAFE CORNER",
               "canonical_merchant": "CORNER CAFE", "category": "FOOD", "priority": 10}
    assert client.post(f"{U}/merchant-map", json=mapping).status_code == 201
    client.post(f"{U}/reward-rules", json=rule(mcc_code="5814"))
    client.post(f"{U}/reward-rules", json=rule("R2", "Cafe Corner", mcc_code="5814"))  # alias, same MCC
    assert mcc_check(post_txn(client, purchase("T1")))["passed"]
    client.put(f"{U}/reward-rules/R2", json=rule("R2", "Cafe Corner", mcc_code="5411"))
    d = mcc_check(client.get(f"{U}/runs/latest").json())
    assert not d["passed"] and d["detail"] == "conflicting_rule_mccs=1"
    client.put(f"{U}/reward-rules/R2", json=rule("R2", "Cafe Corner", mcc_code="5411", is_active=False))
    assert mcc_check(client.get(f"{U}/runs/latest").json())["passed"]


def test_spacing_variants_of_a_merchant_conflict_only_on_the_same_card(client):
    client.post(f"{U}/reward-rules", json=rule(mcc_code="5814"))
    card = {"card_id": "C2", "display_name": "Other", "cycle_start_day": 1, "due_days_after_cycle_end": 20}
    client.post(f"{U}/cards", json=card)
    client.post(f"{U}/reward-rules", json=rule("R2", "Corner  Cafe", mcc_code="5411", card_id="C2"))
    assert mcc_check(post_txn(client, purchase("T1")))["passed"]
    client.post(f"{U}/reward-rules", json=rule("R3", "Corner  Cafe", mcc_code="5411"))
    assert not mcc_check(client.get(f"{U}/runs/latest").json())["passed"]


# --- landing and silver ------------------------------------------------------------------------------
def test_csv_mcc_is_optional_and_not_part_of_row_identity():
    base = dict(card_id="C1", txn_date="2026-03-05", amount="100", txn_type="PURCHASE")
    without, _ = parse_record(base)
    with_mcc, _ = parse_record({**base, "mcc_code": " 5411 "})
    assert (without.mcc_code, with_mcc.mcc_code) == (None, "5411")
    assert without.business_key() == with_mcc.business_key()
    assert [i.code for i in parse_record({**base, "mcc_code": "54"})[1]] == ["BAD_MCC"]


def test_silver_runs_without_an_mcc_column_and_with_blank_values(db, tmp_path):
    build_all(db, tmp_path, [txn("SLICE", "2026-03-05", "100", merchant="Corner Cafe", txn_ref="A")], as_of=AS_OF)
    row = txn("SLICE", "2026-03-06", "100", merchant="AMAZON", txn_ref="B") + [""]  # blank mcc_code
    run_id = start_run(db, TEST_USER)
    ingest_file(db, TEST_USER, write_csv(tmp_path / "m.csv", [row], CSV_HEADER + ["mcc_code"]), run_id)
    build_silver(db, TEST_USER, run_id)
    got = fetch_dicts(db, "SELECT source_txn_ref, txn_mcc_code FROM silver_transactions ORDER BY source_txn_ref")
    assert [(r["source_txn_ref"], r["txn_mcc_code"]) for r in got] == [("A", None), ("B", None)]
    assert next(d for d in run_dq(db, TEST_USER, run_id) if d.check_name == "UNMAPPED_MERCHANT_RATE").passed


# --- existing database files ---------------------------------------------------------------------------
def test_database_without_the_mcc_columns_is_upgraded_keeping_rows(tmp_path):
    old = tmp_path / "old_sql"
    old.mkdir()
    names = ("    mcc_code            VARCHAR  CHECK (mcc_code IS NULL OR regexp_full_match(mcc_code, '[0-9]{4}(, [0-9]{4})*')),",
             "    mcc_code_raw ", "    txn_mcc_code ")
    removed = 0
    for p in SQL_DIR.glob("[0-9][0-9]_*.sql"):
        lines = p.read_text(encoding="utf-8-sig").splitlines()
        kept = [line for line in lines if not line.startswith(names)]
        removed += len(lines) - len(kept)
        (old / p.name).write_text("\n".join(kept), encoding="utf-8")
    assert removed == 3
    con = duckdb.connect(str(tmp_path / "old.duckdb"))
    for p in sorted(old.glob("*.sql")):
        con.execute(p.read_text(encoding="utf-8"))
    register_user(con, TEST_USER, "Test User")
    con.execute("INSERT INTO cfg_cards (user_id, card_id, display_name, issuer, cycle_start_day,"
                " due_days_after_cycle_end, reward_unit, unit_value_paise_num, unit_value_paise_den)"
                " VALUES (?, 'C1', 'Card', 'Bank', 1, 20, 'CASHBACK', 1, 1)", [TEST_USER])
    con.execute("INSERT INTO cfg_reward_rules (user_id, rule_id, card_id, rule_name, match_type, priority,"
                " reward_rate_bps) VALUES (?, 'R1', 'C1', 'Base', 'DEFAULT', 100, 100)", [TEST_USER])
    assert len(missing_columns(con)) == 3
    init_schema(con, SQL_DIR)
    assert missing_columns(con) == []
    assert [(r.rule_id, r.mcc_code) for r in read_config(con, TEST_USER).rules] == [("R1", None)]
    con.close()


# --- several MCCs on one rule -------------------------------------------------------------------------
@pytest.mark.parametrize("given,stored", [
    ("5311, 5411, 5811", "5311, 5411, 5811"),
    (" 5311 ,5411,  5311 , 5811,", "5311, 5411, 5811"),  # trimmed and de-duplicated
    ("5411,0742,5411", "5411, 0742"),                     # first-seen order is kept
    ("5411,", "5411"),
    ("", None), ("  ", None), (" , ", None), (None, None),
])
def test_rule_mcc_list_is_normalised_and_deduplicated(client, given, stored):
    res = client.post(f"{U}/reward-rules", json=rule(mcc_code=given))
    assert res.status_code == 201, res.text
    assert res.json()["rule"]["mcc_code"] == stored
    assert client.get(f"{U}/reward-rules/R1").json()["mcc_code"] == stored


@pytest.mark.parametrize("bad,named", [
    ("58110", "'58110'"),
    ("5311, 58110, 5811", "'58110'"),
    ("5311,abcd", "'abcd'"),
    ("5311, 541", "'541'"),
    ("5311; 5411", "'5311; 5411'"),
    ("54 11", "'54 11'"),
    ("58110, 12", "'58110', '12' are not"),
])
def test_one_malformed_entry_refuses_the_whole_list_and_is_named(client, bad, named):
    assert client.post(f"{U}/reward-rules", json=rule(mcc_code="5814")).status_code == 201
    res = client.put(f"{U}/reward-rules/R1", json=rule(mcc_code=bad))
    assert res.status_code == 422 and named in res.json()["detail"][0]["msg"]
    assert client.get(f"{U}/reward-rules/R1").json()["mcc_code"] == "5814"  # nothing saved, nothing cut short
    assert client.post(f"{U}/reward-rules", json=rule("R2", "Book Shop", mcc_code=bad)).status_code == 422


def test_a_transaction_still_takes_one_mcc_only(client):
    assert client.post(f"{U}/transactions", json=purchase("T1", mcc_code="5311, 5411")).status_code == 422


@pytest.mark.parametrize("txn_mcc", [None, "", "5311", "5411", "5811"])
def test_no_mcc_or_any_listed_mcc_does_not_warn(client, txn_mcc):
    client.post(f"{U}/reward-rules", json=rule(mcc_code="5311, 5411, 5811"))
    out = post_txn(client, purchase("T1", mcc_code=txn_mcc))
    assert out["status"] == "SUCCESS" and mcc_check(out)["passed"]


def test_mcc_outside_the_list_warns_naming_it_until_the_rule_allows_it(client):
    client.post(f"{U}/reward-rules", json=rule(mcc_code="5311, 5411"))
    out = post_txn(client, purchase("T1", mcc_code="5814"))
    d = mcc_check(out)
    assert out["status"] == "WARN" and d["severity"] == "WARN" and not d["passed"]
    assert d["detail"] == "txn_mcc_contradicts_rule=1; mcc_mismatch=5814|5311, 5411|CORNER CAFE"
    # the rule still matches: the MCC is only a check
    assert client.get(f"{U}/gold/reward-ledger").json()["data"][0]["capped_reward_paise"] == 500
    assert client.put(f"{U}/reward-rules/R1", json=rule(mcc_code="5311, 5411, 5814")).status_code == 200
    assert mcc_check(client.get(f"{U}/runs/latest").json())["passed"]


def test_rules_for_one_merchant_disagree_only_when_their_lists_differ(client):
    mapping = {"map_id": "M1", "match_kind": "CONTAINS", "merchant_pattern": "CAFE CORNER",
               "canonical_merchant": "CORNER CAFE", "category": "FOOD", "priority": 10}
    assert client.post(f"{U}/merchant-map", json=mapping).status_code == 201
    client.post(f"{U}/reward-rules", json=rule(mcc_code="5311, 5411"))
    client.post(f"{U}/reward-rules", json=rule("R2", "Cafe Corner", mcc_code="5411, 5311"))  # same list, any order
    assert mcc_check(post_txn(client, purchase("T1")))["passed"]
    client.put(f"{U}/reward-rules/R2", json=rule("R2", "Cafe Corner", mcc_code="5411"))
    assert mcc_check(client.get(f"{U}/runs/latest").json())["detail"] == "conflicting_rule_mccs=1"


def test_known_merchant_codes_are_the_single_codes_of_a_rules_list(client):
    client.post(f"{U}/reward-rules", json=rule(mcc_code="5311, 5411"))
    post_txn(client, purchase("T1", mcc_code="5411"))
    known = client.get(f"{U}/merchants").json()
    assert [(m["name"], m["mcc_codes"]) for m in known] == [("CORNER CAFE", ["5311", "5411"])]


def test_database_with_the_single_mcc_check_is_upgraded_keeping_rows(tmp_path):
    old = tmp_path / "old_sql"
    old.mkdir()
    for p in SQL_DIR.glob("[0-9][0-9]_*.sql"):
        text = p.read_text(encoding="utf-8-sig").replace("'[0-9]{4}(, [0-9]{4})*'", "'[0-9]{4}'")
        (old / p.name).write_text(text, encoding="utf-8")
    con = duckdb.connect(str(tmp_path / "old.duckdb"))
    for p in sorted(old.glob("*.sql")):
        con.execute(p.read_text(encoding="utf-8"))
    register_user(con, TEST_USER, "Test User")
    con.execute("INSERT INTO cfg_cards (user_id, card_id, display_name, issuer, cycle_start_day,"
                " due_days_after_cycle_end, reward_unit, unit_value_paise_num, unit_value_paise_den)"
                " VALUES (?, 'C1', 'Card', 'Bank', 1, 20, 'CASHBACK', 1, 1)", [TEST_USER])
    con.execute("INSERT INTO cfg_reward_rules (user_id, rule_id, card_id, rule_name, match_type, match_value, priority,"
                " reward_rate_bps, mcc_code) VALUES (?, 'R1', 'C1', 'Cafe', 'MERCHANT', 'CAFE', 30, 100, '5411')",
                [TEST_USER])
    assert [table for table, _ in stale_checks(con)] == ["cfg_reward_rules"]
    init_schema(con, SQL_DIR)
    assert stale_checks(con) == []
    assert [(r.rule_id, r.mcc_code) for r in read_config(con, TEST_USER).rules] == [("R1", "5411")]
    con.execute("UPDATE cfg_reward_rules SET mcc_code = '5311, 5411'")  # the database now takes a list
    with pytest.raises(duckdb.ConstraintException):
        con.execute("UPDATE cfg_reward_rules SET mcc_code = '58110'")
    con.close()


# --- the one-click allowlist fix offered in System Health ---------------------------------------------
def offers(client):
    found = client.get(f"{U}/mcc-mismatches").json()
    return sorted((o["rule_id"], o["mcc_code"], len(o["purchases"]), o["rule_mcc_code"]) for o in found)


def stored_mcc(client, rule_id="R1"):
    return client.get(f"{U}/reward-rules/{rule_id}").json()["mcc_code"]


def change(client, rule_id="R1", **body):
    return client.post(f"{U}/reward-rules/{rule_id}/mcc-codes", json=body)


def test_mismatches_are_offered_per_rule_and_code_and_reading_changes_nothing(client):
    client.post(f"{U}/reward-rules", json=rule(mcc_code="5311, 5411", min_txn_paise=5_000))
    client.post(f"{U}/reward-rules", json=rule("R2", "Book Shop"))  # lists no MCC: never offered
    post_txn(client, purchase("T1", mcc_code="5999"))
    post_txn(client, purchase("T2", amount_paise=20_000, mcc_code="5999"))
    post_txn(client, purchase("T3", amount_paise=30_000, mcc_code="5814"))
    post_txn(client, purchase("T4", amount_paise=40_000, mcc_code="5411"))   # on the list
    post_txn(client, purchase("T5", amount_paise=50_000))                    # no MCC
    post_txn(client, purchase("T6", amount_paise=1_000, mcc_code="7011"))    # below the rule's minimum
    post_txn(client, purchase("T7", merchant="Book Shop", mcc_code="5999"))
    assert offers(client) == [("R1", "5814", 1, "5311, 5411"), ("R1", "5999", 2, "5311, 5411")]
    first = client.get(f"{U}/mcc-mismatches").json()[0]
    assert (first["rule_name"], first["card_name"], first["merchant"]) == ("R1", "Card", "CORNER CAFE")
    assert set(first["purchases"][0]) == {"txn_id", "txn_date", "amount_paise", "merchant"}
    assert client.post(f"{U}/pipeline/run", json={"as_of": AS_OF}).status_code == 200
    assert stored_mcc(client) == "5311, 5411"


def test_importing_a_csv_with_another_mcc_never_changes_the_rule(client):
    client.post(f"{U}/reward-rules", json=rule(mcc_code="5311"))
    csv = "card_id,txn_date,amount,txn_type,merchant,mcc_code\nC1,2026-03-05,100,PURCHASE,Corner Cafe,5999\n"
    res = client.post(f"{U}/ingest/csv", files={"file": ("t.csv", csv, "text/csv")}, data={"as_of": AS_OF})
    assert res.status_code == 200, res.text
    assert stored_mcc(client) == "5311" and offers(client) == [("R1", "5999", 1, "5311")]


def test_one_click_adds_the_code_keeps_the_rest_and_rechecks(client):
    client.post(f"{U}/reward-rules", json=rule(mcc_code="5311, 5411"))
    post_txn(client, purchase("T1", mcc_code="5999"))
    post_txn(client, purchase("T2", amount_paise=20_000, mcc_code="5999"))
    post_txn(client, purchase("T3", amount_paise=30_000, mcc_code="5814"))
    before = client.get(f"{U}/reward-rules/R1").json()

    res = change(client, add=["5999"]).json()
    assert (res["previous_mcc_code"], res["rule"]["mcc_code"]) == ("5311, 5411", "5311, 5411, 5999")
    assert res["added"] == ["5999"] and res["removed"] == []
    assert [p["amount_paise"] for p in res["purchases"]] == [20_000, 10_000]  # only those this code clears, one day: largest first
    assert client.get(f"{U}/reward-rules/R1").json() == {**before, "mcc_code": "5311, 5411, 5999"}
    d = mcc_check(client.get(f"{U}/runs/latest").json())  # recomputed: the other code is still flagged
    assert d["detail"] == "txn_mcc_contradicts_rule=1; mcc_mismatch=5814|5311, 5411, 5999|CORNER CAFE"
    assert offers(client) == [("R1", "5814", 1, "5311, 5411, 5999")]

    again = change(client, add=["5999", "5411"]).json()  # already there: no repeat, nothing changes
    assert again["added"] == [] and again["rule"]["mcc_code"] == "5311, 5411, 5999"


def test_undo_takes_back_only_the_added_code_and_the_warning_returns(client):
    client.post(f"{U}/reward-rules", json=rule(mcc_code="5311"))
    post_txn(client, purchase("T1", mcc_code="5999"))
    assert change(client, add=["5999"]).status_code == 200
    assert mcc_check(client.get(f"{U}/runs/latest").json())["passed"]
    assert change(client, add=["6000"]).status_code == 200  # added since: Undo must keep it
    res = change(client, remove=["5999"]).json()
    assert res["removed"] == ["5999"] and res["rule"]["mcc_code"] == "5311, 6000"
    assert offers(client) == [("R1", "5999", 1, "5311, 6000")]
    assert not mcc_check(client.get(f"{U}/runs/latest").json())["passed"]


@pytest.mark.parametrize("body", [
    {}, {"add": []}, {"add": ["58110"]}, {"add": ["5999", "12"]}, {"add": "5999"}, {"add": [5999]},
    {"add": ["5999"], "reward_rate_bps": 9000},
])
def test_a_bad_change_is_refused_and_saves_nothing(client, body):
    client.post(f"{U}/reward-rules", json=rule(mcc_code="5311"))
    assert change(client, **body).status_code == 422
    assert stored_mcc(client) == "5311"


def test_the_fix_is_scoped_to_the_user_and_an_existing_rule(client):
    client.post(f"{U}/reward-rules", json=rule(mcc_code="5311"))
    post_txn(client, purchase("T1", mcc_code="5999"))
    assert change(client, "nope", add=["5999"]).status_code == 404
    assert client.post("/users", json={"user_id": "bob", "display_name": "Bob"}).status_code == 201
    assert client.post("/users/bob/reward-rules/R1/mcc-codes", json={"add": ["5999"]}).status_code == 404
    assert client.get("/users/bob/mcc-mismatches").json() == []
    assert stored_mcc(client) == "5311"


def config_checks(client, code):
    return [c for c in client.get(f"{U}/config-checks").json() if c["code"] == code]


def test_the_no_base_rule_check_is_the_same_after_unrelated_rule_edits(client):
    """A dismissal of 'Card has no base rule' is keyed by what this says (kind, card, wording): it must not move
    when another rule of the card is edited, an MCC is added, or a rule is added."""
    client.post(f"{U}/reward-rules", json=rule(mcc_code="5311"))  # a merchant rule only: no Base / Default rule
    before = config_checks(client, "NO_DEFAULT_RULE")
    assert [(c["subject"], c["severity"]) for c in before] == [("Card “Card”", "WARN")]
    post_txn(client, purchase("T1", mcc_code="5999"))
    assert change(client, add=["5999"]).status_code == 200                                      # an MCC added
    assert client.put(f"{U}/reward-rules/R1", json=rule(mcc_code="5311, 5411", reward_rate_bps=700)).status_code == 200
    assert client.post(f"{U}/reward-rules", json=rule("R2", "Book Shop", mcc_code="5942")).status_code == 201
    assert config_checks(client, "NO_DEFAULT_RULE") == before
    base = {"rule_id": "R9", "card_id": "C1", "rule_name": "Base", "match_type": "DEFAULT", "reward_rate_bps": 100}
    assert client.post(f"{U}/reward-rules", json=base).status_code == 201  # only a base rule ends it
    assert config_checks(client, "NO_DEFAULT_RULE") == []


# --- shared codes and the reward ledger -----------------------------------------------------------
def test_two_merchants_may_share_an_mcc(client):
    """Saving is never blocked (or flagged by the checks) because another merchant already uses the code."""
    assert client.post(f"{U}/reward-rules", json=rule(mcc_code="5814")).status_code == 201
    assert client.post(f"{U}/reward-rules", json=rule("R2", "Book Shop", mcc_code="5814")).status_code == 201
    assert mcc_check(post_txn(client, purchase("T1", mcc_code="5814")))["passed"]


def test_reward_ledger_carries_the_purchase_mcc_only_when_it_has_one(client):
    client.post(f"{U}/reward-rules", json=rule(mcc_code="5814"))
    post_txn(client, purchase("T1", mcc_code="0742"))
    post_txn(client, purchase("T2", amount_paise=20_000))  # no MCC of its own: the rule's is not borrowed
    post_txn(client, purchase("F1", amount_paise=5_000, mcc_code="0742", txn_type="REFUND", ref_txn_id="T1"))
    rows = client.get(f"{U}/gold/reward-ledger").json()["data"]
    seen = {(r["entry_type"], r["txn_amount_paise"]): r["mcc_code"] for r in rows}
    assert seen == {("ACCRUAL", 10_000): "0742", ("ACCRUAL", 20_000): None, ("CLAWBACK", 5_000): None}
