import { done } from "../actionToast";
import { ApiError, api } from "../api";
import { balanceView, canMarkCleared, CREDIT_NOTE, cycleFacts, cycleLabel, cycleStatusLabel, groupCycles, payOffAmount, shortDate } from "../cycleView";
import { formatPaise } from "../money";
import { firstState } from "../notify";
import { MORE_ALERTS } from "../overviewAlertText";
import { checkOverviewAlerts, type OverviewNotifyState, peekOverviewAlerts, setOverviewNotify, type Snapshot } from "../overviewAlerts";
import { dueSwitch, extraSwitches, notSavedNote, overviewNote } from "../overviewNotifyView";
import type { Ctx } from "../state";
import type { Card, CycleSummary, EmiRow } from "../types";
import { badge, busy, confirmDialog, disclosure, empty, h, table, toast, toastError, toastRun, todayIso } from "../ui";

const STATEMENTS_SHOWN = 3;

export async function renderOverview(ctx: Ctx): Promise<HTMLElement> {
  const uid = ctx.user.user_id;
  const [cards, summary, emi] = await Promise.all([api.listCards(uid), api.cycleSummary(uid), api.emiSchedules(uid)]);
  const root = h("div", { class: "stack overview" });

  if (!cards.length) {
    root.append(h("section", { class: "panel" }, empty("Welcome! Start by adding a card — then add transactions to see statements and rewards.",
      h("button", { class: "btn primary", onclick: () => ctx.go("setup") }, "Add your first card"))));
    return root;
  }
  const notify = await notifySection(uid, { cards, rows: summary.data, today: todayIso(), run: summary.run, dq_failed: summary.dq_failed });
  if (!summary.data.length) {
    root.append(h("section", { class: "panel" }, empty("No statements yet. Add a transaction or import a CSV.",
      h("button", { class: "btn primary", onclick: () => ctx.go("transactions") }, "Add transactions"))), notify);
    return root;
  }
  root.append(notify);

  const byCard = new Map<string, CycleSummary[]>();
  for (const r of summary.data) (byCard.get(r.card_id) ?? byCard.set(r.card_id, []).get(r.card_id)!).push(r);
  for (const [cardId, rows] of byCard) root.append(cardPanel(ctx, cards.find((c) => c.card_id === cardId), cardId, rows));

  const nameOf = (id: string) => cards.find((c) => c.card_id === id)?.display_name ?? "Card";
  root.append(emiSection(emi.data, nameOf));
  return root;
}

/** "Notify me" (overviewAlerts.ts). Permission is asked for only when a switch is clicked. */
async function notifySection(uid: string, snapshot: Snapshot): Promise<HTMLElement> {
  const main = h("div", null), extras = h("div", null);
  const more = disclosure(MORE_ALERTS, extras) as HTMLDetailsElement;
  const problem = h("div", null), status = h("div", { role: "status" });
  const section = h("section", { class: "panel compact", "aria-label": "Payment notifications" }, main, more, problem, status);
  let showing = "";
  const draw = (state: OverviewNotifyState): void => {
    const now = JSON.stringify(state);
    if (now === showing) return; // the same words are not read out again
    showing = now;
    const focused = section.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.kind : undefined;
    main.replaceChildren(dueSwitch<HTMLElement>(h, state, toggle));
    extras.replaceChildren(...extraSwitches<HTMLElement>(h, state, toggle));
    const note = overviewNote<HTMLElement>(h, state);
    status.replaceChildren(...(note ? [note] : []));
    if (focused) section.querySelector<HTMLElement>(`input[data-kind="${focused}"]`)?.focus({ preventScroll: true });
  };
  const sync = async (): Promise<void> => draw(await checkOverviewAlerts(uid, snapshot));
  const toggle: Parameters<typeof dueSwitch>[2] = (kind, wanted) => {
    showing = ""; // the box was clicked: draw it from what was kept, even when that is what was there before
    problem.replaceChildren();
    void setOverviewNotify(uid, kind, wanted, sync).then((kept) => { if (!kept) problem.replaceChildren(notSavedNote<HTMLElement>(h)); });
  };
  const outcome = checkOverviewAlerts(uid, snapshot);
  draw(await firstState(outcome, () => peekOverviewAlerts(uid, snapshot).state)); // the page waits for no other tab
  more.open = extras.querySelector("input:checked") !== null; // an extra that is on is not hidden
  void outcome.then(draw);
  return section;
}

function cardPanel(ctx: Ctx, card: Card | undefined, cardId: string, rows: CycleSummary[]): HTMLElement {
  const g = groupCycles(rows);
  const started = [...(g.current ? [g.current] : []), ...g.statements]; // newest first
  const latest = started[0];
  const points = card?.reward_unit === "POINTS";
  const netReward = started.reduce((a, r) => a + (points ? r.net_reward_units : r.net_rewards_paise), 0);
  const emiLeft = latest?.emi_outstanding_principal_paise ?? 0;

  const list = h("ul", { class: "cycles" });
  if (g.current) list.append(cycleItem(ctx, g.current, rows, true));
  g.statements.forEach((r, i) => {
    const li = cycleItem(ctx, r, rows, false);
    if (i >= STATEMENTS_SHOWN) li.hidden = true;
    list.append(li);
  });
  const older = g.statements.length - STATEMENTS_SHOWN;
  const more = older > 0
    ? h("button", { type: "button", class: "btn ghost sm show-more", onclick: (e: Event) => {
      list.querySelectorAll<HTMLElement>("li[hidden]").forEach((li) => { li.hidden = false; });
      (e.currentTarget as HTMLElement).remove();
    } }, `Show ${older} older statement${older === 1 ? "" : "s"}`)
    : null;

  return h("section", { class: "panel card-panel" },
    h("div", { class: "card-head" },
      h("h2", null, card?.display_name ?? cardId),
      card && !card.is_active ? badge("Inactive", "open") : null),
    h("div", { class: "kpi-grid" },
      kpi("Amount due", formatPaise(g.amountDuePaise),
        g.amountDuePaise < 0 ? null
          : !g.oldestUnpaid ? (g.statements.length ? "All statements paid" : "No statement yet")
            : g.oldestUnpaid.due_date < g.oldestUnpaid.as_of_date ? `Overdue since ${shortDate(g.oldestUnpaid.due_date)}`
              : `Due date ${shortDate(g.oldestUnpaid.due_date)}`,
        g.amountDuePaise > 0 ? "due" : g.amountDuePaise < 0 ? "credit" : "",
        g.amountDuePaise < 0 ? CREDIT_NOTE : null),
      g.current ? kpi("Current Cycle", formatPaise(g.current.billed_paise)) : null,
      g.creditLimitPaise !== null && g.availableCreditPaise !== null
        ? kpi("Available credit", formatPaise(g.availableCreditPaise), `of ${formatPaise(g.creditLimitPaise)} limit`, g.availableCreditPaise < 0 ? "due" : "")
        : null,
      emiLeft > 0 ? kpi("EMI principal left", formatPaise(emiLeft)) : null,
      kpi(points ? "Reward points" : "Cashback (net)", points ? String(netReward) : formatPaise(netReward))),
    list,
    more,
    g.upcoming.length ? h("p", { class: "muted" },
      `Not started yet: ${g.upcoming.map((r) => `${cycleLabel(r.billing_cycle)} (from ${shortDate(r.cycle_start_date)})`).join(", ")}.`) : null,
    started.length ? breakdown(started, points) : null);
}

function cycleItem(ctx: Ctx, r: CycleSummary, all: CycleSummary[], isCurrent: boolean): HTMLLIElement {
  const st = cycleStatusLabel(r);
  return h("li", { class: `cycle${isCurrent ? " current" : ""}` },
    h("div", { class: "cycle-head" },
      h("div", { class: "cycle-title" },
        h("strong", null, cycleLabel(r.billing_cycle)),
        isCurrent ? h("span", { class: "tag" }, "Current cycle") : null,
        h("div", { class: "muted" }, `${shortDate(r.cycle_start_date, false)} – ${shortDate(r.cycle_end_date)}`)),
      badge(st.text, st.kind)),
    h("dl", { class: "facts cycle-facts" }, cycleFacts(r, isCurrent).map((f) => fact(f.label, f.value, f.cls))),
    !isCurrent && canMarkCleared(r) ? clearButton(ctx, r, all) : null);
}

function clearButton(ctx: Ctx, r: CycleSummary, all: CycleSummary[]): HTMLElement {
  const label = cycleLabel(r.billing_cycle);
  return h("div", { class: "cycle-actions" }, h("button", { type: "button", class: "btn sm", onclick: (e: Event) => {
    void busy(e.currentTarget as HTMLButtonElement, async () => {
      const amount = payOffAmount(all, r);
      const earlier = amount > r.outstanding_paise ? " Older unpaid statements are settled first." : "";
      if (!(await confirmDialog(`Mark ${label} as cleared?`,
        `Records a payment of ${formatPaise(amount)} today, covering the ${label} statement.${earlier}`, "Record payment"))) return;
      try {
        const res = await api.clearCycle(ctx.user.user_id, r.card_id, r.billing_cycle);
        if (res.already_cleared) toast("info", `${label} is already paid`);
        else toastRun(res, done(`The ${label} statement`, `cleared (${formatPaise(res.paid_paise)} paid)`));
        await ctx.refresh();
      } catch (err) {
        if (err instanceof ApiError && err.status === 409)
          toast("warn", `${label} is still in progress`, ["A statement can only be paid off after its cycle has ended."], 9000);
        else toastError(err);
      }
    });
  } }, "Mark cleared"));
}

function breakdown(rows: CycleSummary[], points: boolean): HTMLElement {
  return disclosure("Statement details", table<CycleSummary>([
    { head: "Cycle", cell: (r) => cycleLabel(r.billing_cycle) },
    { head: "Opening", cls: "num", cell: (r) => formatPaise(r.opening_balance_paise) },
    { head: "Purchases", cls: "num", cell: (r) => formatPaise(r.purchases_paise) },
    { head: "EMI instalments", cls: "num", cell: (r) => formatPaise(r.emi_installments_paise) },
    { head: "Refunds", cls: "num", cell: (r) => formatPaise(r.refunds_paise) },
    { head: "Fees", cls: "num", cell: (r) => formatPaise(r.fees_paise) },
    { head: "Payments received", cls: "num", cell: (r) => formatPaise(r.payments_paise) },
    { head: "Closing", cls: "num", cell: (r) => h("strong", null, balanceCell(r.closing_balance_paise)) },
    { head: points ? "Points (net)" : "Cashback (net)", cls: "num", cell: (r) => (points ? String(r.net_reward_units) : formatPaise(r.net_rewards_paise)) },
  ], rows));
}

function balanceCell(paise: number): HTMLElement {
  const b = balanceView(paise);
  return h("div", null, b.amount, b.surplus ? h("div", { class: "surplus" }, "Credit surplus") : null);
}

function emiSection(rows: EmiRow[], nameOf: (cardId: string) => string): HTMLElement {
  const upcoming = rows.filter((r) => !r.is_posted).length;
  return disclosure(`EMI instalments (${rows.length - upcoming} billed, ${upcoming} upcoming)`, rows.length
    ? table<EmiRow>([
      { head: "Card", cell: (r) => nameOf(r.card_id) },
      { head: "Instalment", cell: (r) => `${r.installment_no} of ${r.tenure_months}` },
      { head: "Cycle", cell: (r) => cycleLabel(r.billing_cycle) },
      { head: "Amount", cls: "num", cell: (r) => formatPaise(r.monthly_installment_paise) },
      { head: "Principal left", cls: "num", cell: (r) => formatPaise(r.remaining_principal_paise) },
      { head: "Status", cell: (r) => (r.is_posted ? badge("Billed", "ok") : badge(`Bills ${shortDate(r.posts_on)}`, "open")) },
    ], rows)
    : h("p", { class: "muted" }, "No EMI conversions yet."));
}

function kpi(label: string, value: string, sub?: string | null, kind = "", note?: string | null): HTMLElement {
  return h("div", { class: `kpi${kind ? ` ${kind}` : ""}` }, h("div", { class: "kpi-label" }, label), h("div", { class: "kpi-value" }, value),
    sub ? h("div", { class: "muted" }, sub) : null, note ? h("div", { class: "credit-note" }, note) : null);
}

function fact(label: string, value: string, cls = ""): HTMLElement {
  return h("div", { class: `fact${cls ? ` ${cls}` : ""}` }, h("dt", null, label), h("dd", null, value));
}
