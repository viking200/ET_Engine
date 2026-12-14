"""init_schema upgrades a database file whose cfg_cards still carries the old cycle_start_day 1..28 CHECK."""

from __future__ import annotations

from datetime import date

import duckdb
import pytest

from cc_engine.config_loader import (
    init_schema, load_user_config, read_config, register_user, save_config, stale_checks,
)
from cc_engine.models import CardSpec, UserConfig

from conftest import FIXTURES_DIR, SQL_DIR, TEST_USER, build_all, txn


def buy_row(card, d, amount, merchant, ref):
    return txn(card, d, amount, merchant=merchant, txn_ref=ref)

OLD_CHECK = "CHECK (cycle_start_day BETWEEN 1 AND 28)"
NEW_CHECK = "CHECK (cycle_start_day BETWEEN 1 AND 31)"
TABLES_SQL = "SELECT table_name FROM duckdb_tables() WHERE schema_name = 'main' ORDER BY table_name"


def _old_sql_dir(tmp_path):
    """The current DDL with the pre-1..31 cycle_start_day CHECK, as an older database file was created."""
    d = tmp_path / "old_sql"
    d.mkdir()
    for p in SQL_DIR.glob("[0-9][0-9]_*.sql"):
        text = p.read_text(encoding="utf-8-sig")
        if p.name.startswith("01_"):
            assert NEW_CHECK in text
            text = text.replace(NEW_CHECK, OLD_CHECK)
        (d / p.name).write_text(text, encoding="utf-8")
    return d


def _counts(con):
    return {t: con.execute(f"SELECT count(*) FROM {t}").fetchone()[0] for (t,) in con.execute(TABLES_SQL).fetchall()}


def _card(day: int, card_id: str) -> CardSpec:
    return CardSpec(card_id=card_id, display_name=f"Day {day}", issuer="Bank", cycle_start_day=day,
                    due_days_after_cycle_end=20, reward_unit="CASHBACK", unit_value_paise_num=1, unit_value_paise_den=1)


def test_old_check_is_detected_and_upgraded_keeping_all_rows(tmp_path):
    path = str(tmp_path / "old.duckdb")
    con = duckdb.connect(path)
    for p in sorted(_old_sql_dir(tmp_path).glob("*.sql")):
        con.execute(p.read_text(encoding="utf-8"))
    register_user(con, TEST_USER, "Test User")
    save_config(con, load_user_config(TEST_USER, FIXTURES_DIR, strict_labels=True))
    build_all(con, tmp_path, [buy_row("SLICE", "2026-03-02", "1,000", "AMAZON", "S1"),
                              buy_row("FLIPKART_AXIS", "2026-03-10", "2,000", "Flipkart", "F1")], as_of="2026-05-01")
    assert stale_checks(con) == [("cfg_cards", "(cycle_start_day BETWEEN 1 AND 28)")]
    with pytest.raises(duckdb.ConstraintException):
        save_config(con, UserConfig(user_id=TEST_USER, cards=(_card(31, "X").bind(TEST_USER),)))
    before, cfg_before = _counts(con), read_config(con, TEST_USER)
    ledger_before = con.execute("SELECT * FROM gold_reward_ledger ORDER BY ledger_id").fetchall()
    con.close()

    con = duckdb.connect(path)  # reopening runs the upgrade, as the API / pipeline do
    init_schema(con, SQL_DIR)
    assert stale_checks(con) == []
    assert _counts(con) == before and read_config(con, TEST_USER) == cfg_before
    assert con.execute("SELECT * FROM gold_reward_ledger ORDER BY ledger_id").fetchall() == ledger_before
    assert con.execute("SELECT count(*) FROM duckdb_indexes() WHERE index_name = 'idx_bronze_txn_row_hash'").fetchone()[0] == 1
    # FKs still enforced after the rebuild
    with pytest.raises(duckdb.ConstraintException):
        con.execute("INSERT INTO cfg_reward_rules (user_id, rule_id, card_id, rule_name, match_type, priority,"
                    " reward_rate_bps) VALUES (?, 'R', 'NO_SUCH_CARD', 'x', 'DEFAULT', 100, 0)", [TEST_USER])
    save_config(con, UserConfig(user_id=TEST_USER, cards=tuple(_card(d, f"D{d}").bind(TEST_USER) for d in (29, 30, 31))))
    assert sorted(c.cycle_start_day for c in read_config(con, TEST_USER).cards if c.card_id.startswith("D")) == [29, 30, 31]
    # the pipeline still runs on the upgraded file, and a second init is a no-op
    build_all(con, tmp_path, [buy_row("D31", "2025-02-28", "100", "AMAZON", "E1")], as_of="2025-07-01", name="b.csv")
    assert con.execute("SELECT billing_cycle FROM silver_transactions WHERE card_id = 'D31'").fetchone()[0] == "2025-02"
    after = _counts(con)
    init_schema(con, SQL_DIR)
    assert _counts(con) == after
    con.close()


def test_fresh_database_has_no_stale_checks(con):
    assert stale_checks(con) == []


# --- silver_emi_schedules before time-aware EMI posting ---------------------------------------------------
_NEW_EMI_COLS = ("    posts_on                    DATE     NOT NULL,      -- date the installment is billed (its cycle opens)\n"
                 "    is_posted                   BOOLEAN  NOT NULL,      -- posts_on <= as-of date of the run\n")
_EMI_FK = "    FOREIGN KEY (user_id, txn_id) REFERENCES silver_transactions (user_id, txn_id),\n    CHECK (installment_no <= tenure_months),"
_OLD_EMI_FK = ("    FOREIGN KEY (user_id, txn_id) REFERENCES silver_transactions (user_id, txn_id),\n"
               "    FOREIGN KEY (user_id, card_id, billing_cycle) REFERENCES silver_billing_cycles (user_id, card_id, billing_cycle),\n"
               "    CHECK (installment_no <= tenure_months),")


def _old_emi_sql_dir(tmp_path):
    """The current DDL with silver_emi_schedules as created before installments posted by cycle."""
    d = tmp_path / "old_emi_sql"
    d.mkdir()
    for p in SQL_DIR.glob("[0-9][0-9]_*.sql"):
        text = p.read_text(encoding="utf-8-sig").replace("\r\n", "\n")
        if p.name.startswith("03_"):
            assert _NEW_EMI_COLS in text and _EMI_FK in text
            text = text.replace(_NEW_EMI_COLS, "").replace(_EMI_FK, _OLD_EMI_FK)
        (d / p.name).write_text(text, encoding="utf-8")
    return d


def test_old_emi_schedule_table_is_recreated_and_derived_data_rebuilt(tmp_path):
    from cc_engine.config_loader import stale_derived_tables
    from cc_engine.control import start_run
    from cc_engine.pipeline import run_pipeline

    con = duckdb.connect(str(tmp_path / "old_emi.duckdb"))
    for p in sorted(_old_emi_sql_dir(tmp_path).glob("*.sql")):
        con.execute(p.read_text(encoding="utf-8"))
    register_user(con, TEST_USER, "Test User")
    save_config(con, load_user_config(TEST_USER, FIXTURES_DIR, strict_labels=True))
    run = start_run(con, TEST_USER)
    # derived rows as the old code wrote them (every installment cycle materialized)
    con.execute("INSERT INTO silver_billing_cycles VALUES (?, 'SLICE', '2026-03', '2026-03-01', '2026-03-31', '2026-04-15')",
                [TEST_USER])
    con.execute("INSERT INTO silver_transactions (user_id, txn_id, row_hash, card_id, txn_date, billing_cycle, merchant_key,"
                " category, txn_type, amount_paise, is_emi_converted, emi_tenure_months, source_file, run_id)"
                " VALUES (?, 'txn_1', 'h1', 'SLICE', '2026-03-02', '2026-03', 'AMAZON', 'OTHER', 'PURCHASE', 120000,"
                " TRUE, 3, 'f.csv', ?)", [TEST_USER, run])
    con.execute("INSERT INTO silver_emi_schedules (user_id, emi_id, txn_id, card_id, installment_no, tenure_months,"
                " billing_cycle, principal_paise, processing_fee_paise, monthly_installment_paise,"
                " principal_component_paise, interest_component_paise, fee_component_paise, remaining_principal_paise,"
                " run_id) VALUES (?, 'emi_1', 'txn_1', 'SLICE', 1, 3, '2026-03', 120000, 0, 40000, 40000, 0, 0, 80000, ?)",
                [TEST_USER, run])
    assert stale_derived_tables(con) == ["silver_emi_schedules"]
    cfg_before = read_config(con, TEST_USER)

    init_schema(con, SQL_DIR)
    assert stale_derived_tables(con) == []
    cols = {r[0] for r in con.execute("SELECT column_name FROM duckdb_columns() WHERE table_name = 'silver_emi_schedules'").fetchall()}
    assert {"posts_on", "is_posted"} <= cols
    for t in ("silver_emi_schedules", "silver_transactions", "silver_billing_cycles"):  # derived: emptied, rebuilt later
        assert con.execute(f"SELECT count(*) FROM {t}").fetchone()[0] == 0, t
    assert read_config(con, TEST_USER) == cfg_before

    inbox = tmp_path / "inbox"
    inbox.mkdir()
    from conftest import write_csv
    write_csv(inbox / "a.csv", [txn("SLICE", "2026-03-02", "1,200", merchant="AMAZON", emi="Y", tenure="3", txn_ref="E")])
    result = run_pipeline(con, TEST_USER, inbox, as_of=date(2026, 4, 15))
    assert result.status in ("SUCCESS", "WARN")
    assert [r[0] for r in con.execute("SELECT is_posted FROM silver_emi_schedules ORDER BY installment_no").fetchall()] == [
        True, True, False]
    init_schema(con, SQL_DIR)  # second init: no-op, nothing cleared
    assert con.execute("SELECT count(*) FROM silver_emi_schedules").fetchone()[0] == 3
    con.close()
