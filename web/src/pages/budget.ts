import { checkBudgetAlerts, type Held, type NotifyState, peekBudgetAlerts, setBudgetNotify, writeOptIn } from "../budgetAlerts";
import { draftReview, questions, rebased } from "../budgetBaseline";
import { buttonStates, deleteDraft, draftSession, keepDraft, saveDraft } from "../budgetDraft";
import { notifyNote, notifyToggle } from "../budgetNotifyView";
import {
  ADVICE_NOTE, TARGET_NOTE, BUDGET_TITLE, CALENDAR_NOTE, DELETE_DRAFT, draftBadge, draftStatusText, FROM_HINT, FUTURE_ROWS_NOTE,
  NOTIFY_NOT_SAVED, PLOT_BUDGET, reviewText, SAVE_DRAFT, STORAGE_BLOCKED_NOTE, toHint, WINDOW_HINT,
} from "../budgetText";
import {
  type BudgetActions, budgetQuery, budgetView, categoryDetail, createLatest, DETAIL_TITLE, detailTone, type Draft, fromAmount, parseTarget, reviewNote,
  targetProblem, type TargetProblem, toExample, withAnswer, withCategory, withMonth, withRaisedTarget, withSuggested,
} from "../budgetView";
import { loadError } from "../errorView";
import { ParseError } from "../money";
import { keepArrowStep, keepListWhole } from "../selectKeys";
import { bone, pageFrame, skeleton } from "../skeleton";
import type { Ctx } from "../state";
import type { BudgetPlan } from "../types";
import { h, openSlip, select, slideRoom, textInput, toastInTurn as toast } from "../ui";

/** The choices of this visit, per profile: kept while moving between tabs, gone after a reload unless saved as a draft. */
const drafts = new Map<string, Draft>();

/** A box with its label and, under it, one place for either a hint or what is wrong. The place keeps its height, so nothing
 *  below moves when the words change: a button must not slip away from under a click that ends the typing. */
function targetBox(label: string, control: HTMLElement, id: string, hint: string) {
  const words = h("small", { class: "hint", id: `${id}-hint` }, hint), wrong = h("small", { class: "field-error", id: `${id}-error`, role: "alert", hidden: true });
  control.id = id;
  control.setAttribute("aria-describedby", `${id}-hint ${id}-error`);
  return {
    el: h("div", { class: "field" }, h("label", { class: "lbl", for: id }, label), control, h("div", { class: "budget-slot" }, words, wrong)),
    /** `error` marks the box; without one the hint shows, `strong` when it asks for something. */
    say(text: string, error: string | null, strong = false): void {
      words.textContent = text;
      words.hidden = !!error;
      words.classList.toggle("budget-ask", strong);
      if (wrong.textContent !== (error ?? "")) wrong.textContent = error ?? ""; // the same words are not read out again
      wrong.hidden = !error;
      if (error) control.setAttribute("aria-invalid", "true"); else control.removeAttribute("aria-invalid");
    },
  };
}

const head = (): HTMLElement => h("div", null, h("h1", null, BUDGET_TITLE), h("p", { class: "muted" }, ADVICE_NOTE), h("p", { class: "muted" }, CALENDAR_NOTE),
      h("p", { class: "muted" }, FUTURE_ROWS_NOTE));

/** What stands where the plan will be, until it comes. */
const planFrame = (): HTMLElement => h("div", { class: "stack" },
  h("section", { class: "panel budget-summary" }, h("div", { class: "budget-callout" }, h("h2", null, bone<HTMLElement>(h, "How a typical month compares"))), skeleton<HTMLElement>(h, 1)),
  h("section", { class: "panel" }, skeleton<HTMLElement>(h, 3)));

/** The boxes of the target, with what each asks for. */
const targetBoxes = (min: HTMLInputElement, max: HTMLInputElement, months: HTMLSelectElement) => ({
  from: targetBox("Monthly target from ₹", min, "budget-from", FROM_HINT), to: targetBox("to ₹ (optional)", max, "budget-to", toHint(null)), window: targetBox("Based on", months, "budget-window", WINDOW_HINT),
});
const WINDOWS: [string, string][] = [["3", "Last 3 months"], ["6", "Last 6 months"]];

/** The page draws itself before its plan is there, so this is seen only while the app opens on it. */
export function budgetFrame(): HTMLElement {
  const boxes = targetBoxes(textInput("", ""), textInput("", ""), select("", WINDOWS, "3")), button = (text: string, cls = ""): HTMLElement => h("button", { type: "button", class: `btn${cls}`, disabled: true }, text);
  return pageFrame<HTMLElement>(h, "budget-page", head(),
    h("section", { class: "panel budget-target", inert: true }, h("div", { class: "row between wrap" }, h("h2", null, "Your target")), h("div", { class: "budget-boxes" }, boxes.from.el, boxes.to.el, boxes.window.el),
      h("div", { class: "budget-plot" }, button(DELETE_DRAFT, " budget-delete"), button(SAVE_DRAFT), button(PLOT_BUDGET, " primary"))),
    h("section", { class: "panel compact" }, bone<HTMLElement>(h, "Notify me  Save a draft first.")), h("div", { class: "budget-results" }, planFrame()));
}

/** Read-only advice. The only request made from here is the plan itself. */
export async function renderBudget(ctx: Ctx): Promise<HTMLElement> {
  const uid = ctx.user.user_id;
  const session = draftSession(uid, drafts);
  let draft = session.open();
  let plan: BudgetPlan | null = null;
  const latest = createLatest();
  const root = h("div", { class: "stack budget-page layered" });
  keepArrowStep(root);
  keepListWhole(root, ".budget-categories select");
  const results = h("div", { class: "budget-results", tabIndex: -1 }, planFrame());
  let settle = (): void => undefined;
  ctx.later(new Promise<void>((done) => { settle = done; })); // the plan, or why there is none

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
    const how = (): HTMLDetailsElement | null => results.querySelector("details"), open = how()?.open;
    results.replaceChildren(budgetView<HTMLElement>(h, plan, draft, on));
    if (open) how()!.open = true; // as the user left it
    focusOn(key);
  };
  const load = (): void => {
    results.setAttribute("aria-busy", "true");
    const settled = () => { results.removeAttribute("aria-busy"); settle(); };
    void latest(() => ctx.read("plan", budgetQuery(draft)), (p) => { plan = p; settled(); draw(); syncDraft(); void syncNotify(); },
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
  const max = textInput("budget_max", draft.max, { inputmode: "decimal" });
  const windowSel = select("budget_months", WINDOWS, String(draft.months));
  const { from: fromBox, to: toBox, window: windowBox } = targetBoxes(min, max, windowSel);
  let problem: TargetProblem | null = null;
  /** The lines under the boxes. "to" goes by what "from" holds now: its hint, and its example while it is empty. */
  const showProblem = (wrong: TargetProblem | null): void => {
    problem = wrong;
    const low = fromAmount(min.value);
    fromBox.say(wrong?.hint ?? FROM_HINT, wrong?.from ?? null, !!wrong?.hint);
    toBox.say(toHint(low), wrong?.to ?? null);
    max.placeholder = toExample(low);
  };
  /** The target in the two boxes; undefined, with the reason shown under them, when they cannot be read. */
  const readTarget = (): Draft["target"] | undefined => {
    showProblem(targetProblem(min.value, max.value));
    try { return parseTarget(min.value, max.value); } catch (e) { if (!(e instanceof ParseError)) throw e; return undefined; }
  };
  /** While typing: what is plainly wrong is said at once, and what was wrong is taken back as soon as it is right. */
  const typing = (): void => {
    const found = targetProblem(min.value, max.value);
    showProblem(found && (found.now || problem) ? found : null);
  };
  const plot = (): void => {
    const target = readTarget();
    if (target !== undefined) change({ ...draft, min: min.value, max: max.value, target, months: windowSel.value === "6" ? 6 : 3 });
  };
  for (const el of [min, max, windowSel]) el.addEventListener("change", plot);
  // a disabled button swallows the click that would have ended the typing, so the buttons follow every keystroke
  for (const el of [min, max]) el.addEventListener("input", () => syncDraft());
  for (const el of [min, max]) el.addEventListener("input", typing);

  // --- the saved draft: written only by Save draft, removed only by Delete draft (and with the profile)
  const targetNote = h("p", { class: "muted", hidden: true }, TARGET_NOTE);
  const draftNote = h("p", { class: "muted", hidden: true });
  const review = slideRoom({ role: "status" });
  const badge = h("span", { class: "badge tone-badge" });
  let reviewing = "";
  const plotButton = h("button", { type: "button", class: "btn primary", disabled: true, onclick: plot }, PLOT_BUDGET);
  const save = h("button", { type: "button", class: "btn budget-save", disabled: true, onclick: () => {
    // boxes that cannot be read hold something other than the target last plotted: save nothing
    if (!plan || readTarget() === undefined) return;
    draft = rebased(draft, plan);
    saveDraft(session, draft, plan.current_month.month, { toast });
    syncDraft();
    void syncNotify(); // the saved target is what is watched
    if (save.disabled) panel.focus({ preventScroll: true }); // nothing left to save: the focus must not be lost
  } }, SAVE_DRAFT);
  const remove = h("button", { type: "button", class: "btn budget-delete", disabled: true, onclick: () => deleteDraft(session, { toast, reset: (fresh) => {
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
    const { text, tone } = draftBadge(stored.status, can.save, targetProblem(min.value, max.value) !== null);
    badge.textContent = text;
    badge.className = `badge tone-badge${tone ? ` tone-${tone}` : ""}`;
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
  const notifyStatus = slideRoom({ role: "status" });
  let showing = "";
  const held = (): Held => ({ plan, stored: session.stored() });
  /** Nothing is sent about a plan before the server has confirmed it: a page that is opened again starts with the one it had. */
  const syncNotify = async (): Promise<void> => { await ctx.confirmed(); drawNotify(await checkBudgetAlerts(uid, held)); };
  const drawNotify = (state: NotifyState): void => {
    const now = JSON.stringify(state);
    if (now === showing) return; // the same words are not read out again
    showing = now;
    const next = notifyToggle<HTMLElement>(h, state, (wanted) => {
      showing = ""; // the box was clicked: draw it from what was kept, even when that is what was there before
      void setBudgetNotify(uid, wanted, syncNotify).then((kept) => { if (!kept) toast("error", NOTIFY_NOT_SAVED, [STORAGE_BLOCKED_NOTE]); });
    });
    const box = notifySwitch.querySelector("input"), to = next.querySelector("input")!;
    if (!box) notifySwitch.replaceChildren(next);
    else { // brought up to date where it is, so it keeps the focus and its motion
      box.checked = to.checked; box.disabled = to.disabled;
      const words = notifySwitch.querySelectorAll("span");
      next.querySelectorAll("span").forEach((s, i) => { words[i]!.textContent = s.textContent; });
    }
    const note = notifyNote<HTMLElement>(h, state);
    notifyStatus.replaceChildren(...(note ? [note] : []));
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
    // the browser gives the focus back to the button; focusOn also covers a plan redrawn behind the dialog
    details: (c) => openSlip({ class: `slip budget-page${detailTone(c)}`, "aria-labelledby": DETAIL_TITLE },
      (close) => categoryDetail<HTMLElement>(h, c, plan?.merchants ?? [], close), () => focusOn(`details:${c.category}`)),
    health: () => ctx.go("health"),
  };

  const panel = h("section", { class: "panel budget-target", role: "group", "aria-label": "Target and window", tabIndex: -1 },
    h("div", { class: "row between wrap" }, h("h2", null, "Your target"), badge),
    h("div", { class: "budget-boxes" }, fromBox.el, toBox.el, windowBox.el),
    // above the lines below: one coming or going never moves a button being clicked
    h("div", { class: "budget-plot" }, remove, save, plotButton),
    targetNote, draftNote, review.el);

  syncDraft();
  readTarget(); // the boxes may open with a target above the limit, from an older draft: it is marked like one just typed
  drawNotify(peekBudgetAlerts(uid, held()).state); // there is nothing to send before the plan arrives
  load();
  root.append(
    head(),
    panel,
    h("section", { class: "panel compact", "aria-label": "Budget notifications" }, notifySwitch, notifyStatus.el),
    results);
  return root;
}
