"""How the names in a mapping or a reward rule are written (models.MatchKey, models.RuleTarget) and matched (parsing.match_key).

  * A mapping's names are stored as silver stores those of a statement (``normalize_text``), so they meet again in silver, in
    reward rules and in the Budget Plotter. A reward rule keeps the spaces typed inside its name.
  * Neither spaces nor the way an accent was typed decides what a mapping or a rule matches. On a tie, the one written
    just as the statement has it applies.
  * Rows stored before that was so work without a migration, and what they matched they still match.
"""

from __future__ import annotations

import json
import random
import re
from collections import Counter
from datetime import date
from itertools import product
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from pydantic import TypeAdapter, ValidationError

from cc_engine.api import create_app
from cc_engine.bronze import ingest_file
from cc_engine.config_loader import import_config, lint_config, read_config, register_user, save_config
from cc_engine.control import start_run
from cc_engine.dq import mcc_mismatches
from cc_engine.gold import Rule, build_gold, order_rules, select_rule
from cc_engine.models import CardSpec, MatchKey, MerchantMappingSpec, RewardRuleSpec, RuleTarget, UserConfig
from cc_engine.parsing import match_key, normalize_text
from cc_engine.silver import _resolve_merchants, build_silver

from conftest import ROOT, SQL_DIR, TEST_USER, build_all, fetch_dicts, ledger_by_ref, txn, write_csv

NAMES = json.loads((ROOT / "web" / "src" / "contracts" / "names.json").read_text(encoding="utf-8"))
KEY, TARGET = TypeAdapter(MatchKey).validate_python, TypeAdapter(RuleTarget).validate_python
COMPOSED, SPLIT = "CAF\u00c9", "CAFE\u0301"  # one accent, typed with its letter and after it
# one name, written as statements have it and in another way
TWO_WAYS = [("CORNER CAFE", "CORNER  CAFE"), ("CORNER CAFE", "CORNER\u00a0CAFE"), (COMPOSED, SPLIT), (SPLIT, COMPOSED)]
AS_OF = "2026-05-01"


# --- how a name is stored ----------------------------------------------------------------------------------------------
@pytest.mark.parametrize("typed", [*(typed for typed, _, _ in NAMES["stored"]), "Corner\u00a0Cafe", "Corner \u2003 Cafe", "corner\ncafe"])
def test_a_mapping_stores_a_name_as_a_statement_does(typed):
    assert KEY(typed) == normalize_text(typed) == KEY(KEY(typed))


@pytest.mark.parametrize("typed, stored", [
    ("Corner  Cafe", "CORNER  CAFE"), ("  corner cafe ", "CORNER CAFE"), ("corner\tcafe", "CORNER\tCAFE"), ("stra\u00dfe", "STRASSE")])
def test_a_rule_keeps_the_spaces_typed_inside_its_name(typed, stored):
    assert TARGET(typed) == stored and normalize_text(stored) == normalize_text(typed)


@pytest.mark.parametrize("name", [KEY, TARGET], ids=["mapping", "rule"])
def test_the_length_that_counts_is_the_one_that_is_stored(name):
    """One letter can be two in upper case. Checked as typed, such a name passed, was too long when it was checked again,
    and the request failed with a 500."""
    assert len(name("a" * 118 + "\u00df")) == 120
    for bad, code in (("a" * 119 + "\u00df", "string_too_long"), ("a" * 121, "string_too_long"), ("  ", "string_too_short"), (5, "string_type")):
        with pytest.raises(ValidationError) as refused:
            name(bad)
        assert [e["type"] for e in refused.value.errors()] == [code]


def test_of_the_shared_samples_only_those_that_differ_in_how_an_accent_was_typed_match():
    """The pairs of names.json are two names each, however alike, and stay that."""
    pairs = [pair for group in ("alike", "different") for pair in NAMES[group]]
    assert {shows for a, b, shows in pairs if match_key(a) == match_key(b)} == {
        "an accent with its letter, or after it", "a nukta with its letter, or after it"}
    assert all(normalize_text(a) != normalize_text(b) for a, b, _ in pairs)
    assert match_key("CAF\uff25 \u00b2") == "CAF\uff25 \u00b2"  # a wide letter or a raised digit is not taken for the plain one


# --- the engine, on rows as they were stored before: only trimmed and in upper case -------------------------------------------
def old_mapping(con, map_id, pattern, merchant="MAPPED", category="THINGS", kind="CONTAINS", priority=10):
    con.execute("INSERT INTO cfg_merchant_map (user_id, map_id, match_kind, merchant_pattern, canonical_merchant, category, priority)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)", [TEST_USER, map_id, kind, pattern, merchant, category, priority])


def old_rule(con, rule_id, value, kind="MERCHANT", mcc=None):
    con.execute("INSERT INTO cfg_reward_rules (user_id, rule_id, card_id, rule_name, match_type, match_value, priority, reward_rate_bps, mcc_code)"
                " VALUES (?, ?, 'C1', ?, ?, ?, 30, 500, ?)", [TEST_USER, rule_id, rule_id, kind, value, mcc])


@pytest.fixture
def one_card(con):
    register_user(con, TEST_USER, "Test User")
    card = CardSpec(card_id="C1", display_name="Card", cycle_start_day=1, due_days_after_cycle_end=20).bind(TEST_USER)
    base = RewardRuleSpec(rule_id="BASE", card_id="C1", rule_name="Base", match_type="DEFAULT", reward_rate_bps=100).bind(TEST_USER)
    save_config(con, UserConfig(user_id=TEST_USER, cards=(card,), rules=(base,)))
    return con


def outcome(con, tmp_path, merchants):
    """(merchant, category, rule) of one purchase at each of these."""
    build_all(con, tmp_path, [txn("C1", "2026-03-05", "100", merchant=m, txn_ref=f"T{i}") for i, m in enumerate(merchants)], as_of=AS_OF)
    ledger = ledger_by_ref(con)
    rows = {r["source_txn_ref"]: r for r in fetch_dicts(con, "SELECT * FROM silver_transactions")}
    return [(rows[f"T{i}"]["merchant_key"], rows[f"T{i}"]["category"], ledger[f"T{i}"]["rule_id"]) for i in range(len(merchants))]


def stored(con):
    return fetch_dicts(con, "SELECT * FROM cfg_merchant_map ORDER BY map_id") + fetch_dicts(con, "SELECT * FROM cfg_reward_rules ORDER BY rule_id")


def dead_rules(con):
    return [i.subject for i in lint_config(read_config(con, TEST_USER)) if i.code == "DEAD_RULE"]


def test_a_pattern_matches_whatever_spaces_it_was_stored_with_and_is_not_rewritten(one_card, tmp_path):
    ways = list(product(("EXACT", "PREFIX", "CONTAINS"), ("  ", "\t", "\u00a0")))
    for i, (kind, space) in enumerate(ways):
        old_mapping(one_card, f"M{i}", f"CAFE{space}NO{i}", f"MAPPED {i}", kind=kind)
    before = stored(one_card)
    assert outcome(one_card, tmp_path, [f"Cafe No{i}" for i in range(len(ways))]) == [(f"MAPPED {i}", "THINGS", "BASE") for i in range(len(ways))]
    assert stored(one_card) == before


@pytest.mark.parametrize("name, pattern", [("BIG CAFE", "BIG CAFE"), ("BIG CAFE", "BIG  CAFE"), (f"BIG {COMPOSED}", f"BIG {SPLIT}"), (f"BIG {SPLIT}", f"BIG {COMPOSED}")])
def test_each_kind_of_pattern_looks_where_it_should(one_card, name, pattern):
    texts = [name, f"{name} 1", f"A {name}", name.replace(" ", "")]
    for kind, matched in (("EXACT", 1), ("PREFIX", 2), ("CONTAINS", 3)):
        old_mapping(one_card, "M1", pattern, kind=kind)
        assert [text for text, found in _resolve_merchants(one_card, TEST_USER, texts).items() if found[3]] == texts[:matched], kind
        one_card.execute("DELETE FROM cfg_merchant_map")


def test_a_mapping_and_a_rule_meet_whatever_spaces_either_was_stored_with(one_card, tmp_path):
    """A pair that had the same two spaces always worked. It still does, and so does every other pair."""
    ways = list(product(("MERCHANT", "CATEGORY"), (" ", "  "), (" ", "  ", "\t")))
    for i, (target, in_mapping, in_rule) in enumerate(ways):
        old_mapping(one_card, f"M{i}", f"NO{i}.", f"CAFE{in_mapping}{i}", f"FOOD{in_mapping}{i}")
        old_rule(one_card, f"R{i}", f"{'CAFE' if target == 'MERCHANT' else 'FOOD'}{in_rule}{i}", target)
    assert outcome(one_card, tmp_path, [f"no{i}. shop" for i in range(len(ways))]) == [(f"CAFE {i}", f"FOOD {i}", f"R{i}") for i in range(len(ways))]
    assert dead_rules(one_card) == []


def test_it_does_not_matter_how_an_accent_was_typed(one_card, tmp_path):
    ways = list(product((COMPOSED, SPLIT), repeat=2))
    for i, (in_mapping, in_rule) in enumerate(ways):
        old_mapping(one_card, f"M{i}", f"{in_mapping} NO{i}", f"{in_mapping} {i}", kind="PREFIX")
        old_rule(one_card, f"R{i}", f"{in_rule} {i}")
    for text in (COMPOSED, SPLIT):
        mapped = outcome(one_card, tmp_path, [f"{text} no{i} x" for i in range(len(ways))])
        assert mapped == [(f"{in_mapping} {i}", "THINGS", f"R{i}") for i, (in_mapping, _) in enumerate(ways)]
        one_card.execute("DELETE FROM bronze_transactions")
        # one that no mapping matches is matched by the rule too, and keeps its name as it came
        assert outcome(one_card, tmp_path, [f"{text} {i}" for i in range(len(ways))]) == [(f"{text} {i}", "OTHER", f"R{i}") for i in range(len(ways))]
        one_card.execute("DELETE FROM bronze_transactions")
    assert dead_rules(one_card) == []


def test_a_pattern_without_the_accent_matches_what_it_always_matched(one_card):
    """Text whose accent comes after its letter does begin with the bare letter, so such a pattern did match it."""
    old_mapping(one_card, "M1", "CAFE", kind="PREFIX")
    old_mapping(one_card, "M2", "BIG  CAFE", kind="PREFIX")  # as if it were saved now, with one space
    found = _resolve_merchants(one_card, TEST_USER, [f"{SPLIT} 1", f"{COMPOSED} 1", "CAFE 1", f"BIG {SPLIT} 1"])
    assert [merchant for merchant, *_ in found.values()] == ["MAPPED", f"{COMPOSED} 1", "MAPPED", "MAPPED"]


SAMPLES = json.loads(re.search(r"String\.raw`(\[.*?\n\])`", (ROOT / "web" / "src" / "merchantMap.test.ts").read_text(encoding="utf-8"), re.S)[1])


@pytest.mark.parametrize("entries, text, decides", [pytest.param(*row, id=shows) for shows, *row in SAMPLES])
def test_the_web_app_and_silver_agree_on_which_mapping_decides(one_card, entries, text, decides):
    """The web app says beforehand which category a purchase will get (merchantMap.ts); merchantMap.test.ts runs the same rows."""
    for map_id, kind, pattern, priority in entries:
        old_mapping(one_card, map_id, pattern, kind=kind, priority=priority)
    ((_, _, _, found),) = _resolve_merchants(one_card, TEST_USER, [normalize_text(text)]).values()
    assert found == decides

def test_without_a_mapping_a_merchant_is_its_own_name(one_card):
    assert _resolve_merchants(one_card, TEST_USER, ["", "A"]) == {"": ("UNKNOWN", "OTHER", None, None), "A": ("A", "OTHER", None, None)}


# --- a rule that no purchase can reach -------------------------------------------------------------------------------------
def reached(con, tmp_path, *purchases):
    """The rules these purchases earned by, each given as its merchant or as (merchant, the category in its statement)."""
    rows = [p if isinstance(p, tuple) else (p, "") for p in purchases]
    run_id = start_run(con, TEST_USER)
    header = ["card_id", "txn_date", "amount", "txn_type", "merchant", "category", "txn_ref"]
    file = write_csv(tmp_path / "s.csv", [["C1", "2026-03-05", "100", "PURCHASE", m, c, f"T{i}"] for i, (m, c) in enumerate(rows)], header)
    ingest_file(con, TEST_USER, file, run_id)  # the same purchases once more: they are there, and are only worked out anew
    build_silver(con, TEST_USER, run_id, date.fromisoformat(AS_OF))
    build_gold(con, TEST_USER, run_id)
    ledger = ledger_by_ref(con)
    return [ledger[f"T{i}"]["rule_id"] for i in range(len(rows))]


def test_a_rule_needs_no_mapping_so_the_first_one_that_is_made_does_not_put_the_others_in_doubt(one_card, tmp_path):
    """A purchase no mapping covers keeps its own name and its statement's category, or gets OTHER."""
    old_rule(one_card, "SHOP", "MYNTRA")
    old_rule(one_card, "FOOD", "GROCERIES", "CATEGORY")
    old_rule(one_card, "REST", "OTHER", "CATEGORY")
    purchases = ["Myntra", ("Corner Store", "Groceries"), "Somewhere"]
    assert (reached(one_card, tmp_path, *purchases), dead_rules(one_card)) == (["SHOP", "FOOD", "REST"], [])
    old_mapping(one_card, "M1", "SWIGGY", "SWIGGY", "DINING")
    old_mapping(one_card, "M2", "GROCER", "KIRANA", "HOUSEHOLD")  # a merchant called like a category has nothing to do with it
    assert (reached(one_card, tmp_path, *purchases), dead_rules(one_card)) == (["SHOP", "FOOD", "REST"], [])


@pytest.mark.parametrize("kind, pattern", [("EXACT", "SWIGGY INSTAMART"), ("PREFIX", "SWIGGY"), ("CONTAINS", "INSTA"), ("CONTAINS", "GY  IN")])
@pytest.mark.parametrize("name", ["SWIGGY INSTAMART", "SWIGGY  INSTAMART"])
def test_a_rule_whose_merchant_a_mapping_calls_something_else_is_reported(one_card, tmp_path, name, kind, pattern):
    old_rule(one_card, "R1", name)
    assert (reached(one_card, tmp_path, "Swiggy Instamart"), dead_rules(one_card)) == (["R1"], [])
    old_mapping(one_card, "M1", pattern, "FOODCO", kind=kind)
    assert (reached(one_card, tmp_path, "Swiggy Instamart"), dead_rules(one_card)) == (["BASE"], ["rule R1"])
    (why,) = [i.message for i in lint_config(read_config(one_card, TEST_USER)) if i.code == "DEAD_RULE"]
    assert why == f"Purchases at “{name}” get the merchant name “FOODCO” (Merchants in Setup), so this rule never sees them."


@pytest.mark.parametrize("why, mapping", [
    ("it is switched off", {"pattern": "SWIGGY", "merchant": "FOODCO", "kind": "PREFIX", "active": False}),
    ("it covers a longer name only", {"pattern": "SWIGGY INSTAMART", "merchant": "FOODCO", "kind": "PREFIX"}),
    ("it covers a shorter name only", {"pattern": "SWIGG", "merchant": "FOODCO", "kind": "EXACT"}),
    ("it leaves the name as it is", {"pattern": "SWIG", "merchant": "SWIGGY", "kind": "CONTAINS"}),
    ("another one gives the name", {"pattern": "SWIGGY", "merchant": "FOODCO", "kind": "EXACT", "also": ("BUNDL TECH", "SWIGGY")}),
], ids=lambda x: x if isinstance(x, str) else "")
def test_a_rule_that_some_purchase_still_reaches_is_not_reported(one_card, tmp_path, why, mapping):
    old_rule(one_card, "R1", "SWIGGY")
    old_mapping(one_card, "M1", mapping["pattern"], mapping["merchant"], kind=mapping["kind"])
    if "also" in mapping:
        old_mapping(one_card, "M2", *mapping["also"], kind="EXACT")
    if not mapping.get("active", True):
        one_card.execute("UPDATE cfg_merchant_map SET is_active = FALSE")
    assert "R1" in reached(one_card, tmp_path, "Swiggy", "Bundl Tech")
    assert dead_rules(one_card) == []


def test_an_exclusion_is_reported_too_and_a_rule_that_is_switched_off_is_not(one_card):
    old_rule(one_card, "R1", "SWIGGY")
    old_mapping(one_card, "M1", "SWIGGY", "FOODCO")
    one_card.execute("UPDATE cfg_reward_rules SET is_excluded = TRUE, reward_rate_bps = 0 WHERE rule_id = 'R1'")
    assert dead_rules(one_card) == ["rule R1"]
    one_card.execute("UPDATE cfg_reward_rules SET is_active = FALSE WHERE rule_id = 'R1'")
    assert dead_rules(one_card) == []


def test_what_is_reported_is_what_the_engine_never_gives_a_purchase(one_card):
    """On many small setups, held against what silver makes of every name in them: no false alarm, and none left out."""
    pick, names = random.Random(20261228), ["A", "AB", "ABA", "BA", "B", "CAFE", COMPOSED, SPLIT, f"A {COMPOSED}", f"A  {SPLIT}"]
    seen = Counter()
    for _ in range(80):
        one_card.execute("DELETE FROM cfg_merchant_map")
        one_card.execute("DELETE FROM cfg_reward_rules")
        for i in range(pick.randint(1, 4)):
            old_mapping(one_card, f"M{i}", pick.choice(names), pick.choice(names), kind=pick.choice(["EXACT", "PREFIX", "CONTAINS"]), priority=pick.randint(0, 2))
        rule_names = pick.sample(names, 3)
        for i, name in enumerate(rule_names):
            old_rule(one_card, f"R{i}", name)
        given = {match_key(m) for (m,) in one_card.execute("SELECT canonical_merchant FROM cfg_merchant_map").fetchall()}
        now = {match_key(found[0]) for found in _resolve_merchants(one_card, TEST_USER, [normalize_text(n) for n in names]).values()}
        dead = dead_rules(one_card)
        for i, name in enumerate(rule_names):
            key = match_key(name)
            seen[f"rule R{i}" in dead] += 1
            assert (f"rule R{i}" in dead) == (key not in given and key not in now), (name, stored(one_card))
    assert min(seen[True], seen[False]) > 20


# --- two that match the same ---------------------------------------------------------------------------------------------
def test_of_two_mappings_with_one_priority_the_one_written_as_the_statement_has_it_stays(one_card):
    """Whoever saw a name with two spaces fail and added it again has both. Which of them applies does not change."""
    ways = [(f"{name} NO{i}{n}", f"{other} NO{i}{n}", ids) for i, (name, other) in enumerate(TWO_WAYS) for n, ids in enumerate(("AB", "BA"))]
    for name, other, (first, second) in ways:
        old_mapping(one_card, f"{first}-{match_key(name)}", name, "AS WRITTEN")
        old_mapping(one_card, f"{second}-{match_key(name)}", other, "ANOTHER WAY")
    assert {name: found[0] for name, found in _resolve_merchants(one_card, TEST_USER, [name for name, _, _ in ways]).items()} == {
        name: "AS WRITTEN" for name, _, _ in ways}


def test_a_better_priority_counts_however_the_pattern_was_stored(one_card):
    def applied():
        return _resolve_merchants(one_card, TEST_USER, ["CORNER CAFE"])["CORNER CAFE"][3]

    old_mapping(one_card, "M4", "CORNER CAFE", priority=20)
    old_mapping(one_card, "M3", "CORNER CAFE", priority=20)
    assert applied() == "M3"  # nothing else to go by: the first ID
    old_mapping(one_card, "M5", "CORNER  CAFE", priority=10)
    assert applied() == "M5"
    one_card.execute("UPDATE cfg_merchant_map SET is_active = FALSE WHERE map_id = 'M5'")
    assert applied() == "M3"


def rule(rule_id, kind, value, *, excluded=False, minimum=0):
    return Rule(rule_id, "C1", kind, value, 0, 0 if excluded else 100, excluded, minimum, False, None, "NONE", None)


@pytest.mark.parametrize("kind", ["MERCHANT", "CATEGORY"])
@pytest.mark.parametrize("exact, variant", ["AB", "BA"])
@pytest.mark.parametrize("name, other", TWO_WAYS)
def test_of_two_rules_of_one_rank_the_one_written_as_the_purchase_has_it_applies(name, other, exact, variant, kind):
    rules = order_rules([rule(exact, kind, name, minimum=500), rule(variant, kind, other), rule("BASE", "DEFAULT", None)])
    where = (name, "X") if kind == "MERCHANT" else ("X", name)
    assert select_rule(rules, *where, 500).rule_id == exact
    assert select_rule(rules, *where, 499).rule_id == variant  # below the minimum of the first: the next one that matches
    assert select_rule(rules, "Y", "Y", 500).rule_id == "BASE"


def test_the_order_of_rules_comes_before_how_they_are_written():
    rules = order_rules([rule("cat", "CATEGORY", "DINING"), rule("shop", "MERCHANT", "CORNER  CAFE"),
                         rule("no", "CATEGORY", "FOOD  DINING", excluded=True), rule("base", "DEFAULT", None)])
    assert select_rule(rules, "CORNER CAFE", "DINING", 1).rule_id == "shop"      # merchant before category
    assert select_rule(rules, "CORNER CAFE", "FOOD DINING", 1).rule_id == "no"   # excluded before all others
    assert select_rule(rules, "ELSEWHERE", "DINING", 1).rule_id == "cat"
    assert select_rule(rules, "CORNERCAFE", "FOODDINING", 1).rule_id == "base"   # a space or none is another name
    neither = order_rules([rule("r2", "MERCHANT", "CORNER\tCAFE"), rule("r1", "MERCHANT", "CORNER  CAFE")])
    assert select_rule(neither, "CORNER CAFE", "X", 1).rule_id == "r1"           # nothing else to go by: the first ID


# --- configs that are there already --------------------------------------------------------------------------------------
def test_two_rules_that_differ_only_in_spaces_can_still_be_read_and_saved(one_card):
    old_rule(one_card, "R1", "CORNER CAFE")
    old_rule(one_card, "R2", "CORNER  CAFE")
    cfg = read_config(one_card, TEST_USER)
    assert [r.match_value for r in cfg.rules if r.rule_id != "BASE"] == ["CORNER CAFE", "CORNER  CAFE"]
    assert UserConfig(user_id=TEST_USER, cards=cfg.cards, rules=cfg.rules) == cfg


def test_importing_the_same_file_again_changes_nothing(one_card):
    """The rows were stored before. The file is read as it would be stored now."""
    old_mapping(one_card, "M1", "CORNER  CAFE", "CORNER  CAFE", "FOOD  DINING")
    old_rule(one_card, "R1", "CORNER  CAFE")
    before = stored(one_card)
    file = UserConfig(
        user_id=TEST_USER, cards=read_config(one_card, TEST_USER).cards,
        rules=(RewardRuleSpec(rule_id="R1", card_id="C1", rule_name="R1", match_type="MERCHANT", match_value="Corner  Cafe", reward_rate_bps=500).bind(TEST_USER),),
        mappings=(MerchantMappingSpec(map_id="M1", match_kind="CONTAINS", merchant_pattern="Corner  Cafe", canonical_merchant="Corner  Cafe",
                                      category="Food  Dining", priority=10).bind(TEST_USER),))
    assert import_config(one_card, file) == {"cards": 0, "rules": 0, "mappings": 0, "unchanged": 3}
    assert stored(one_card) == before


# --- through the API -----------------------------------------------------------------------------------------------------
U = "/users/alice"


class _Today(date):
    @classmethod
    def today(cls):
        return cls(2026, 4, 15)


@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(":memory:", sql_dir=SQL_DIR, inbox_dir=tmp_path / "inbox")) as c:
        assert c.post("/users", json={"user_id": "alice", "display_name": "Alice"}).status_code == 201
        assert c.post(f"{U}/cards", json={"card_id": "C1", "display_name": "Card", "cycle_start_day": 1, "due_days_after_cycle_end": 20}).status_code == 201
        c.db = c.app.state.store
        yield c


def mapping(**over):
    return {"map_id": "M1", "match_kind": "CONTAINS", "merchant_pattern": "corner  cafe", "canonical_merchant": "Corner  Cafe",
            "category": "Food  Dining", "priority": 10, **over}


def merchant_rule(value="Corner  Cafe", **over):
    return {"rule_id": "R1", "card_id": "C1", "rule_name": "Cafe", "match_type": "MERCHANT", "match_value": value, "reward_rate_bps": 500, **over}


def buy(client, merchant="Corner Cafe", **over):
    res = client.post(f"{U}/transactions", json={"card_id": "C1", "txn_date": "2026-03-05", "merchant": merchant, "amount_paise": 10_000, "as_of": AS_OF, **over})
    assert res.status_code == 200, res.text
    return res.json()["transaction"]


def test_a_name_typed_with_two_spaces_is_one_name_everywhere(client):
    saved = client.post(f"{U}/merchant-map", json=mapping()).json()["mapping"]
    assert (saved["merchant_pattern"], saved["canonical_merchant"], saved["category"]) == ("CORNER CAFE", "CORNER CAFE", "FOOD DINING")
    assert client.get(f"{U}/merchant-map/M1").json() == saved
    capped = {"is_capped": True, "cap_amount_paise": 50_000, "cap_window_type": "MONTH", "cap_group": "G"}
    made = client.post(f"{U}/reward-rules", json=merchant_rule(mcc_code="5814", **capped)).json()
    assert "DEAD_RULE" not in str(made["lint_warnings"])
    assert client.post(f"{U}/reward-rules", json=merchant_rule("Food  Dining", rule_id="R2", match_type="CATEGORY", min_txn_paise=10, **capped)).status_code == 201

    bought = buy(client)
    assert (bought["merchant_key"], bought["category"], bought["merchant_map_id"]) == ("CORNER CAFE", "FOOD DINING", "M1")
    assert [r["rule_id"] for r in client.get(f"{U}/gold/reward-ledger").json()["data"]] == ["R1"]
    # once in every list, with the codes of its rule
    assert [(m["name"], m["source"], m["mcc_codes"]) for m in client.get(f"{U}/merchants").json()] == [("CORNER CAFE", "HISTORY", ["5814"])]
    (cap,) = client.get(f"{U}/gold/cap-usage").json()["data"]
    assert (cap["merchants"], cap["categories"]) == (["CORNER CAFE"], ["FOOD DINING"])
    # in the Budget Plotter, what is chosen for it lands on it
    with patch("cc_engine.api.date", _Today):
        plan = client.get(f"{U}/budget-plan", params={"priority_overrides": json.dumps({"Food  Dining": "LOW"})}).json()
        assert [(c["category"], c["tier"]) for c in plan["categories"]] == [("FOOD DINING", "LOW")]
        plan = client.get(f"{U}/budget-plan", params={"category_overrides": json.dumps({"Corner  Cafe": "Snacks"})}).json()
        assert [(m["merchant"], m["category"], m["moved"]) for m in plan["merchants"]] == [("CORNER CAFE", "SNACKS", True)]


def test_a_purchase_entered_by_hand_earns_by_its_category_once_a_mapping_gives_it_one(client):
    """Also one from before the mapping. The rules it says nothing about are not called into question."""
    rules = [merchant_rule("Dining", rule_id="DINE", rule_name="Dining 5%", match_type="CATEGORY"), merchant_rule("Amazon", rule_id="SHOP", rule_name="Amazon 5%"),
             merchant_rule("Fuel", rule_id="FUEL", rule_name="Fuel 5%", match_type="CATEGORY"), merchant_rule(None, rule_id="BASE", rule_name="Base 1%", match_type="DEFAULT", reward_rate_bps=100)]
    assert [client.post(f"{U}/reward-rules", json=r).status_code for r in rules] == [201] * 4
    assert buy(client, "Swiggy", amount_paise=100_000)["category"] == "OTHER"

    def earned():
        return [(r["rule_id"], r["category"], r["capped_reward_paise"]) for r in client.get(f"{U}/gold/reward-ledger").json()["data"]]

    def in_doubt():
        return [(c["subject"], c["detail"]) for c in client.get(f"{U}/config-checks").json() if c["code"] == "DEAD_RULE"]

    assert (earned(), in_doubt()) == ([("BASE", "OTHER", 1_000)], [])
    swiggy = mapping(match_kind="EXACT", merchant_pattern="Swiggy", canonical_merchant="Swiggy", category="Dining")
    assert client.post(f"{U}/merchant-map", json=swiggy).status_code == 201
    assert (earned(), in_doubt()) == ([("DINE", "DINING", 5_000)], [])
    # a mapping that takes a rule's purchases away is another matter: it is said, in words, by the name of the rule
    assert client.post(f"{U}/merchant-map", json=mapping(map_id="M2", merchant_pattern="amazon", canonical_merchant="Big Store", category="Shopping")).status_code == 201
    assert in_doubt() == [("Rule “Amazon 5%”", "Purchases at “AMAZON” get the merchant name “BIG STORE” (Merchants in Setup), so this rule never sees them.")]

def test_a_mapping_stored_before_is_shown_and_saved_as_one_made_now(client):
    with client.db.session() as con:
        con.execute("INSERT INTO cfg_merchant_map (user_id, map_id, match_kind, merchant_pattern, canonical_merchant, category, priority)"
                    " VALUES ('alice', 'M1', 'CONTAINS', 'CORNER  CAFE', 'CORNER  CAFE', 'FOOD  DINING', 10)")
        names = "SELECT merchant_pattern, canonical_merchant, category FROM cfg_merchant_map"
        assert con.execute(names).fetchone() == ("CORNER  CAFE", "CORNER  CAFE", "FOOD  DINING")
    (shown,) = client.get(f"{U}/merchant-map").json()
    assert (shown["merchant_pattern"], shown["canonical_merchant"], shown["category"]) == ("CORNER CAFE", "CORNER CAFE", "FOOD DINING")
    body = {k: v for k, v in shown.items() if k != "user_id"}
    assert client.put(f"{U}/merchant-map/M1", json=body).json()["mapping"] == shown
    with client.db.session() as con:
        assert con.execute(names).fetchone() == ("CORNER CAFE", "CORNER CAFE", "FOOD DINING")


def test_a_rules_merchant_is_suggested_under_the_name_its_purchases_will_have(client):
    client.post(f"{U}/reward-rules", json=merchant_rule(mcc_code="5814"))
    (known,) = client.get(f"{U}/merchants").json()
    assert (known["name"], known["entry_text"], known["source"], known["mcc_codes"]) == ("CORNER CAFE", "CORNER CAFE", "RULE", ["5814"])
    assert buy(client, known["entry_text"])["merchant_key"] == known["name"]


def test_the_mcc_check_looks_at_the_purchases_the_rule_applies_to(client):
    client.post(f"{U}/reward-rules", json=merchant_rule(SPLIT, mcc_code="5814"))
    buy(client, COMPOSED, mcc_code="5999")
    assert [r["rule_id"] for r in client.get(f"{U}/gold/reward-ledger").json()["data"]] == ["R1"]
    with client.db.session() as con:
        assert [(m.rule_id, m.merchant_key, m.mcc_code) for m in mcc_mismatches(con, "alice")] == [("R1", COMPOSED, "5999")]
    # two rules for that merchant with other codes, one accent typed each way
    client.post(f"{U}/reward-rules", json=merchant_rule(COMPOSED, rule_id="R2", mcc_code="5411"))
    checks = {d["check_name"]: d["detail"] for d in client.get(f"{U}/runs/latest").json()["dq_results"]}
    assert checks["UNMAPPED_MERCHANT_RATE"].startswith("conflicting_rule_mccs=1")


@pytest.mark.parametrize("path, body", [
    ("merchant-map", mapping(merchant_pattern="a" * 119 + "\ufb01")), ("merchant-map", mapping(canonical_merchant="\u00df" * 61)),
    ("merchant-map", mapping(category="\u00df" * 120)), ("reward-rules", merchant_rule("a" * 119 + "\u00df"))])
def test_a_name_too_long_once_stored_is_refused_when_it_is_saved(client, path, body):
    for res in (client.post(f"{U}/{path}", json=body), client.put(f"{U}/{path}/{body.get('map_id') or body['rule_id']}", json=body)):
        assert res.status_code == 422 and "at most 120 characters" in res.text
    assert client.get(f"{U}/{path}").json() == []


def test_the_same_active_rule_twice_is_still_refused(client):
    assert client.post(f"{U}/reward-rules", json=merchant_rule("Corner Cafe")).status_code == 201
    again = client.post(f"{U}/reward-rules", json=merchant_rule(" corner cafe ", rule_id="R2"))
    assert again.status_code == 422 and "duplicate active rule" in again.text
