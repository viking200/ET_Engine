// The saved Budget Plotter draft: opt-in, one per profile, kept in this browser's storage. It holds the target and the
// category priorities, and what they were based on (budgetBaseline.ts); merchant sorting, left-out months and the window
// last for the visit only. Pure (no DOM). What is read back is untrusted: anything unexpected is reported as unreadable,
// never thrown.
import { type Baseline, rebased } from "./budgetBaseline";
import {
  DRAFT_DELETED, DRAFT_DELETED_NOTE, DRAFT_NOT_DELETED, DRAFT_NOT_SAVED, DRAFT_SAVED, draftSavedNote, STORAGE_BLOCKED_NOTE, TARGET_TOO_LARGE,
} from "./budgetText";
import { budgetTarget, type Draft, isTooLarge, newDraft, parseTarget } from "./budgetView";
import { browserStore, type KeyValueStore } from "./dismissals";
import { paiseToInput, ParseError } from "./money";
import type { BudgetPlan, BudgetTarget, BudgetTier } from "./types";

export const DRAFT_SCHEMA_VERSION = 1;

export interface SavedDraft {
  schemaVersion: typeof DRAFT_SCHEMA_VERSION;
  /** The monthly target in paise (`max_paise` null for a single amount); null when none was set. */
  targetAmount: BudgetTarget | null;
  /** category -> the priority picked for it. */
  overridesByCategory: Record<string, BudgetTier>;
  /** The calendar month (YYYY-MM, as the server dated the plan) the draft was saved in. */
  savedPeriodId: string;
  /** ISO 8601 instant of the save. */
  updatedAt: string;
  /** Missing from a draft saved before there was one, or while the plan could not tell. */
  baseline?: Baseline;
}

/** "targetTooLarge": saved with a target above the limit (`MAX_TARGET_PAISE`), before the app knew of one. Its priorities are
 *  restored like any others. It has no target to plan with or to be notified about, and it cannot be kept as it is. */
export type StoredDraft = { status: "none" } | { status: "unreadable" } | { status: "saved" | "targetTooLarge"; saved: SavedDraft };

export const budgetDraftKey = (userId: string): string => `cc.budgetDraft.${userId}`;

const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
const record = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const amount = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) > 0;
const isTier = (x: unknown): x is BudgetTier => x === "HIGH" || x === "MEDIUM" || x === "LOW";
const isPeriod = (x: unknown): x is string => typeof x === "string" && PERIOD.test(x);
const isNames = (x: unknown): x is string[] => Array.isArray(x) && x.every((name) => typeof name === "string");

function isTarget(x: unknown): x is BudgetTarget {
  if (!record(x)) return false;
  const { min_paise: min, max_paise: max } = x;
  return amount(min) && (max === null || (amount(max) && min <= max));
}

const isOverrides = (x: unknown): x is Record<string, BudgetTier> =>
  record(x) && Object.entries(x).every(([category, tier]) => category.trim() !== "" && isTier(tier));

const isBaseline = (x: unknown): x is Baseline =>
  record(x) && (x.latestPeriodId === null || isPeriod(x.latestPeriodId)) && isNames(x.categories) && record(x.merchants)
  && Object.values(x.merchants).every(isNames);

/** What stored text holds. Only the current schema version is restored: an older, newer or damaged one is unreadable. */
export function parseSavedDraft(raw: string | null): StoredDraft {
  if (raw === null) return { status: "none" };
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return { status: "unreadable" }; }
  if (!record(data) || data.schemaVersion !== DRAFT_SCHEMA_VERSION) return { status: "unreadable" };
  const { targetAmount: target, overridesByCategory: overrides, savedPeriodId: period, updatedAt, baseline } = data;
  if (!(target === null || isTarget(target)) || !isOverrides(overrides) || !isPeriod(period)
    || typeof updatedAt !== "string" || Number.isNaN(Date.parse(updatedAt))
    || !(baseline === undefined || isBaseline(baseline))) return { status: "unreadable" };
  // equal ends are how a single amount was saved before "to" became optional
  const targetAmount = target && budgetTarget(target.min_paise, target.max_paise);
  return { status: isTooLarge(targetAmount) ? "targetTooLarge" : "saved", saved: {
    schemaVersion: DRAFT_SCHEMA_VERSION, targetAmount, overridesByCategory: { ...overrides }, savedPeriodId: period, updatedAt,
    baseline: baseline && { latestPeriodId: baseline.latestPeriodId, categories: baseline.categories, merchants: baseline.merchants },
  } };
}

/** The plotter as a saved draft leaves it: whatever the draft does not hold is at its default. A target above the limit is
 *  put in the boxes only, where `parseTarget` refuses it like one just typed: asked for, it would cost the whole plan. */
export function restoreDraft({ targetAmount: target, overridesByCategory, baseline }: SavedDraft): Draft {
  return { ...newDraft(), target: isTooLarge(target) ? null : target, tiers: { ...overridesByCategory }, baseline,
    min: target ? paiseToInput(target.min_paise) : "", max: target?.max_paise ? paiseToInput(target.max_paise) : "" };
}

export function readSavedDraft(userId: string, store: KeyValueStore = browserStore): StoredDraft {
  try { return parseSavedDraft(store.getItem(budgetDraftKey(userId))); } catch { return { status: "none" }; }
}

/** False when it was not kept: the target is above the limit, or the browser refused (storage blocked or full). */
export function writeSavedDraft(userId: string, draft: Draft, periodId: string, now: Date, store: KeyValueStore = browserStore): boolean {
  if (isTooLarge(draft.target)) return false;
  const saved: SavedDraft = { schemaVersion: DRAFT_SCHEMA_VERSION, targetAmount: draft.target, overridesByCategory: draft.tiers,
    savedPeriodId: periodId, updatedAt: now.toISOString(), baseline: draft.baseline };
  const key = budgetDraftKey(userId), text = JSON.stringify(saved);
  try { store.setItem(key, text); return store.getItem(key) === text; } catch { return false; }
}

/** False when it is still there. Also used when a profile is deleted: its draft goes with it. */
export function removeSavedDraft(userId: string, store: KeyValueStore = browserStore): boolean {
  const key = budgetDraftKey(userId);
  try { store.removeItem(key); return store.getItem(key) === null; } catch { return false; }
}

const sameTarget = (a: BudgetTarget | null, b: BudgetTarget | null): boolean =>
  a?.min_paise === b?.min_paise && a?.max_paise === b?.max_paise;
const sameTiers = (a: Record<string, BudgetTier>, b: Record<string, BudgetTier>): boolean =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([category, tier]) => b[category] === tier);

/** Which of the plotter's buttons can be pressed, and whether the note about entering a target shows. `from` and `to`
 *  are the target boxes as they read now, so a button is ready while the box is still being typed in. */
export function buttonStates(from: string, to: string, tiers: Record<string, BudgetTier>, stored: StoredDraft, hasPlan: boolean) {
  let target: BudgetTarget | null | undefined; // undefined: the boxes cannot be read
  try { target = parseTarget(from, to); } catch (e) { if (!(e instanceof ParseError)) throw e; }
  const priorities = Object.keys(tiers).length > 0;
  // unsaved: differs from the saved draft, or from the defaults when there is none that can stay as it is
  const kept = stored.status === "saved" ? stored.saved : null;
  const dirty = target !== undefined && (!sameTarget(target, kept?.targetAmount ?? null) || !sameTiers(tiers, kept?.overridesByCategory ?? {}));
  return {
    remove: stored.status !== "none",
    save: hasPlan && dirty && (!!target || priorities), // the plan dates the draft
    plot: !!target,
    noTarget: target === null,
  };
}

/** One profile's plotter: this visit's choices (in `visit`) and the saved draft (in `store`). */
export function draftSession(userId: string, visit: Map<string, Draft>, store: KeyValueStore = browserStore) {
  const stored = (): StoredDraft => readSavedDraft(userId, store);
  return {
    stored,
    /** This visit's choices; before there are any, the saved draft, else the defaults. */
    open(): Draft {
      const here = visit.get(userId);
      if (here) return here;
      const kept = stored();
      return "saved" in kept ? restoreDraft(kept.saved) : newDraft();
    },
    keep(draft: Draft): void { visit.set(userId, draft); },
    save: (draft: Draft, periodId: string, now: Date = new Date()): boolean => writeSavedDraft(userId, draft, periodId, now, store),
    /** Removes the saved draft and this visit's choices, and gives the defaults. Null, with nothing reset, when the
     *  saved draft could not be removed. */
    discard(): Draft | null {
      if (!removeSavedDraft(userId, store)) return null;
      visit.delete(userId);
      return newDraft();
    },
  };
}

export type DraftSession = ReturnType<typeof draftSession>;
export interface DraftUi { toast(kind: "ok" | "removed" | "error", title: string, lines: string[]): void }

/** The Save draft button. */
export function saveDraft(session: DraftSession, draft: Draft, periodId: string, ui: DraftUi): void {
  if (session.save(draft, periodId)) ui.toast("ok", DRAFT_SAVED, [draftSavedNote(!!draft.target, Object.keys(draft.tiers).length > 0)]);
  else ui.toast("error", DRAFT_NOT_SAVED, [isTooLarge(draft.target) ? TARGET_TOO_LARGE : STORAGE_BLOCKED_NOTE]);
}

/** The review reminder's button: the saved draft stays as it was saved, and counts as based on the data of `plan` from
 *  now on. Changes on the page that are not saved yet are not part of it. */
export function keepDraft(session: DraftSession, plan: BudgetPlan, ui: DraftUi): void {
  const stored = session.stored();
  if (stored.status !== "saved") return;
  if (!session.save(rebased(restoreDraft(stored.saved), plan), plan.current_month.month)) ui.toast("error", DRAFT_NOT_SAVED, [STORAGE_BLOCKED_NOTE]);
}

/** The Delete draft button: the saved draft goes, `reset` puts the page back to the defaults, and the user is told. */
export function deleteDraft(session: DraftSession, ui: DraftUi & { reset(fresh: Draft): void }): void {
  const fresh = session.discard();
  if (!fresh) { ui.toast("error", DRAFT_NOT_DELETED, [STORAGE_BLOCKED_NOTE]); return; }
  ui.reset(fresh);
  ui.toast("removed", DRAFT_DELETED, [DRAFT_DELETED_NOTE]);
}
