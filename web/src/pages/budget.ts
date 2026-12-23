import { api } from "../api";
import { ADVICE_NOTE, BUDGET_TITLE, CALENDAR_NOTE, categoryLabel } from "../budgetText";
import {
  type BudgetActions, budgetQuery, budgetView, categoryDetail, createLatest, type Draft, newDraft, parseTarget, withCategory, withMonth,
  withRaisedTarget, withSuggested, withTier,
} from "../budgetView";
import { loadError } from "../errorView";
import { ParseError } from "../money";
import type { Ctx } from "../state";
import type { BudgetPlan } from "../types";
import { field, h, openModal, select, textInput } from "../ui";

/** The drafts of this visit, per profile: kept while moving between tabs, gone after a reload, never stored. */
const drafts = new Map<string, Draft>();

/** Read-only advice. The only request made from here is the plan itself. */
export async function renderBudget(ctx: Ctx): Promise<HTMLElement> {
  const uid = ctx.user.user_id;
  let draft = drafts.get(uid) ?? newDraft();
  let plan: BudgetPlan | null = null;
  const latest = createLatest();
  const results = h("div", { class: "budget-results", tabIndex: -1 }, h("p", { class: "muted" }, "Loading…"));

  const focusOn = (key: string | undefined): void => {
    if (key) (results.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`) ?? results).focus({ preventScroll: true });
  };
  /** Redraws the answer, with the focus back on the control that had it. */
  const draw = (): void => {
    if (!plan) return;
    const active = document.activeElement as HTMLElement | null;
    const key = active && results.contains(active) ? active.dataset.key : undefined;
    results.replaceChildren(budgetView<HTMLElement>(h, plan, draft, on));
    focusOn(key);
  };
  const load = (): void => {
    results.setAttribute("aria-busy", "true");
    const settled = () => results.removeAttribute("aria-busy");
    void latest(() => api.budgetPlan(uid, budgetQuery(draft)), (p) => { plan = p; settled(); draw(); },
      (e) => { settled(); results.replaceChildren(loadError<HTMLElement>(h, "The budget plan", e, load)); });
  };
  const change = (next: Draft, reload = true): void => {
    draft = next;
    drafts.set(uid, next);
    if (reload) load(); else draw();
  };

  // --- target and window. Not a <form>: these are choices to look at, not edits that could be lost.
  const min = textInput("budget_min", draft.min, { inputmode: "decimal", placeholder: "e.g. 40000" });
  const max = textInput("budget_max", draft.max, { inputmode: "decimal", placeholder: "e.g. 45000" });
  const windowSel = select("budget_months", [["3", "Last 3 months"], ["6", "Last 6 months"]], String(draft.months));
  const problem = h("small", { class: "field-error", id: "budget-target-error", role: "alert", hidden: true });
  for (const el of [min, max]) el.setAttribute("aria-describedby", problem.id);
  const plot = (): void => {
    let target: Draft["target"] = null, wrong: string | null = null;
    try { target = parseTarget(min.value, max.value); } catch (e) { if (!(e instanceof ParseError)) throw e; wrong = e.message; }
    problem.textContent = wrong ?? "";
    problem.hidden = !wrong;
    for (const el of [min, max]) if (wrong) el.setAttribute("aria-invalid", "true"); else el.removeAttribute("aria-invalid");
    if (!wrong) change({ ...draft, min: min.value, max: max.value, target, months: windowSel.value === "6" ? 6 : 3 });
  };
  for (const el of [min, max, windowSel]) el.addEventListener("change", plot);

  const on: BudgetActions = {
    tier: (category, tier) => change(withTier(draft, category, tier)),
    applySuggested: () => change(withSuggested(draft, plan?.categories ?? [])),
    move: (merchant, category) => change(withCategory(draft, merchant, category)),
    month: (month, include) => change(withMonth(draft, month, include)),
    raise: (paise) => { change(withRaisedTarget(draft, paise)); min.value = draft.min; max.value = draft.max; },
    toggle: (list) => change({ ...draft, open: { ...draft.open, [list]: !draft.open[list] } }, false),
    details: (c) => {
      openModal(categoryLabel(c.category), () => categoryDetail<HTMLElement>(h, c, plan?.merchants ?? []));
      // the browser gives the focus back to the button; this also covers a plan redrawn behind the dialog
      [...document.querySelectorAll("dialog[open]")].pop()?.addEventListener("close", () => focusOn(`details:${c.category}`));
    },
    health: () => ctx.go("health"),
  };

  load();
  return h("div", { class: "stack budget-page" },
    h("div", null, h("h1", null, BUDGET_TITLE), h("p", { class: "muted" }, ADVICE_NOTE), h("p", { class: "muted" }, CALENDAR_NOTE)),
    h("section", { class: "panel", role: "group", "aria-label": "Target and window" },
      h("div", { class: "form grid2" }, field("Monthly target from ₹", min), field("to ₹", max), field("Based on", windowSel),
        h("div", { class: "row end budget-plot" }, h("button", { type: "button", class: "btn primary", onclick: plot }, "Plot budget"))),
      problem),
    results);
}
