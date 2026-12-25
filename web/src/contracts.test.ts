// contracts/budget-plan.json and merchant-map.json are real answers of the real API: tests/test_contracts.py builds them
// and fails when the API answers anything else. Here the same files are held against what the web app relies on, and put
// through the code that uses them. (names.json is no answer: budgetBaseline.test.ts and mcc.test.ts run it.)
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ContractError, describeError } from "./api";
import { type Held, peekBudgetAlerts, writeOptIn } from "./budgetAlerts";
import { draftReview, questions, rebased } from "./budgetBaseline";
import type { SavedDraft } from "./budgetDraft";
import { type BudgetActions, budgetView, newDraft } from "./budgetView";
import { budgetPlan, type Check, compare, mapping, mappingDeleted, mappings, mappingSaved } from "./contracts";
import plansJson from "./contracts/budget-plan.json";
import mapsJson from "./contracts/merchant-map.json";
import { loadError } from "./errorView";
import { all, type El, h, text } from "./fakeEl";
import { fakeEnv, fakeNotifier, memoryStore } from "./fakeNotify";
import type { BudgetPlan, BudgetTier, Mapping } from "./types";

type Case = [name: string, check: Check<unknown>, answer: unknown];
const plans = plansJson as unknown as Record<keyof typeof plansJson, BudgetPlan>;
const PLANS: Case[] = Object.entries(plans).map(([name, p]) => [`budget-plan ${name}`, budgetPlan as Check<unknown>, p]);
const MAPS = ([
  ["create", mappingSaved], ["list", mappings], ["get", mapping], ["update", mappingSaved], ["update_failed_rebuild", mappingSaved], ["delete", mappingDeleted],
] as [keyof typeof mapsJson, Check<unknown>][]).map(([name, check]): Case => [`merchant-map ${name}`, check, mapsJson[name]]);
const CASES = [...PLANS, ...MAPS];

const copy = <T>(v: T): T => structuredClone(v);
type Path = (string | number)[];
/** Every place in an answer that has a field name. */
const spots = (v: unknown, at: Path = []): Path[] => (typeof v !== "object" || v === null ? []
  : Object.entries(v).flatMap(([k, inner]) => {
    const path = [...at, Array.isArray(v) ? Number(k) : k];
    return [...(Array.isArray(v) ? [] : [path]), ...spots(inner, path)];
  }));
/** The answer with one place changed. */
function changed(answer: unknown, path: Path, change: (parent: Record<string, unknown>, key: string) => void): unknown {
  const out = copy(answer);
  const parent = path.slice(0, -1).reduce<unknown>((o, k) => (o as Record<string | number, unknown>)[k], out);
  change(parent as Record<string, unknown>, String(path.at(-1)));
  return out;
}
/** The nearest wrong type: what a careless change on the server would send. */
const wrongType = (v: unknown): unknown => (typeof v === "boolean" ? Number(v) : typeof v === "number" ? String(v) : typeof v === "string" ? 7 : Array.isArray(v) ? {} : v === null ? [] : [v]);
const names = (path: Path): string => path.filter((k) => typeof k === "string").join(".");

/** Sent, and not used by the web app (types.ts does not name them). A field that is new to it shows up here first. */
const NOT_USED = ["pipeline.dq_results.user_id", "pipeline.gold", "pipeline.ingest.file_hash", "pipeline.ingest.ingestion_id", "pipeline.silver"];
/** `optional` in the contract: an older API does not send them, or the server leaves them out. */
const MAY_BE_MISSING = /^(dataset|recorded_categories|(mapping\.)?user_id|pipeline\.ingest)$|^dataset\.merchant_categories\./;

afterEach(() => vi.unstubAllGlobals());

describe("the real answers", () => {
  it.each(CASES)("%s is what the web app relies on", (_name, check, answer) => {
    expect(compare(check, answer).problems).toEqual([]);
  });

  it("every case in the files is covered", () => {
    expect(MAPS.map(([name]) => name).sort()).toEqual(Object.keys(mapsJson).map((k) => `merchant-map ${k}`).sort());
  });

  it("a plan has no field the web app does not know, and a mapping's run only the ones it does not use", () => {
    for (const [name, check, answer] of PLANS) expect(compare(check, answer).unknown, name).toEqual([]);
    const seen = MAPS.flatMap(([, check, answer]) => compare(check, answer).unknown.map((at) => at.replace(/\[\d+\]/g, "")));
    expect([...new Set(seen)].sort()).toEqual(NOT_USED);
  });
});

describe("an answer that has drifted", () => {
  const fieldsOf = CASES.flatMap(([name, check, answer]) => spots(answer).map((path) => ({ name, check, answer, path, field: names(path) })))
    .filter(({ field }) => !NOT_USED.some((n) => field === n || field.startsWith(`${n}.`)));

  it("a missing or renamed field is found, wherever it is", () => {
    expect(fieldsOf.length).toBeGreaterThan(800);
    for (const { name, check, answer, path, field } of fieldsOf) {
      const gone = compare(check, changed(answer, path, (o, k) => { delete o[k]; })).problems;
      const renamed = compare(check, changed(answer, path, (o, k) => { o[`${k}_new`] = o[k]; delete o[k]; }));
      if (MAY_BE_MISSING.test(field)) expect(gone, `${name}: ${field}`).toEqual([]);
      else {
        expect(gone.length, `${name}: ${field} missing`).toBeGreaterThan(0);
        expect(renamed.problems.length, `${name}: ${field} renamed`).toBeGreaterThan(0);
        expect(renamed.unknown.some((at) => at.endsWith("_new")), `${name}: ${field} renamed`).toBe(true);
      }
    }
  });

  it("a field of another type is found, wherever it is", () => {
    for (const { name, check, answer, path, field } of fieldsOf)
      expect(compare(check, changed(answer, path, (o, k) => { o[k] = wrongType(o[k]); })).problems.length, `${name}: ${field}`).toBeGreaterThan(0);
  });

  it.each([
    [["months", 0, "spent_paise"], 3050000.5, "months[0].spent_paise: expected a whole number"],
    [["months", 0, "spent_paise"], null, "months[0].spent_paise: expected a whole number"],
    [["dq_failed"], null, "dq_failed: expected true or false"],
    [["data_state"], "ALMOST_READY", "data_state: expected NO_HISTORY or PARTIAL_WINDOW or READY or REBUILD_FAILED"],
    [["categories", 1, "tier"], "low", "categories[1].tier: expected HIGH or MEDIUM or LOW"],
    [["dataset", "merchant_categories", "CITY HOMES"], null, 'dataset.merchant_categories["CITY HOMES"]: expected text'],
    [["notes"], null, "notes: expected a list"],
    [["window"], null, "window: expected fields"],
  ] as [Path, unknown, string][])("says where, and what was expected: %j = %j", (path, value, problem) => {
    expect(compare(budgetPlan, changed(plans.ready, path, (o, k) => { o[k] = value; })).problems).toEqual([problem]);
  });

  it.each([null, undefined, "", "<html>", 7, [], {}])("no answer at all is not a plan (%j)", (answer) => {
    expect(compare(budgetPlan, answer).problems.length).toBeGreaterThan(0);
  });

  it("a field that is new on the server is no problem: the API can be the newer one", () => {
    const newer = { ...copy(plans.ready), forecast: { paise: 1.5 } };
    (newer.dataset as unknown as Record<string, unknown>).categories = ["RENT"];
    expect(compare(budgetPlan, newer)).toEqual({ problems: [], unknown: ["dataset.categories", "forecast"] });
  });
});

describe("a check fits its own type only (held by `npm run typecheck`)", () => {
  it("does not build when a null, a field or a code differs from types.ts", () => {
    // @ts-expect-error a plan is not a mapping
    const other: Check<Mapping> = budgetPlan;
    // @ts-expect-error a check that refuses null does not fit a type that allows it
    const stricter: Check<Mapping | null> = mapping;
    // @ts-expect-error a check that allows more than the type does
    const looser: Check<Mapping> = null as unknown as Check<Mapping | undefined>;
    // @ts-expect-error a code that types.ts does not have
    const codes: Check<BudgetTier> = null as unknown as Check<BudgetTier | "NONE">;
    expect([other, stricter, looser, codes]).toHaveLength(4);
  });
});

describe("an API older than this page", () => {
  /** As sent before `dataset` and `recorded_categories` came. */
  const older = (p: BudgetPlan): BudgetPlan => { const { dataset: _d, recorded_categories: _r, ...rest } = copy(p); return rest; };

  it.each(Object.entries(plans))("%s: the plan is still accepted, and nothing is compared", (_name, p) => {
    const plan = older(p), tiers: Record<string, BudgetTier> = { "OLD NAME": "HIGH" };
    const baseline = { latestPeriodId: "2026-01", categories: ["OLD NAME"], merchants: { "OLD NAME": ["CORNER CAFE"] } };
    const draft = { ...newDraft(), tiers, baseline };
    expect(compare(budgetPlan, plan)).toEqual({ problems: [], unknown: [] });
    expect(draftReview({ savedPeriodId: "2026-01", baseline }, plan)).toBeNull();
    expect(questions(draft, plan).size).toBe(0);
    expect(rebased(draft, plan)).toBe(draft);
  });

  it("arrives through api.budgetPlan as it was sent", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(older(plans.ready))));
    const got = await api.budgetPlan("u1", { months: 3, priority_overrides: {}, category_overrides: {}, exclude_months: [] });
    expect(got).toEqual(older(plans.ready));
    expect("dataset" in got).toBe(false);
  });

  it("`dataset` may also be null: after a failed update nothing is known about the data", () => {
    expect(plans.rebuild_failed.dataset).toBeNull();
    expect(compare(budgetPlan, { ...copy(plans.ready), dataset: null }).problems).toEqual([]);
  });
});

describe("the calls that answer with one of these", () => {
  const answer = (body: unknown): void => { vi.stubGlobal("fetch", vi.fn(async () => Response.json(body))); };
  const m = mapsJson.get as Mapping;
  const calls: Record<string, { call: () => Promise<unknown>; good: unknown; write: boolean }> = {
    budgetPlan: { call: () => api.budgetPlan("u1", { months: 3, priority_overrides: {}, category_overrides: {}, exclude_months: [] }), good: plans.ready, write: false },
    listMappings: { call: () => api.listMappings("u1"), good: mapsJson.list, write: false },
    createMapping: { call: () => api.createMapping("u1", m), good: mapsJson.create, write: true },
    updateMapping: { call: () => api.updateMapping("u1", m), good: mapsJson.update, write: true },
    deleteMapping: { call: () => api.deleteMapping("u1", "M1"), good: mapsJson.delete, write: true },
  };

  it.each(Object.entries(calls))("%s hands on a good answer as it came, and none of a bad one", async (_name, { call, good, write }) => {
    answer(good);
    expect(await call()).toEqual(good);
    answer({ ok: true });
    const e = await call().catch((err: unknown) => err);
    expect(e).toBeInstanceOf(ContractError);
    expect((e as ContractError).write).toBe(write);
  });

  it("there is no call for one mapping: that answer is held to the contract on the file alone", () => {
    expect(Object.keys(api).filter((name) => /mapping/i.test(name)).sort()).toEqual(["createMapping", "deleteMapping", "listMappings", "updateMapping"]);
  });

  it("a refusal by the server is still told as one", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ detail: "Choose a window of 3 or 6 months." }, { status: 422 })));
    const e = await calls.budgetPlan!.call().catch((err: unknown) => err);
    expect(e).not.toBeInstanceOf(ContractError);
    expect(describeError(e).lines).toEqual(["Choose a window of 3 or 6 months."]);
  });

  it("says what to do, without field names, and offers Retry", async () => {
    answer(changed(plans.ready, ["dq_failed"], (o, k) => { delete o[k]; }));
    const e = await calls.budgetPlan!.call().catch((err: unknown) => err) as ContractError;
    expect(e.detail).toBe("dq_failed: expected true or false"); // for a developer
    const view = loadError<El>(h, "The budget plan", e, vi.fn());
    expect(text(view)).toBe("The budget plan could not be loaded. This page could not read the answer from CardLedger.The page may be out of date. Reload it, then try again.Retry");
    expect(describeError(new ContractError(true, ["x"], null)).lines).toEqual(["Your change was saved. Reload the page to see it."]);
  });
});

describe("the real plans in use", () => {
  const actions = Object.fromEntries(["tier", "applySuggested", "move", "month", "raise", "toggle", "details", "health"].map((k) => [k, vi.fn()])) as unknown as BudgetActions;

  it.each(Object.entries(plans))("%s is drawn without a gap in the wording", (_name, p) => {
    const view = budgetView<El>(h, p, newDraft(), actions);
    const said = [text(view), ...all(view, (n) => typeof n.attrs["aria-label"] === "string").map((n) => String(n.attrs["aria-label"]))].join("\n");
    expect(said).not.toMatch(/undefined|null|NaN|\[object|_paise/);
    expect(said.length).toBeGreaterThan(80);
  });

  it("a renamed category is asked about in the same way in the 3- and the 6-month view", () => {
    // Corner Cafe was under Dining until August and is under Restaurants since: only the longer view has Dining on screen
    const views = [plans.renamed_3_months, plans.renamed_6_months];
    expect(views.map((p) => p.categories.map((c) => c.category))).toEqual([["RESTAURANTS"], ["RESTAURANTS", "DINING"]]);
    const asked = (categories: string[]) => views.map((p) => [...questions({ ...newDraft(), tiers: { DINING: "LOW" },
      baseline: { latestPeriodId: "2026-08", categories, merchants: { DINING: ["CORNER CAFE"] } } }, p).values()]);
    const assign = { to: "RESTAURANTS", from: [{ category: "DINING", tier: "LOW" }], tier: null, known: false, reformatted: false };
    expect(asked(["DINING"])).toEqual([[assign], [assign]]); // "Assign tier" in both, "Confirm" in neither
    expect(asked(["DINING", "RESTAURANTS"])).toEqual([[], []]); // Restaurants was there before: no question in either
  });

  it("alerts go out on good figures, and are held back by the server's own DQ_FAILED and FAILED answers", () => {
    const { api: notifier } = fakeNotifier(), store = memoryStore();
    writeOptIn("u1", true, store);
    const saved = { targetAmount: { min_paise: 100, max_paise: null } } as SavedDraft;
    const look = (plan: BudgetPlan) => peekBudgetAlerts("u1", { plan, stored: { status: "saved", saved } } as Held, fakeEnv(notifier, store));
    const sends = (plan: BudgetPlan): [string | null, number, number] => { const { state, check } = look(plan); return [state.pause, check!.messages.length, state.lines.length]; };
    expect(sends(plans.ready)).toEqual([null, 2, 2]);
    expect(sends(plans.dq_failed)).toEqual(["data", 0, 2]);
    expect(sends(plans.rebuild_failed)).toEqual(["update", 0, 0]);
    // a status this page does not know is no reason to refuse the plan: it holds the alerts back
    const newer = { ...plans.ready, run: { status: "ARCHIVED", finished_at: null } };
    expect(compare(budgetPlan, newer).problems).toEqual([]);
    expect(sends(newer)).toEqual(["update", 0, 0]);
  });
});
