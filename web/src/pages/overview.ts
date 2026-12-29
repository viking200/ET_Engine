import { done } from "../actionToast";
import { ApiError, api } from "../api";
import {
  amountDueTone, balanceView, byUrgency, canMarkCleared, type CardCycles, CREDIT_NOTE, cycleFacts, cycleLabel, cycleStatusLabel, cycleTone,
  type DueSummary, dueSummary, type Fact, groupCycles, olderWords, pastDue, payOffAmount, rowFacts, shortDate, splitStatements, type Tone,
} from "../cycleView";
import { NO_STATEMENTS, updateFailed } from "../failedUpdate";
import { formatPaise } from "../money";
import { firstState } from "../notify";
import { MORE_ALERTS } from "../overviewAlertText";
import { checkOverviewAlerts, type OverviewNotifyState, peekOverviewAlerts, setOverviewNotify, type Snapshot } from "../overviewAlerts";
import { dueSwitch, extraSwitches, notSavedNote, overviewNote } from "../overviewNotifyView";
import { bone, pageFrame, skeleton } from "../skeleton";
import type { Ctx, FrameCtx } from "../state";
import type { Card, CycleSummary, EmiRow } from "../types";
import { badge, busy, confirmDialog, disclosure, empty, h, slideRoom, table, toast, toastError, toastRun, todayIso } from "../ui";

/** The newest statements are listed whatever their status; older ones only until this many unpaid ones are on view. */
const STATEMENTS_SHOWN = 3;

/** In layers: what to pay next, where each card stands (the most urgent first), the alerts, the statements behind it in the same order,
 *  then the EMI instalments. */
export async function renderOverview(ctx: Ctx): Promise<HTMLElement> {
  const [cards, summary, emi] = await Promise.all([ctx.read("cards"), ctx.read("cycles"), ctx.read("emi")]);
  const root = h("div", { class: "stack overview layered" });

  if (!cards.length) {
    root.append(h("section", { class: "panel" }, empty("Welcome! Start by adding a card — then add transactions to see statements and rewards.",
      h("button", { class: "btn primary", onclick: () => ctx.go("setup") }, "Add your first card"))));
    return root;
  }
  const notify = await notifySection(ctx, { cards, rows: summary.data, today: todayIso(), run: summary.run, dq_failed: summary.dq_failed });
  if (!summary.data.length) { // after an update that failed that does not say that there are none
    root.append(h("section", { class: "panel" }, ...(updateFailed(summary.run) ? [empty(NO_STATEMENTS)] : [empty("No statements yet. Add a transaction or import a CSV.",
      h("button", { class: "btn primary", onclick: () => ctx.go("transactions") }, "Add transactions")), cardNames(cards)])), notify);
    return root;
  }

  const byCard = new Map<string, CycleSummary[]>();
  for (const r of summary.data) (byCard.get(r.card_id) ?? byCard.set(r.card_id, []).get(r.card_id)!).push(r);
  // in the order the server lists the cards, which is kept among those that are equally urgent; none is left out
  const ids = new Set([...cards.map((c) => c.card_id), ...byCard.keys()]), many = ids.size > 1;
  const shown = byUrgency([...ids].flatMap((id) => {
    const rows = byCard.get(id), card = cards.find((c) => c.card_id === id);
    return rows ? [{ card, name: card?.display_name ?? id, rows, cycles: groupCycles(rows) }] : [];
  }));
  const without = cards.filter((c) => !byCard.has(c.card_id));
  const due = many ? [dueBar(dueSummary(shown, ids.size))] : []; // of a single card its own strip says it
  const heroes = shown.map((s) => heroPanel(s.card, s.name, s.cycles));
  const waiting = without.length ? [waitingPanel(ctx, without, updateFailed(summary.run))] : [];
  const statements = shown.map((s) => statementsPanel(ctx, s.card, many ? s.name : null, s.cycles, s.rows));

  const nameOf = (id: string) => cards.find((c) => c.card_id === id)?.display_name ?? "Card";
  root.append(...due, ...heroes, ...waiting, notify, ...statements, emiSection(emi.data, nameOf));
  return root;
}

/** The page until its figures have come: a strip and a panel of statements for each card that had them, in bars. */
export function overviewFrame({ shape }: FrameCtx): HTMLElement {
  const cards = shape.count("cards", 1);
  if (!cards) return pageFrame<HTMLElement>(h, "overview", h("section", { class: "panel" }));
  // the alerts and the EMIs are one panel each, and so is the line over several cards. What is left is two for each card that had
  // statements, and one more when there were cards without
  const left = shape.blocks("overview").length - 2 - (cards > 1 ? 1 : 0), n = left > 1 ? Math.floor(left / 2) : 1;
  const b = (text: string): HTMLElement => bone<HTMLElement>(h, text), each = (panel: () => HTMLElement): HTMLElement[] => Array.from({ length: n }, panel);
  return pageFrame<HTMLElement>(h, "overview",
    ...(cards > 1 ? [h("section", { class: "panel compact due-bar" }, h("p", { class: "due-next" }, b("Next payment The name of it ₹00,000.00")), h("p", { class: "due-count" }, b("0 of 0 cards have something due")))] : []),
    ...each(() => h("section", { class: "panel hero" }, h("div", { class: "card-head" }, h("h2", null, b("The name of it"))),
      h("div", { class: "kpi-grid" }, kpi("Amount due", b("₹00,000.00"), b("Due date 00 Mon 0000")), kpi("Available credit", b("₹00,000.00"), b("of ₹0,00,000.00 limit"), "clear"), kpi("Cashback (net)", b("₹000.00"), null, "reward")))),
    ...(left > 1 && left % 2 ? [h("section", { class: "panel compact waiting" }, h("h2", null, b("No statements yet")))] : []),
    h("section", { class: "panel compact alert-bar" }, h("div", { class: "alert-switches" }, h("div", { class: "check notify-row" }, b("Notify me  Payment due dates.")), h("div", { class: "check notify-row" }, b("More alerts")))),
    ...each(() => h("section", { class: "panel statements" }, h("div", { class: "card-head" }, h("h2", null, "Statements")), skeleton<HTMLElement>(h, 1))),
    h("section", { class: "panel compact" }, b("EMI instalments (0 billed, 0 upcoming)")));
}

// --- alerts ----------------------------------------------------------------------------------------------------------
/** Puts the switches up, or brings the ones already there up to date: the one being used keeps the focus and its motion. */
function showSwitches(host: HTMLElement, rows: HTMLElement[]): void {
  if (host.children.length !== rows.length) { host.replaceChildren(...rows); return; }
  rows.forEach((row, i) => {
    const shown = host.children[i]!, words = shown.querySelectorAll("span");
    shown.querySelector("input")!.checked = row.querySelector("input")!.checked;
    row.querySelectorAll("span").forEach((s, n) => { words[n]!.textContent = s.textContent; });
  });
}

/** "Notify me" (overviewAlerts.ts). Permission is asked for only when a switch is clicked. */
async function notifySection(ctx: Ctx, snapshot: Snapshot): Promise<HTMLElement> {
  const uid = ctx.user.user_id, main = h("div", null), extras = h("div", null);
  const more = disclosure(MORE_ALERTS, extras) as HTMLDetailsElement;
  const problem = slideRoom(), status = slideRoom({ role: "status" });
  const section = h("section", { class: "panel compact alert-bar", "aria-label": "Payment notifications" },
    h("div", { class: "alert-switches" }, main, more), problem.el, status.el);
  let showing = "";
  const draw = (state: OverviewNotifyState): void => {
    const now = JSON.stringify(state);
    if (now === showing) return; // the same words are not read out again
    showing = now;
    showSwitches(main, [dueSwitch<HTMLElement>(h, state, toggle)]);
    showSwitches(extras, extraSwitches<HTMLElement>(h, state, toggle));
    const note = overviewNote<HTMLElement>(h, state);
    status.replaceChildren(...(note ? [note] : []));
  };
  // nothing is sent about figures before the server has confirmed them: a page that is opened again starts with those it had
  const check = (): Promise<OverviewNotifyState> => ctx.confirmed().then(() => checkOverviewAlerts(uid, snapshot));
  const sync = async (): Promise<void> => draw(await check());
  const toggle: Parameters<typeof dueSwitch>[2] = (kind, wanted) => {
    showing = ""; // the box was clicked: draw it from what was kept, even when that is what was there before
    problem.replaceChildren();
    void setOverviewNotify(uid, kind, wanted, sync).then((kept) => { if (!kept) problem.replaceChildren(notSavedNote<HTMLElement>(h)); });
  };
  const outcome = check();
  draw(await firstState(outcome, () => peekOverviewAlerts(uid, snapshot).state)); // the page waits for no other tab
  more.open = extras.querySelector("input:checked") !== null; // an extra that is on is not hidden
  void outcome.then(draw);
  return section;
}

// --- over all cards --------------------------------------------------------------------------------------------------
/** What to pay next, and how many cards have something due. */
function dueBar(s: DueSummary): HTMLElement {
  return h("section", { class: `panel compact due-bar tone-${s.tone}`, "aria-label": "What is due" },
    s.next ? h("p", { class: "due-next" }, h("span", { class: "due-label" }, "Next payment"), " ", h("strong", null, s.next.name), " ",
      h("strong", { class: "due-amount" }, s.next.amount), " ", h("span", null, s.next.about)) : null,
    h("p", { class: "due-count" }, s.count));
}

const cardNames = (cards: Card[]): HTMLElement => h("ul", { class: "card-names", "aria-label": "Cards without statements" },
  cards.map((c) => h("li", null, c.display_name, c.is_active ? null : badge("Inactive", "open"))));

/** The cards that have nothing to show yet, by name. `failed`: the last update did, and then it is not known that there is nothing. */
function waitingPanel(ctx: Ctx, cards: Card[], failed: boolean): HTMLElement {
  return h("section", { class: "panel compact waiting" },
    h("div", { class: "card-head" }, h("h2", null, failed ? "No statements to show" : "No statements yet"),
      h("span", { class: "muted" }, failed ? "The last update failed, so statements may be missing here." : "A card shows its figures once it has a transaction.")),
    cardNames(cards),
    failed || !cards.some((c) => c.is_active) ? null : h("button", { type: "button", class: "btn sm", onclick: () => ctx.go("transactions") }, "Add transactions"));
}

// --- where a card stands ---------------------------------------------------------------------------------------------
/** The cycle in progress, then the generated statements, newest first. */
const startedCycles = (g: CardCycles): CycleSummary[] => [...(g.current ? [g.current] : []), ...g.statements];

/** The three figures a card is opened for, then the quieter ones. */
function heroPanel(card: Card | undefined, name: string, g: CardCycles): HTMLElement {
  const started = startedCycles(g);
  const points = card?.reward_unit === "POINTS";
  const netReward = started.reduce((a, r) => a + (points ? r.net_reward_units : r.net_rewards_paise), 0);
  const emiLeft = started[0]?.emi_outstanding_principal_paise ?? 0;
  const quiet = [
    g.current ? kpi("Current Cycle", formatPaise(g.current.billed_paise)) : null,
    emiLeft > 0 ? kpi("EMI principal left", formatPaise(emiLeft)) : null,
  ].filter((el) => el !== null);

  return h("section", { class: "panel hero" },
    h("div", { class: "card-head" },
      h("h2", null, name),
      card && !card.is_active ? badge("Inactive", "open") : null),
    h("div", { class: "kpi-grid" },
      kpi("Amount due", formatPaise(g.amountDuePaise),
        g.amountDuePaise < 0 ? null
          : !g.oldestUnpaid ? (g.statements.length ? "All statements paid" : "No statement yet")
            : pastDue(g.oldestUnpaid) ? `Overdue since ${shortDate(g.oldestUnpaid.due_date)}`
              : `Due date ${shortDate(g.oldestUnpaid.due_date)}`,
        amountDueTone(g),
        g.amountDuePaise < 0 ? CREDIT_NOTE : null),
      g.creditLimitPaise !== null && g.availableCreditPaise !== null
        ? kpi("Available credit", formatPaise(g.availableCreditPaise), `of ${formatPaise(g.creditLimitPaise)} limit`, g.availableCreditPaise < 0 ? "late" : "clear")
        : null,
      kpi(points ? "Reward points" : "Cashback (net)", points ? String(netReward) : formatPaise(netReward), null, "reward")),
    quiet.length ? h("div", { class: "kpi-quiet" }, quiet) : null);
}

function kpi(label: string, value: string | HTMLElement, sub?: string | HTMLElement | null, tone: Tone = "", note?: string | null): HTMLElement {
  return h("div", { class: `kpi${tone ? ` tone-${tone}` : ""}` }, h("div", { class: "kpi-label" }, label), h("div", { class: "kpi-value" }, value),
    sub ? h("div", { class: "kpi-sub" }, sub) : null, note ? h("div", { class: "credit-note" }, note) : null);
}

// --- the statements behind it ----------------------------------------------------------------------------------------
/** `name` says whose statements these are, when there is more than one card. What can be folded or pressed says it too: for those who do
 *  not see the heading, and because cards change places once one is paid, and what was open is found again by its name (pageKeep.ts). */
function statementsPanel(ctx: Ctx, card: Card | undefined, name: string | null, g: CardCycles, rows: CycleSummary[]): HTMLElement {
  const started = startedCycles(g), { listed, older } = splitStatements(g.statements, STATEMENTS_SHOWN), fold = olderWords(older);
  const list = (cycles: CycleSummary[]) => h("ul", { class: "cycles" }, cycles.map((r) => cycleItem(ctx, r, rows, r === g.current, name)));
  const whose = () => (name ? h("span", { class: "unseen" }, ` of ${name}`) : null);
  return h("section", { class: "panel statements" },
    h("div", { class: "card-head" }, h("h2", null, "Statements"), name ? h("span", { class: "muted" }, name) : null),
    started.length ? list([...(g.current ? [g.current] : []), ...listed]) : null,
    older.length ? h("details", { class: "disclosure show-all", dataset: { keep: `Older statements of ${name ?? "the card"}` } },
      h("summary", { class: fold.tone ? `tone-${fold.tone}` : undefined }, h("span", { class: "when-closed" }, fold.show), h("span", { class: "when-open" }, fold.hide), whose()),
      h("div", { class: "disclosure-body" }, list(older))) : null,
    g.upcoming.length ? h("p", { class: "muted" },
      `Not started yet: ${g.upcoming.map((r) => `${cycleLabel(r.billing_cycle)} (from ${shortDate(r.cycle_start_date)})`).join(", ")}.`) : null,
    started.length ? breakdown(started, card?.reward_unit === "POINTS", name, whose()) : null);
}

/** One cycle: when it was, where it stands, the figure that matters, what is behind that and, apart from it all, the action. */
function cycleItem(ctx: Ctx, r: CycleSummary, all: CycleSummary[], isCurrent: boolean, card: string | null): HTMLLIElement {
  const st = cycleStatusLabel(r), tone = cycleTone(r), { lead, dates, rest } = rowFacts(cycleFacts(r, isCurrent));
  const dateText = (f: Fact) => (tone === "late" && f.label === "Due date" ? `Overdue since ${f.value}` : `${f.label} ${f.value}`);
  return h("li", { class: `cycle tone-${tone}` },
    h("div", { class: "cycle-when" },
      h("strong", null, cycleLabel(r.billing_cycle)),
      isCurrent ? h("span", { class: "tag" }, "Current cycle") : null,
      h("div", { class: "muted" }, `${shortDate(r.cycle_start_date, false)} – ${shortDate(r.cycle_end_date)}`)),
    h("div", { class: "cycle-state" }, badge(st.text, st.kind), dates.length ? h("div", { class: "cycle-dates" }, dates.map((f) => h("span", null, dateText(f)))) : null),
    h("dl", { class: "cycle-lead" }, fact(lead)),
    rest.length ? h("dl", { class: "cycle-more" }, rest.map(fact)) : null,
    !isCurrent && canMarkCleared(r) ? clearButton(ctx, r, all, card) : null);
}

const fact = (f: Fact): HTMLElement => h("div", { class: `fact${f.cls ? ` ${f.cls}` : ""}` }, h("dt", null, f.label), h("dd", null, f.value));

function clearButton(ctx: Ctx, r: CycleSummary, all: CycleSummary[], card: string | null): HTMLElement {
  const label = cycleLabel(r.billing_cycle);
  return h("div", { class: "cycle-act" }, h("button", { type: "button", class: "btn sm", "aria-label": `Mark cleared: ${label}${card ? `, ${card}` : ""}`, onclick: (e: Event) => {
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

function breakdown(rows: CycleSummary[], points: boolean, name: string | null, whose: HTMLElement | null): HTMLElement {
  return h("details", { class: "disclosure" }, h("summary", null, "Statement details", whose), h("div", { class: "disclosure-body" }, table<CycleSummary>(`Statement details${name ? ` of ${name}` : ""}`, [
    { head: "Cycle", cell: (r) => cycleLabel(r.billing_cycle) },
    { head: "Opening", cls: "num", cell: (r) => formatPaise(r.opening_balance_paise) },
    { head: "Purchases", cls: "num", cell: (r) => formatPaise(r.purchases_paise) },
    { head: "EMI instalments", cls: "num", cell: (r) => formatPaise(r.emi_installments_paise) },
    { head: "Refunds", cls: "num", cell: (r) => formatPaise(r.refunds_paise) },
    { head: "Fees", cls: "num", cell: (r) => formatPaise(r.fees_paise) },
    { head: "Payments received", cls: "num", cell: (r) => formatPaise(r.payments_paise) },
    { head: "Closing", cls: "num", cell: (r) => h("strong", null, balanceCell(r.closing_balance_paise)) },
    { head: points ? "Points (net)" : "Cashback (net)", cls: "num", cell: (r) => (points ? String(r.net_reward_units) : formatPaise(r.net_rewards_paise)) },
  ], rows)));
}

function balanceCell(paise: number): HTMLElement {
  const b = balanceView(paise);
  return h("div", null, b.amount, b.surplus ? h("div", { class: "surplus" }, "Credit surplus") : null);
}

function emiSection(rows: EmiRow[], nameOf: (cardId: string) => string): HTMLElement {
  const upcoming = rows.filter((r) => !r.is_posted).length;
  return h("section", { class: "panel compact" }, disclosure(`EMI instalments (${rows.length - upcoming} billed, ${upcoming} upcoming)`, rows.length
    ? table<EmiRow>("EMI instalments", [
      { head: "Card", cell: (r) => nameOf(r.card_id) },
      { head: "Instalment", cell: (r) => `${r.installment_no} of ${r.tenure_months}` },
      { head: "Cycle", cell: (r) => cycleLabel(r.billing_cycle) },
      { head: "Amount", cls: "num", cell: (r) => formatPaise(r.monthly_installment_paise) },
      { head: "Principal left", cls: "num", cell: (r) => formatPaise(r.remaining_principal_paise) },
      { head: "Status", cell: (r) => (r.is_posted ? badge("Billed", "ok") : badge(`Bills ${shortDate(r.posts_on)}`, "open")) },
    ], rows)
    : h("p", { class: "muted" }, "No EMI conversions yet.")));
}
