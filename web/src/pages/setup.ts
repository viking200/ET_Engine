import { done, lintToast } from "../actionToast";
import { ApiError, api } from "../api";
import { bpsToInput, formatBps, formatPaise, paiseToInput, ParseError, parsePercentToBps, parseRupeesToPaise, parseWholeNumber } from "../money";
import type { Ctx } from "../state";
import type { CapWindowType, Card, DeleteResult, MatchType, Rule } from "../types";
import {
  badge, busy, check, checked, confirmDialog, disclosure, empty, field, h, kebab, openModal, select, textInput, toast,
  toastError, val,
} from "../ui";

/** Run a form submit: parse errors (our own) become a warning toast; API errors the standard error toast. */
function submitter(form: HTMLFormElement, fn: (btn: HTMLButtonElement) => Promise<void>) {
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const btn = (ev.submitter as HTMLButtonElement | null) ?? form.querySelector<HTMLButtonElement>("button[type=submit]");
    void busy(btn, async () => {
      try { await fn(btn!); } catch (e) {
        if (e instanceof ParseError) toast("warn", "Check your input", [e.message]); else throw e;
      }
    });
  });
}

function lint(lines: string[]): void {
  const t = lintToast(lines.length);  // the warnings themselves are listed in System Health
  if (t) toast(t.kind, t.title, t.lines, t.ms);
}

function reportDelete(kind: string, name: string, r: DeleteResult): string {
  if (r.action === "deactivated") {
    toast("info", `${kind} “${name}” deactivated, not deleted`, ["It is referenced by transaction/reward history, so it was kept and switched off. You can reactivate it any time."], 8000);
    return done(`${kind} “${name}”`, "deactivated");
  }
  return done(`${kind} “${name}”`, "deleted");
}

/** Internal ids are generated, never typed: lower-case slug of a name, made unique among `taken`. Server pattern: [A-Za-z0-9_.-]{1,64}. */
export function slugId(name: string, taken: Iterable<string>, fallback: string, prefix = ""): string {
  const used = new Set(taken);
  const slug = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const base = `${prefix}${slug || fallback}`.slice(0, 56).replace(/-+$/, "") || fallback;
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) { const id = `${base}-${n}`; if (!used.has(id)) return id; }
}

// --- cards ----------------------------------------------------------------------------------------
// Fields the form no longer asks for. New cards get these defaults; edits keep whatever is stored.
const CARD_DEFAULTS = { issuer: "Unspecified", network: null, currency: "INR", reward_unit: "CASHBACK", unit_value_paise_num: 1, unit_value_paise_den: 1 } as const;

type FeeKind = "NONE" | "FLAT" | "PERCENT";
const FEE_HELP: Record<FeeKind, string> = {
  NONE: "No processing fee is charged when a purchase is converted to EMI.",
  FLAT: "A fixed amount charged once per EMI plan, whatever the purchase size. It is added to the first installment.",
  PERCENT: "A percentage of the purchase amount, charged once per plan and added to the first installment. If you also set a minimum, you pay whichever is higher.",
};

function cardForm(ctx: Ctx, cards: Card[], existing: Card | null, close: () => void): HTMLElement {
  const c = existing;
  const f = h("form", { class: "form grid2", autocomplete: "off" });
  const e = c?.emi;
  const kind0: FeeKind = e?.processing_fee_flat_paise ? "FLAT" : (e?.processing_fee_bps || e?.processing_fee_min_paise) ? "PERCENT" : "NONE";
  const feeKind = select("fee_kind", [["NONE", "No fee"], ["FLAT", "Flat ₹"], ["PERCENT", "% of purchase"]], kind0);
  const feeFlat = textInput("fee_flat", e?.processing_fee_flat_paise ? paiseToInput(e.processing_fee_flat_paise) : "", { inputmode: "decimal", placeholder: "e.g. 499" });
  const feePct = textInput("fee_pct", e?.processing_fee_bps ? bpsToInput(e.processing_fee_bps) : "", { inputmode: "decimal", placeholder: "e.g. 1" });
  const feeMin = textInput("fee_min", e?.processing_fee_min_paise ? paiseToInput(e.processing_fee_min_paise) : "", { inputmode: "decimal", placeholder: "optional" });
  const flatField = field("Flat fee (₹)", feeFlat);
  const pctField = field("Fee (% of purchase)", feePct);
  const minField = field("Minimum fee (₹, optional)", feeMin);
  const feeHelp = h("small", { class: "hint span2" });
  const syncFee = () => {
    const k = feeKind.value as FeeKind;
    flatField.hidden = k !== "FLAT";
    pctField.hidden = minField.hidden = k !== "PERCENT";
    feeHelp.textContent = FEE_HELP[k];
  };
  feeKind.addEventListener("change", syncFee); syncFee();

  f.append(
    field("Display name", textInput("display_name", c?.display_name ?? "", { required: true, maxLength: 120, placeholder: "e.g. HDFC Regalia" })),
    field("Billing Cycle Start Day", textInput("cycle_start_day", String(c?.cycle_start_day ?? 1), { inputmode: "numeric", required: true }),
      "1–31. In shorter months the cycle starts on the last day (e.g. 31 → Feb 28/29)."),
    field("Due days after cycle end", textInput("due_days", String(c?.due_days_after_cycle_end ?? 20), { inputmode: "numeric", required: true }), "0–60"),
    field("Credit limit (₹, optional)", textInput("credit_limit", c?.credit_limit_paise ? paiseToInput(c.credit_limit_paise) : "", { inputmode: "decimal", placeholder: "e.g. 200000" }),
      "Used to show your available credit on Overview."),
    h("div", { class: "span2" }, disclosure("EMI terms (optional)",
      h("div", { class: "form grid2" },
        field("Processing fee", feeKind), flatField, pctField, minField, feeHelp,
        field("Interest (% p.a.)", textInput("interest_pct", e?.interest_rate_bps_annual ? bpsToInput(e.interest_rate_bps_annual) : "", { inputmode: "decimal", placeholder: "e.g. 15" }),
          "Yearly rate, not monthly: 15 means 15% a year."),
        field("Allowed tenures (months)", textInput("tenures", (e?.allowed_tenures_months ?? []).join(", "), { placeholder: "3, 6, 9, 12" }),
          "Comma-separated. Leave empty if EMI is not offered.")))),
    ...(c ? [h("div", { class: "span2" }, check("is_active", c.is_active, "Active (inactive cards keep history but refuse new purchases)"))] : []),
    h("div", { class: "row end span2" },
      h("button", { type: "button", class: "btn", onclick: close }, "Cancel"),
      h("button", { type: "submit", class: "btn primary" }, existing ? "Save card" : "Create card")));

  submitter(f, async () => {
    const name = val(f, "display_name").trim();
    const day = parseWholeNumber(val(f, "cycle_start_day"), "Billing Cycle Start Day");
    if (day < 1 || day > 31) throw new ParseError("Billing Cycle Start Day must be between 1 and 31");
    const due = parseWholeNumber(val(f, "due_days"), "Due days");
    if (due > 60) throw new ParseError("Due days must be between 0 and 60");
    const tenures = [...new Set(val(f, "tenures").split(/[,\s]+/).map((s) => s.trim()).filter(Boolean).map((s) => parseWholeNumber(s, "Tenure")))].sort((a, b) => a - b);
    if (tenures.some((t) => t < 1 || t > 120)) throw new ParseError("Each tenure must be between 1 and 120 months");
    const kind = feeKind.value as FeeKind;
    const nonEmpty = (n: string) => val(f, n).trim() !== "";
    const flat = kind === "FLAT" && nonEmpty("fee_flat") ? parseRupeesToPaise(val(f, "fee_flat")) : 0;
    const bps = kind === "PERCENT" && nonEmpty("fee_pct") ? parsePercentToBps(val(f, "fee_pct")) : 0;
    const min = kind === "PERCENT" && nonEmpty("fee_min") ? parseRupeesToPaise(val(f, "fee_min")) : 0;
    if (kind === "FLAT" && !flat) throw new ParseError("Enter the flat fee amount, or choose “No fee”");
    if (kind === "PERCENT" && !bps) throw new ParseError("Enter the fee percentage, or choose “No fee”");
    const limit = nonEmpty("credit_limit") ? parseRupeesToPaise(val(f, "credit_limit")) : null;
    if (limit === 0) throw new ParseError("Credit limit must be more than ₹0, or leave it empty");
    const id = existing ? existing.card_id : slugId(name, cards.map((x) => x.card_id), "card");
    const body: Card = {
      ...(existing ?? CARD_DEFAULTS),
      card_id: id,
      display_name: name,
      cycle_start_day: day,
      due_days_after_cycle_end: due,
      emi: {
        processing_fee_flat_paise: flat,
        processing_fee_bps: bps,
        processing_fee_min_paise: min,
        interest_rate_bps_annual: nonEmpty("interest_pct") ? parsePercentToBps(val(f, "interest_pct")) : 0,
        allowed_tenures_months: tenures,
      },
      is_active: existing ? checked(f, "is_active") : true,
      credit_limit_paise: limit,
    };
    const r = existing ? await api.updateCard(ctx.user.user_id, body) : await api.createCard(ctx.user.user_id, body);
    close();
    lint(r.lint_warnings);
    await ctx.afterWrite(done(`Card “${name}”`, existing ? "saved" : "created"), r.pipeline);
  });
  return f;
}

async function deleteCard(ctx: Ctx, c: Card): Promise<void> {
  const ok = await confirmDialog(`Delete “${c.display_name}”?`,
    "A card with no history is deleted. If it has transactions it is only deactivated (history is kept). A card that still has reward rules cannot be deleted until its rules are removed.", "Delete", true);
  if (!ok) return;
  try {
    const r = await api.deleteCard(ctx.user.user_id, c.card_id);
    await ctx.afterWrite(reportDelete("Card", c.display_name, r), r.pipeline);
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
const WINDOWS: [CapWindowType, string][] = [
  ["CYCLE", "Per billing cycle"], ["MONTH", "Per calendar month"], ["QUARTER", "Per calendar quarter"], ["YEAR", "Per calendar year"], ["ROLLING_90D", "Per rolling 90 days"],
];
const windowLabel = (w: CapWindowType): string => (WINDOWS.find(([k]) => k === w)?.[1] ?? w).toLowerCase();

/** What a rule does, as one user-facing choice. Precedence (automatic): Excluded > Merchant > Category > Base/Default. */
type RuleKind = "EXCLUDED" | "MERCHANT" | "CATEGORY" | "DEFAULT";
const KINDS: [RuleKind, string][] = [["EXCLUDED", "Excluded (earns nothing)"], ["MERCHANT", "Merchant"], ["CATEGORY", "Category"], ["DEFAULT", "Base / Default (everything else)"]];

function ruleForm(ctx: Ctx, cards: Card[], rules: Rule[], existing: Rule | null, close: () => void): HTMLElement {
  const r = existing;
  const f = h("form", { class: "form grid2", autocomplete: "off" });
  const kind0: RuleKind = r?.is_excluded && r.match_type !== "DEFAULT" ? "EXCLUDED" : r?.is_excluded ? "EXCLUDED" : (r?.match_type ?? "MERCHANT");
  const kind = select("kind", KINDS, kind0);
  const exclBy = select("excl_by", [["MERCHANT", "A merchant"], ["CATEGORY", "A category"], ["DEFAULT", "Everything else"]], r?.is_excluded ? r.match_type : "MERCHANT");
  const matchValue = textInput("match_value", r?.match_value ?? "", { placeholder: "e.g. AMAZON or GROCERY" });
  const rate = textInput("rate", bpsToInput(r?.reward_rate_bps ?? 0), { inputmode: "decimal", required: true });
  const capped = check("is_capped", r?.is_capped ?? false, "Cap the reward");
  const capAmt = textInput("cap_amount", r?.cap_amount_paise ? paiseToInput(r.cap_amount_paise) : "", { inputmode: "decimal", placeholder: "₹ per window" });
  const capWin = select("cap_window", WINDOWS, r && r.cap_window_type !== "NONE" ? r.cap_window_type : "CYCLE");
  const exclField = field("Exclude", exclBy);
  const valueField = field("Merchant or category name", matchValue, "Matches the merchant/category your transactions are mapped to (not case-sensitive).");
  const rateField = field("Reward rate (%)", rate, "e.g. 1.5 for 1.5% — up to 2 decimals");
  const capBox = h("div", { class: "span2 stack tight" }, capped);
  const capFields = h("div", { class: "span2 form grid2" }, field("Cap amount (₹)", capAmt), field("Cap resets", capWin));
  const cb = capped.querySelector<HTMLInputElement>("input")!;

  const sync = () => {
    const k = kind.value as RuleKind;
    const excluded = k === "EXCLUDED";
    const target: MatchType = excluded ? (exclBy.value as MatchType) : (k as MatchType);
    exclField.hidden = !excluded;
    valueField.hidden = target === "DEFAULT";
    matchValue.required = target !== "DEFAULT";
    rateField.hidden = excluded;
    rate.required = !excluded;
    capBox.hidden = excluded;
    capFields.hidden = excluded || !cb.checked;
  };
  kind.addEventListener("change", sync); exclBy.addEventListener("change", sync); cb.addEventListener("change", sync);

  f.append(
    field("Rule name", textInput("rule_name", r?.rule_name ?? "", { required: true, maxLength: 120, placeholder: "e.g. Online shopping 5%" })),
    field("Card", select("card_id", cards.map((c) => [c.card_id, `${c.display_name}${c.is_active ? "" : " (inactive)"}`]), r?.card_id ?? cards[0]?.card_id ?? "")),
    field("Rule applies to", kind, "If several rules match, the first wins: Excluded › Merchant › Category › Base/Default."),
    exclField, valueField, rateField,
    field("Minimum transaction (₹)", textInput("min_txn", r?.min_txn_paise ? paiseToInput(r.min_txn_paise) : "", { inputmode: "decimal", placeholder: "optional" }), "Smaller purchases fall through to the next rule."),
    capBox, capFields,
    ...(r ? [h("div", { class: "span2" }, check("is_active", r.is_active, "Active"))] : []),
    h("div", { class: "row end span2" },
      h("button", { type: "button", class: "btn", onclick: close }, "Cancel"),
      h("button", { type: "submit", class: "btn primary" }, existing ? "Save rule" : "Create rule")));
  sync();

  submitter(f, async () => {
    const k = val(f, "kind") as RuleKind;
    const excluded = k === "EXCLUDED";
    const matchType: MatchType = excluded ? (val(f, "excl_by") as MatchType) : (k as MatchType);
    const value = val(f, "match_value").trim();
    if (matchType !== "DEFAULT" && !value) throw new ParseError("Enter the merchant or category name this rule applies to");
    const isCapped = !excluded && cb.checked;
    const name = val(f, "rule_name").trim();
    const cardId = val(f, "card_id");
    if (!cardId) throw new ParseError("Choose a card first");
    const ruleId = existing ? existing.rule_id : slugId(name, rules.map((x) => x.rule_id), "rule", `${cardId}-`);
    const body: Rule = {
      rule_id: ruleId,
      card_id: cardId,
      rule_name: name,
      match_type: matchType,
      match_value: matchType === "DEFAULT" ? null : value,
      reward_rate_bps: excluded ? 0 : parsePercentToBps(val(f, "rate")),
      is_excluded: excluded,
      min_txn_paise: val(f, "min_txn").trim() ? parseRupeesToPaise(val(f, "min_txn")) : 0,
      is_capped: isCapped,
      cap_amount_paise: isCapped ? parseRupeesToPaise(val(f, "cap_amount")) : null,
      cap_window_type: isCapped ? (val(f, "cap_window") as CapWindowType) : "NONE",
      // each capped rule gets its own bucket; a pooled group set earlier (API/YAML) is preserved on edit
      cap_group: isCapped ? (existing?.cap_group ?? ruleId) : null,
      is_active: existing ? checked(f, "is_active") : true,
    };
    if (isCapped && !body.cap_amount_paise) throw new ParseError("Enter a cap amount greater than ₹0");
    const res = existing ? await api.updateRule(ctx.user.user_id, body) : await api.createRule(ctx.user.user_id, body);
    close();
    lint(res.lint_warnings);
    await ctx.afterWrite(done(`Rule “${name}”`, existing ? "saved" : "created"), res.pipeline);
  });
  return f;
}

async function deleteRule(ctx: Ctx, r: Rule): Promise<void> {
  if (!(await confirmDialog(`Delete “${r.rule_name}”?`, "If rewards were already granted under this rule it is deactivated instead of deleted. Rewards are recomputed.", "Delete", true))) return;
  const res = await api.deleteRule(ctx.user.user_id, r.rule_id);
  await ctx.afterWrite(reportDelete("Rule", r.rule_name, res), res.pipeline);
}

// Display order only: the server assigns each rule's rank (priority) from its type.
const byPrecedence = (rules: Rule[]): Rule[] => [...rules].sort((a, b) =>
  a.card_id.localeCompare(b.card_id) || (a.priority ?? 0) - (b.priority ?? 0) || a.rule_id.localeCompare(b.rule_id));

// --- page -----------------------------------------------------------------------------------------
type Fact = [label: string, value: string];

function item(main: Node, facts: Fact[], status: Node | null, menu: Node): HTMLElement {
  return h("li", { class: "item" },
    h("div", { class: "item-main" },
      h("div", { class: "item-title" }, main, status),
      h("dl", { class: "facts" }, facts.map(([k, v]) => h("div", { class: "fact" }, h("dt", null, k), h("dd", null, v))))),
    menu);
}

function cardFacts(c: Card): Fact[] {
  const e = c.emi;
  const facts: Fact[] = [["Cycle starts", `Day ${c.cycle_start_day}`], ["Due", `${c.due_days_after_cycle_end} days after cycle end`]];
  if (c.credit_limit_paise) facts.push(["Credit limit", formatPaise(c.credit_limit_paise)]);
  if (!e.allowed_tenures_months.length) return [...facts, ["EMI", "Not offered"]];
  const fee = e.processing_fee_flat_paise ? `${formatPaise(e.processing_fee_flat_paise)} flat`
    : e.processing_fee_bps ? `${formatBps(e.processing_fee_bps)}${e.processing_fee_min_paise ? `, min ${formatPaise(e.processing_fee_min_paise)}` : ""}` : "None";
  return [...facts, ["EMI tenures", `${e.allowed_tenures_months.join(", ")} months`], ["Processing fee", fee], ["Interest", `${formatBps(e.interest_rate_bps_annual)} p.a.`]];
}

function ruleFacts(r: Rule, cardName: string): Fact[] {
  const facts: Fact[] = [["Card", cardName],
    ["Applies to", r.match_type === "DEFAULT" ? "Everything else" : `${r.match_type === "MERCHANT" ? "Merchant" : "Category"} ${r.match_value}`],
    ["Reward", r.is_excluded ? "Excluded" : formatBps(r.reward_rate_bps)]];
  if (r.is_capped) facts.push(["Cap", `${formatPaise(r.cap_amount_paise)} ${windowLabel(r.cap_window_type)}`]);
  if (r.min_txn_paise) facts.push(["Minimum", formatPaise(r.min_txn_paise)]);
  return facts;
}
export async function renderSetup(ctx: Ctx): Promise<HTMLElement> {
  const uid = ctx.user.user_id;
  const [cards, rules] = await Promise.all([api.listCards(uid), api.listRules(uid)]);
  const root = h("div", { class: "stack" });
  const cardName = new Map(cards.map((c) => [c.card_id, c.display_name]));

  const cardsSec = h("section", { class: "panel compact" },
    h("div", { class: "row between" }, h("h2", null, "Cards"),
      h("button", { class: "btn sm primary", onclick: () => openModal("New card", (close) => cardForm(ctx, cards, null, close)) }, "+ Add card")));
  if (!cards.length) cardsSec.append(empty("No cards yet. Add your first card to start tracking spend and rewards."));
  else cardsSec.append(h("ul", { class: "items" }, cards.map((c) => item(
    h("strong", null, c.display_name),
    cardFacts(c),
    c.is_active ? null : badge("Inactive", "off"),
    kebab(`Actions for ${c.display_name}`, [
      { label: "Edit", run: () => openModal(`Edit ${c.display_name}`, (close) => cardForm(ctx, cards, c, close)) },
      { label: c.is_active ? "Deactivate" : "Reactivate", run: () => toggleCard(ctx, c) },
      { label: "Delete", danger: true, run: () => deleteCard(ctx, c) },
    ])))));

  const rulesSec = h("section", { class: "panel compact" },
    h("div", { class: "row between" }, h("h2", null, "Reward rules"),
      h("button", { class: "btn sm primary", disabled: !cards.length, onclick: () => openModal("New reward rule", (close) => ruleForm(ctx, cards, rules, null, close)) }, "+ Add rule")));
  if (!rules.length) rulesSec.append(empty(cards.length ? "No reward rules yet. Without rules, purchases earn 0 rewards." : "Create a card first, then add its reward rules."));
  else {
    rulesSec.append(h("ul", { class: "items" }, byPrecedence(rules).map((r) => item(
      h("strong", null, r.rule_name),
      ruleFacts(r, cardName.get(r.card_id) ?? r.card_id),
      r.is_active ? null : badge("Inactive", "off"),
      kebab(`Actions for ${r.rule_name}`, [
        { label: "Edit", run: () => openModal(`Edit ${r.rule_name}`, (close) => ruleForm(ctx, cards, rules, r, close)) },
        { label: r.is_active ? "Deactivate" : "Reactivate", run: async () => {
          const res = await api.updateRule(uid, { ...r, is_active: !r.is_active });
          await ctx.afterWrite(done(`Rule “${r.rule_name}”`, r.is_active ? "deactivated" : "reactivated"), res.pipeline);
        } },
        { label: "Delete", danger: true, run: () => deleteRule(ctx, r) },
      ])))));
  }

  root.append(cardsSec, rulesSec);
  return root;
}
