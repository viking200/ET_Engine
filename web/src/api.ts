import { budgetPlan, type Check, compare, mappingDeleted, mappings, mappingSaved } from "./contracts";
import type {
  BudgetQuery, CapUsage, Card, ConfigCheck, CycleStatusRow, CycleSummary, DeletePayload, DeleteResult, DqResult, EmiPlan, EmiRow, Envelope,
  KnownMerchant, LedgerRow, Mapping, MccChange, MccMismatch, QuarantineRow,
  RunPayload, Rule, SilverTxn, TransactionBody, User,
} from "./types";

const LOCAL_API = "http://127.0.0.1:8000";

const isLocalHost = (hostname: string): boolean => ["127.0.0.1", "localhost"].includes(hostname);

/** Trimmed, without trailing slashes (every path starts with one). `pageHost` is where the web app is served from.
 *  Unset or blank means the on-device API, but only for a page served from this device. A hosted page gets null
 *  (not configured) for that, and for a value with neither a scheme nor a leading slash: either would turn into
 *  requests to the web app's own host. */
export function normalizeApiBase(raw: string | undefined, pageHost = "localhost"): string | null {
  const base = raw?.trim().replace(/\/+$/, "") ?? "";
  if (isLocalHost(pageHost)) return base || LOCAL_API;
  return /^(https?:\/\/|\/)/i.test(base) ? base : null;
}

/** True when the API is not on this device, i.e. the build is a hosted demo. */
export function isPublicDemo(base: string): boolean {
  try { return !isLocalHost(new URL(base).hostname); } catch { return true; }
}

const BASE = normalizeApiBase(import.meta.env.VITE_API_BASE as string | undefined,
  typeof window === "undefined" ? undefined : window.location.hostname);

/** The build has no usable server address: nothing is requested. */
export class ConfigurationError extends Error {
  constructor() {
    super("This web app was built without a valid server address. Set VITE_API_BASE to the full https:// address of the API, then redeploy.");
  }
}

export class ApiError extends Error {
  constructor(public status: number, public detail: unknown, public body: unknown) {
    super(typeof detail === "string" ? detail : `HTTP ${status}`);
  }
}

/** How long a request may take before the app stops waiting: a read is retried safely; a write (an import runs the
 *  whole rebuild) gets longer, and may still have gone through when this fires. */
export const READ_TIMEOUT_MS = 30_000, WRITE_TIMEOUT_MS = 180_000;

/** No answer in time. The request may still be running on the server: `write` says whether it could change data. */
export class TimeoutError extends ApiError {
  constructor(public write: boolean) { super(0, "no answer in time", null); }
}

/** An answer that is not what this page relies on (contracts.ts), so none of it is used. `detail` says where, for a
 *  developer; it is never shown. `write`: the server had already said yes, so the change is made. */
export class ContractError extends ApiError {
  constructor(public write: boolean, problems: string[], body: unknown) { super(200, problems.join("; "), body); }
}

/** Lines one message shows at most; the rest are counted. */
export const MAX_ERROR_LINES = 6;
const capLines = (lines: string[]): string[] =>
  lines.length > MAX_ERROR_LINES ? [...lines.slice(0, MAX_ERROR_LINES - 1), `…and ${lines.length - MAX_ERROR_LINES + 1} more.`] : lines;

/** Anything that names a host, URL, file path or server internals. */
const INTERNAL = /https?:\/\/|localhost|\b\d{1,3}(\.\d{1,3}){3}\b|duckdb|uvicorn|traceback|<html|database (unavailable|constraint)|\b(binder|catalog|constraint|io|conversion|parser|invalid input) ?(error|exception)\b|\b[a-z]:\\|(^|[\s'"(])\/([\w.-]+\/)+|\.(py|db)\b/i;
const GENERIC = "Something went wrong on our side. Please try again.";

/** Server or runtime text made safe to show: internals are replaced, unit names are dropped from the wording. */
export function safeText(text: string): string {
  if (INTERNAL.test(text)) return GENERIC;
  return text.replace(/_paise\b/gi, "").replace(/\b(paise|rupees?)\b/gi, "units");
}

/** FastAPI/pydantic 422 detail is a list of {loc, msg}; our own validators use {loc: "a.b", msg}. */
function detailLines(detail: unknown): string[] {
  if (typeof detail === "string") return [detail];
  if (Array.isArray(detail)) {
    return detail.map((d) => {
      if (d && typeof d === "object") {
        const o = d as { loc?: unknown; msg?: unknown };
        const loc = Array.isArray(o.loc) ? o.loc.filter((p) => p !== "body").join(".") : String(o.loc ?? "");
        return loc ? `${loc}: ${String(o.msg ?? "")}` : String(o.msg ?? "");
      }
      return String(d);
    });
  }
  // structured errors ({code, message, ...}, e.g. 409 PROFILE_NAME_TAKEN): show the message only, never ids
  if (detail && typeof detail === "object" && typeof (detail as { message?: unknown }).message === "string") {
    return [(detail as { message: string }).message];
  }
  return detail == null ? [] : [JSON.stringify(detail)];
}

/** One human-readable explanation per status the backend uses deliberately. */
export function describeError(e: unknown): { title: string; lines: string[] } {
  if (e instanceof ConfigurationError) return { title: "CardLedger is not configured", lines: [e.message] };
  if (!(e instanceof ApiError)) return { title: "Unexpected error", lines: [safeText(e instanceof Error ? e.message : String(e))] };
  if (e instanceof TimeoutError) return e.write
    ? { title: "No answer from CardLedger yet", lines: ["Your change may still have been saved. Reload the page and check before trying it again."] }
    : { title: "CardLedger is taking too long to answer", lines: ["Check your connection, then retry."] };
  if (e instanceof ContractError) return { title: "This page could not read the answer from CardLedger",
    lines: [e.write ? "Your change was saved. Reload the page to see it." : "The page may be out of date. Reload it, then try again."] };
  const lines = capLines(detailLines(e.detail).map(safeText));
  switch (e.status) {
    case 0: return { title: "Cannot reach CardLedger", lines: ["Check your connection, then retry."] };
    case 404: return { title: "Not found", lines };
    case 409: return { title: "Conflict — nothing was changed", lines };
    case 413: return { title: "File too large", lines };
    case 422: return { title: "Validation failed — please fix and retry", lines };
    case 502: case 504: return { title: "CardLedger did not answer", lines: ["Wait a moment, then retry."] };
    case 503: return { title: "CardLedger is busy", lines: ["Wait a moment and retry."] };
    case 500: {
      // a run that failed answers 500 with the run itself (its status); anything else is the server's own failure
      const b = e.body as Partial<RunPayload> | undefined;
      if (b && typeof b === "object" && "status" in b)
        return { title: "Your figures could not be updated", lines: [...(b.error ? [safeText(b.error)] : []), "Try your last change again. If it keeps failing, open System Health."] };
      return { title: "Something went wrong on our side", lines: ["Try again in a moment. If it keeps happening, reload the page."] };
    }
    default: return { title: `Request failed (HTTP ${e.status})`, lines };
  }
}

async function request<T>(method: string, path: string, body?: unknown, form?: FormData): Promise<T> {
  const init: RequestInit = { method, headers: {} };
  if (form) init.body = form;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
  }
  if (BASE === null) throw new ConfigurationError();
  const write = method !== "GET";
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), write ? WRITE_TIMEOUT_MS : READ_TIMEOUT_MS);
  init.signal = stop.signal;
  let res: Response, text: string;
  try {
    res = await fetch(`${BASE}${path}`, init);
    text = await res.text();  // the body can stall too
  } catch (err) {
    if (stop.signal.aborted) throw new TimeoutError(write);
    throw new ApiError(0, err instanceof Error ? err.message : "network error", null);
  } finally {
    clearTimeout(timer);
  }
  let data: unknown = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }
  if (!res.ok) {
    const detail = data && typeof data === "object" && "detail" in data ? (data as { detail: unknown }).detail : data;
    throw new ApiError(res.status, detail, data);
  }
  return data as T;
}

/** `request`, for an answer with a contract: handed on as it came, or not at all. */
async function checked<T>(contract: Check<T>, method: string, path: string, body?: unknown): Promise<T> {
  const data = await request<T>(method, path, body);
  const { problems } = compare(contract, data);
  if (problems.length) throw new ContractError(method !== "GET", problems, data);
  return data;
}

/** Request bodies are strict (extra=forbid): never send back the server-added user_id. */
const bare = <T extends { user_id?: string }>(o: T): Omit<T, "user_id"> => { const { user_id: _drop, ...rest } = o; return rest; };

const u = (id: string) => `/users/${encodeURIComponent(id)}`;
const q = (params: Record<string, string | number | boolean | undefined | null>) => {
  const s = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&");
  return s ? `?${s}` : "";
};

export const api = {
  baseUrl: BASE ?? "",
  health: () => request<{ status: string }>("GET", "/health"),
  createUser: (display_name: string, user_id?: string) =>
    request<User>("POST", "/users", user_id ? { user_id, display_name } : { display_name }),
  getUser: (id: string) => request<User>("GET", u(id)),
  /** Rename a profile (PUT /users/{id}); touches only its `users` row. 409 PROFILE_NAME_TAKEN, 404 if it is gone. */
  renameUser: (id: string, display_name: string) => request<User>("PUT", u(id), { display_name }),
  /** Permanently delete a profile and everything it owns (server-side, all-or-nothing). */
  deleteUser: (id: string) => request<{ deleted: boolean; rows_deleted: Record<string, number>; inbox_files_deleted: number }>("DELETE", u(id)),

  listCards: (id: string) => request<Card[]>("GET", `${u(id)}/cards`),
  getCard: (id: string, card: string) => request<Card>("GET", `${u(id)}/cards/${encodeURIComponent(card)}`),
  createCard: (id: string, c: Card) => request<{ card: Card; lint_warnings: string[]; pipeline: RunPayload | null }>("POST", `${u(id)}/cards`, bare(c)),
  updateCard: (id: string, c: Card) => request<{ card: Card; lint_warnings: string[]; pipeline: RunPayload | null }>("PUT", `${u(id)}/cards/${encodeURIComponent(c.card_id)}`, bare(c)),
  deleteCard: (id: string, card: string) => request<DeleteResult>("DELETE", `${u(id)}/cards/${encodeURIComponent(card)}`),

  listRules: (id: string) => request<Rule[]>("GET", `${u(id)}/reward-rules`),
  createRule: (id: string, r: Rule) => request<{ rule: Rule; lint_warnings: string[]; pipeline: RunPayload | null }>("POST", `${u(id)}/reward-rules`, bare(r)),
  updateRule: (id: string, r: Rule) => request<{ rule: Rule; lint_warnings: string[]; pipeline: RunPayload | null }>("PUT", `${u(id)}/reward-rules/${encodeURIComponent(r.rule_id)}`, bare(r)),
  deleteRule: (id: string, rule: string) => request<DeleteResult>("DELETE", `${u(id)}/reward-rules/${encodeURIComponent(rule)}`),

  listMappings: (id: string) => checked(mappings, "GET", `${u(id)}/merchant-map`),
  createMapping: (id: string, m: Mapping) => checked(mappingSaved, "POST", `${u(id)}/merchant-map`, bare(m)),
  updateMapping: (id: string, m: Mapping) => checked(mappingSaved, "PUT", `${u(id)}/merchant-map/${encodeURIComponent(m.map_id)}`, bare(m)),
  deleteMapping: (id: string, map: string) => checked(mappingDeleted, "DELETE", `${u(id)}/merchant-map/${encodeURIComponent(map)}`),

  addTransaction: (id: string, t: TransactionBody) => request<RunPayload>("POST", `${u(id)}/transactions`, t),
  /** `restoreDeleted`: the user reviewed and chose every row (the Import CSV panel), so rows of it they deleted
   *  before are added back rather than skipped as deleted. */
  uploadCsv: (id: string, file: File, asOf?: string, restoreDeleted = false) => {
    const f = new FormData();
    f.append("file", file, file.name);
    if (asOf) f.append("as_of", asOf);
    if (restoreDeleted) f.append("restore_deleted", "true");
    return request<RunPayload>("POST", `${u(id)}/ingest/csv`, undefined, f);
  },
  runPipeline: (id: string, asOf?: string) => request<RunPayload>("POST", `${u(id)}/pipeline/run`, asOf ? { as_of: asOf } : {}),
  latestRun: (id: string) => request<RunPayload>("GET", `${u(id)}/runs/latest`),
  recordPayment: (id: string, card: string, amount_paise: number, payment_date?: string) =>
    request<RunPayload>("POST", `${u(id)}/cards/${encodeURIComponent(card)}/payments`, payment_date ? { amount_paise, payment_date } : { amount_paise }),
  clearCycle: (id: string, card: string, cycle: string, payment_date?: string) =>
    request<RunPayload>("POST", `${u(id)}/cycles/${encodeURIComponent(card)}/${cycle}/clear`, payment_date ? { payment_date } : {}),

  // the lists: at most 1,000 rows an answer, from `offset` on. pageReads.ts reads them to their end
  cycleSummary: (id: string, offset = 0) => request<Envelope<CycleSummary>>("GET", `${u(id)}/gold/cycle-summary${q({ limit: 1000, offset })}`),
  rewardLedger: (id: string, f: { card_id?: string; entry_type?: string; cap_status?: string; offset?: number } = {}) =>
    request<Envelope<LedgerRow>>("GET", `${u(id)}/gold/reward-ledger${q({ ...f, limit: 1000 })}`),
  capUsage: (id: string, offset = 0) => request<Envelope<CapUsage>>("GET", `${u(id)}/gold/cap-usage${q({ limit: 1000, offset })}`),
  emiSchedules: (id: string, f: { txn_id?: string; offset?: number } = {}) =>
    request<Envelope<EmiRow>>("GET", `${u(id)}/silver/emi-schedules${q({ ...f, limit: 1000 })}`),
  cycleStatus: (id: string) => request<Envelope<CycleStatusRow>>("GET", `${u(id)}/silver/cycle-status${q({ limit: 1000 })}`),
  transactions: (id: string, f: { card_id?: string; txn_type?: SilverTxn["txn_type"]; limit?: number; offset?: number } = {}) =>
    request<Envelope<SilverTxn>>("GET", `${u(id)}/silver/transactions${q({ ...f, limit: f.limit ?? 50 })}`),
  /** Deletes the transaction and everything derived from it, then rebuilds (409 while refunds point at it). */
  deleteTransaction: (id: string, txnId: string) =>
    request<DeletePayload>("DELETE", `${u(id)}/transactions/${encodeURIComponent(txnId)}`),
  emiPlans: (id: string, f: { card_id?: string; txn_id?: string } = {}) =>
    request<Envelope<EmiPlan>>("GET", `${u(id)}/silver/emi-plans${q({ ...f, limit: 1000 })}`),
  /** Re-runs the pipeline as of today when the derived data is older (opens new cycles / posts due EMIs). */
  catchUp: (id: string) => request<RunPayload & { ran: boolean }>("POST", `${u(id)}/pipeline/catch-up`),
  merchants: (id: string) => request<KnownMerchant[]>("GET", `${u(id)}/merchants`),
  dqResults: (id: string) => request<Envelope<DqResult>>("GET", `${u(id)}/gold/dq-results`),
  quarantine: (id: string, page: { limit: number; offset: number }) =>
    request<Envelope<QuarantineRow>>("GET", `${u(id)}/quarantine${q(page)}`),
  /** Read only: the choices in `b` shape this one answer and are stored nowhere. */
  budgetPlan: (id: string, b: BudgetQuery) => {
    const json = (o: Record<string, string>) => (Object.keys(o).length ? JSON.stringify(o) : undefined);
    return checked(budgetPlan, "GET", `${u(id)}/budget-plan${q({ target_min: b.target_min, target_max: b.target_max, months: b.months,
      priority_overrides: json(b.priority_overrides), category_overrides: json(b.category_overrides), exclude_months: b.exclude_months.join(",") })}`);
  },
  configChecks: (id: string) => request<ConfigCheck[]>("GET", `${u(id)}/config-checks`),
  mccMismatches: (id: string) => request<MccMismatch[]>("GET", `${u(id)}/mcc-mismatches`),
  /** Only ever sent from a click: nothing else changes a rule. */
  changeRuleMccs: (id: string, rule: string, change: { add?: string[]; remove?: string[] }) =>
    request<MccChange>("POST", `${u(id)}/reward-rules/${encodeURIComponent(rule)}/mcc-codes`, change),
};

