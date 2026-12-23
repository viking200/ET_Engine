r"""Seed SYNTHETIC demo data for the Budget & Savings Plotter. Run from the repository root; every run starts over:

    .\.venv\Scripts\python.exe scripts\seed_demo_budget.py

It writes only data/demo_budget.duckdb and data/demo_inbox/ (both ignored by git), through the production pipeline
called as it is. The live database and data/inbox/ are never opened. ``--as-of YYYY-MM-DD`` (default: today) fixes the
dates; the plotter always plans as of today, so seed without it before a demo.

To look at it (stop any API already on port 8000 first; close this terminal afterwards so the variables do not linger):

    $env:CC_ENGINE_DB = "data\demo_budget.duckdb"
    $env:CC_ENGINE_INBOX = "data\demo_inbox"
    .\.venv\Scripts\python.exe -m uvicorn cc_engine.api:app

Then, in a second terminal, ``cd web; npm run dev``, and open the app in a PRIVATE browser window: the web app forgets
remembered profiles that the API it talks to does not have, so your normal window would drop your real ones from its
list. Create a profile named "DEMO Budget (synthetic)" and take the "Use ..." button that appears.

On the Budget page: set a target of 40000 to 45000 and apply the suggested priorities. "Exclude from average" on the
low month then shows an uncovered gap (so does a target of 25000 with every month in).

A second profile, "DEMO Short History (synthetic)", has only 3 complete months: one short of what the floor, caps and
savings need, so it shows the not-enough-history state. Open it the same way (Add profile, same "Use ..." button).

Every figure here is made up, the calibrated floor included: it says nothing about real spending.
"""

from __future__ import annotations

import argparse
import csv
import shutil
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from cc_engine.budget_advisor import get_budget_plan  # noqa: E402
from cc_engine.config_loader import init_schema, register_user, save_config  # noqa: E402
from cc_engine.models import CardSpec, RewardRuleSpec, UserConfig  # noqa: E402
from cc_engine.pipeline import DEFAULT_SQL_DIR, connect, format_report, run_pipeline  # noqa: E402

DB_PATH = ROOT / "data" / "demo_budget.duckdb"
INBOX_ROOT = ROOT / "data" / "demo_inbox"
USER_ID = "demo_budget_user"
DISPLAY_NAME = "DEMO Budget (synthetic)"
SHORT_USER_ID = "demo_short_history_user"
SHORT_DISPLAY_NAME = "DEMO Short History (synthetic)"
CARD_ID = "DEMO_CARD"
DEMO_TARGET = {"target_min": 4_000_000, "target_max": 4_500_000}  # paise; only for the summary printed at the end

# (category, merchant, day of month)
BASKET = (("GROCERIES", "FreshMart", 3), ("UTILITIES", "City Power and Water", 5), ("FUEL", "Highway Fuels", 8),
          ("DINING", "Corner Bistro", 12), ("MOVIES", "Cineplex", 16), ("SHOPPING", "StyleHub", 19),
          ("TRAVEL", "SkyWays", 22))
# Whole rupees in BASKET order, one row per complete month, oldest first.
SPEND = (
    (11_800, 5_300, 3_900,  8_200, 2_200,  9_500,  7_000),
    (12_400, 5_600, 4_200,  9_400, 2_600, 10_000,  6_500),
    (11_900, 6_100, 3_800,  8_800, 2_400,  8_500,  9_000),
    (12_200, 5_900, 4_100,  9_600, 2_800,  7_500,  6_000),
    ( 4_200, 5_200,   900,  1_400,   300,  1_200,      0),  # low outlier: barely any spend
    (12_800, 5_700, 4_300, 11_500, 3_600, 15_000, 38_000),  # spike: a big holiday
    (12_600, 5_500, 4_000,  9_800, 2_700, 12_000,  8_500),
)
THIS_MONTH = (3_100, 1_800, 900, 2_400, 600, 1_500, 0)
SHORT_SPEND = SPEND[:3]  # the ordinary months only; 3 is the most that is still not enough history


def statement(as_of: date, spend=SPEND, extras: bool = True) -> list[dict[str, object]]:
    """A demo card's statement rows: len(spend) complete months before ``as_of``, then the month in progress.
    ``extras``: also the EMIs, refunds and card fee (they assume all the months of SPEND)."""
    rows: list[dict[str, object]] = []
    months = (*spend, THIS_MONTH)

    def add(month: int, day: int, rupees: int, merchant: str, category: str = "", kind: str = "PURCHASE",
            ref: str = "", tenure: int = 0) -> str:
        """``month``: 0 is the oldest complete month, len(spend) the current one. Returns the row's txn_ref."""
        back = len(spend) - month
        year, index = divmod(as_of.year * 12 + as_of.month - 1 - back, 12)
        when = date(year, index + 1, day if back else min(day, as_of.day))
        txn_ref = f"DEMO-{len(rows) + 1:03d}"
        rows.append({"card_id": CARD_ID, "txn_date": when.isoformat(), "amount": rupees, "txn_type": kind,
                     "merchant": merchant, "category": category, "txn_ref": txn_ref, "ref_txn_id": ref,
                     "is_emi_converted": "true" if tenure else "", "emi_tenure_months": tenure or ""})
        return txn_ref

    for month, amounts in enumerate(months):
        for (category, merchant, day), rupees in zip(BASKET, amounts):
            if rupees:
                add(month, day, rupees, merchant, category)
        if month:  # repaying the card: the plotter must ignore it
            add(month, 10, sum(months[month - 1]), "Card repayment", kind="PAYMENT")
    if not extras:
        return rows

    add(0, 5, 36_000, "Gadget World", "SHOPPING", tenure=9)        # an EMI that runs through the whole demo
    sofa = add(1, 7, 18_000, "Sofa Works", "SHOPPING", tenure=6)   # an EMI, half refunded two months later
    add(3, 14, 9_000, "Sofa Works", "OTHER", "REFUND", ref=sofa)
    jacket = add(5, 9, 6_000, "StyleHub", "SHOPPING")              # refunded the month after, under another category
    add(6, 6, 2_500, "StyleHub", "OTHER", "REFUND", ref=jacket)
    add(6, 2, 499, "Annual card fee", kind="FEE")
    return rows


def demo_config(user_id: str) -> UserConfig:
    card = CardSpec(card_id=CARD_ID, display_name="Demo Card (synthetic)", cycle_start_day=1,
                    due_days_after_cycle_end=20,
                    emi={"interest_rate_bps_annual": 1500, "processing_fee_flat_paise": 19_900,
                         "allowed_tenures_months": (6, 9)})
    rule = RewardRuleSpec(rule_id="DEMO_BASE", card_id=CARD_ID, rule_name="Demo base reward", match_type="DEFAULT",
                          reward_rate_bps=100)
    return UserConfig(user_id=user_id, cards=(card.bind(user_id),), rules=(rule.bind(user_id),))


def wipe() -> None:
    """Remove the previous demo database and inbox: nothing else."""
    try:
        for path in (DB_PATH, DB_PATH.with_name(DB_PATH.name + ".wal")):
            path.unlink(missing_ok=True)
        if INBOX_ROOT.exists():
            shutil.rmtree(INBOX_ROOT)
    except PermissionError as exc:
        sys.exit(f"Cannot rebuild the demo, a file is in use: stop the API that has it open, then run again. ({exc})")


def rupees(paise: int) -> str:
    return f"{'-' if paise < 0 else ''}Rs {abs(paise) // 100:,}.{abs(paise) % 100:02d}"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Rebuild the synthetic Budget Plotter demo database.")
    ap.add_argument("--as-of", type=date.fromisoformat, default=date.today(), help="default: today")
    as_of = ap.parse_args(argv).as_of

    wipe()
    INBOX_ROOT.mkdir(parents=True)
    (INBOX_ROOT / ".gitignore").write_text("*\n", encoding="utf-8")
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    con = connect(str(DB_PATH))
    try:
        init_schema(con, DEFAULT_SQL_DIR)
        for user_id, name, spend, rows in (
                (USER_ID, DISPLAY_NAME, SPEND, statement(as_of)),
                (SHORT_USER_ID, SHORT_DISPLAY_NAME, SHORT_SPEND, statement(as_of, SHORT_SPEND, extras=False))):
            if not seed_profile(con, user_id, name, rows, as_of):
                return 1
            summarise(con, user_id, name, len(spend), as_of)
    finally:
        con.close()
    return 0


def seed_profile(con, user_id: str, display_name: str, rows: list[dict[str, object]], as_of: date) -> bool:
    """Register one demo profile and run the pipeline on its statement. False: not every row made it to silver."""
    inbox = INBOX_ROOT / user_id
    inbox.mkdir()
    with (inbox / "demo_statement.csv").open("w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    register_user(con, user_id, display_name)
    save_config(con, demo_config(user_id))
    result = run_pipeline(con, user_id, inbox, as_of=as_of)
    refused = sum(i.rows_quarantined for i in result.ingest) + result.silver.rejected
    if result.exit_code or refused or result.silver.loaded != len(rows):
        print(format_report(result))
        print(f"DEMO SEED FAILED for {user_id}: {len(rows)} rows written, {result.silver.loaded} in silver,"
              f" {refused} refused.")
        return False
    return True


def summarise(con, user_id: str, display_name: str, history: int, as_of: date) -> None:
    def pairs(sql: str) -> str:
        return ", ".join(f"{k} {v}" for k, v in con.execute(sql, [user_id]).fetchall())

    every = get_budget_plan(con, user_id, as_of=as_of, months=history)
    print(f"\nSYNTHETIC demo seeded: {DB_PATH.relative_to(ROOT)}  profile \"{display_name}\" ({user_id})"
          f"  as of {as_of}")
    print("complete months (spend as the plotter counts it):")
    for m in every["months"]:
        print(f"  {m['month']}  {rupees(m['spent_paise']):>16}   of which EMI {rupees(m['emi_paise'])},"
              f" fees {rupees(m['fees_paise'])}")
    now = every["current_month"]
    print(f"  {now['month']}  {rupees(now['spent_paise']):>16}   (in progress)")
    print("rows by type : " + pairs("SELECT txn_type, count(*) FROM silver_transactions WHERE user_id = ?"
                                    " GROUP BY 1 ORDER BY 1"))
    print("categories   : " + ", ".join(sorted(c["category"] for c in every["categories"])))
    print("EMI          : " + pairs("SELECT 'plans', count(DISTINCT emi_id) FROM silver_emi_schedules"
                                    " WHERE user_id = ?") + ", "
          + pairs("SELECT 'instalments', count(*) FROM silver_emi_schedules WHERE user_id = ?"))
    for months in (3, 6):
        plan = get_budget_plan(con, user_id, as_of=as_of, months=months, **DEMO_TARGET)
        noted = ", ".join(f"{n['code']} {n['month']}" for n in plan["notes"]) or "none"
        print(f"{months}-month view : {plan['data_state']}, median {rupees(plan['totals']['median_paise'])},"
              f" notes: {noted}")
    floor = plan["floor"]
    print(f"floor        : {floor['state']} (needs {floor['months_needed']} complete months)" if floor["paise"] is None
          else f"floor        : {rupees(floor['paise'])} (synthetic demo output, not a calibration)")


if __name__ == "__main__":
    sys.exit(main())
