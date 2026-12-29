/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeError } from "./api";
import mainSrc from "./main.ts?raw";
import { createReads, KEPT_MS, READ_LIMIT, READ_TRIES, readAll, READS, readWhole } from "./pageReads";
import type { Envelope } from "./types";

afterEach(() => { vi.unstubAllGlobals(); });

/** Lets everything that can go on without the server go on. */
const settle = (): Promise<void> => new Promise((go) => { setTimeout(go); });

/** A server that answers when it is told to. */
function server() {
  const waiting: { what: string; ok(value: unknown): void; no(e: unknown): void }[] = [], asked: string[] = [];
  const ask = (name: string) => (uid: string, ...about: unknown[]) => new Promise<unknown>((ok, no) => {
    const what = [name, ...about.map((a) => JSON.stringify(a))].join(" ");
    asked.push(`${uid} ${what}`);
    waiting.push({ what, ok, no });
  });
  const take = (what: string) => { const i = waiting.findIndex((w) => w.what === what); if (i < 0) throw new Error(`nobody asked for ${what}`); return waiting.splice(i, 1)[0]!; };
  return {
    asks: { cards: ask("cards"), rules: ask("rules"), plan: ask("plan") }, asked,
    answer: async (what: string, value: unknown): Promise<void> => { take(what).ok(value); await settle(); },
    fail: async (what: string): Promise<void> => { take(what).no(new Error("down")); await settle(); },
  };
}
type Asks = { cards(uid: string): Promise<unknown>; rules(uid: string): Promise<unknown>; plan(uid: string, choices: object): Promise<unknown> };
function reader(o: Parameters<typeof createReads>[2] = {}) {
  const s = server();
  return { ...s, reads: createReads("u1", s.asks as Asks, o) };
}
/** What a promise has come to, without waiting for it. */
const stateOf = async (p: Promise<unknown>): Promise<string> => { let state = "open"; p.then(() => { state = "done"; }, () => { state = "failed"; }); await settle(); return state; };

describe("a page that is opened for the first time", () => {
  it("waits for the server, asks once however many want the same, and gives everyone a copy of their own", async () => {
    const { reads, asked, answer } = reader(), d = reads.drawing(true, () => { throw new Error("nothing to differ from"); });
    const one = d.read("cards"), two = d.read("cards");
    expect([asked, d.waiting()]).toEqual([["u1 cards"], true]);
    await answer("cards", [{ id: "a" }, { id: "b" }]);
    (await one as unknown[]).reverse();
    expect([await one, await two, d.waiting()]).toEqual([[{ id: "b" }, { id: "a" }], [{ id: "a" }, { id: "b" }], false]);
    expect(await stateOf(d.confirmed())).toBe("done"); // it has just come from there
  });

  it("a request that fails fails for the page, and is not taken for an answer the next time", async () => {
    const { reads, asked, fail, answer } = reader(), first = reads.drawing(true, vi.fn()).read("cards");
    void first.catch(() => undefined);
    await fail("cards");
    await expect(first).rejects.toThrow("down");
    const again = reads.drawing(true, vi.fn()).read("cards");
    await answer("cards", []);
    expect([await again, asked.length]).toEqual([[], 2]);
  });
});

describe("a page that was open before", () => {
  async function opened() {
    const r = reader(), d = r.reads.drawing(true, vi.fn()), all = Promise.all([d.read("cards"), d.read("rules")]);
    await r.answer("cards", ["a"]); await r.answer("rules", [1, 2]);
    await all;
    return r;
  }

  it("is drawn at once from what the server said last, which is asked again meanwhile", async () => {
    const { reads, asked } = await opened(), d = reads.drawing(true, vi.fn());
    expect([await d.read("cards"), await d.read("rules"), d.waiting()]).toEqual([["a"], [1, 2], false]); // nobody has answered yet
    expect(asked.slice(2)).toEqual(["u1 cards", "u1 rules"]);
    expect(await stateOf(d.confirmed())).toBe("open");
  });

  it("stays as it is when the server says the same: nothing is told, and what was read counts as confirmed", async () => {
    const { reads, answer } = await opened(), differs = vi.fn(), d = reads.drawing(true, differs);
    await d.read("cards"); await d.read("rules");
    const confirmed = d.confirmed();
    await answer("rules", [1, 2]); await answer("cards", ["a"]);
    expect([differs.mock.calls, await stateOf(confirmed)]).toEqual([[], "done"]);
  });

  it("is told once, when all has been heard, if anything is different; what was read is never confirmed then", async () => {
    const { reads, answer } = await opened(), differs = vi.fn(), d = reads.drawing(true, differs);
    await d.read("cards"); await d.read("rules");
    const confirmed = d.confirmed();
    await answer("cards", ["a", "b"]);
    expect(differs).not.toHaveBeenCalled(); // the other may differ too: the page is drawn anew once, not twice
    await answer("rules", [1, 2]);
    expect([differs.mock.calls, await stateOf(confirmed)]).toEqual([[["changed"]], "open"]);
    expect(await reads.drawing(false, vi.fn()).read("cards")).toEqual(["a", "b"]); // the page that is drawn now has it
  });

  it("is told when the server did not say, so that the page asks for itself and can show why", async () => {
    const { reads, answer, fail } = await opened(), differs = vi.fn(), d = reads.drawing(true, differs);
    await d.read("cards"); await d.read("rules");
    await fail("cards"); await answer("rules", [3]);
    expect(differs.mock.calls).toEqual([["unknown"]]); // it comes before a mere change
  });

  it("one that is drawn because of such an answer asks nobody again", async () => {
    const { reads, asked } = await opened(), before = asked.length, d = reads.drawing(false, vi.fn());
    await d.read("cards"); await d.read("rules");
    expect([asked.length - before, await stateOf(d.confirmed())]).toEqual([0, "done"]);
  });

  it("what is too old is not shown: it waits for the server, as the first time", async () => {
    let now = 0;
    const { reads, answer } = reader({ now: () => now }), first = reads.drawing(true, vi.fn()).read("cards");
    await answer("cards", ["a"]); await first;
    now = KEPT_MS - 1;
    expect(await stateOf(reads.drawing(false, vi.fn()).read("cards"))).toBe("done");
    now = KEPT_MS;
    const d = reads.drawing(true, vi.fn()), late = d.read("cards");
    expect([await stateOf(late), d.waiting()]).toEqual(["open", true]);
  });
});

describe("after a save", () => {
  it("what was known is forgotten: the next page waits for the server", async () => {
    const { reads, answer } = reader(), before = reads.drawing(true, vi.fn()).read("cards");
    await answer("cards", ["old"]); await before;
    reads.forget();
    const d = reads.drawing(true, vi.fn()), after = d.read("cards");
    expect([await stateOf(after), d.waiting()]).toEqual(["open", true]);
    await answer("cards", ["new"]);
    expect(await after).toEqual(["new"]);
  });

  it("nor is an answer shown that was on its way meanwhile, by whoever asks later", async () => {
    const { reads, asked, answer } = reader(), before = reads.drawing(true, vi.fn()).read("cards");
    reads.forget();
    const after = reads.drawing(true, vi.fn()).read("cards");
    expect(asked).toEqual(["u1 cards", "u1 cards"]); // the one on its way does not stand in for it
    await answer("cards", ["old"]);
    expect([await before, await stateOf(after), await stateOf(reads.drawing(false, vi.fn()).read("cards"))]).toEqual([["old"], "open", "open"]);
    await answer("cards", ["new"]);
    expect([await after, await reads.drawing(false, vi.fn()).read("cards")]).toEqual([["new"], ["new"]]);
  });
});

describe("asking ahead", () => {
  it("asks only for what is not known, and the page that comes finds it there or on its way", async () => {
    const { reads, asked, answer } = reader();
    reads.warm(["cards", "rules"]);
    await answer("cards", ["a"]);
    reads.warm(["cards", "rules"]);
    expect(asked).toEqual(["u1 cards", "u1 rules"]);
    const d = reads.drawing(false, vi.fn()), rules = d.read("rules");
    expect([await d.read("cards"), asked.length]).toEqual([["a"], 2]);
    await answer("rules", [1]);
    expect(await rules).toEqual([1]);
  });

  it("one that fails is said by nobody: the page asks again", async () => {
    const { reads, asked, fail } = reader();
    reads.warm(["cards"]);
    await fail("cards"); // an unhandled rejection would fail this test
    void reads.drawing(true, vi.fn()).read("cards");
    expect(asked).toHaveLength(2);
  });

  it("is done from the links of the panel, only once a page is up, with what that page reads", () => {
    expect(mainSrc).toContain('const ahead = (): void => { if (lastReading && currentRoute() !== key) reads.warm([...NEEDS[key]!, "update", "checks"]); };');
    expect(mainSrc).toContain("onpointerenter: ahead, onfocus: ahead");
  });

  const pages = import.meta.glob<string>("./pages/*.ts", { query: "?raw", import: "default", eager: true });
  const needs = Object.fromEntries([...mainSrc.slice(mainSrc.indexOf("const NEEDS"), mainSrc.indexOf("};", mainSrc.indexOf("const NEEDS"))).matchAll(/(\w+|\[\w+\]): \[([^\]]*)\]/g)].map((m) => [m[1]!.replace(/[[\]]/g, "").toLowerCase(), [...m[2]!.matchAll(/"(\w+)"/g)].map((n) => n[1]!)]));
  it.each([["overview", "overview"], ["transactions", "transactions"], ["rewards", "rewards"], ["budget", "budget"], ["setup", "setup"], ["health", "dq"]])("%s: names all it needs, and nothing else", (route, file) => {
    const read = [...pages[`./pages/${file}.ts`]!.matchAll(/ctx\.read\("(\w+)"(?=\))/g)].map((m) => m[1]!); // a plan depends on the choices made, so it is not asked for ahead
    expect([...needs[route]!].sort()).toEqual([...new Set(read)].sort());
  });
});

describe("what it is told about the page", () => {
  it("how long each list is, bare or in an envelope; of anything else nothing", async () => {
    const heard = vi.fn(), { reads, answer } = reader({ heard }), d = reads.drawing(true, vi.fn());
    void d.read("cards"); void d.read("rules"); void d.read("plan", {});
    await answer("cards", ["a", "b"]); await answer("rules", { run: null, data: [1] }); await answer("plan {}", { status: "READY" });
    expect(heard.mock.calls).toEqual([["cards", 2], ["rules", 1]]);
  });

  it("a plan is kept for each set of choices", async () => {
    const { reads, asked, answer } = reader(), d = reads.drawing(true, vi.fn()), three = d.read("plan", { months: 3 }), six = d.read("plan", { months: 6 });
    await answer('plan {"months":6}', "six"); await answer('plan {"months":3}', "three");
    expect([await three, await six, asked.length]).toEqual(["three", "six", 2]);
    expect(await reads.drawing(false, vi.fn()).read("plan", { months: 3 })).toBe("three");
  });
});

describe("the requests behind the names", () => {
  it("are the reads the pages made before, one for each", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { urls.push(`${init?.method ?? "GET"} ${url.replace(/^.*\/users/, "/users")}`); return Response.json(url.endsWith("/merchant-map") ? [] : { data: [] }); })); // that one has a contract (contracts.ts)
    for (const [name, ask] of Object.entries(READS)) if (name !== "plan") await (ask as (uid: string) => Promise<unknown>)("u 1");
    await READS.plan("u 1", { months: 3, priority_overrides: {}, category_overrides: {}, exclude_months: [] }).catch(() => undefined); // an empty answer is no plan
    expect(urls.every((u) => u.startsWith("GET /users/u%201/"))).toBe(true); // of this profile, and nothing is written
    expect(new Set(urls).size).toBe(Object.keys(READS).length);
    expect(urls.find((u) => u.includes("quarantine"))).toMatch(/limit=26\b/); // one row more than is shown, which tells whether there is another
  });

  it("a long list is read to its end, a page of rows at a time", async () => {
    const rows = Array.from({ length: READ_LIMIT + 3 }, (_, i) => i), read = vi.fn(async (offset: number) => ({ data: rows.slice(offset, offset + READ_LIMIT) }) as never);
    expect(await readAll(read)).toEqual(rows);
    expect(read.mock.calls).toEqual([[0], [READ_LIMIT]]);
  });
});

describe("a list longer than one answer", () => {
  /** A server with `n` rows that says of itself what the real one does. `runs`: the run each request is answered from, the last one from then on;
   *  a row says which run it is from. */
  function long(n: number, runs: string[] = ["r1"]) {
    const asked: number[] = [];
    const read = async (offset: number): Promise<Envelope<string>> => {
      const run_id = runs[Math.min(asked.length, runs.length - 1)]!;
      asked.push(offset);
      return { user_id: "u1", run: { run_id, status: "WARN", started_at: "", finished_at: "", error_message: null }, dq_failed: false, failing_checks: [], warnings: [{ check_name: "X" }], count: Math.min(READ_LIMIT, n - offset),
        data: Array.from({ length: Math.max(0, Math.min(READ_LIMIT, n - offset)) }, (_, i) => `${run_id} ${offset + i}`) } as unknown as Envelope<string>;
    };
    return { read, asked, rows: (run: string) => Array.from({ length: n }, (_, i) => `${run} ${i}`) };
  }
  const N = READ_LIMIT;

  it("comes whole, in the envelope of its first answer: what the page is told of the update it is from stays with it", async () => {
    const s = long(2 * N + 60), whole = await readWhole(s.read);
    expect([s.asked, whole.data]).toEqual([[0, N, 2 * N], s.rows("r1")]);
    expect(whole).toMatchObject({ user_id: "u1", run: { run_id: "r1", status: "WARN" }, dq_failed: false, warnings: [{ check_name: "X" }], count: 2 * N + 60 });
  });

  it.each([[0, [0]], [N - 1, [0]], [N, [0, N]], [N + 1, [0, N]]])("of %i rows none is left out, and nobody asks without need", async (n, asked) => {
    const s = long(n);
    expect([(await readWhole(s.read)).data.length, s.asked]).toEqual([n, asked]);
  });

  it("is begun again when the figures were worked out anew in between: no row twice, none missing, none of an older update", async () => {
    const s = long(2 * N + 5, ["r1", "r1", "r2"]), whole = await readWhole(s.read);
    expect(s.asked).toEqual([0, N, 2 * N, 0, N, 2 * N]); // the third answer was from another run
    expect([whole.run!.run_id, whole.data]).toEqual(["r2", s.rows("r2")]);
    const early = long(3 * N, ["r1", "r2"]);
    await readWhole(early.read);
    expect(early.asked).toEqual([0, N, 0, N, 2 * N, 3 * N]); // the rest of a list that is no longer whole is not asked for
  });

  it("the first update of all, while it is read, is another one too", async () => {
    let n = 0;
    const read = async (offset: number) => ({ ...(await long(N + 1).read(offset)), run: n++ ? { run_id: "r1" } : null }) as Envelope<string>;
    expect([(await readWhole(read)).data.length, n]).toEqual([N + 1, 4]);
  });

  it("one that is never whole is not handed on as if it were: the page says that the server is busy, and can be tried again", async () => {
    let n = 0;
    const s = long(N + 1), read = async (offset: number) => ({ ...(await s.read(offset)), run: { run_id: `r${n++}` } }) as Envelope<string>;
    const e: unknown = await readWhole(read).then(() => null, (x: unknown) => x);
    expect(describeError(e)).toEqual({ title: "CardLedger is busy", lines: ["Wait a moment and retry."] });
    expect(s.asked).toHaveLength(2 * READ_TRIES);
    await expect(readAll(read)).rejects.toMatchObject({ status: 503 }); // the same for those who take the rows only
  });

  it("an answer that fails fails the whole list: what came before it is no list", async () => {
    const s = long(N + 1);
    await expect(readWhole(async (offset) => { if (offset) throw new Error("down"); return s.read(offset); })).rejects.toThrow("down");
  });

  it.each([["cycles", "/gold/cycle-summary"], ["emi", "/silver/emi-schedules"], ["history", "/silver/transactions"], ["ledger", "/gold/reward-ledger"], ["caps", "/gold/cap-usage"]] as const)("%s: every row there is, however many", async (name, path) => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const u = new URL(url), from = Number(u.searchParams.get("offset")), limit = Number(u.searchParams.get("limit"));
      urls.push(`${u.pathname} ${limit} ${from}`);
      return Response.json({ run: { run_id: "r1", status: "SUCCESS" }, dq_failed: false, data: Array.from({ length: Math.max(0, Math.min(limit, 1060 - from)) }, (_, i) => from + i) });
    }));
    const said = await READS[name]("u1"), rows = Array.isArray(said) ? said : said.data;
    expect(rows).toEqual(Array.from({ length: 1060 }, (_, i) => i));
    expect(urls).toEqual([`/users/u1${path} 1000 0`, `/users/u1${path} 1000 1000`]);
    if (name === "cycles" || name === "emi") expect(said).toMatchObject({ run: { run_id: "r1", status: "SUCCESS" }, dq_failed: false }); // Overview goes by it
  });
});
