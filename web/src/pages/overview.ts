import { ApiError, api } from "../api";
import { formatPaise } from "../money";
import type { Ctx } from "../state";
import type { CycleSummary, EmiRow } from "../types";
import { badge, busy, confirmDialog, disclosure, empty, h, table, toast, toastError, toastRun } from "../ui";

export async function renderOverview(ctx: Ctx): Promise<HTMLElement> {
  const uid = ctx.user.user_id;
  const [cards, summary, statuses, emi] = await Promise.all([api.listCards(uid), api.cycleSummary(uid), api.cycleStatus(uid), api.emiSchedules(uid)]);
  const root = h("div", { class: "stack" });

  if (!cards.length) {
    root.append(h("section", { class: "panel" }, empty("Welcome! Start by adding a card — then add transactions to see statements and rewards.",
      h("button", { class: "btn primary", onclick: () => ctx.go("setup") }, "Add your first card"))));
    return root;
  }
  if (!summary.data.length) {
    root.append(h("section", { class: "panel" }, empty("No statements yet. Add a transaction or import a CSV.",
      h("button", { class: "btn primary", onclick: () => ctx.go("transactions") }, "Add transactions"))));
    return root;
  }

  const statusByKey = new Map(statuses.data.map((s) => [`${s.card_id}|${s.billing_cycle}`, s]));
  const byCard = new Map<string, CycleSummary[]>();
  for (const r of summary.data) (byCard.get(r.card_id) ?? byCard.set(r.card_id, []).get(r.card_id)!).push(r);

  for (const [cardId, rows] of byCard) {
    const card = cards.find((c) => c.card_id === cardId);
    const latest = rows[rows.length - 1]!;
    const emiOut = latest.emi_outstanding_principal_paise;
    const netReward = rows.reduce((a, r) => a + r.net_rewards_paise, 0);
    const units = rows.reduce((a, r) => a + r.net_reward_units, 0);
    const cycleRows = [...rows].reverse(); // newest first

    const clearBtn = (r: CycleSummary) => {
      const st = statusByKey.get(`${r.card_id}|${r.billing_cycle}`);
      if (!st || st.status === "OPEN" || st.status === "CLEARED") return null;
      return h("button", { class: "btn sm", onclick: (e: Event) => {
        void busy(e.currentTarget as HTMLButtonElement, async () => {
          if (!(await confirmDialog(`Mark ${r.billing_cycle} cleared?`,
            `Records a payment of everything outstanding on ${cardId} up to and including ${r.billing_cycle} (${formatPaise(st.outstanding_paise)} for this cycle; older cycles are paid first).`, "Record payment"))) return;
          try {
            const res = await api.clearCycle(uid, r.card_id, r.billing_cycle);
            if (res.already_cleared) toast("info", `${r.billing_cycle} was already cleared`);
            else toastRun(res, `Cycle ${r.billing_cycle} cleared (${formatPaise(res.paid_paise)} paid)`);
            await ctx.refresh();
          } catch (err) {
            if (err instanceof ApiError && err.status === 409)
              toast("warn", `Cycle ${r.billing_cycle} is still OPEN`, [String(err.detail), "A statement can only be cleared after its cycle has ended."], 9000);
            else toastError(err);
          }
        });
      } }, "Mark cleared");
    };

    root.append(h("section", { class: "panel" },
      h("div", { class: "row between wrap" },
        h("div", null, h("h2", null, card?.display_name ?? cardId), h("div", { class: "muted" }, `${cardId}${card && !card.is_active ? " · inactive" : ""}`)),
        h("div", { class: "kpis" },
          kpi("Total due", formatPaise(latest.total_due_paise), `as of ${latest.billing_cycle}`),
          kpi("EMI principal left", formatPaise(emiOut)),
          kpi(card?.reward_unit === "POINTS" ? "Net rewards (points)" : "Net cashback", card?.reward_unit === "POINTS" ? String(units) : formatPaise(netReward), "all cycles"))),
      table<CycleSummary>([
        { head: "Cycle", cell: (r) => h("div", null, h("strong", null, r.billing_cycle), h("div", { class: "muted" }, `${r.cycle_start_date} → ${r.cycle_end_date}`)) },
        { head: "Status", cell: (r) => badge(r.cycle_status) },
        { head: "Net spend", cls: "num", cell: (r) => formatPaise(r.net_spend_paise) },
        { head: "Fees", cls: "num", cell: (r) => formatPaise(r.fees_paise) },
        { head: "Payments", cls: "num", cell: (r) => formatPaise(r.payments_paise) },
        { head: "Closing", cls: "num", cell: (r) => h("strong", null, formatPaise(r.closing_balance_paise)) },
        { head: "Due date", cell: (r) => r.due_date },
        { head: "", cls: "actions", cell: clearBtn },
      ], cycleRows),
      disclosure("Statement breakdown & rewards by cycle", table<CycleSummary>([
        { head: "Cycle", cell: (r) => r.billing_cycle },
        { head: "Opening", cls: "num", cell: (r) => formatPaise(r.opening_balance_paise) },
        { head: "Purchases", cls: "num", cell: (r) => formatPaise(r.purchases_paise) },
        { head: "EMI instalments", cls: "num", cell: (r) => formatPaise(r.emi_installments_paise) },
        { head: "Refunds", cls: "num", cell: (r) => formatPaise(r.refunds_paise) },
        { head: "Txns", cls: "num", cell: (r) => r.txn_count },
        { head: "Rewards earned", cls: "num", cell: (r) => formatPaise(r.rewards_earned_paise) },
        { head: "Clawed back", cls: "num", cell: (r) => formatPaise(r.rewards_clawed_back_paise) },
        { head: "Net rewards", cls: "num", cell: (r) => formatPaise(r.net_rewards_paise) },
      ], cycleRows), h("p", { class: "muted" },
        "Closing = opening + net spend + fees − payments. Rewards are tracked in a separate ledger and never reduce what you owe."))));
  }

  const emiRows: EmiRow[] = emi.data;
  root.append(disclosure(`EMI schedules (${emiRows.length} instalments)`, emiRows.length
    ? table<EmiRow>([
      { head: "Card", cell: (r) => r.card_id },
      { head: "Plan", cell: (r) => r.emi_id },
      { head: "#", cls: "num", cell: (r) => `${r.installment_no}/${r.tenure_months}` },
      { head: "Cycle", cell: (r) => r.billing_cycle },
      { head: "Instalment", cls: "num", cell: (r) => formatPaise(r.monthly_installment_paise) },
      { head: "Principal", cls: "num", cell: (r) => formatPaise(r.principal_component_paise) },
      { head: "Interest", cls: "num", cell: (r) => formatPaise(r.interest_component_paise) },
      { head: "Fee", cls: "num", cell: (r) => formatPaise(r.fee_component_paise) },
      { head: "Principal left", cls: "num", cell: (r) => formatPaise(r.remaining_principal_paise) },
    ], emiRows)
    : h("p", { class: "muted" }, "No EMI conversions yet.")));
  return root;
}

function kpi(label: string, value: string, sub?: string): HTMLElement {
  return h("div", { class: "kpi" }, h("div", { class: "kpi-label" }, label), h("div", { class: "kpi-value" }, value), sub ? h("div", { class: "muted" }, sub) : null);
}
