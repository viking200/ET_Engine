// What a Budget Plotter draft was based on, compared with the data as it is now. Two questions, both only ever asked:
//   - Has the data moved on? Then the user may want to review the draft (draftReview).
//   - Has a category with a priority been renamed or split? A priority belongs to a category's name, so it must neither
//     vanish with that name nor land on another one unasked (questions). Nothing records such a change, so it is read off
//     the merchants: those that were under a category with a priority and are under another one now.
// Pure (no DOM); the wording is in budgetText.ts.
import type { Draft } from "./budgetView";
import type { BudgetPlan, BudgetTier } from "./types";

/** The data the priorities were last looked at with. Kept with the saved draft. */
export interface Baseline {
  /** The latest month with a transaction (YYYY-MM); null before the first one. */
  latestPeriodId: string | null;
  /** The categories in use. */
  categories: string[];
  /** category with a priority -> its merchants. */
  merchants: Record<string, string[]>;
}

// --- has the data moved on? -----------------------------------------------------------------------------------------
export interface DraftReview {
  /** The latest month the saved draft knew; null when there was no transaction yet. */
  since: string | null;
  latest: string;
  /** Months with a transaction after `since`. */
  newer: number;
}

/** Set once the latest month with a transaction is past the one the draft was saved with. Only that decides, so a month
 *  imported late (January after February) changes nothing, and neither does how much history there is (`data_state`).
 *  Null too while the plan cannot tell. A draft without a baseline counts from the month it was saved in. */
export function draftReview(saved: { savedPeriodId: string; baseline?: Baseline }, p: BudgetPlan): DraftReview | null {
  const latest = p.dataset?.latest_period_id;
  const since = saved.baseline ? saved.baseline.latestPeriodId : saved.savedPeriodId;
  if (!latest || (since !== null && latest <= since)) return null;
  return { since, latest, newer: p.dataset!.transaction_months.filter((m) => since === null || m > since).length };
}

// --- has a category been renamed or split? --------------------------------------------------------------------------
/** A category whose priority waits for the user's word. */
export interface Question {
  /** Its name. */
  to: string;
  /** The categories its merchants were in, with the priority of each. */
  from: { category: string; tier: BudgetTier }[];
  /** The priority to confirm. Null when one has to be assigned: after a split, or when `from` do not agree. */
  tier: BudgetTier | null;
  /** The category was there before. */
  known: boolean;
  /** Every one of `from` is this name written another way (`plain`): no merchant moved between categories. */
  reformatted: boolean;
}

/** A name with what only changes how it is written taken out: case, spaces, punctuation, symbols and a final plural "s"
 *  (a short name keeps it: GAS). Names alike under this read as one category, so they are never told apart as a rename.
 *  It only shapes what is asked and suggested: which names are one category is the server's to say (`normalize_text`),
 *  and here they are compared as they are stored.
 *    - Vowel signs and accents stay: they make another name (दाल, दिल). NFC gives each one form, however it was typed.
 *    - Invisible characters go, also those Unicode counts as such signs, like the one that makes "☕" an emoji.
 *    - "&" and "/" leave nothing. An empty result is like no other name, not even like another empty one. */
const plain = (name: string): string => {
  const key = name.toUpperCase().replace(/[^\p{L}\p{N}\p{Mn}\p{Mc}]|\p{Default_Ignorable_Code_Point}/gu, "").normalize("NFC");
  return key.length > 3 ? key.replace(/S$/, "") : key;
};

interface Move {
  from: string; tier: BudgetTier;
  /** Nothing is left under the old name. */
  whole: boolean;
  into: string[];
}

/** Names come from storage and from statements: one like "constructor" must not find the object's own. */
const at = <T>(o: Record<string, T>, name: string): T | undefined => (Object.hasOwn(o, name) ? o[name] : undefined);

/** Categories with a merchant, or with stored spending in the last six complete months or this one. Both are the same
 *  whichever months are on screen, so the 3- and the 6-month view ask the same questions. Not `p.categories`: that list is
 *  as this visit's window and merchant sorting show it, so a category that only the sorting put there would pass for one
 *  that exists, and a real move into it later would not be asked about. */
const inUse = (p: BudgetPlan): Set<string> => new Set([...Object.values(p.dataset?.merchant_categories ?? {}),
  ...(p.recorded_categories ?? [])]);

/** Where the merchants of each category with a priority have gone. While something is left under the old name, only
 *  categories that are new count: a merchant sorted into one that was already there is a correction, not a split. */
export function moves(d: Draft, p: BudgetPlan): Move[] {
  const { baseline } = d, now = p.dataset?.merchant_categories;
  if (!baseline || !now) return [];
  const used = inUse(p);
  return Object.entries(d.tiers).flatMap(([from, tier]) => {
    const whole = !used.has(from);
    const into = [...new Set((at(baseline.merchants, from) ?? []).flatMap((m) => at(now, m) ?? []))]
      .filter((c) => c !== from && (whole || !baseline.categories.includes(c)));
    return into.length ? [{ from, tier, whole, into }] : [];
  });
}

/** category -> what to ask about it. One the user has given a priority is not asked about. */
export function questions(d: Draft, p: BudgetPlan): Map<string, Question> {
  const out = new Map<string, Question>();
  for (const { from, tier, whole, into } of moves(d, p)) {
    for (const c of into) {
      if (at(d.tiers, c)) continue;
      const other = out.get(c), key = plain(from), alike = key !== "" && key === plain(c);
      // its priority is suggested when it is the same category: written another way, or renamed as a whole to this one
      const same = (alike || (whole && into.length === 1)) && (!other || other.tier === tier);
      out.set(c, { to: c, from: [...(other?.from ?? []), { category: from, tier }], tier: same ? tier : null,
        known: d.baseline!.categories.includes(c), reformatted: alike && (other?.reformatted ?? true) });
    }
  }
  return out;
}

/** The draft, based on the plan on screen from now on. What an open question rests on stays as it was. */
export function rebased(d: Draft, p: BudgetPlan): Draft {
  if (!p.dataset) return d;
  const open = questions(d, p), waiting = new Set([...open.values()].flatMap((q) => q.from.map((o) => o.category)));
  const now = new Map<string, string[]>();
  for (const [merchant, c] of Object.entries(p.dataset.merchant_categories)) {
    const list = now.get(c);
    if (list) list.push(merchant); else now.set(c, [merchant]);
  }
  const merchants = Object.keys(d.tiers).flatMap((c) => {
    const list = (waiting.has(c) ? undefined : now.get(c)) ?? (d.baseline && at(d.baseline.merchants, c));
    return list ? [[c, list] as const] : [];
  });
  return { ...d, baseline: { latestPeriodId: p.dataset.latest_period_id, categories: [...inUse(p)].filter((c) => !open.has(c)).sort(),
    merchants: Object.fromEntries(merchants) } };
}
