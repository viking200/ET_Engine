import type {
  CapUsage, Card, CycleStatusRow, CycleSummary, DeleteResult, DqResult, EmiRow, Envelope, LedgerRow, Mapping,
  RunPayload, Rule, TransactionBody, User,
} from "./types";

const BASE = ((import.meta.env.VITE_API_BASE as string | undefined) ?? "http://127.0.0.1:8000").replace(/\/+$/, "");

export class ApiError extends Error {
  constructor(public status: number, public detail: unknown, public body: unknown) {
    super(typeof detail === "string" ? detail : `HTTP ${status}`);
  }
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
  return detail == null ? [] : [JSON.stringify(detail)];
}

/** One human-readable explanation per status the backend uses deliberately. */
export function describeError(e: unknown): { title: string; lines: string[] } {
  if (!(e instanceof ApiError)) return { title: "Unexpected error", lines: [e instanceof Error ? e.message : String(e)] };
  const lines = detailLines(e.detail);
  switch (e.status) {
    case 0: return { title: "Cannot reach the API", lines: [`Is the server running? (uvicorn cc_engine.api:app) — expected at ${BASE}`] };
    case 404: return { title: "Not found", lines };
    case 409: return { title: "Conflict — nothing was changed", lines };
    case 413: return { title: "File too large", lines };
    case 422: return { title: "Validation failed — please fix and retry", lines };
    case 503: return { title: "Database is busy", lines: [...lines, "Another process (e.g. the pipeline CLI) holds the database lock. Wait a moment and retry."] };
    case 500: {
      const b = e.body as Partial<RunPayload> | undefined;
      return { title: "Pipeline run FAILED", lines: b?.error ? [b.error] : lines };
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
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, init);
  } catch (err) {
    throw new ApiError(0, err instanceof Error ? err.message : "network error", null);
  }
  const text = await res.text();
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

/** Request bodies are strict (extra=forbid): never send back the server-added user_id. */
const bare = <T extends { user_id?: string }>(o: T): Omit<T, "user_id"> => { const { user_id: _drop, ...rest } = o; return rest; };

const u = (id: string) => `/users/${encodeURIComponent(id)}`;
const q = (params: Record<string, string | number | boolean | undefined | null>) => {
  const s = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&");
  return s ? `?${s}` : "";
};

export const api = {
  baseUrl: BASE,
  health: () => request<{ status: string }>("GET", "/health"),
  createUser: (display_name: string, user_id?: string) =>
    request<User>("POST", "/users", user_id ? { user_id, display_name } : { display_name }),
  getUser: (id: string) => request<User>("GET", u(id)),

  listCards: (id: string) => request<Card[]>("GET", `${u(id)}/cards`),
  createCard: (id: string, c: Card) => request<{ card: Card; lint_warnings: string[]; pipeline: RunPayload | null }>("POST", `${u(id)}/cards`, bare(c)),
  updateCard: (id: string, c: Card) => request<{ card: Card; lint_warnings: string[]; pipeline: RunPayload | null }>("PUT", `${u(id)}/cards/${encodeURIComponent(c.card_id)}`, bare(c)),
  deleteCard: (id: string, card: string) => request<DeleteResult>("DELETE", `${u(id)}/cards/${encodeURIComponent(card)}`),

  listRules: (id: string) => request<Rule[]>("GET", `${u(id)}/reward-rules`),
  createRule: (id: string, r: Rule) => request<{ rule: Rule; lint_warnings: string[]; pipeline: RunPayload | null }>("POST", `${u(id)}/reward-rules`, bare(r)),
  updateRule: (id: string, r: Rule) => request<{ rule: Rule; lint_warnings: string[]; pipeline: RunPayload | null }>("PUT", `${u(id)}/reward-rules/${encodeURIComponent(r.rule_id)}`, bare(r)),
  deleteRule: (id: string, rule: string) => request<DeleteResult>("DELETE", `${u(id)}/reward-rules/${encodeURIComponent(rule)}`),

  listMappings: (id: string) => request<Mapping[]>("GET", `${u(id)}/merchant-map`),
  createMapping: (id: string, m: Mapping) => request<{ mapping: Mapping; lint_warnings: string[]; pipeline: RunPayload | null }>("POST", `${u(id)}/merchant-map`, bare(m)),
  updateMapping: (id: string, m: Mapping) => request<{ mapping: Mapping; lint_warnings: string[]; pipeline: RunPayload | null }>("PUT", `${u(id)}/merchant-map/${encodeURIComponent(m.map_id)}`, bare(m)),
  deleteMapping: (id: string, map: string) => request<{ deleted: string; pipeline: RunPayload | null }>("DELETE", `${u(id)}/merchant-map/${encodeURIComponent(map)}`),

  addTransaction: (id: string, t: TransactionBody) => request<RunPayload>("POST", `${u(id)}/transactions`, t),
  uploadCsv: (id: string, file: File, asOf?: string) => {
    const f = new FormData();
    f.append("file", file, file.name);
    if (asOf) f.append("as_of", asOf);
    return request<RunPayload>("POST", `${u(id)}/ingest/csv`, undefined, f);
  },
  runPipeline: (id: string, asOf?: string) => request<RunPayload>("POST", `${u(id)}/pipeline/run`, asOf ? { as_of: asOf } : {}),
  latestRun: (id: string) => request<RunPayload>("GET", `${u(id)}/runs/latest`),
  recordPayment: (id: string, card: string, amount_paise: number, payment_date?: string) =>
    request<RunPayload>("POST", `${u(id)}/cards/${encodeURIComponent(card)}/payments`, payment_date ? { amount_paise, payment_date } : { amount_paise }),
  clearCycle: (id: string, card: string, cycle: string, payment_date?: string) =>
    request<RunPayload>("POST", `${u(id)}/cycles/${encodeURIComponent(card)}/${cycle}/clear`, payment_date ? { payment_date } : {}),

  cycleSummary: (id: string) => request<Envelope<CycleSummary>>("GET", `${u(id)}/gold/cycle-summary${q({ limit: 1000 })}`),
  rewardLedger: (id: string, f: { card_id?: string; entry_type?: string; cap_status?: string } = {}) =>
    request<Envelope<LedgerRow>>("GET", `${u(id)}/gold/reward-ledger${q({ ...f, limit: 1000 })}`),
  capUsage: (id: string) => request<Envelope<CapUsage>>("GET", `${u(id)}/gold/cap-usage${q({ limit: 1000 })}`),
  emiSchedules: (id: string) => request<Envelope<EmiRow>>("GET", `${u(id)}/silver/emi-schedules${q({ limit: 1000 })}`),
  cycleStatus: (id: string) => request<Envelope<CycleStatusRow>>("GET", `${u(id)}/silver/cycle-status${q({ limit: 1000 })}`),
  dqResults: (id: string) => request<Envelope<DqResult>>("GET", `${u(id)}/gold/dq-results`),
};

