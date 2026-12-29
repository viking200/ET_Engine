import { afterEach, describe, expect, it, vi } from "vitest";
import {
  budgetDraftKey, buttonStates, deleteDraft, DRAFT_SCHEMA_VERSION, draftSession, parseSavedDraft, readSavedDraft, removeSavedDraft,
  restoreDraft, saveDraft,
} from "./budgetDraft";
import {
  TARGET_NOTE, DRAFT_DELETED, DRAFT_NOT_DELETED, DRAFT_NOT_SAVED, DRAFT_SAVED, draftStatusText, STORAGE_BLOCKED_NOTE,
} from "./budgetText";
import { budgetQuery, type Draft, newDraft, parseTarget, withCategory, withMonth, withSuggested, withTier } from "./budgetView";
import type { KeyValueStore } from "./dismissals";
import { users } from "./state";
import type { BudgetCategory } from "./types";
import mainSrc from "./main.ts?raw";
import { draftBadge } from "./budgetText";
import pageSrc from "./pages/budget.ts?raw";

const NOW = new Date("2026-12-24T10:30:00Z");
const RANGE = { min_paise: 4_000_000, max_paise: 4_500_050 };

function memoryStore(o: Partial<KeyValueStore> = {}) {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v); },
    removeItem: (k: string) => { data.delete(k); },
    ...o,
  };
}
const refuse = () => { throw new Error("blocked"); };

const chosen = (): Draft => ({ ...withTier(withTier(newDraft(), "DINING", "LOW"), "RENT", "HIGH"), target: RANGE, min: "40000", max: "45000.50" });
const good = () => ({ schemaVersion: 1, targetAmount: RANGE, overridesByCategory: { DINING: "LOW" }, savedPeriodId: "2026-12", updatedAt: NOW.toISOString() });

afterEach(() => { vi.unstubAllGlobals(); });

describe("what is stored", () => {
  it("exactly the versioned fields, under one key per profile", () => {
    const store = memoryStore();
    expect(draftSession("u1", new Map(), store).save(chosen(), "2026-12", NOW)).toBe(true);
    expect([...store.data.keys()]).toEqual(["cc.budgetDraft.u1"]);
    expect(JSON.parse(store.data.get(budgetDraftKey("u1"))!)).toEqual({
      schemaVersion: DRAFT_SCHEMA_VERSION, targetAmount: RANGE, overridesByCategory: { DINING: "LOW", RENT: "HIGH" },
      savedPeriodId: "2026-12", updatedAt: "2026-12-24T10:30:00.000Z",
    });
  });

  it("merchant sorting, left-out months and the window are not part of it", () => {
    const store = memoryStore();
    const d: Draft = { ...withCategory(withMonth(chosen(), "2026-10", false), "CAFE", "RENT"), months: 6, open: { categories: true, merchants: true } };
    draftSession("u1", new Map(), store).save(d, "2026-12", NOW);
    const read = readSavedDraft("u1", store);
    expect(read.status).toBe("saved");
    if (read.status === "saved") expect(restoreDraft(read.saved)).toEqual(chosen());
  });

  it("a restored draft asks the server for the same target and priorities", () => {
    const store = memoryStore();
    draftSession("u1", new Map(), store).save(chosen(), "2026-12", NOW);
    expect(budgetQuery(draftSession("u1", new Map(), store).open())).toEqual(budgetQuery(chosen()));
  });

  it("no target is stored as null and comes back as empty boxes", () => {
    const store = memoryStore();
    draftSession("u1", new Map(), store).save(newDraft(), "2027-01", NOW);
    expect(JSON.parse(store.data.get(budgetDraftKey("u1"))!).targetAmount).toBeNull();
    expect(draftSession("u1", new Map(), store).open()).toEqual(newDraft());
  });
});

describe("a single target", () => {
  const ONE = { min_paise: 4_000_000, max_paise: null };

  it("is saved without an upper end and comes back with “to” blank, however often it goes round", () => {
    const store = memoryStore(), one: Draft = { ...newDraft(), target: ONE, min: "40000" };
    const open = () => draftSession("u1", new Map(), store).open();
    for (let d = one, trip = 0; trip < 2; trip++, d = open()) {
      expect(draftSession("u1", new Map(), store).save(d, "2026-12", NOW)).toBe(true);
      expect(JSON.parse(store.data.get(budgetDraftKey("u1"))!).targetAmount).toStrictEqual(ONE);
      expect(open()).toEqual(one);
      expect(budgetQuery(open())).toEqual(budgetQuery(one));
    }
  });

  it("saved with equal ends, as it was before “to” became optional, reads as one amount", () => {
    const read = parseSavedDraft(JSON.stringify({ ...good(), targetAmount: { min_paise: 4_000_000, max_paise: 4_000_000 } }));
    expect(read.status).toBe("saved");
    if (read.status !== "saved") return;
    expect(read.saved.targetAmount).toStrictEqual(ONE);
    expect(restoreDraft(read.saved)).toMatchObject({ min: "40000", max: "", target: ONE });
  });
});

describe("reading what was stored", () => {
  it("nothing stored is not an error", () => {
    expect(parseSavedDraft(null)).toEqual({ status: "none" });
  });

  it.each(["", "{", "not json", "null", "true", "42", '"text"', "[]", "{}"])("malformed text %j is unreadable", (raw) => {
    expect(parseSavedDraft(raw)).toEqual({ status: "unreadable" });
  });

  it.each([
    ["no schemaVersion", { schemaVersion: undefined }],
    ["an older schemaVersion", { schemaVersion: 0 }],
    ["a newer schemaVersion", { schemaVersion: 2 }],
    ["a text schemaVersion", { schemaVersion: "1" }],
    ["no target field", { targetAmount: undefined }],
    ["a bare number as target", { targetAmount: 4_000_000 }],
    ["half a target", { targetAmount: { min_paise: 100 } }],
    ["an upper end with no start", { targetAmount: { min_paise: null, max_paise: 200 } }],
    ["a fraction of a paisa", { targetAmount: { min_paise: 100.5, max_paise: 200 } }],
    ["a zero target", { targetAmount: { min_paise: 0, max_paise: 200 } }],
    ["a target upside down", { targetAmount: { min_paise: 300, max_paise: 200 } }],
    ["a text amount", { targetAmount: { min_paise: "100", max_paise: 200 } }],
    ["no overrides", { overridesByCategory: undefined }],
    ["overrides as a list", { overridesByCategory: ["LOW"] }],
    ["overrides as null", { overridesByCategory: null }],
    ["an unknown priority", { overridesByCategory: { DINING: "URGENT" } }],
    ["a priority that is an object method", { overridesByCategory: { DINING: "toString" } }],
    ["a blank category", { overridesByCategory: { " ": "LOW" } }],
    ["no period", { savedPeriodId: undefined }],
    ["a period that is not a month", { savedPeriodId: "2026-13" }],
    ["a period written backwards", { savedPeriodId: "12-2026" }],
    ["no time of saving", { updatedAt: undefined }],
    ["a time that is not one", { updatedAt: "yesterday" }],
  ])("%s is unreadable, and nothing of it is restored", (_, wrong) => {
    const store = memoryStore();
    store.data.set(budgetDraftKey("u1"), JSON.stringify({ ...good(), ...wrong }));
    const session = draftSession("u1", new Map(), store);
    expect(session.stored()).toEqual({ status: "unreadable" });
    expect(session.open()).toEqual(newDraft());
    expect(store.data.size).toBe(1); // left for the user to replace or delete
  });

  it("the good payload itself is readable, and extra fields are dropped", () => {
    const read = parseSavedDraft(JSON.stringify({ ...good(), extra: 1, targetAmount: { ...RANGE, currency: "x" } }));
    expect(read).toEqual({ status: "saved", saved: good() });
  });

  it("a category named like an object internal is just a category", () => {
    const read = parseSavedDraft(JSON.stringify(good()).replace('"DINING"', '"__proto__"'));
    expect(read.status).toBe("saved");
    if (read.status === "saved") expect(Object.keys(restoreDraft(read.saved).tiers)).toEqual(["__proto__"]);
    expect(({} as Record<string, unknown>).LOW).toBeUndefined();
  });
});

describe("saving is opt-in", () => {
  it("nothing is stored by opening the plotter or by changing choices", () => {
    const store = memoryStore(), session = draftSession("u1", new Map(), store);
    session.keep(chosen());
    session.open();
    expect(store.data.size).toBe(0);
  });

  it("this visit's choices win over the saved draft; a reload starts from the saved one", () => {
    const store = memoryStore(), visit = new Map<string, Draft>(), session = draftSession("u1", visit, store);
    session.save(chosen(), "2026-12", NOW);
    const later = withTier(chosen(), "DINING", "MEDIUM");
    session.keep(later);
    expect(draftSession("u1", visit, store).open()).toEqual(later);
    expect(draftSession("u1", new Map(), store).open()).toEqual(chosen());
    expect(draftSession("other", new Map(), store).open()).toEqual(newDraft());
  });

  it("Save draft says it saved", () => {
    const toast = vi.fn(), store = memoryStore();
    saveDraft(draftSession("u1", new Map(), store), chosen(), "2026-12", { toast });
    expect(toast.mock.calls.map((c) => [c[0], c[1]])).toEqual([["ok", DRAFT_SAVED]]);
    expect(store.data.size).toBe(1);
  });

  it.each([
    ["a full or blocked storage", { setItem: refuse }],
    ["a storage that keeps nothing", { setItem: () => {} }],
  ])("%s is reported, not claimed as saved", (_, broken) => {
    const toast = vi.fn();
    saveDraft(draftSession("u1", new Map(), memoryStore(broken)), chosen(), "2026-12", { toast });
    expect(toast.mock.calls).toEqual([["error", DRAFT_NOT_SAVED, [STORAGE_BLOCKED_NOTE]]]);
  });

  it("an unreadable storage reads as nothing saved", () => {
    expect(readSavedDraft("u1", memoryStore({ getItem: refuse }))).toEqual({ status: "none" });
  });

  it("without any browser storage nothing throws", () => {
    vi.stubGlobal("localStorage", undefined);
    const session = draftSession("u1", new Map());
    expect(session.open()).toEqual(newDraft());
    expect(session.save(chosen(), "2026-12", NOW)).toBe(false);
    expect(session.discard()).toEqual(newDraft());
  });
});

describe("Delete draft", () => {
  it("removes the saved draft, resets this visit to the defaults, then says so", () => {
    const store = memoryStore(), visit = new Map<string, Draft>(), session = draftSession("u1", visit, store);
    session.save(chosen(), "2026-12", NOW);
    draftSession("u2", visit, store).save(chosen(), "2026-12", NOW);
    session.keep({ ...withCategory(chosen(), "CAFE", "RENT"), months: 6 });
    const steps: unknown[] = [];
    deleteDraft(session, { reset: (fresh) => steps.push(fresh), toast: (kind, title) => steps.push([kind, title]) });
    expect(steps).toEqual([newDraft(), ["removed", DRAFT_DELETED]]); // the amber rail; saving has the teal one
    expect([...store.data.keys()]).toEqual([budgetDraftKey("u2")]);
    expect(visit.has("u1")).toBe(false);
    expect(session.open()).toEqual(newDraft());
  });

  it("removes an unreadable one too", () => {
    const store = memoryStore();
    store.data.set(budgetDraftKey("u1"), "{");
    deleteDraft(draftSession("u1", new Map(), store), { reset: vi.fn(), toast: vi.fn() });
    expect(store.data.size).toBe(0);
  });

  it("when it cannot be removed, nothing is reset and no success is claimed", () => {
    const store = memoryStore({ removeItem: () => {} }), visit = new Map<string, Draft>(), session = draftSession("u1", visit, store);
    session.save(chosen(), "2026-12", NOW);
    session.keep(chosen());
    const reset = vi.fn(), toast = vi.fn();
    deleteDraft(session, { reset, toast });
    expect(reset).not.toHaveBeenCalled();
    expect(toast.mock.calls.map((c) => [c[0], c[1]])).toEqual([["error", DRAFT_NOT_DELETED]]);
    expect(visit.get("u1")).toEqual(chosen());
  });

  it("a deleted profile's draft goes with it", () => {
    const store = memoryStore();
    vi.stubGlobal("localStorage", store);
    for (const id of ["gone", "stays"]) draftSession(id, new Map()).save(chosen(), "2026-12", NOW);
    users.remove("gone");
    expect([...store.data.keys()].filter((k) => k.startsWith("cc.budgetDraft."))).toEqual([budgetDraftKey("stays")]);
    expect(removeSavedDraft("never-saved")).toBe(true);
    expect(mainSrc).toContain("removeSavedDraft(id)"); // also for a profile the database no longer has
  });
});

describe("the Draft saved notice names what was saved", () => {
  const session_only = " Window selection, excluded months, and sorting remain session-only.";
  const target: Draft = { ...newDraft(), target: RANGE, min: "40000", max: "45000.50" };

  it.each([
    ["a target and priorities", chosen(), "Saved target and category priorities locally."],
    ["priorities only", withTier(newDraft(), "DINING", "LOW"), "Saved category priorities locally (no target set)."],
    ["a target only", target, "Saved target locally."],
    ["a single target only", { ...newDraft(), target: { min_paise: 4_000_000, max_paise: null }, min: "40000" }, "Saved target locally."],
    ["a target after the last priority was taken back", withTier(withTier(target, "DINING", "LOW"), "DINING", ""), "Saved target locally."],
  ] as const)("%s", (_, draft, saved) => {
    const toast = vi.fn();
    saveDraft(draftSession("u1", new Map(), memoryStore()), draft, "2026-12", { toast });
    expect(toast.mock.calls).toEqual([["ok", DRAFT_SAVED, [saved + session_only]]]);
  });
});

describe("which buttons can be pressed", () => {
  const NONE = { status: "none" } as const;
  const UNREADABLE = { status: "unreadable" } as const;
  const kept = parseSavedDraft(JSON.stringify(good())); // target 40,000–45,000.50, Dining Low
  const LOW = { DINING: "LOW" } as const;

  it("a blank form: nothing to save, plot or delete, and it says why", () => {
    expect(buttonStates("", "", {}, NONE, true)).toEqual({ save: false, plot: false, remove: false, noTarget: true });
    expect(buttonStates("  ", "", {}, NONE, true).noTarget).toBe(true);
  });

  it("a target enables Save and Plot; priorities alone enable Save only", () => {
    expect(buttonStates("40000", "", {}, NONE, true)).toEqual({ save: true, plot: true, remove: false, noTarget: false });
    expect(buttonStates("40000", "45000", {}, NONE, true)).toMatchObject({ save: true, plot: true });
    expect(buttonStates("", "", LOW, NONE, true)).toEqual({ save: true, plot: false, remove: false, noTarget: true });
  });

  it.each([["abc", ""], ["0", ""], ["", "45000"], ["45000", "40000"]])("boxes reading %j to %j: neither saved nor plotted", (from, to) => {
    expect(buttonStates(from, to, LOW, NONE, true)).toEqual({ save: false, plot: false, remove: false, noTarget: false });
  });

  it.each([["", ""], ["   ", ""], ["", "   "]])("Plot stays off with both boxes empty (%j, %j), whatever else is there", (from, to) => {
    for (const tiers of [{}, LOW]) for (const stored of [NONE, UNREADABLE, kept]) for (const hasPlan of [true, false]) {
      expect(buttonStates(from, to, tiers, stored, hasPlan)).toMatchObject({ plot: false, noTarget: true });
    }
  });

  it("Save waits for the plan that dates the draft; Plot does not", () => {
    expect(buttonStates("40000", "", {}, NONE, false)).toMatchObject({ save: false, plot: true });
  });

  it("an unchanged saved draft has nothing to save, but can be deleted", () => {
    expect(buttonStates("40,000", "45000.50", LOW, kept, true)).toEqual({ save: false, plot: true, remove: true, noTarget: false });
  });

  it.each([
    ["another start", "41000", "45000.50", LOW],
    ["no upper end", "40000", "", LOW],
    ["no target", "", "", LOW],
    ["another priority", "40000", "45000.50", { DINING: "HIGH" }],
    ["one more priority", "40000", "45000.50", { DINING: "LOW", RENT: "HIGH" }],
    ["no priorities", "40000", "45000.50", {}],
    ["another category", "40000", "45000.50", { RENT: "LOW" }],
  ] as const)("%s than the saved draft is a change to save", (_, from, to, tiers) => {
    expect(buttonStates(from, to, tiers, kept, true).save).toBe(true);
  });

  it("everything cleared after saving leaves nothing to save: Delete is the way", () => {
    expect(buttonStates("", "", {}, kept, true)).toEqual({ save: false, plot: false, remove: true, noTarget: true });
  });

  it("an unreadable draft can be deleted, and is measured against the defaults", () => {
    expect(buttonStates("", "", {}, UNREADABLE, true)).toMatchObject({ save: false, remove: true });
    expect(buttonStates("40000", "", {}, UNREADABLE, true)).toMatchObject({ save: true, remove: true });
  });

  it("the suggested priorities on a blank form make something to save", () => {
    const suggested = withSuggested(newDraft(), [{ category: "RENT", suggested_tier: "HIGH" } as BudgetCategory]);
    expect(buttonStates(suggested.min, suggested.max, suggested.tiers, NONE, true)).toEqual({ save: true, plot: false, remove: false, noTarget: true });
  });
});

describe("the most a target can be", () => {
  const MOST = 10_000_000_000_000, TOO_LARGE = "That monthly target is too large.";
  const TIERS = { DINING: "LOW", RENT: "HIGH" } as const, NONE = { status: "none" } as const;

  it("exactly 10^13 paise is saved, comes back and is asked for like any other target", () => {
    const store = memoryStore(), toast = vi.fn(), session = draftSession("u1", new Map(), store);
    const d: Draft = { ...chosen(), target: { min_paise: 4_000_000, max_paise: MOST }, max: "100000000000" };
    expect(buttonStates(d.min, d.max, d.tiers, NONE, true)).toMatchObject({ save: true, plot: true });
    saveDraft(session, d, "2026-12", { toast });
    expect(toast.mock.calls.map((c) => c[0])).toEqual(["ok"]);
    expect(session.stored().status).toBe("saved");
    expect(session.open()).toEqual(d);
    expect(budgetQuery(session.open())).toMatchObject({ target_min: 4_000_000, target_max: MOST });
  });

  it.each([["100000000000.01", ""], ["40000", "100000000000.01"], ["", "100000000000.01"]])("%j to %j can be neither saved nor plotted", (from, to) => {
    for (const stored of [NONE, parseSavedDraft(JSON.stringify(good()))]) for (const tiers of [{}, TIERS]) {
      expect(buttonStates(from, to, tiers, stored, true)).toMatchObject({ save: false, plot: false, noTarget: false });
    }
  });

  it.each([{ min_paise: MOST + 1, max_paise: null }, { min_paise: 4_000_000, max_paise: MOST + 1 }])(
    "%j is not written even when a save gets that far: it says why, and the draft saved before stays", (target) => {
      const store = memoryStore(), toast = vi.fn(), session = draftSession("u1", new Map(), store);
      session.save(chosen(), "2026-12", NOW);
      const before = [...store.data];
      saveDraft(session, { ...chosen(), target }, "2027-01", { toast });
      expect(toast.mock.calls).toEqual([["error", DRAFT_NOT_SAVED, [TOO_LARGE]]]);
      expect([...store.data]).toEqual(before);
    });

  describe("in a draft saved with more, when the app did not know the limit yet", () => {
    const baseline = { latestPeriodId: "2026-11", categories: ["DINING", "RENT"], merchants: { DINING: ["CAFE"], RENT: ["LANDLORD"] } };
    const OVER = { min_paise: MOST + 1, max_paise: null };
    /** The profile's storage with such a draft in it, and what was written there. */
    const older = (targetAmount: unknown = OVER) => {
      const text = JSON.stringify({ ...good(), targetAmount, overridesByCategory: TIERS, baseline }), store = memoryStore();
      store.data.set(budgetDraftKey("u1"), text);
      return { text, store, session: draftSession("u1", new Map(), store) };
    };

    it.each([
      ["one amount", OVER, "100000000000.01", ""],
      ["equal ends", { min_paise: MOST + 1, max_paise: MOST + 1 }, "100000000000.01", ""],
      ["the upper end only", { min_paise: 4_000_000, max_paise: MOST + 1 }, "40000", "100000000000.01"],
      ["both ends", { min_paise: MOST + 1, max_paise: MOST + 250 }, "100000000000.01", "100000000002.50"],
      ["the most that could be saved", { min_paise: Number.MAX_SAFE_INTEGER, max_paise: null }, "90071992547409.91", ""],
    ])("%s: every priority is there; the target is in the boxes, where it is refused, and not asked for", (_, target, min, max) => {
      const { text, store, session } = older(target), d = session.open();
      expect(d).toStrictEqual({ ...newDraft(), tiers: TIERS, baseline, min, max });
      expect(d.target).toBeNull();
      expect(budgetQuery(d)).toEqual({ months: 3, priority_overrides: TIERS, category_overrides: {}, exclude_months: [] });
      expect(() => parseTarget(d.min, d.max)).toThrow(TOO_LARGE);
      expect(store.data.get(budgetDraftKey("u1"))).toBe(text); // only read
    });

    it("a line says why the target is not used, and that the priorities are", () => {
      expect(draftStatusText(older().session.stored().status)).toBe(
        "The draft saved in this browser has a target that is too large, so only its priorities are used. Change or clear the target and save again, or delete the draft.");
    });

    it("until the target is put right there is only Delete; then the priorities can be saved, with another target or without one", () => {
      const { session } = older(), { min, max, tiers } = session.open(), stored = session.stored();
      expect(buttonStates(min, max, tiers, stored, true)).toEqual({ save: false, plot: false, remove: true, noTarget: false });
      expect(buttonStates("45000", "", tiers, stored, true)).toEqual({ save: true, plot: true, remove: true, noTarget: false });
      expect(buttonStates("", "", tiers, stored, true)).toEqual({ save: true, plot: false, remove: true, noTarget: true });
    });

    it.each([["another target", { min_paise: 4_500_000, max_paise: null }, "45000"], ["none", null, ""]])("saved again with %s, it is a draft like any other, with the same priorities", (_, target, min) => {
      const { session } = older(), toast = vi.fn(), d: Draft = { ...session.open(), target, min };
      saveDraft(session, d, "2026-12", { toast });
      expect(toast.mock.calls.map((c) => c[0])).toEqual(["ok"]);
      expect(session.stored().status).toBe("saved");
      expect(session.open()).toEqual({ ...newDraft(), tiers: TIERS, baseline, target, min });
    });

    it("can be deleted", () => {
      const { store, session } = older();
      deleteDraft(session, { reset: vi.fn(), toast: vi.fn() });
      expect(store.data.size).toBe(0);
    });
  });
});

describe("on the page", () => {
  // source text: there is no DOM here
  it("checks the boxes as it opens: a draft from before the limit has its target marked at once", () => {
    expect(pageSrc).toMatch(/\n  syncDraft\(\);\n  readTarget\(\);[^\n]*\n  drawNotify\(/);
  });

  it("starts with Save, Delete and Plot off, and follows typing and every change", () => {
    expect(pageSrc.slice(pageSrc.indexOf("export async function renderBudget(")).match(/disabled: true/g)).toHaveLength(3);
    expect(pageSrc).toContain('el.addEventListener("input", () => syncDraft())');
    expect(pageSrc).toMatch(/session\.keep\(next\);\s+syncDraft\(\);/);
    expect(pageSrc).toContain("buttonStates(min.value, max.value, draft.tiers, stored, !!plan)");
  });

  it("says whether something is saved", () => {
    expect(draftStatusText("none")).toBeNull();
    expect(draftStatusText("saved")).toBe("Draft saved locally in this browser. Update your target or priorities and save again to overwrite.");
    expect(draftStatusText("unreadable")).toMatch(/could not be read, so it was not restored/);
  });

  it("a pill beside the heading says at a glance whether the draft is saved", () => {
    expect(draftBadge("none", false, false)).toEqual({ text: "No draft saved", tone: "" });
    expect(draftBadge("saved", false, false)).toEqual({ text: "Draft saved", tone: "clear" });
    for (const status of ["none", "saved"] as const) expect(draftBadge(status, false, true)).toEqual({ text: "Target not ready", tone: "due" });
    for (const status of ["unreadable", "targetTooLarge"] as const) for (const notReady of [true, false]) expect(draftBadge(status, false, notReady)).toEqual({ text: "Draft needs attention", tone: "late" });
    expect(pageSrc).toContain("draftBadge(stored.status, can.save, targetProblem(min.value, max.value) !== null)");
  });

  it("“Unsaved changes” is there exactly while Save draft can be pressed", () => {
    for (const status of ["none", "saved", "unreadable", "targetTooLarge"] as const) for (const canSave of [true, false]) for (const notReady of [true, false])
      expect(draftBadge(status, canSave, notReady).text === "Unsaved changes").toBe(canSave);
  });

  it("each button looks like what it does, and Delete stands apart from the other two", () => {
    expect(pageSrc).toContain('class: "btn primary", disabled: true, onclick: plot }, PLOT_BUDGET)');
    expect(pageSrc).toMatch(/class: "btn budget-save"[\s\S]+?\}, SAVE_DRAFT\);/);
    expect(pageSrc).toMatch(/class: "btn budget-delete"[\s\S]+?\}, DELETE_DRAFT\);/);
  });

  it("words the notices and the no-target note exactly", () => {
    const toast = vi.fn(), session = draftSession("u1", new Map(), memoryStore());
    saveDraft(session, chosen(), "2026-12", { toast });
    deleteDraft(session, { toast, reset: vi.fn() });
    expect(toast.mock.calls).toEqual([
      ["ok", "Draft saved", ["Saved target and category priorities locally. Window selection, excluded months, and sorting remain session-only."]],
      ["removed", "Draft deleted", ["Removed the saved draft and reset the plotter to defaults."]],
    ]);
    expect(TARGET_NOTE).toBe("Enter a monthly target to plot a budget. A target or a category priority can be saved as a draft.");
  });

  // source text: there is no DOM here
  it("stores only from the Save draft button, and Delete draft puts the boxes back", () => {
    expect(pageSrc.match(/saveDraft\(session/g)).toHaveLength(1);
    expect(pageSrc).not.toMatch(/session\.save|writeSavedDraft|localStorage|sessionStorage/);
    expect(pageSrc).toContain("min.value = fresh.min; max.value = fresh.max; windowSel.value = String(fresh.months);");
    expect(pageSrc).toContain("if (!plan || readTarget() === undefined) return;");
  });
});
