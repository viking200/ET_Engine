import { done, lintToast, type ToastNote } from "../actionToast";
import { ApiError, api } from "../api";
import { type ComboOption, displayCase, ruleTargetOptions } from "../combo";
import { loadError } from "../errorView";
import { healthCard } from "../healthCard";
import { setupChecks } from "../healthWarnings";
import { mccChoices, mccDraft, type MccDraft, mccSuggestions, merchantsSharingMcc, pickMcc, toggleMultiple, undoMccClear } from "../mcc";
import {
  asksText, categoryToMake, changedEntry, MATCH_KINDS, merchantBody, type MerchantBox, type MerchantEntry, merchantNotes, merchantProblems, type MerchantSubject, type MerchantValues,
  merchantValues, type NamedPurchases, ofEntry, sameName, saveNotice, TEXT_LABEL,
} from "../merchantMap";
import { ruleNameSuggestions } from "../ruleNames";
import { keepArrowStep } from "../selectKeys";
import {
  BASE_RULE_NAME, cardBody, type CardBox, cardNotes, cardProblems, type CardValues, cardValues, createAttempt, createTyping, emiLine, exampleFor, EXCLUDE_BY, FEE_KINDS,
  type FeeKind, firstToFix, isChanged, isSaid, NO_RATE, type Note, type Problem, type Problems, RULE_KINDS, RULE_ORDER, ruleBody, type RuleBox, type RuleKind, ruleNotes, ruleProblems,
  type RuleValues, ruleValues, type SaveState, saveState, START_NOTE, targetOf, WINDOWS,
} from "../setupForm";
import {
  activeCount, CARD_COLUMNS, cardList, columns, coveragePanel, type DeleteCopy, deleteCardCopy, deleteRuleCopy, deleteView, isBaseCheckOf, MERCHANT_COLUMNS, MERCHANT_FACTS, merchantList, NO_BASE_CHECK,
  removeMerchantCopy, RULE_COLUMNS, ruleList, RULES_OPEN, setupCoverage, type Suggestion,
} from "../setupView";
import { pageFrame, skeleton } from "../skeleton";
import type { Ctx, FrameCtx } from "../state";
import type { CapWindowType, Card, DeleteResult, KnownMerchant, MatchKind, MatchType, Rule, RunPayload } from "../types";
import { busy, check, combobox, empty, h, kebab, openSlip, select, slideRoom, textInput, toast, toastError } from "../ui";

// --- a form in a dialog ------------------------------------------------------------------------------------------------
/** A box with one place under it for a hint, a remark or what is wrong. The place keeps its height, so nothing below moves
 *  while someone types. */
interface Box<K extends string> {
  key: K; el: HTMLElement; input: HTMLInputElement | HTMLSelectElement;
  /** What the line beside the buttons calls it. */
  name: string;
  rename(label: string): void;
  say(note: Note, problem: Problem | null): void;
}

function box<K extends string>(key: K, label: string, input: HTMLInputElement | HTMLSelectElement,
  o: { name?: string; control?: HTMLElement; /** One of several that are chosen between: `control` holds them all. */ group?: boolean; beside?: HTMLElement; undo?: () => void } = {}): Box<K> {
  const id = `setup-${key}`, caption = h(o.group ? "span" : "label", { class: "lbl", id: `${id}-label`, for: o.group ? undefined : id }, label);
  const words = h("small", { class: "hint", id: `${id}-hint` }), bad = h("small", { class: "field-error", id: `${id}-error`, role: "alert", hidden: true });
  input.id = id;
  const told = o.group ? o.control! : input;
  told.setAttribute("aria-describedby", `${id}-hint ${id}-error`);
  if (o.group) told.setAttribute("aria-labelledby", `${id}-label`);
  let said = "", example = "";
  return {
    key, input, name: o.name ?? label,
    el: h("div", { class: "field" }, h("div", { class: "setup-label" }, caption, o.beside), o.control ?? input, h("div", { class: "setup-slot" }, words, bad)),
    rename(text) { caption.textContent = this.name = text; },
    say(note, problem) {
      if (bad.textContent !== (problem?.text ?? "")) bad.textContent = problem?.text ?? ""; // the same words are not read out again
      bad.hidden = !problem;
      words.hidden = !!problem;
      if (problem) told.setAttribute("aria-invalid", "true"); else told.removeAttribute("aria-invalid");
      if (input instanceof HTMLInputElement) { example = input.placeholder || example; input.placeholder = exampleFor(example, problem); }
      const now = JSON.stringify(note);
      if (now === said) return;
      said = now;
      words.className = `hint${note.tone ? ` tone-${note.tone}` : ""}`;
      words.replaceChildren(note.text, ...(note.undo ? [" ", h("button", { type: "button", class: "setup-inline", onclick: o.undo }, "Undo")] : []));
    },
  };
}

interface SetupForm<K extends string> {
  tag: string; title: string; tone: "spend" | "reward"; save: string;
  boxes: Box<K>[]; fields: HTMLElement[];
  /** What is asked right above the buttons: it stays in view with them. */
  last?: HTMLElement;
  /** Shows and hides what the choices ask for; runs before every look. `typing`: someone is in the middle of a word. */
  arrange(typing: boolean): void;
  /** `changed`: whether saving would change what is stored; null for something new. */
  look(typing: boolean): { problems: Problems<K>; notes: Record<K, Note>; changed: boolean | null };
  /** Sends it, and returns what is left to do once the dialog has closed. */
  send(): Promise<() => Promise<void>>;
  /** The box to start in. Left out: the title, so that no list opens and no keyboard comes up by itself. */
  first?: K;
  /** The id of what is read out with the title as the form opens, where that must not be missed. */
  notice?: string;
}

/** A form in a dialog: the title and the buttons stay, and what is between them scrolls. Save can be pressed when nothing is
 *  wrong; the line beside it says what is, and goes there. A click next to the dialog does not close it. */
function openForm<K extends string>(make: (sync: () => void, attempt: ReturnType<typeof createAttempt<K>>) => SetupForm<K>): void {
  let sync = (): void => {}, closed = (): void => {};
  const attempt = createAttempt<K>(), f = make(() => sync(), attempt), gone = new Promise<void>((resolve) => { closed = resolve; });
  openSlip({ class: `slip setup-page setup-sheet layered tone-${f.tone}`, "aria-labelledby": "setup-title", "aria-describedby": f.notice }, (close) => {
    const title = h("h3", { id: "setup-title", tabIndex: -1 }, f.title), state = h("p", { class: "setup-state", role: "status" });
    const save = h("button", { type: "submit", class: "btn primary" }, f.save);
    const form = h("form", { class: "setup-form", autocomplete: "off", noValidate: true },
      h("div", { class: "slip-head" }, h("div", { class: "slip-title" }, h("span", { class: "badge tone-badge" }, f.tag), title),
        h("button", { type: "button", class: "btn ghost slip-close", "aria-label": "Close", onclick: close }, "×")),
      h("div", { class: "setup-fields" }, f.fields), f.last ?? null,
      h("div", { class: "setup-foot" }, state, h("div", { class: "setup-buttons" }, h("button", { type: "button", class: "btn slip-cancel", onclick: close }, "Cancel"), save)));
    /** To the box the line names first, with everything that is wrong said. */
    const goTo = (): void => {
      attempt.leave(...f.boxes.map((b) => b.key));
      sync();
      const { problems } = f.look(false), first = firstToFix(f.boxes, (b) => problems[b.key]);
      if (!first) return;
      const folded = first.input.closest("details");
      if (folded) folded.open = true;
      // a box in a section that was closed takes the focus only once that has been drawn: some frames later, how many varies
      let tries = 30;
      const reach = (): void => { first.input.focus(); if (document.activeElement !== first.input && tries-- > 0) requestAnimationFrame(reach); };
      reach();
    };
    let shown = "";
    const typing = createTyping(() => sync(), { set: (fn, ms) => setTimeout(fn, ms), clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) });
    const tell = (s: SaveState): void => {
      const now = `${s.tone}:${s.text}`;
      if (now === shown) return;
      shown = now;
      state.className = `setup-state${s.tone ? ` tone-${s.tone}` : ""}`;
      state.replaceChildren(s.ready || s.text === START_NOTE ? s.text : h("button", { type: "button", class: "setup-inline", onclick: goTo }, s.text));
    };
    sync = () => {
      f.arrange(typing.on());
      const { problems, notes, changed } = f.look(typing.on());
      for (const b of f.boxes) b.say(notes[b.key], isSaid(problems[b.key], attempt.hasLeft(b.key)) ? problems[b.key]! : null);
      const s = saveState(f.boxes.flatMap((b) => (problems[b.key] ? [{ label: b.name, problem: problems[b.key]! }] : [])), changed, typing.on(), attempt.begun());
      tell(s);
      if (!save.classList.contains("loading")) save.disabled = !s.ready;
    };
    form.addEventListener("input", (e) => { // on the way down, so before a box with a list looks at itself
      attempt.begin();
      if (e.target instanceof HTMLInputElement && e.target.type !== "checkbox" && e.target.type !== "radio") typing.typed();
    }, true);
    form.addEventListener("input", () => sync());
    form.addEventListener("change", typing.settle);
    form.addEventListener("mousedown", typing.settle, true); // a pick from a list is not typing
    form.addEventListener("keydown", (e) => { if (e.key === "Enter") typing.settle(); }, true);
    form.addEventListener("focusout", (e) => {
      if ((e.relatedTarget as Element | null)?.closest(".slip-close, .slip-cancel")) return; // on the way out: nothing to say
      const b = f.boxes.find((x) => x.input === e.target);
      if (b) attempt.leave(b.key);
      typing.settle();
    });
    // a browser can fill a box in without an event: the boxes are read again wherever someone goes next
    form.addEventListener("focusin", () => sync());
    form.querySelector(".setup-foot")!.addEventListener("pointerenter", () => sync());
    form.addEventListener("keydown", (e) => { // Enter does nothing in a browser while Save is off: say what is missing
      if (e.key !== "Enter" || e.defaultPrevented || !save.disabled || !(e.target instanceof HTMLInputElement) || e.target.type === "checkbox") return;
      e.preventDefault();
      goTo();
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      void busy(save, async () => { // the notice goes up over the page, so the dialog closes first
        const rest = await f.send();
        close();
        await gone;
        await rest();
      }).then(() => sync());
    });
    keepArrowStep(form);
    sync();
    (f.boxes.find((b) => b.key === f.first)?.input ?? title).autofocus = true;
    return form;
  }, () => { attempt.end(); closed(); }, false); // however it was closed: Cancel, ×, Escape or a save
}

/** The acknowledgement of a delete, plus why it was only switched off when history kept it. */
function reportDelete(kind: string, name: string, r: DeleteResult): [string, ToastNote | null] {
  if (r.action !== "deactivated") return [done(`${kind} “${name}”`, "deleted"), null];
  return [done(`${kind} “${name}”`, "deactivated"),
    { kind: "info", lines: ["Not deleted: it has transaction or reward history, so it was kept and switched off. You can reactivate it any time."], ms: 8000 }];
}

/** Asks before a delete. Cancel, Escape and a click next to the dialog all mean no. */
const askDelete = (copy: DeleteCopy): Promise<boolean> => new Promise((resolve) => {
  let agreed = false;
  openSlip({ class: "slip setup-page layered tone-late", role: "alertdialog", "aria-labelledby": "setup-delete-title", "aria-describedby": "setup-delete-lines" },
    (close) => deleteView<HTMLElement>(h, copy, close, () => { agreed = true; close(); }), () => resolve(agreed));
});

// --- cards ----------------------------------------------------------------------------------------
function openCard(ctx: Ctx, cards: Card[], existing: Card | null, first?: CardBox): void {
  const was = cardValues(existing), others = cards.filter((c) => c !== existing).map((c) => c.display_name);
  openForm<CardBox | "fee_kind">(() => {
    const amount = { inputmode: "decimal" }, whole = { inputmode: "numeric", required: true };
    const name = box("display_name", "Display name", textInput("display_name", was.display_name, { required: true, placeholder: "e.g. HDFC Regalia" }));
    const day = box("cycle_start_day", "Billing cycle start day", textInput("cycle_start_day", was.cycle_start_day, whole), { name: "Start day" });
    const due = box("due_days", "Due days after cycle end", textInput("due_days", was.due_days, whole), { name: "Due days" });
    const limit = box("credit_limit", "Credit limit (₹, optional)", textInput("credit_limit", was.credit_limit, { ...amount, placeholder: "e.g. 200000" }), { name: "Credit limit" });
    const feeKind = select("fee_kind", FEE_KINDS, was.fee_kind), fee = box("fee_kind", "Processing fee", feeKind);
    const flat = box("fee_flat", "Flat fee (₹)", textInput("fee_flat", was.fee_flat, { ...amount, placeholder: "e.g. 499" }), { name: "Flat fee" });
    const pct = box("fee_pct", "Fee (% of purchase)", textInput("fee_pct", was.fee_pct, { ...amount, placeholder: "e.g. 1" }), { name: "Fee" });
    const min = box("fee_min", "Minimum fee (₹, optional)", textInput("fee_min", was.fee_min, { ...amount, placeholder: "e.g. 99" }), { name: "Minimum fee" });
    const interest = box("interest_pct", "Interest (% p.a.)", textInput("interest_pct", was.interest_pct, { ...amount, placeholder: "e.g. 15" }), { name: "Interest" });
    const tenures = box("tenures", "Allowed tenures (months)", textInput("tenures", was.tenures, { placeholder: "3, 6, 9, 12" }), { name: "Tenures" });
    const active = check("is_active", was.is_active, "Active (inactive cards keep history but refuse new purchases)"), activeIn = active.querySelector("input")!;
    // the fee asked for depends on its kind: the box beside the choice, and the minimum under that
    const feeRoom = slideRoom(), minRoom = slideRoom();
    minRoom.el.classList.add("setup-right");
    const folded = h("span", { class: "muted when-closed" });
    let feeShown: FeeKind | null = null;
    const read = (): CardValues => ({
      display_name: name.input.value, cycle_start_day: day.input.value, due_days: due.input.value, credit_limit: limit.input.value, fee_kind: feeKind.value as FeeKind,
      fee_flat: flat.input.value, fee_pct: pct.input.value, fee_min: min.input.value, interest_pct: interest.input.value, tenures: tenures.input.value, is_active: activeIn.checked,
    });
    return {
      tag: "Card", title: existing ? `Edit ${existing.display_name}` : "New card", tone: "spend", save: existing ? "Save card" : "Create card",
      boxes: [name, day, due, limit, fee, flat, pct, min, interest, tenures],
      fields: [
        h("div", { class: "setup-grid" }, name.el, day.el, due.el, limit.el),
        h("details", { class: "disclosure show-all" }, h("summary", null, "EMI terms (optional)", folded),
          h("div", { class: "disclosure-body" }, h("div", { class: "setup-grid" }, fee.el, feeRoom.el, minRoom.el, interest.el, tenures.el))),
        ...(existing ? [h("div", { class: "setup-switch" }, active)] : []),
      ],
      arrange() {
        const kind = feeKind.value as FeeKind, line = emiLine(read());
        folded.textContent = line ?? "Something in here needs fixing";
        folded.classList.toggle("tone-late", line === null);
        if (kind === feeShown) return;
        feeShown = kind;
        feeRoom.replaceChildren(...(kind === "FLAT" ? [flat.el] : kind === "PERCENT" ? [pct.el] : []));
        minRoom.replaceChildren(...(kind === "PERCENT" ? [min.el] : []));
      },
      look() {
        const v = read(), problems = cardProblems(v), fine = Object.keys(problems).length === 0;
        return { problems, notes: cardNotes(v, others), changed: existing && (!fine || isChanged(cardBody(v, existing, cards), existing)) };
      },
      async send() {
        const body = cardBody(read(), existing, cards), uid = ctx.user.user_id;
        const r = existing ? await api.updateCard(uid, body) : await api.createCard(uid, body);
        return () => ctx.afterWrite(done(`Card “${body.display_name}”`, existing ? "saved" : "created"), r.pipeline, lintToast(r.lint_warnings.length));
      },
      // a new card starts in its name, except where that would bring up the keyboard of a phone
      first: first ?? (existing || !window.matchMedia("(pointer: fine)").matches ? undefined : "display_name"),
    };
  });
}

async function deleteCard(ctx: Ctx, c: Card, rules: Rule[]): Promise<void> {
  if (!(await askDelete(deleteCardCopy(c, rules)))) return;
  try {
    const r = await api.deleteCard(ctx.user.user_id, c.card_id);
    const [what, note] = reportDelete("Card", c.display_name, r);
    await ctx.afterWrite(what, r.pipeline, note);
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) toast("error", "Card not deleted — it still has reward rules", ["Delete or deactivate those rules first, or deactivate the card instead."], 10000);
    else toastError(e);
  }
}

async function toggleCard(ctx: Ctx, c: Card): Promise<void> {
  const r = await api.updateCard(ctx.user.user_id, { ...c, is_active: !c.is_active });
  await ctx.afterWrite(done(`Card “${c.display_name}”`, c.is_active ? "deactivated" : "reactivated"), r.pipeline);
}

// --- rules ----------------------------------------------------------------------------------------
interface RuleParts { cards: Card[]; rules: Rule[]; merchants: KnownMerchant[] }

/** `start`: what a new rule opened from a suggestion begins with. */
function openRule(ctx: Ctx, { cards, rules, merchants }: RuleParts, existing: Rule | null, start: Partial<RuleValues> = {}, first?: RuleBox): void {
  const was: RuleValues = { ...ruleValues(existing, cards), ...start };
  openForm<RuleBox>((sync, attempt) => {
    const changed = (): void => { attempt.begin(); sync(); }; // a pick from a list comes without an event of its own
    const amount = { inputmode: "decimal" };
    // any text is a name; the list only saves typing: six common names on an empty box, matches as you type
    const nameIn = combobox("rule_name", [], { placeholder: "e.g. Online shopping 5%", onChange: changed, suggest: (text) => ruleNameSuggestions(text).map((n) => ({ value: n, label: n })) });
    const name = box("rule_name", "Rule name", nameIn.input, { control: nameIn.el });
    const card = box("card_id", "Card", select("card_id", cards.map((c) => [c.card_id, `${c.display_name}${c.is_active ? "" : " (inactive)"}`]), was.card_id));
    const kindIn = select("kind", RULE_KINDS, was.kind), kind = box("kind", "Rule applies to", kindIn);
    const exclIn = select("excl_by", EXCLUDE_BY, was.excl_by), excl = box("excl_by", "Exclude", exclIn);
    // the merchants / categories already in use are listed as soon as the box is focused; a new name can be typed
    let known: ComboOption[] = [], picked = false;
    const matchIn = combobox("match_value", [], {
      merge: (_typed, value) => { picked = true; return displayCase(value); },
      onChange: () => { if (picked) { picked = false; attempt.leave("match_value"); } changed(); }, // a pick is finished, unlike what is typed
    });
    const match = box("match_value", "Merchant", matchIn.input, { control: matchIn.el });
    // MCC: one 4-digit code (or blank), or with "Multiple MCC" a comma list; clicking the box lists the codes known for the
    // chosen merchant. A local draft until Save rule. Too long a code is said to be wrong, never cut short.
    let draft = mccDraft(existing?.mcc_code);
    const codes = (): string[] => (targetNow() === "MERCHANT" ? mccSuggestions(merchants, matchIn.input.value) : []);
    const mccIn = combobox("mcc_code", [], {
      onChange: () => { draft = { ...draft, text: mccIn.input.value }; changed(); },
      suggest: (text, typing) => mccChoices(codes(), text, draft.multiple, typing).map((c) => ({ value: c, label: c })),
      merge: (text, code) => pickMcc(text, code, draft.multiple),
    });
    const multi = check("mcc_multiple", draft.multiple, "Multiple MCC"), multiIn = multi.querySelector("input")!;
    multi.classList.add("setup-multi");
    const showDraft = (next: MccDraft): void => {
      draft = next;
      mccIn.input.value = draft.text;
      mccIn.input.placeholder = draft.multiple ? "e.g. 5311, 5411, 5811" : "e.g. 5411";
      mccIn.input.inputMode = draft.multiple ? "text" : "numeric";  // a number pad has no comma
      multiIn.checked = draft.multiple;
    };
    multiIn.addEventListener("change", () => showDraft(toggleMultiple({ ...draft, text: mccIn.input.value }, multiIn.checked)));
    const mcc = box("mcc", "MCC (optional)", mccIn.input, { name: "MCC", control: mccIn.el, beside: multi, undo: () => { showDraft(undoMccClear(draft)); sync(); multiIn.focus(); } });
    const rate = box("rate", "Reward rate (%)", textInput("rate", was.rate, { ...amount, required: true, placeholder: "e.g. 1.5" }), { name: "Reward rate" });
    const min = box("min_txn", "Minimum transaction (₹, optional)", textInput("min_txn", was.min_txn, { ...amount, placeholder: "e.g. 500" }), { name: "Minimum transaction" });
    const capped = check("is_capped", was.is_capped, "Cap the reward"), cappedIn = capped.querySelector("input")!;
    const capAmount = box("cap_amount", "Cap amount (₹)", textInput("cap_amount", was.cap_amount, { ...amount, placeholder: "e.g. 1000" }), { name: "Cap amount" });
    const capWindow = box("cap_window", "Cap resets", select("cap_window", WINDOWS, was.cap_window));
    const active = check("is_active", was.is_active, "Active"), activeIn = active.querySelector("input")!;
    nameIn.input.value = was.rule_name;
    matchIn.input.value = was.match_value;
    for (const i of [nameIn.input, matchIn.input]) i.required = true;
    showDraft(draft);

    // two places that say something else for an exclusion, and what comes and goes with a choice
    const order = h("p", { class: "setup-aside" }, RULE_ORDER), noRate = h("p", { class: "setup-aside" }, NO_RATE);
    const room = () => { const r = slideRoom({ class: "setup-grid" }); r.el.classList.add("span2"); return r; };
    const targetRoom = room(), capRoom = room(), capBoxes = room(), capSwitch = h("div", { class: "setup-switch span2" }, capped);
    const open = new Map<object, boolean>();
    /** Puts them in or takes them out; again for the same answer would take the focus off them. */
    const fill = (r: ReturnType<typeof room>, on: boolean, ...els: HTMLElement[]): void => { if (open.get(r) !== on) { open.set(r, on); r.replaceChildren(...(on ? els : [])); } };
    const targetNow = (): MatchType => targetOf({ kind: kindIn.value as RuleKind, excl_by: exclIn.value as MatchType });
    let target: MatchType | null = null;

    const read = (): RuleValues => ({
      rule_name: nameIn.input.value, card_id: card.input.value, kind: kindIn.value as RuleKind, excl_by: exclIn.value as MatchType, match_value: matchIn.input.value,
      mcc: mccIn.input.value, mcc_multiple: draft.multiple, rate: rate.input.value, min_txn: min.input.value, is_capped: cappedIn.checked,
      cap_amount: capAmount.input.value, cap_window: capWindow.input.value as CapWindowType, is_active: activeIn.checked,
    });
    return {
      tag: "Reward rule", title: existing ? `Edit ${existing.rule_name}` : "New reward rule", tone: "reward", save: existing ? "Save rule" : "Create rule",
      boxes: [name, card, kind, excl, match, mcc, rate, min, capAmount, capWindow],
      fields: [h("div", { class: "setup-grid" }, name.el, card.el, kind.el, h("div", null, order, excl.el), targetRoom.el, h("div", null, rate.el, noRate), min.el, capRoom.el),
        ...(existing ? [h("div", { class: "setup-switch" }, active)] : [])],
      arrange() {
        const excluded = kindIn.value === "EXCLUDED", now = targetNow();
        order.hidden = excluded; excl.el.hidden = !excluded;
        rate.el.hidden = excluded; noRate.hidden = !excluded;
        if (now !== target) {
          target = now;
          known = ruleTargetOptions(now, merchants, rules);
          matchIn.setOptions(known);
          if (now !== "DEFAULT") {
            match.rename(now === "MERCHANT" ? "Merchant" : "Category");
            matchIn.input.placeholder = `Choose or type a ${now === "MERCHANT" ? "merchant" : "category"}`;
          }
        }
        fill(targetRoom, now !== "DEFAULT", match.el, mcc.el);
        fill(capBoxes, cappedIn.checked, capAmount.el, capWindow.el);
        fill(capRoom, !excluded, capSwitch, capBoxes.el);
      },
      look() {
        const v = read(), problems = ruleProblems(v, rules, existing?.rule_id), fine = Object.keys(problems).length === 0;
        return {
          problems, changed: existing && (!fine || isChanged(ruleBody(v, existing, rules, known), existing)),
          notes: ruleNotes(v, {
            cards, known, named: attempt.hasLeft("match_value"), picks: mccChoices(codes(), v.mcc, draft.multiple, false), cleared: draft.cleared,
            sharing: targetNow() === "MERCHANT" ? merchantsSharingMcc(rules, v.mcc, v.match_value, existing?.rule_id).map(displayCase) : [],
          }),
        };
      },
      async send() {
        const body = ruleBody(read(), existing, rules, known), uid = ctx.user.user_id;
        const r = existing ? await api.updateRule(uid, body) : await api.createRule(uid, body);
        return () => ctx.afterWrite(done(`Rule “${body.rule_name}”`, existing ? "saved" : "created"), r.pipeline, lintToast(r.lint_warnings.length));
      },
      first,
    };
  });
}

async function deleteRule(ctx: Ctx, r: Rule, cardName: string): Promise<void> {
  if (!(await askDelete(deleteRuleCopy(r, cardName)))) return;
  const res = await api.deleteRule(ctx.user.user_id, r.rule_id);
  const [what, note] = reportDelete("Rule", r.rule_name, res);
  await ctx.afterWrite(what, res.pipeline, note);
}

async function toggleRule(ctx: Ctx, r: Rule): Promise<void> {
  const res = await api.updateRule(ctx.user.user_id, { ...r, is_active: !r.is_active });
  await ctx.afterWrite(done(`Rule “${r.rule_name}”`, r.is_active ? "deactivated" : "reactivated"), res.pipeline);
}

// --- merchants ------------------------------------------------------------------------------------
/** A change is stored even when the update it sets off fails, and the notice of that does not say so. */
const savedAnyway = (run: RunPayload | null): ToastNote | null => (run?.status === "FAILED" ? { kind: "error", lines: ["It is saved, but your figures could not be updated with it yet."] } : null);

/** The form for the category of a merchant: of an entry in the list below, or of a purchase on Transactions, which opens it too. `names`: the
 *  purchases there are, as soon as they are known. */
export function openMerchant(ctx: Pick<FrameCtx, "user" | "afterWrite">, about: MerchantSubject, merchants: KnownMerchant[], names?: Promise<NamedPurchases[] | null>): void {
  const was = merchantValues(about), title = displayCase(about.name ?? about.entry!.canonical_merchant);
  openForm<MerchantBox>((sync, attempt) => {
    let picked = false, counted: NamedPurchases[] | null = null;
    const changed = (): void => { attempt.begin(); sync(); }; // a pick from a list comes without an event of its own
    const categoryIn = combobox("category", [...about.categories], {
      placeholder: about.categories.length ? "Choose or type a category" : "e.g. Dining", careful: true,
      merge: (_typed, value) => { picked = true; return displayCase(value); },
      onChange: () => { if (picked) { picked = false; attempt.leave("category"); } changed(); },
    });
    const merchantIn = combobox("merchant_name", ruleTargetOptions("MERCHANT", merchants, [...about.rules]), { careful: true, merge: (_typed, value) => displayCase(value), onChange: changed });
    const category = box("category", "Category", categoryIn.input, { control: categoryIn.el });
    const merchant = box("merchant", "Merchant name (optional)", merchantIn.input, { name: "Merchant name", control: merchantIn.el });
    // all three are there to see: a list that opens would lie over the category
    const kinds = MATCH_KINDS.map(([value]) => h("input", { type: "radio", name: "match_kind", value, checked: value === was.match_kind }));
    const kindIn = h("div", { class: "setup-choice", role: "radiogroup" }, MATCH_KINDS.map(([, words], i) => h("label", null, kinds[i]!, h("span", null, words))));
    const kind = box("match_kind", "Applies to", kinds[0]!, { control: kindIn, group: true });
    kind.el.classList.add("span2");
    const text = box("match_text", TEXT_LABEL[was.match_kind], textInput("match_text", was.match_text, { required: true }));
    const active = check("is_active", was.is_active, "Active"), activeIn = active.querySelector("input")!;
    categoryIn.input.value = was.category;
    merchantIn.input.value = was.merchant;
    categoryIn.input.required = true;
    const textRoom = slideRoom(), makeRoom = slideRoom(), notice = [h("strong"), h("div"), h("div")];
    textRoom.el.classList.add("span2");
    const make = h("div", { class: "setup-make" }, check("make_category", false, "")), makeIn = make.querySelector("input")!, makeSays = make.querySelector("span")!;
    let asked: boolean | null = null, rested = was.match_text, offered = "";
    const read = (): MerchantValues => ({ category: categoryIn.input.value, merchant: merchantIn.input.value, match_kind: kinds.find((k) => k.checked)!.value as MatchKind, match_text: text.input.value, is_active: activeIn.checked, make: makeIn.checked ? offered : "" });
    /** What is said goes by the text as it was before the word that is being typed: half a word covers other purchases than the whole. */
    const settled = (typing: boolean): MerchantValues => { const v = read(); if (!typing) rested = v.match_text; return { ...v, match_text: rested }; };
    /** Asks whether a category that is not there yet is to be made. A tick is for the name it was set for. */
    const offer = (typing: boolean): void => {
      const now = categoryToMake(read(), about);
      if (now && sameName(now, offered)) return;
      makeIn.checked = false;
      if (typing || now === offered) return; // half a word is not asked about
      if (now) makeSays.textContent = `Create “${now}” as a new category`;
      if (!now || !offered) makeRoom.replaceChildren(...(now ? [make] : []));
      offered = now;
    };
    void names?.then((n) => { counted = n; sync(); });
    return {
      tag: "Merchant", title: about.name === null ? `Edit ${title}` : `Set the category of ${title}`, tone: "spend", save: "Save category",
      boxes: [kind, text, category, merchant],
      fields: [ // the two with a list are last, so that one that opens moves the notice down and, side by side, no other box
        h("div", { class: "setup-grid setup-merchant" }, kind.el, textRoom.el, category.el, merchant.el),
        h("div", { class: "banner warn", role: "note", id: "setup-notice" }, notice),
        ...(about.name === null ? [h("div", { class: "setup-switch" }, active)] : []),
      ],
      last: makeRoom.el,
      notice: "setup-notice",
      arrange(typing) {
        offer(typing);
        const v = settled(typing), asks = asksText(v, about);
        text.rename(TEXT_LABEL[v.match_kind]);
        saveNotice(v, about, counted).forEach((says, i) => { if (notice[i]!.textContent !== says) notice[i]!.textContent = says; });
        if (asks === asked) return; // putting it in again would take the focus off it
        asked = asks;
        textRoom.replaceChildren(...(asks ? [text.el] : []));
      },
      look(typing) {
        const v = read(), problems = merchantProblems(v, about), stored = changedEntry(v, about), fine = Object.keys(problems).length === 0;
        return { problems, notes: merchantNotes(settled(typing), about, { named: attempt.hasLeft("category"), names: counted }), changed: stored && (!fine || isChanged(merchantBody(v, about), stored)) };
      },
      async send() {
        const v = read(), body = merchantBody(v, about), uid = ctx.user.user_id;
        const r = changedEntry(v, about) ? await api.updateMapping(uid, body) : await api.createMapping(uid, body);
        return () => ctx.afterWrite(done(`The category of “${displayCase(body.canonical_merchant)}”`, "saved"), r.pipeline, savedAnyway(r.pipeline));
      },
    };
  });
}

async function removeMerchant(ctx: Ctx, e: MerchantEntry): Promise<void> {
  if (!(await askDelete(removeMerchantCopy(e)))) return;
  const r = await api.deleteMapping(ctx.user.user_id, e.map_id);
  await ctx.afterWrite(done(`The category of “${displayCase(e.canonical_merchant)}”`, "removed"), r.pipeline, savedAnyway(r.pipeline));
}

const MERCHANTS_NOTE = "The category that purchases there get. To add one, pick “Set category…” in the ⋮ menu of a purchase on Transactions.";
const NO_MERCHANTS = "No merchant has a category yet, so every purchase you enter by hand is “Other”. On Transactions, pick “Set category…” in the ⋮ menu of a purchase.";
const NO_CARD_YET = "Create a card first. Merchants then get their category from their purchases, on Transactions.";

// --- page -----------------------------------------------------------------------------------------
const heading = (title: string, count: string, action: string, disabled: boolean, onclick: () => void): HTMLElement =>
  h("div", { class: "setup-head" }, h("div", { class: "setup-heading" }, h("h2", null, title), count ? h("span", { class: "muted" }, count) : null),
    h("button", { type: "button", class: "btn sm primary", disabled, onclick }, action));
/** Merchants are added from their purchases, so there is no button beside theirs. */
const merchantHeading = (count: string): HTMLElement => h("div", { class: "setup-head" }, h("div", { class: "setup-heading" }, h("h2", null, "Merchants"), count ? h("span", { class: "muted" }, count) : null));

/** What is still missing comes right after the cards, above the rules, however many of those there are. Without a card there is nothing to
 *  say of that yet, and how the checks stand is last, as on every page. */
const inOrder = (anyCards: boolean, cards: HTMLElement, standing: HTMLElement, rules: HTMLElement, merchants: HTMLElement): HTMLElement[] =>
  (anyCards ? [cards, standing, rules, merchants] : [cards, rules, merchants, standing]);

/** The page until its cards and rules have come. */
export function setupFrame({ shape }: FrameCtx): HTMLElement {
  const cards = shape.count("cards", 2, 8), rules = shape.count("rules", 3, 12), merchants = shape.count("mappings", 0, 10), none = (): void => undefined;
  const list = (cls: string, first: string, rest: readonly string[], rows: number): HTMLElement => h("div", { class: `setup-list ${cls}` }, columns<HTMLElement>(h, first, rest), skeleton<HTMLElement>(h, rows));
  const ruleRows = cards > 1 && rules > RULES_OPEN ? h("div", { class: "setup-list" }, skeleton<HTMLElement>(h, shape.count("cards", 2, 12))) : list("setup-rules", "Rule", RULE_COLUMNS, rules); // folded: a line for each card
  return pageFrame<HTMLElement>(h, "setup-page", ...inOrder(cards > 0,
    h("section", { class: "panel", inert: true }, heading("Cards", "", "+ Add card", false, none), ...(cards ? [list("setup-cards", "Card", CARD_COLUMNS, cards)] : [])),
    h("div", { class: "setup-below" }, h("section", { class: "panel setup-coverage" }, h("div", { class: "setup-head" }, h("h2", null, "Setup coverage"))), h("section", { class: "panel health-card" }, h("div", { class: "health-body" }, h("h2", null, "System Health")))),
    h("section", { class: "panel", inert: true }, heading("Reward rules", "", "+ Add rule", !cards, none), ...(rules ? [ruleRows] : [])),
    h("section", { class: "panel", inert: true }, merchantHeading(""), ...(merchants ? [h("div", { class: "setup-list", style: MERCHANT_FACTS }, columns<HTMLElement>(h, "Merchant", MERCHANT_COLUMNS), skeleton<HTMLElement>(h, merchants))] : []))));
}

/** The cards, what is still missing and how the checks stand, the reward rules of each card, then the merchants with a category. */
export async function renderSetup(ctx: Ctx): Promise<HTMLElement> {
  const uid = ctx.user.user_id;
  // the page works without the checks: a reading that failed is one that says so. So does the list of merchants, in its own place
  const [cards, rules, { entries, failed }, merchants, { checks, health }] = await Promise.all([ctx.read("cards"), ctx.read("rules"),
    ctx.read("mappings").then((all) => ({ entries: all, failed: null as unknown }), (e: unknown) => ({ entries: null, failed: e })),
    ctx.read("merchants").catch(() => [] as KnownMerchant[]), ctx.health()]);
  const parts: RuleParts = { cards, rules, merchants }, nameOf = (id: string) => cards.find((c) => c.card_id === id)?.display_name ?? id;
  const addCard = () => openCard(ctx, cards, null);

  const cardMenu = (c: Card) => kebab(`Actions for ${c.display_name}`, [
    { label: "Edit", run: () => openCard(ctx, cards, c) },
    { label: c.is_active ? "Deactivate" : "Reactivate", run: () => toggleCard(ctx, c) },
    { label: "Delete…", danger: true, run: () => deleteCard(ctx, c, rules) },
  ]);
  const ruleMenu = (r: Rule) => kebab(`Actions for ${r.rule_name}${cards.length > 1 ? ` on ${nameOf(r.card_id)}` : ""}`, [ // every card can have its “Base / Default Spend”
    { label: "Edit", run: () => openRule(ctx, parts, r) },
    { label: r.is_active ? "Deactivate" : "Reactivate", run: () => toggleRule(ctx, r) },
    { label: "Delete…", danger: true, run: () => deleteRule(ctx, r, nameOf(r.card_id)) },
  ]);
  const merchantMenu = (e: MerchantEntry) => kebab(`Actions for ${displayCase(e.canonical_merchant)}`, [
    { label: "Edit", run: () => openMerchant(ctx, ofEntry(e, entries!, rules, merchants), merchants) },
    { label: "Remove…", danger: true, run: () => removeMerchant(ctx, e) },
  ]);

  // what is missing. A base rule the user decided against in System Health is not brought up again; the checks it does not
  // name are counted on the other panel
  const coverage = setupCoverage(cards, rules, { settled: (c) => checks.some((x) => isBaseCheckOf(x, c) && setupChecks.isDismissed(uid, x)), recorded: !health || !!health.run });
  const others = setupChecks.active(uid, checks).filter((c) => c.code !== NO_BASE_CHECK).length;
  const follow = (s: Suggestion): void => {
    if (s.step === "transaction") ctx.go("transactions");
    else if (s.step === "card") addCard();
    else if (s.step === "limit") openCard(ctx, cards, s.card, "credit_limit");
    else if (s.step === "base") openRule(ctx, parts, null, { card_id: s.card!.card_id, kind: "DEFAULT", rule_name: BASE_RULE_NAME }, "rate");
    else openRule(ctx, parts, null, { card_id: s.card!.card_id });
  };

  return h("div", { class: "stack setup-page layered" }, inOrder(cards.length > 0,
    h("section", { class: "panel" }, heading("Cards", activeCount(cards), "+ Add card", false, addCard),
      cards.length ? cardList<HTMLElement>(h, cards, cardMenu) : empty("No cards yet. Add your first card to start tracking spend and rewards.")),
    h("div", { class: "setup-below" }, cards.length ? coveragePanel<HTMLElement>(h, coverage, follow) : null, healthCard<HTMLElement>(h, health, others, () => ctx.go("health"))),
    h("section", { class: "panel" }, heading("Reward rules", activeCount(rules), "+ Add rule", !cards.length, () => openRule(ctx, parts, null)),
      rules.length ? ruleList<HTMLElement>(h, rules, cards, ruleMenu)
        : empty(cards.length ? "No reward rules yet. Without one, purchases earn nothing." : "Create a card first, then add its reward rules.")),
    h("section", { class: "panel" }, merchantHeading(activeCount(entries ?? [])),
      !entries ? loadError<HTMLElement>(h, "Your merchants", failed, () => void ctx.refresh())
        : entries.length ? [h("p", { class: "muted" }, MERCHANTS_NOTE), merchantList<HTMLElement>(h, entries, merchantMenu)]
          : cards.length ? empty(NO_MERCHANTS, h("button", { type: "button", class: "btn sm", onclick: () => ctx.go("transactions") }, "Go to Transactions")) : empty(NO_CARD_YET))));
}
