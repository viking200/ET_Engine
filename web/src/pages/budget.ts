import { api } from "../api";
import { checkBudgetAlerts, type Held, type NotifyState, peekBudgetAlerts, setBudgetNotify, writeOptIn } from "../budgetAlerts";
import { draftReview, questions, rebased } from "../budgetBaseline";
import { buttonStates, deleteDraft, draftSession, keepDraft, saveDraft } from "../budgetDraft";
import { notifyNote, notifyToggle } from "../budgetNotifyView";
import {
  ADVICE_NOTE, TARGET_NOTE, BUDGET_TITLE, CALENDAR_NOTE, categoryLabel, DELETE_DRAFT, draftStatusText, FUTURE_ROWS_NOTE, NOTIFY_NOT_SAVED,
  PLOT_BUDGET, reviewText, SAVE_DRAFT, STORAGE_BLOCKED_NOTE,
} from "../budgetText";
import {
  type BudgetActions, budgetQuery, budgetView, categoryDetail, createLatest, type Draft, parseTarget, reviewNote, TargetHint, withAnswer,
  withCategory, withMonth, withRaisedTarget, withSuggested,
} from "../budgetView";
import { loadError } from "../errorView";
import { ParseError } from "../money";
import type { Ctx } from "../state";
import type { BudgetPlan } from "../types";
import { field, h, openModal, select, textInput, toast } from "../ui";

/** The choices of this visit, per profile: kept while moving between tabs, gone after a reload unless saved as a draft. */
const drafts = new Map<string, Draft>();

/** Read-only advice. The only request made from here is the plan itself. */
export async function renderBudget(ctx: Ctx): Promise<HTMLElement> {
  const uid = ctx.user.user_id;
  const session = draftSession(uid, drafts);
  let draft = session.open();
  let plan: BudgetPlan | null = null;
  const latest = createLatest();
  const results = h("div", { class: "budget-results", tabIndex: -1 }, h("p", { class: "muted" }, "Loading…"));

  const focusOn = (key: string | undefined): void => {
    if (!key) return;
    const control = (k: string) => results.querySelector<HTMLElement>(`[data-key="${CSS.escape(k)}"]`);
    // a priority just confirmed has lost its Confirm button: on to the choice beside it
    (control(key) ?? control(key.replace(/^confirm:/, "tier:")) ?? results).focus({ preventScroll: true });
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
    void latest(() => api.budgetPlan(uid, budgetQuery(draft)), (p) => { plan = p; settled(); draw(); syncDraft(); void syncNotify(); },
      (e) => { settled(); results.replaceChildren(loadError<HTMLElement>(h, "The budget plan", e, load)); });
  };
  const change = (wanted: Draft, reload = true): void => {
    const next = plan ? rebased(wanted, plan) : wanted;
    draft = next;
    session.keep(next);
    syncDraft();
    if (reload) load(); else draw();
  };

  // --- target and window. Not a <form>: these are choices to look at, not edits that could be lost.
  const min = textInput("budget_min", draft.min, { inputmode: "decimal", placeholder: "e.g. 40000" });
  const max = textInput("budget_max", draft.max, { inputmode: "decimal", placeholder: "e.g. 45000" });
  const windowSel = select("budget_months", [["3", "Last 3 months"], ["6", "Last 6 months"]], String(draft.months));
  const problem = h("small", { class: "field-error", id: "budget-target-error", role: "alert", hidden: true });
  for (const el of [min, max]) el.setAttribute("aria-describedby", problem.id);
  /** The line under the boxes: an error marks them; a hint only says what is still missing. */
  const showProblem = (wrong: string | null, hint = false): void => {
    problem.textContent = wrong ?? "";
    problem.hidden = !wrong;
    problem.className = hint ? "muted" : "field-error";
    for (const el of [min, max]) if (wrong && !hint) el.setAttribute("aria-invalid", "true"); else el.removeAttribute("aria-invalid");
  };
  /** The target in the two boxes; undefined, with the reason shown under them, when they cannot be read. */
  const readTarget = (): Draft["target"] | undefined => {
    let target: Draft["target"];
    try { target = parseTarget(min.value, max.value); } catch (e) { if (!(e instanceof ParseError)) throw e; showProblem(e.message, e instanceof TargetHint); return undefined; }
    showProblem(null);
    return target;
  };
  const plot = (): void => {
    const target = readTarget();
    if (target !== undefined) change({ ...draft, min: min.value, max: max.value, target, months: windowSel.value === "6" ? 6 : 3 });
  };
  for (const el of [min, max, windowSel]) el.addEventListener("change", plot);
  // a disabled button swallows the click that would have ended the typing, so the buttons follow every keystroke
  for (const el of [min, max]) el.addEventListener("input", () => syncDraft());

  // --- the saved draft: written only by Save draft, removed only by Delete draft (and with the profile)
  const targetNote = h("p", { class: "muted", hidden: true }, TARGET_NOTE);
  const draftNote = h("p", { class: "muted", hidden: true });
  const review = h("div", { role: "status" });
  let reviewing = "";
  const plotButton = h("button", { type: "button", class: "btn primary", disabled: true, onclick: plot }, PLOT_BUDGET);
  const save = h("button", { type: "button", class: "btn", disabled: true, onclick: () => {
    // boxes that cannot be read hold something other than the target last plotted: save nothing
    if (!plan || readTarget() === undefined) return;
    draft = rebased(draft, plan);
    saveDraft(session, draft, plan.current_month.month, { toast });
    syncDraft();
    void syncNotify(); // the saved target is what is watched
    if (save.disabled) panel.focus({ preventScroll: true }); // nothing left to save: the focus must not be lost
  } }, SAVE_DRAFT);
  const remove = h("button", { type: "button", class: "btn", disabled: true, onclick: () => deleteDraft(session, { toast, reset: (fresh) => {
    min.value = fresh.min; max.value = fresh.max; windowSel.value = String(fresh.months);
    showProblem(null);
    change(fresh);
    writeOptIn(uid, false); // back to the defaults: a later draft does not turn it on by itself
    void syncNotify();
    panel.focus({ preventScroll: true }); // the button just pressed is now disabled
  } }) }, DELETE_DRAFT);
  /** Buttons and notes as the boxes, the priorities and the saved draft stand now. */
  const syncDraft = (): void => {
    const stored = session.stored(), line = draftStatusText(stored.status);
    const can = buttonStates(min.value, max.value, draft.tiers, stored, !!plan);
    save.disabled = !can.save;
    remove.disabled = !can.remove;
    plotButton.disabled = !can.plot;
    targetNote.hidden = !can.noTarget;
    draftNote.textContent = line ?? "";
    draftNote.hidden = !line;
    // redrawn only when it says something else: this runs on every keystroke, and each redraw is read out
    const due = plan && stored.status === "saved" ? draftReview(stored.saved, plan) : null, says = due ? reviewText(due) : "";
    if (says !== reviewing) review.replaceChildren(...(due ? [reviewNote<HTMLElement>(h, due, keepAsIs)] : []));
    reviewing = says;
  };
  const keepAsIs = (): void => {
    if (plan) keepDraft(session, plan, { toast });
    syncDraft();
    if (!reviewing) panel.focus({ preventScroll: true }); // the button just pressed is gone
  };

  // --- Notify me: about the saved target (budgetAlerts.ts). Permission is asked for only when the switch is clicked.
  const notifySwitch = h("div", null);
  const notifyStatus = h("div", { role: "status" });
  let showing = "";
  const held = (): Held => ({ plan, stored: session.stored() });
  const syncNotify = async (): Promise<void> => drawNotify(await checkBudgetAlerts(uid, held));
  const drawNotify = (state: NotifyState): void => {
    const now = JSON.stringify(state);
    if (now === showing) return; // the same words are not read out again
    showing = now;
    const focused = notifySwitch.contains(document.activeElement);
    notifySwitch.replaceChildren(notifyToggle<HTMLElement>(h, state, (wanted) => {
      showing = ""; // the box was clicked: draw it from what was kept, even when that is what was there before
      void setBudgetNotify(uid, wanted, syncNotify).then((kept) => { if (!kept) toast("error", NOTIFY_NOT_SAVED, [STORAGE_BLOCKED_NOTE]); });
    }));
    const note = notifyNote<HTMLElement>(h, state);
    notifyStatus.replaceChildren(...(note ? [note] : []));
    if (focused) notifySwitch.querySelector("input")?.focus({ preventScroll: true });
  };

  const on: BudgetActions = {
    tier: (category, tier) => { if (plan) change(withAnswer(draft, plan, category, tier)); },
    // a category with an open question gets the user's own answer, never the general suggestion
    applySuggested: () => {
      if (!plan) return;
      const asked = questions(draft, plan);
      change(withSuggested(draft, plan.categories.filter((c) => !asked.has(c.category))));
    },
    move: (merchant, category) => change(withCategory(draft, merchant, category)),
    month: (month, include) => change(withMonth(draft, month, include)),
    raise: (paise) => { change(withRaisedTarget(draft, paise)); min.value = draft.min; max.value = draft.max; showProblem(null); syncDraft(); },
    toggle: (list) => change({ ...draft, open: { ...draft.open, [list]: !draft.open[list] } }, false),
    details: (c) => {
      openModal(categoryLabel(c.category), () => categoryDetail<HTMLElement>(h, c, plan?.merchants ?? []));
      // the browser gives the focus back to the button; this also covers a plan redrawn behind the dialog
      [...document.querySelectorAll("dialog[open]")].pop()?.addEventListener("close", () => focusOn(`details:${c.category}`));
    },
    health: () => ctx.go("health"),
  };

  const panel = h("section", { class: "panel", role: "group", "aria-label": "Target and window", tabIndex: -1 },
    h("div", { class: "form grid2" }, field("Monthly target from ₹", min), field("to ₹ (optional)", max), field("Based on", windowSel),
      // beside Plot budget, above the lines below: one coming or going never moves a button being clicked
      h("div", { class: "row end wrap budget-plot" }, remove, save, plotButton)),
    problem, targetNote, draftNote, review);

  syncDraft();
  readTarget(); // the boxes may open with a target above the limit, from an older draft: it is marked like one just typed
  drawNotify(peekBudgetAlerts(uid, held()).state); // there is nothing to send before the plan arrives
  load();
  return h("div", { class: "stack budget-page" },
    h("div", null, h("h1", null, BUDGET_TITLE), h("p", { class: "muted" }, ADVICE_NOTE), h("p", { class: "muted" }, CALENDAR_NOTE),
      h("p", { class: "muted" }, FUTURE_ROWS_NOTE)),
    panel,
    h("section", { class: "panel compact", "aria-label": "Budget notifications" }, notifySwitch, notifyStatus),
    results);
}
