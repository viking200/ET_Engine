import { api } from "../api";
import { formatBps, formatPaise } from "../money";
import type { Ctx } from "../state";
import type { CapUsage, Card, LedgerRow } from "../types";
import { badge, disclosure, empty, h, select, table } from "../ui";

const WINDOW_LABEL: Record<string, string> = { CYCLE: "billing cycle", MONTH: "month", QUARTER: "quarter", YEAR: "year", ROLLING_90D: "rolling 90 days" };

function capBar(c: CapUsage): HTMLElement {
  // percentage by integer division only (display), never fed back into any calculation
  const pct = c.cap_amount_paise > 0 ? Math.min(100, Math.trunc((c.used_paise * 100) / c.cap_amount_paise)) : 0;
  return h("div", { class: "bar", title: `${pct}% used` }, h("div", { class: `fill${pct >= 100 ? " full" : ""}`, style: `width:${pct}%` }));
}

const unitText = (cards: Card[], cardId: string, units: number): string => {
  const c = cards.find((x) => x.card_id === cardId);
  return c?.reward_unit === "POINTS" ? `${units} pts` : formatPaise(units);
};

export async function renderRewards(ctx: Ctx): Promise<HTMLElement> {
  const uid = ctx.user.user_id;
  const filter = { card_id: "", entry_type: "", cap_status: "" };
  const [cards, caps] = await Promise.all([api.listCards(uid), api.capUsage(uid)]);
  const root = h("div", { class: "stack" });
  if (!cards.length) return h("div", { class: "panel" }, empty("No cards yet — add one in Setup."));

  // --- cap usage (concise by default)
  const capSec = h("section", { class: "panel" }, h("h2", null, "Reward cap usage"));
  if (!caps.data.length) capSec.append(h("p", { class: "muted" }, "No capped reward rules have been used yet."));
  else capSec.append(table<CapUsage>([
    { head: "Card / group", cell: (c) => h("div", null, h("strong", null, c.cap_group), h("div", { class: "muted" }, c.card_id)) },
    { head: "Window", cell: (c) => h("div", null, c.cap_window_key, h("div", { class: "muted" }, WINDOW_LABEL[c.cap_window_type] ?? c.cap_window_type)) },
    { head: "Used", cls: "num", cell: (c) => `${formatPaise(c.used_paise)} / ${formatPaise(c.cap_amount_paise)}` },
    { head: "", cell: capBar },
    { head: "Left", cls: "num", cell: (c) => formatPaise(c.remaining_paise) },
  ], caps.data), disclosure("How caps are counted", h("p", { class: "muted" },
    "Used = accrued − clawed back. Rules sharing a cap group share one bucket. A transaction that crosses the cap is PARTIAL_CAP: only the headroom is granted.")));

  // --- ledger with filters
  const host = h("div");
  const load = async () => {
    host.replaceChildren(h("p", { class: "muted" }, "Loading…"));
    const env = await api.rewardLedger(uid, { card_id: filter.card_id, entry_type: filter.entry_type, cap_status: filter.cap_status });
    host.replaceChildren(env.data.length ? table<LedgerRow>([
      { head: "Date", cell: (r) => r.txn_date },
      { head: "Card", cell: (r) => r.card_id },
      { head: "Type", cell: (r) => badge(r.entry_type) },
      { head: "Eligible", cls: "num", cell: (r) => formatPaise(r.eligible_spend_paise) },
      { head: "Rate", cls: "num", cell: (r) => formatBps(r.reward_rate_bps) },
      { head: "Granted", cls: "num", cell: (r) => h("strong", { class: r.signed_reward_paise < 0 ? "neg" : "" }, unitText(cards, r.card_id, r.signed_reward_units)) },
      { head: "Cap status", cell: (r) => badge(r.cap_status) },
      { head: "Settlement", cell: (r) => r.settlement_status.toLowerCase() },
      { head: "Details", cell: (r) => disclosure("Breakdown", h("dl", { class: "dl" },
        ...([
          ["Cycle", r.billing_cycle], ["Rule", r.rule_id ?? "none (0% fallback)"], ["Match", r.match_type],
          ["Raw reward", formatPaise(r.raw_reward_paise)], ["After cap", formatPaise(r.capped_reward_paise)],
          r.cap_group ? ["Cap bucket", `${r.cap_group} · ${r.cap_window_key} (${formatPaise(r.cap_amount_paise)} per ${WINDOW_LABEL[r.cap_window_type ?? ""] ?? r.cap_window_type})`] : null,
          r.cap_headroom_before_paise !== null ? ["Headroom before", formatPaise(r.cap_headroom_before_paise)] : null,
          r.ref_txn_id ? ["Reverses", `${r.ref_txn_id} (${r.ref_billing_cycle})${r.clawback_on_cleared_cycle ? " — original cycle was already cleared" : ""}`] : null,
          ["Txn", r.txn_id],
        ] as ([string, string] | null)[]).filter((x): x is [string, string] => x !== null).flatMap(([k, v]) => [h("dt", null, k), h("dd", null, v)]))) },
    ], env.data) : h("p", { class: "muted" }, "No ledger entries match."));
  };
  const on = (key: keyof typeof filter) => (e: Event) => { filter[key] = (e.target as HTMLSelectElement).value; void load(); };
  const fCard = select("card", [["", "All cards"], ...cards.map((c) => [c.card_id, c.display_name] as [string, string])], "");
  const fType = select("type", [["", "All entries"], ["ACCRUAL", "Accruals"], ["CLAWBACK", "Clawbacks"]], "");
  const fCap = select("cap", [["", "Any cap status"], ["APPLIED", "Applied"], ["PARTIAL_CAP", "Partial cap"], ["CAPPED", "Capped"], ["EXCLUDED", "Excluded"]], "");
  fCard.addEventListener("change", on("card_id")); fType.addEventListener("change", on("entry_type")); fCap.addEventListener("change", on("cap_status"));
  await load();

  root.append(capSec, h("section", { class: "panel" }, h("h2", null, "Reward ledger"),
    h("div", { class: "row wrap filters" }, fCard, fType, fCap), host));
  return root;
}
