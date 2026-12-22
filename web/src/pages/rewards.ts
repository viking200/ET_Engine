import { api } from "../api";
import { loadInto } from "../errorView";
import { formatBps, formatPaise } from "../money";
import { attribution, capStatusLabel, cardName, filterCaps, LEDGER_NOTE, ledgerMeta, remainingText, windowPeriod, windowType, windowValue, type CapFilter } from "../rewardsView";
import type { Ctx } from "../state";
import type { CapUsage, Envelope, LedgerRow } from "../types";
import { badge, empty, h, select, table } from "../ui";

function capBar(c: CapUsage): HTMLElement {
  // percentage by integer division only (display), never fed back into any calculation
  const pct = c.cap_amount_paise > 0 ? Math.min(100, Math.trunc((c.used_paise * 100) / c.cap_amount_paise)) : 0;
  return h("div", { class: "bar", role: "img", "aria-label": `${pct}% of cap earned` }, h("div", { class: `fill${pct >= 100 ? " full" : ""}`, style: `--pct:${pct}` }));
}

export async function renderRewards(ctx: Ctx): Promise<HTMLElement> {
  const uid = ctx.user.user_id;
  const filter = { card_id: "", entry_type: "" };
  const capFilter: CapFilter = { card_id: "", merchant: "", category: "", window: "" };
  const [cards, caps] = await Promise.all([api.listCards(uid), api.capUsage(uid)]);
  const root = h("div", { class: "stack" });
  if (!cards.length) return h("div", { class: "panel" }, empty("No cards yet — add one in Setup."));
  const cardOptions: [string, string][] = [["", "All cards"], ...cards.map((c) => [c.card_id, c.display_name] as [string, string])];

  // --- cap usage
  const capSec = h("section", { class: "panel" }, h("h2", null, "Reward cap usage"));
  if (!caps.data.length) capSec.append(h("p", { class: "muted" }, "No capped reward rules have been used yet."));
  else {
    const capHost = h("div");
    const show = () => {
      const rows = filterCaps(caps.data, capFilter);
      capHost.replaceChildren(rows.length ? table<CapUsage>([
        { head: "Card", cell: (c) => h("div", null, h("strong", null, cardName(cards, c.card_id)), h("div", { class: "muted" }, c.rule_names.join(", "))) },
        { head: "Window", cell: (c) => h("div", null, windowPeriod(c.cap_window_key), h("div", { class: "muted" }, windowType(c.cap_window_type))) },
        { head: "Cashback Earned", cls: "num", cell: (c) => formatPaise(c.used_paise) },
        { head: "Remaining", cls: "num", cell: remainingText },
        { head: "", cell: capBar },
      ], rows) : h("p", { class: "muted" }, "No caps match."));
    };
    const picker = (key: keyof CapFilter, label: string, options: [string, string][]) => {
      const s = select(`cap_${key}`, options, "");
      s.setAttribute("aria-label", label);
      s.addEventListener("change", () => { capFilter[key] = s.value; show(); });
      return s;
    };
    const unique = (values: string[]): [string, string][] => [...new Set(values)].sort().map((v) => [v, v]);
    const windows = new Map(caps.data.map((c) => [windowValue(c), `${windowPeriod(c.cap_window_key)} · ${windowType(c.cap_window_type)}`]));
    capSec.append(h("div", { class: "filter-grid" },
      picker("card_id", "Card", cardOptions),
      picker("merchant", "Merchant", [["", "All merchants"], ...unique(caps.data.flatMap((c) => c.merchants))]),
      picker("category", "Category", [["", "All categories"], ...unique(caps.data.flatMap((c) => c.categories))]),
      picker("window", "Window", [["", "All windows"], ...[...windows].sort((a, b) => b[0].localeCompare(a[0]))])), capHost);
    show();
  }

  // --- ledger with filters
  const host = h("div");
  // a filter change that fails says why, with Retry, instead of leaving "Loading…" behind
  const load = () => loadInto<HTMLElement, Envelope<LedgerRow>>(h, (n) => host.replaceChildren(n), "The reward ledger",
    () => api.rewardLedger(uid, { ...filter }), (env) => env.data.length ? table<LedgerRow>([
      { head: "Transaction", cls: "txn-cell", cell: (r) => h("div", null, h("strong", null, attribution(r)), h("div", { class: "muted" }, ledgerMeta(cards, r))) },
      { head: "Type", cell: (r) => badge(r.entry_type) },
      { head: "Eligible", cls: "num", cell: (r) => formatPaise(r.eligible_spend_paise) },
      { head: "Rate", cls: "num", cell: (r) => formatBps(r.reward_rate_bps) },
      { head: "Reward", cls: "num", cell: (r) => h("strong", { class: r.signed_reward_paise < 0 ? "neg" : "" },
        cards.find((c) => c.card_id === r.card_id)?.reward_unit === "POINTS" ? `${r.signed_reward_units} pts` : formatPaise(r.signed_reward_units)) },
      { head: "Cap status", cell: (r) => badge(capStatusLabel(r.cap_status), r.cap_status.toLowerCase().replace(/_/g, "-")) },
      { head: "Settlement", cell: (r) => r.settlement_status.toLowerCase() },
    ], env.data) : h("p", { class: "muted" }, "No ledger entries match."));
  const on = (key: keyof typeof filter) => (e: Event) => { filter[key] = (e.target as HTMLSelectElement).value; void load(); };
  const fCard = select("card", cardOptions, "");
  const fType = select("type", [["", "All entries"], ["ACCRUAL", "Accruals"], ["CLAWBACK", "Clawbacks"]], "");
  fCard.setAttribute("aria-label", "Card");
  fType.setAttribute("aria-label", "Entry type");
  fCard.addEventListener("change", on("card_id")); fType.addEventListener("change", on("entry_type"));
  await load();

  root.append(capSec, h("section", { class: "panel" }, h("h2", null, "Reward ledger"),
    h("p", { class: "muted" }, LEDGER_NOTE),
    h("div", { class: "filter-grid" }, fCard, fType), host));
  return root;
}
