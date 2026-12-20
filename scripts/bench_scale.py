"""Synthetic scale benchmark: bronze ingestion, silver build, gold build, then a wipe and replay of silver/gold.

Standalone: pytest never collects it, it touches no real database, inbox or profile, and it calls the production
functions as they are. Everything lives in a temporary directory that is deleted afterwards (``--keep`` keeps it).

    python scripts/bench_scale.py --rows 100000 --override-row-cap                  # production path
    python scripts/bench_scale.py --rows 1000000 --override-row-cap --bulk-inserts  # what-if, see below
    python scripts/bench_scale.py --rows 5000                                       # quick check, cap respected

What is measured
  * Each stage runs in a process of its own, so its peak memory is the operating system's own high-water mark for
    that stage alone: ``rss`` (resident) and, on Windows, ``private`` (committed, also counts what was paged out).
    ``base`` is what Python + DuckDB + the opened database need before the stage starts.
  * ``insert`` is the time inside ``executemany``, ``commit`` the time in COMMIT, ``compute`` the rest.
  * Invariants (exit code 1 when one fails): row counts and paise totals equal those the generator wrote down on its
    own; re-ingesting the same files lands nothing; the row_hash / txn_id sets and every silver/gold row (but for
    run_id) are identical after the replay. The row_hash digest depends only on --rows, --cards and --seed.

The upload cap (CARDLEDGER_MAX_UPLOAD_ROWS, default 1000 rows per file)
  * Default: the cap is respected. The rows are split into files no larger than the cap in force.
  * ``--override-row-cap``: one big export plus one overlapping export. The variable is then raised in the environment
    of this harness's bronze child processes only, never in your shell, the API or the code. Do NOT raise it like this
    for the API: a file's rows are inserted one by one under the store lock, which blocks every other request.

``--bulk-inserts`` is a WHAT-IF, not a production number
    The production code inserts row by row, which takes hours at 1M rows. With this flag the harness sends the same
    rows to the same tables (all keys and checks enforced) in column batches, by wrapping the connection. Parsing, hashing, dedup,
    reward logic and SQL are unchanged, so it shows how the rest scales and what bulk inserts would be worth.

Limits: a stage that exceeds ``--stage-timeout`` or ``--max-memory-mb`` is killed and reported as DID NOT FINISH with
the rows it had inserted; the stages after it are not run (exit code 3).
"""

from __future__ import annotations

import argparse
import csv
import ctypes
import hashlib
import json
import os
import platform
import random
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from collections import Counter
from datetime import date, timedelta
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "src"))

import duckdb  # noqa: E402
import yaml  # noqa: E402

from cc_engine.bronze import MAX_ROWS_ENV, ingest_dir, max_upload_rows  # noqa: E402
from cc_engine.config_loader import import_config, init_schema, load_user_config, register_user  # noqa: E402
from cc_engine.control import start_run  # noqa: E402
from cc_engine.dq import run_dq  # noqa: E402
from cc_engine.gold import build_gold  # noqa: E402
from cc_engine.silver import build_silver, clear_derived  # noqa: E402

USER = "BENCH"
AS_OF = date(2026, 1, 1)
FIRST_DAY, DAYS = date(2023, 1, 1), 1095
EMI_TENURE = 6
BULK_CHUNK, ROW_CHUNK = 10_000, 500  # rows between two progress notes: --bulk-inserts / production inserts
MIN_ROWS = 1_000
HEADER = ["card_id", "txn_date", "amount", "txn_type", "merchant", "txn_ref", "ref_txn_id", "is_emi_converted",
          "emi_tenure_months"]
# (name on the statement, category or None = not mapped). MEGAMART and QUICKBUY share one QUARTER cap per card.
MERCHANTS = [("MEGAMART", "SHOPPING"), ("QUICKBUY", "SHOPPING"), ("STYLEHUB", "FASHION"), ("FUELPOINT", "FUEL"),
             ("FRESHBASKET", "GROCERY"), ("SKYWAYS", "TRAVEL"), ("CORNER CAFE", None), ("CITY BOOKS", None)]


# --- memory of a process, from the operating system ---------------------------------------------------------------------
def peak_memory_mb(pid: int) -> tuple[int | None, int | None]:
    """(peak resident, peak private) of a live process in MB; None where the platform does not tell."""
    if sys.platform == "win32":
        from ctypes import wintypes

        class Counters(ctypes.Structure):
            _fields_ = [("cb", wintypes.DWORD), ("faults", wintypes.DWORD)] + [
                (n, ctypes.c_size_t) for n in ("peak_rss", "rss", "a", "b", "c", "d", "private", "peak_private")]
        k = ctypes.WinDLL("kernel32", use_last_error=True)
        k.OpenProcess.restype = wintypes.HANDLE
        k.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        k.K32GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
        k.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = k.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return None, None
        c = Counters()
        c.cb = ctypes.sizeof(c)
        ok = k.K32GetProcessMemoryInfo(handle, ctypes.byref(c), c.cb)
        k.CloseHandle(handle)
        return (c.peak_rss >> 20, c.peak_private >> 20) if ok else (None, None)
    try:
        status = Path(f"/proc/{pid}/status").read_text()
        return int(re.search(r"VmHWM:\s+(\d+)", status)[1]) >> 10, None
    except (OSError, TypeError):
        return None, None


def physical_memory_mb() -> int | None:
    if sys.platform == "win32":
        class Status(ctypes.Structure):
            _fields_ = [("length", ctypes.c_uint32), ("load", ctypes.c_uint32)] + [
                (n, ctypes.c_uint64) for n in ("total", "avail", "c", "d", "e", "f", "g")]
        s = Status()
        s.length = ctypes.sizeof(s)
        return s.total >> 20 if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(s)) else None
    try:
        return os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") >> 20
    except (ValueError, OSError):
        return None


# --- synthetic data -----------------------------------------------------------------------------------------------------
def write_config(path: Path, n_cards: int) -> None:
    path.mkdir()
    cards, rules = [], []
    for i in range(n_cards):
        card = f"CARD{i:02d}"
        cards.append({"card_id": card, "display_name": f"Synthetic {i:02d}", "cycle_start_day": 1 + i * 3 % 28,
                      "due_days_after_cycle_end": 18, "credit_limit_paise": 50_000_000,
                      "emi": {"processing_fee_bps": 100, "interest_rate_bps_annual": 1500,
                              "allowed_tenures_months": [EMI_TENURE]}})

        def rule(name, match_type, value, bps, card=card, **kw):
            rules.append({"rule_id": f"{card}.{name}", "card_id": card, "rule_name": name, "match_type": match_type,
                          "match_value": value, "reward_rate_bps": bps, **kw})
        shared = {"is_capped": True, "cap_amount_paise": 400_000, "cap_window_type": "QUARTER",
                  "cap_group": f"{card}_SHOP"}
        rule("FUEL", "CATEGORY", "FUEL", 0, is_excluded=True)
        rule("MEGAMART", "MERCHANT", "MEGAMART", 500, **shared)
        rule("QUICKBUY", "MERCHANT", "QUICKBUY", 500, **shared)
        rule("FASHION", "CATEGORY", "FASHION", 300, is_capped=True, cap_amount_paise=50_000, cap_window_type="CYCLE",
             cap_group=f"{card}_FASHION")
        rule("DEFAULT", "DEFAULT", None, 100)
    mappings = [{"map_id": f"M{i}", "merchant_pattern": name, "match_kind": "PREFIX", "canonical_merchant": name,
                 "category": category, "priority": 10} for i, (name, category) in enumerate(MERCHANTS) if category]
    for name, key, rows in (("cards", "cards", cards), ("reward_rules", "rules", rules),
                            ("merchant_map", "mappings", mappings)):
        (path / f"{name}.yaml").write_text(yaml.safe_dump({key: rows}), encoding="utf-8")


def write_exports(path: Path, n: int, n_cards: int, seed: int, rows_per_file: int | None) -> dict[str, int]:
    """Write ``n`` data rows: 90% unique ones, then an overlapping export repeating 10%. Returns what the pipeline has
    to arrive at, counted here without using any of its code. ``rows_per_file`` None: one file for each part."""
    path.mkdir()
    rnd, overlap = random.Random(seed), n // 10
    tally: Counter[str] = Counter()
    refundable: list[tuple[str, date, int, str]] = []
    repeated: list[list[object]] = []

    def rupees(paise: int) -> str:
        return f"{paise // 100}.{paise % 100:02d}"

    def main_rows():
        for i in range(n - overlap):
            card, day = f"CARD{rnd.randrange(n_cards):02d}", FIRST_DAY + timedelta(days=rnd.randrange(DAYS))
            amount, slot = rnd.randrange(5_000, 500_000), i % 200
            shop, ref = f"{rnd.choice(MERCHANTS)[0]} #{rnd.randrange(250):03d}", f"T{i}"
            row = [card, day, rupees(amount), "PURCHASE", shop, ref, "", "", ""]
            if slot == 0:  # 0.5% bad rows
                row[1] = "2025-13-01"
                tally["quarantined"] += 1
                yield row
                continue
            if slot <= 10 and refundable:  # 5% refunds, each of another purchase
                card, day, bought, parent = refundable.pop(rnd.randrange(len(refundable)))
                amount = rnd.randrange(1, bought + 1)
                row = [card, day + timedelta(days=rnd.randrange(20)), rupees(amount), "REFUND", shop, ref, parent, "", ""]
                tally["refunds"] += 1
            elif 11 <= slot <= 16:  # 3% payments
                row[3], row[4] = "PAYMENT", ""
                tally["other"] += 1
            elif slot in (17, 18):  # 1% fees
                row[3], row[4] = "FEE", ""
                tally["other"] += 1
            else:
                tally["purchases"] += 1
                if 19 <= slot <= 22:  # 2% EMI conversions
                    row[7], row[8] = "Y", EMI_TENURE
                    tally["emi_plans"] += 1
                elif len(refundable) < 5_000:
                    refundable.append((card, day, amount, ref))
            tally["amount_paise"] += amount
            if i % 8 == 1 and len(repeated) < overlap:
                repeated.append(row)
            yield row

    def dump(name: str, rows) -> None:
        fh = writer = None
        try:
            for i, row in enumerate(rows):
                if fh is None or (rows_per_file and i % rows_per_file == 0):
                    if fh:
                        fh.close()
                    fh = (path / f"{name}_{i // (rows_per_file or n):05d}.csv").open("w", encoding="utf-8", newline="")
                    writer = csv.writer(fh)
                    writer.writerow(HEADER)
                writer.writerow(row)
        finally:
            if fh:
                fh.close()

    dump("1_export", main_rows())
    if len(repeated) != overlap:
        raise AssertionError(f"generator: {len(repeated)} overlapping rows, wanted {overlap}")
    dump("2_overlap", repeated)
    return {**tally, "rows": n, "duplicates": overlap, "bronze_rows": n - tally["quarantined"],
            "unique": n - overlap - tally["quarantined"]}


# --- stages (each in its own process) -----------------------------------------------------------------------------------
class TimedConnection:
    """The DuckDB connection plus stopwatches around executemany and commit, and progress notes."""

    def __init__(self, con: duckdb.DuckDBPyConnection, progress: Path, bulk: bool) -> None:
        self._con, self._progress, self._bulk = con, progress, bulk
        self.insert_s = self.commit_s = 0.0
        self.inserted: Counter[str] = Counter()
        self._started = time.perf_counter()

    def __getattr__(self, name: str):
        return getattr(self._con, name)

    def executemany(self, sql: str, rows: list) -> None:
        started = time.perf_counter()
        table = re.match(r"\s*INSERT INTO (\w+)", sql)[1]
        if self._bulk:
            sql, n = re.subn(r"VALUES \([?, ]+\)$", "SELECT " + ", ".join(["unnest(?)"] * len(rows[0])), sql.strip())
            if n != 1:
                raise AssertionError(f"--bulk-inserts cannot rewrite: {sql}")
        size = BULK_CHUNK if self._bulk else ROW_CHUNK
        for i in range(0, len(rows), size):
            chunk = rows[i:i + size]
            if self._bulk:
                self._con.execute(sql, [list(column) for column in zip(*chunk)])
            else:
                self._con.executemany(sql, chunk)
            self.inserted[table] += len(chunk)
            now = time.perf_counter()
            self._progress.write_text(json.dumps({"table": table, "inserted": self.inserted[table], "of": len(rows),
                                                  "compute_s": started - self._started - self.insert_s,
                                                  "insert_s": self.insert_s + now - started}))
        self.insert_s += time.perf_counter() - started

    def commit(self) -> None:
        started = time.perf_counter()
        self._con.commit()
        self.commit_s += time.perf_counter() - started


def fingerprint(con) -> dict[str, object]:
    """Counts and order-independent digests of all rows but for run_id."""
    out: dict[str, object] = {}
    for table, has_run in con.execute(
            "SELECT table_name, bool_or(column_name = 'run_id') FROM information_schema.columns"
            " WHERE (table_name LIKE 'silver_%' OR table_name LIKE 'gold_%') AND table_name <> 'gold_dq_results'"
            " GROUP BY table_name ORDER BY table_name").fetchall():
        rows, total, xor = con.execute(
            f"SELECT count(*), sum(hash(t)::HUGEINT), bit_xor(hash(t))"
            f" FROM (SELECT * {'EXCLUDE (run_id)' if has_run else ''} FROM {table}) t").fetchone()
        out[table] = [rows, str(total), str(xor)]
    for name, sql in (("row_hash", "SELECT DISTINCT row_hash FROM bronze_transactions ORDER BY 1"),
                      ("txn_id", "SELECT txn_id FROM silver_transactions ORDER BY 1")):
        digest, cur = hashlib.sha256(), con.execute(sql)
        while batch := cur.fetchmany(50_000):
            digest.update("\n".join(v for (v,) in batch).encode() + b"\n")
        out[f"{name}_sha256"] = digest.hexdigest()
    return out


def run_stage(stage: str, work: Path) -> None:
    """Child process: run one stage against ``work`` and leave <stage>.json behind."""
    (work / "pid").write_text(str(os.getpid()))
    p = json.loads((work / "params.json").read_text())
    if stage == "prepare":
        write_config(work / "config", p["cards"])
        result = write_exports(work / "in", p["rows"], p["cards"], p["seed"], p["rows_per_file"])
        con = duckdb.connect(str(work / "bench.duckdb"))
        init_schema(con, REPO / "sql")
        register_user(con, USER, "Benchmark")
        import_config(con, load_user_config(USER, work / "config"))
        result["run_id"] = start_run(con, USER)
        con.close()
        (work / f"{stage}.json").write_text(json.dumps(result))
        return
    con = TimedConnection(duckdb.connect(str(work / "bench.duckdb")), work / "progress.json", p["bulk"])
    run_id = json.loads((work / "prepare.json").read_text())["run_id"]
    base = peak_memory_mb(os.getpid())
    con._started = started = time.perf_counter()
    if stage in ("bronze", "reingest"):
        files = ingest_dir(con, USER, work / "in", run_id)
        data = {k: sum(getattr(f, f"rows_{k}") for f in files) for k in ("read", "loaded", "quarantined", "duplicate")}
        data.update(files=len(files), skipped=sum(f.status != "LOADED" for f in files))
    elif stage in ("silver", "silver_replay"):
        data = vars(build_silver(con, USER, run_id, AS_OF))
    elif stage in ("gold", "gold_replay"):
        data = vars(build_gold(con, USER, run_id))
    elif stage == "wipe":
        clear_derived(con, USER)
        data = {"left": sum(v[0] for k, v in fingerprint(con).items() if isinstance(v, list))}
    elif stage in ("check", "check_replay"):
        data = fingerprint(con)
        data["amount_paise"] = int(con.execute("SELECT sum(amount_paise) FROM silver_transactions").fetchone()[0])
        data["dq_errors"] = [r.check_name for r in run_dq(con, USER, run_id) if r.severity == "ERROR" and not r.passed]
    else:
        raise SystemExit(f"unknown stage {stage}")
    wall = time.perf_counter() - started
    peak = peak_memory_mb(os.getpid())
    con.close()
    (work / f"{stage}.json").write_text(json.dumps({
        "wall_s": wall, "insert_s": con.insert_s, "commit_s": con.commit_s,
        "compute_s": wall - con.insert_s - con.commit_s, "inserted": con.inserted, "base_rss_mb": base[0],
        "peak_rss_mb": peak[0], "peak_private_mb": peak[1], "data": data}))


# --- harness ------------------------------------------------------------------------------------------------------------
def supervise(stage: str, work: Path, env: dict[str, str], timeout_s: float, max_mb: int | None) -> dict:
    """Run one stage in a child process, killing it when it breaks a limit."""
    for name in ("pid", "progress.json"):
        (work / name).unlink(missing_ok=True)
    started, seen, why = time.perf_counter(), (None, None), None
    child = subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "--run-stage", stage, str(work)], env=env)

    def real_pid() -> int:  # a Windows venv's python.exe is a launcher: the stage itself is its child process
        try:
            return int((work / "pid").read_text())
        except (OSError, ValueError):
            return child.pid
    try:
        while True:
            try:
                child.wait(timeout=0.25)
                break
            except subprocess.TimeoutExpired:
                pass
            now = peak_memory_mb(real_pid())
            seen = now if now[0] is not None else seen
            if max_mb and max(v or 0 for v in seen) > max_mb:
                why = f"used more than {max_mb} MB"
            elif time.perf_counter() - started > timeout_s:
                why = f"ran longer than {timeout_s / 60:g} min"
            if why:
                break
    finally:
        if child.poll() is None:  # limit reached, or Ctrl+C here
            try:
                os.kill(real_pid(), signal.SIGTERM)
            except OSError:
                pass
            child.kill()
            child.wait()
    if why is None and child.returncode == 0:
        return json.loads((work / f"{stage}.json").read_text())
    try:
        progress = json.loads((work / "progress.json").read_text())
    except (OSError, ValueError):
        progress = None
    return {"unfinished": why or f"failed with exit code {child.returncode}", "wall_s": time.perf_counter() - started,
            "peak_rss_mb": seen[0], "peak_private_mb": seen[1], "progress": progress}


def check_invariants(want: dict, stages: dict[str, dict]) -> dict[str, bool]:
    """Every invariant whose stages have finished."""
    d = {k: v["data"] for k, v in stages.items() if "data" in v}
    out: dict[str, bool] = {}
    if b := d.get("bronze"):
        out["bronze counts match the generator"] = (b["read"], b["loaded"], b["quarantined"], b["duplicate"]) == (
            want["rows"], want["bronze_rows"], want["quarantined"], want["duplicates"])
        out["rows_read = rows_loaded + rows_quarantined"] = b["read"] == b["loaded"] + b["quarantined"]
    if s := d.get("silver"):
        out["silver counts match the generator"] = (
            s["bronze_rows"], s["unique_rows"], s["loaded"], s["rejected"], s["emi_plans"]) == (
            want["bronze_rows"], want["unique"], want["unique"], 0, want["emi_plans"])
    if g := d.get("gold"):
        out["gold counts match the generator"] = (g["accruals"], g["clawbacks"]) == (
            want["purchases"], want["refunds"])
    if c := d.get("check"):
        out["amounts match the generator (paise)"] = c["amount_paise"] == want["amount_paise"]
        out["no ERROR-level data quality failure"] = not c["dq_errors"]
    if r := d.get("reingest"):
        out["re-ingesting lands nothing"] = r["loaded"] == 0 and r["skipped"] == r["files"]
    if w := d.get("wipe"):
        out["wipe empties silver and gold"] = w["left"] == 0
    for stage in ("silver", "gold"):
        if replay := d.get(f"{stage}_replay"):
            out[f"{stage} replay returns the same counts"] = replay == d[stage]
    if c := d.get("check_replay"):
        out["row_hash and txn_id sets are identical after replay"] = all(
            c[k] == d["check"][k] for k in ("row_hash_sha256", "txn_id_sha256"))
        out["every silver/gold row is identical after replay"] = c == d["check"]
    return out


STAGES = ("bronze", "silver", "gold", "check", "reingest", "wipe", "silver_replay", "gold_replay", "check_replay")


def bench(n: int, args: argparse.Namespace) -> dict:
    work = Path(tempfile.mkdtemp(prefix=f"cc_bench_{n}_", dir=args.work_dir))
    env = dict(os.environ)
    cap = max_upload_rows()
    if args.override_row_cap:
        cap = None
        env[MAX_ROWS_ENV] = str(n)  # for the child processes of this harness only
    print(f"\n{n:,} rows, {args.cards} cards, "
          + (f"2 files, {MAX_ROWS_ENV}={n} in the harness's child processes only" if args.override_row_cap
             else f"files of at most {cap} rows (upload cap respected)")
          + (", WHAT-IF bulk inserts (not the production path)" if args.bulk_inserts else ", production inserts"),
          flush=True)
    print(f"  {'stage':<14}{'wall s':>10}{'compute':>10}{'insert':>10}{'commit':>9}{'rows/s':>10}{'base MB':>9}"
          f"{'rss MB':>9}{'private':>9}", flush=True)
    result: dict = {"rows": n, "cards": args.cards, "seed": args.seed, "row_cap_overridden": args.override_row_cap,
                    "bulk_inserts": args.bulk_inserts, "stages": {}}
    try:
        (work / "params.json").write_text(json.dumps({"rows": n, "cards": args.cards, "seed": args.seed,
                                                      "rows_per_file": cap, "bulk": args.bulk_inserts}))
        want = supervise("prepare", work, env, 3600, args.max_memory_mb)
        if "unfinished" in want:
            raise SystemExit(f"preparing the data {want['unfinished']}")
        want.pop("run_id")
        result["expected"] = want
        for stage in STAGES[:STAGES.index(args.until) + 1]:
            r = result["stages"][stage] = supervise(stage, work, env, args.stage_timeout * 60, args.max_memory_mb)
            if "unfinished" in r:
                p = r["progress"]
                print(f"  {stage:<14}{r['wall_s']:>10.1f}  DID NOT FINISH: {r['unfinished']}; peak rss {r['peak_rss_mb']}"
                      f" MB, private {r['peak_private_mb']} MB" + (
                          f"; {p['inserted']:,} of {p['of']:,} rows into {p['table']} after {p['insert_s']:.0f} s of"
                          f" inserts ({p['compute_s']:.0f} s compute before)" if p else "; no inserts recorded yet"), flush=True)
                break
            print(f"  {stage:<14}{r['wall_s']:>10.1f}{r['compute_s']:>10.1f}{r['insert_s']:>10.1f}{r['commit_s']:>9.1f}"
                  f"{n / r['wall_s']:>10,.0f}{r['base_rss_mb'] or 0:>9}{r['peak_rss_mb'] or 0:>9}"
                  f"{r['peak_private_mb'] or 0:>9}", flush=True)
        result["database_mb"] = (work / "bench.duckdb").stat().st_size >> 20
        result["invariants"] = check_invariants(want, result["stages"])
        for name, ok in result["invariants"].items():
            print(f"  [{'PASS' if ok else 'FAIL'}] {name}")
        if c := result["stages"].get("check", {}).get("data"):
            print(f"  row_hash digest {c['row_hash_sha256']}")
        print(f"  database {result['database_mb']} MB", flush=True)
    finally:
        if args.keep:
            print(f"  kept {work}")
        else:
            shutil.rmtree(work, ignore_errors=True)
    return result


def main() -> int:
    total = physical_memory_mb()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--rows", type=int, nargs="+", default=[100_000], help="sizes to run (default: 100000)")
    ap.add_argument("--cards", type=int, default=10, help="cards the rows are spread over, 1-99 (default: 10)")
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--override-row-cap", action="store_true", help=f"one big file; raises {MAX_ROWS_ENV} for this"
                                                                     " harness's child processes only")
    ap.add_argument("--bulk-inserts", action="store_true", help="what-if: insert in batches (not the production path)")
    ap.add_argument("--until", choices=STAGES, default=STAGES[-1], help="last stage to run (default: all)")
    ap.add_argument("--stage-timeout", type=float, default=60, metavar="MIN", help="minutes per stage (default: 60)")
    ap.add_argument("--max-memory-mb", type=int, default=total * 3 // 4 if total else None,
                    help="kill a stage above this (default: 75%% of physical memory, here %(default)s)")
    ap.add_argument("--work-dir", help="where the temporary directory goes (default: the system's)")
    ap.add_argument("--keep", action="store_true", help="keep the temporary directory")
    ap.add_argument("--json", type=Path, help="also write the results to this file")
    args = ap.parse_args()
    if min(args.rows) < MIN_ROWS or not 1 <= args.cards <= 99:
        ap.error(f"--rows must be at least {MIN_ROWS} and --cards 1-99")
    machine = {"platform": platform.platform(), "cpus": os.cpu_count(), "memory_mb": total,
               "python": platform.python_version(), "duckdb": duckdb.__version__}
    print(", ".join(f"{k} {v}" for k, v in machine.items()))
    results = []
    for n in args.rows:
        results.append(bench(n, args))
        if args.json:
            args.json.write_text(json.dumps({"machine": machine, "results": results}, indent=1), encoding="utf-8")
    if not all(all(r["invariants"].values()) for r in results):
        return 1
    return 3 if any("unfinished" in s for r in results for s in r["stages"].values()) else 0


if __name__ == "__main__":
    if sys.argv[1:2] == ["--run-stage"]:
        run_stage(sys.argv[2], Path(sys.argv[3]))
    else:
        sys.exit(main())
