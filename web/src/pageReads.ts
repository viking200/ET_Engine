// What the pages of a profile are drawn from, and what the server said last about each of those things. A page that was open before
// is drawn from that at once, so going back and forth shows no frame and moves nothing; the server is asked again meanwhile, and
// only when it says something else does the page change. Every save empties the lot: figures known to be out of date are never shown
// again. It all lives in this tab's memory and goes with it. No DOM.
import { ApiError, api } from "./api";
import { QUARANTINE_PAGE } from "./quarantineView";
import type { BudgetQuery, Envelope } from "./types";

/** The reads cap one answer at this many rows, and do not say when there are more. */
export const READ_LIMIT = 1000;
/** How often a list is read from the beginning because the figures changed under it, before the page says that it could not be read. */
export const READ_TRIES = 4;

/** A list read to its end, however many answers that takes: the envelope of the first, with the rows of all. Rows are asked for by their
 *  place, so when the server works the figures out anew in between (a save in another tab), some would come twice and others not at all.
 *  Every answer names the run it is from: once that is another one, the list is begun again. One that is never whole is not handed on:
 *  a figure that is missing looks like one that is not there. */
export async function readWhole<T>(read: (offset: number) => Promise<Envelope<T>>): Promise<Envelope<T>> {
  for (let tries = 0; tries < READ_TRIES; tries++) {
    const first = await read(0), data = [...first.data];
    let more = first.data.length === READ_LIMIT, same = true;
    while (more && same) {
      const next = await read(data.length);
      same = next.run?.run_id === first.run?.run_id;
      more = next.data.length === READ_LIMIT;
      data.push(...next.data);
    }
    if (same) return { ...first, count: data.length, data };
  }
  throw new ApiError(503, "the figures kept changing while they were read", null); // "CardLedger is busy": wait a moment and retry
}

/** `readWhole`, for those who need only the rows. */
export const readAll = async <T>(read: (offset: number) => Promise<Envelope<T>>): Promise<T[]> => (await readWhole(read)).data;

/** Each thing pages are drawn from, under one name: two pages that need the same thing share the answer. */
export const READS = {
  cards: (uid: string) => api.listCards(uid),
  rules: (uid: string) => api.listRules(uid),
  merchants: (uid: string) => api.merchants(uid),
  /** Which merchants have a category of their own (merchantMap.ts). */
  mappings: (uid: string) => api.listMappings(uid),
  /** Every statement and every EMI instalment, with how the update they are from went. */
  cycles: (uid: string) => readWhole((offset) => api.cycleSummary(uid, offset)),
  emi: (uid: string) => readWhole((offset) => api.emiSchedules(uid, { offset })),
  /** Every transaction, every ledger entry and every cap window of the profile; a choice of them is made on the page, or read by itself. */
  history: (uid: string) => readAll((offset) => api.transactions(uid, { limit: READ_LIMIT, offset })),
  ledger: (uid: string) => readAll((offset) => api.rewardLedger(uid, { offset })),
  caps: (uid: string) => readAll((offset) => api.capUsage(uid, offset)),
  /** The first page of them, and one row more, which tells whether there is another. */
  quarantine: (uid: string) => api.quarantine(uid, { offset: 0, limit: QUARANTINE_PAGE + 1 }),
  update: (uid: string) => api.dqResults(uid),
  checks: (uid: string) => api.configChecks(uid),
  mcc: (uid: string) => api.mccMismatches(uid),
  /** For one set of choices. */
  plan: (uid: string, choices: BudgetQuery) => api.budgetPlan(uid, choices),
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Asks = Record<string, (userId: string, ...about: any[]) => Promise<unknown>>;
type About<F> = F extends (userId: string, ...about: infer R) => unknown ? R : never;
export type Reader<A extends Asks = typeof READS> = <K extends keyof A & string>(name: K, ...about: About<A[K]>) => Promise<Awaited<ReturnType<A[K]>>>;
/** What is asked for by its name alone. */
export type Plain<A extends Asks = typeof READS> = { [K in keyof A & string]: About<A[K]> extends [] ? K : never }[keyof A & string];

/** An answer older than this is not shown again before the server has confirmed it: the profile may have been used elsewhere. */
export const KEPT_MS = 10 * 60_000;

/** One drawing of a page. */
export interface Drawing<A extends Asks = typeof READS> {
  /** What the server said last, at once where that is known; else its answer. Everyone gets a copy of their own. */
  read: Reader<A>;
  /** Settles when all that was read is known to be what the server says now. Never when it is not: the page is drawn anew then. */
  confirmed(): Promise<void>;
  /** Something that was read is still on its way from the server, and nothing is known of it. */
  waiting(): boolean;
}

/** How many rows an answer has; undefined for one that is not a list. */
function rowsOf(value: unknown): number | undefined {
  const list = Array.isArray(value) ? value : (value as { data?: unknown } | null)?.data;
  return Array.isArray(list) ? list.length : undefined;
}

/** `heard` is told how long each list is, as answers come in. */
export function createReads<A extends Asks = typeof READS>(userId: string, asks: A, o: { heard?: (name: string, rows: number) => void; now?: () => number } = {}) {
  const now = o.now ?? Date.now, kept = new Map<string, { said: string; at: number }>(), onWay = new Map<string, Promise<string>>();
  let saves = 0;

  const keyOf = (name: string, about: unknown[]): string => (about.length ? `${name} ${JSON.stringify(about)}` : name);
  const last = (key: string): string | null => {
    const k = kept.get(key);
    return k && now() - k.at < KEPT_MS ? k.said : null;
  };

  /** Asks the server; once, however many want it meanwhile. */
  function ask(name: string, about: unknown[] = []): Promise<string> {
    const key = keyOf(name, about), already = onWay.get(key);
    if (already) return already;
    const since = saves;
    const answer: Promise<string> = asks[name]!(userId, ...about).then((value) => {
      const said = JSON.stringify(value), rows = rowsOf(value);
      if (since === saves) kept.set(key, { said, at: now() }); // else it may be from before a save
      if (rows !== undefined) o.heard?.(name, rows);
      return said;
    }).finally(() => { if (onWay.get(key) === answer) onWay.delete(key); });
    onWay.set(key, answer);
    return answer;
  }

  return {
    /** With `check`, what is known already is asked for again. `differs` is called once, when all of that has been heard, if some of it
     *  is not what the server says now ("changed"), or if the server did not say ("unknown"). */
    drawing(check: boolean, differs: (how: "changed" | "unknown") => void): Drawing<A> {
      const checks: Promise<boolean>[] = [];
      let asking = 0, open = 0, worst: "changed" | "unknown" | null = null, told = false;
      const confirm = (name: string, about: unknown[], said: string): void => {
        open++;
        checks.push(ask(name, about).then((again) => (again === said ? null : "changed" as const), () => "unknown" as const).then((found) => {
          open--;
          if (found) worst = worst === "unknown" ? worst : found;
          if (!open && worst && !told) { told = true; differs(worst); }
          return !found;
        }));
      };
      return {
        async read(name, ...about) {
          const known = last(keyOf(name, about));
          if (known !== null) {
            if (check) confirm(name, about, known);
            return JSON.parse(known);
          }
          asking++;
          try { return JSON.parse(await ask(name, about)); } finally { asking--; }
        },
        async confirmed() { if (!(await Promise.all(checks)).every(Boolean)) await new Promise<never>(() => undefined); },
        waiting: () => asking > 0,
      };
    },
    /** Asks for what is not known yet, for a page that may be next. One that fails is asked for again by the page. */
    warm(names: readonly Plain<A>[]): void {
      for (const name of names) if (last(name) === null) ask(name).catch(() => undefined);
    },
    /** Something was saved, so none of it can be relied on any more; nor can an answer that is on its way. */
    forget(): void { saves++; kept.clear(); onWay.clear(); },
  };
}
