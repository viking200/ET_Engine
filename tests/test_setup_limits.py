"""The card and rule forms of the web app say what is wrong under each box before anything is sent (``web/src/setupForm.ts``).
Their limits are copies of the ones in ``models.py``. A copy that is too strict would refuse a card the server takes; one that is
too loose would let through what the server then refuses in words nobody can use. So both are held against each other here."""

import re
from pathlib import Path

import pytest
from pydantic import ValidationError

from cc_engine.models import CardSpec, RewardRuleSpec, UserConfig

FORM = (Path(__file__).resolve().parents[1] / "web" / "src" / "setupForm.ts").read_text(encoding="utf-8")


def limit(name: str) -> int:
    found = re.search(rf"^export const {name} = (\d+);$", FORM, re.MULTILINE)
    assert found, f"{name} is not in setupForm.ts any more"
    return int(found.group(1))


def card(**changes: object) -> CardSpec:
    return CardSpec(**{"card_id": "c", "display_name": "Card", "cycle_start_day": 1, "due_days_after_cycle_end": 20, **changes})


def rule(**changes: object) -> RewardRuleSpec:
    return RewardRuleSpec(**{"rule_id": "r", "card_id": "c", "rule_name": "Rule", "match_type": "MERCHANT", "match_value": "SHOP", "reward_rate_bps": 100, **changes})


# what the form takes at its edge, and the first thing beyond it
EDGES = [
    ("a card name", lambda n: card(display_name="x" * n), limit("NAME_MAX"), limit("NAME_MAX") + 1),
    ("a card name of emoji, each counted as one", lambda n: card(display_name="\N{CREDIT CARD}" * n), limit("NAME_MAX"), limit("NAME_MAX") + 1),
    ("a rule name", lambda n: rule(rule_name="x" * n), limit("NAME_MAX"), limit("NAME_MAX") + 1),
    ("a merchant", lambda n: rule(match_value="x" * n), limit("NAME_MAX"), limit("NAME_MAX") + 1),
    ("the first cycle day", lambda n: card(cycle_start_day=n), 1, 0),
    ("the last cycle day", lambda n: card(cycle_start_day=n), limit("DAY_MAX"), limit("DAY_MAX") + 1),
    ("the due days", lambda n: card(due_days_after_cycle_end=n), limit("DUE_MAX"), limit("DUE_MAX") + 1),
    ("no due days", lambda n: card(due_days_after_cycle_end=n), 0, -1),
    ("the longest tenure", lambda n: card(emi={"allowed_tenures_months": [n]}), limit("TENURE_MAX"), limit("TENURE_MAX") + 1),
    ("the shortest tenure", lambda n: card(emi={"allowed_tenures_months": [n]}), 1, 0),
    ("a rate", lambda n: rule(reward_rate_bps=n), 10_000, 10_001),
    ("interest", lambda n: card(emi={"interest_rate_bps_annual": n}), 10_000, 10_001),
    ("a credit limit", lambda n: card(credit_limit_paise=n), 1, 0),
]


@pytest.mark.parametrize(("make", "last", "beyond"), [e[1:] for e in EDGES], ids=[e[0] for e in EDGES])
def test_the_form_and_the_server_draw_the_same_line(make, last, beyond):
    make(last)
    with pytest.raises(ValidationError):
        make(beyond)


def test_the_form_knows_which_second_rule_the_server_refuses():
    """``hasTwin`` in setupForm.ts: active, on the same card, the same kind, and the same name in capitals with its spaces as typed."""

    def takes(*rules: RewardRuleSpec) -> bool:
        cards = tuple(card(card_id=c).bind("u") for c in ("c", "d"))
        try:
            UserConfig(user_id="u", cards=cards, rules=tuple(r.bind("u") for r in rules))
        except ValidationError:
            return False
        return True

    first = rule(match_value="BIG  BAZAAR")
    assert not takes(first, rule(rule_id="s", match_value=" big  bazaar "))
    assert takes(first, rule(rule_id="s", match_value="Big Bazaar"))
    assert takes(first, rule(rule_id="s", match_value="big  bazaar", is_active=False))
    assert takes(first, rule(rule_id="s", match_value="big  bazaar", card_id="d"))
    assert takes(first, rule(rule_id="s", match_value="big  bazaar", match_type="CATEGORY"))
    base = rule(match_type="DEFAULT", match_value=None)
    assert not takes(base, rule(rule_id="s", match_type="DEFAULT", match_value=None, is_excluded=True, reward_rate_bps=0))
