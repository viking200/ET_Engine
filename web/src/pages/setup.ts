import { ApiError, api } from "../api";
import { bpsToInput, formatBps, formatPaise, paiseToInput, ParseError, parsePercentToBps, parseRupeesToPaise, parseWholeNumber } from "../money";
import type { Ctx } from "../state";
import type { CapWindowType, Card, DeleteResult, Mapping, MatchKind, MatchType, Rule } from "../types";
import {
  badge, busy, check, checked, confirmDialog, disclosure, empty, field, h, openModal, select, table, textInput, toast,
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
  if (lines.length) toast("warn", "Config lint warnings", lines, 9000);
}

function reportDelete(kind: string, id: string, r: DeleteResult): { what: string } {
  if (r.action === "deactivated") {
    toast("info", `${kind} ${id} deactivated, not deleted`, ["It is referenced by transaction/reward history, so it was kept and switched off. You can reactivate it any time."], 8000);
    return { what: `${kind} ${id} deactivated` };
  }
  return { what: `${kind} ${id} deleted` };
}

// --- cards ----------------------------------------------------------------------------------------
function cardForm(ctx: Ctx, existing: Card | null, close: () => void): HTMLElement {
  const c = existing;
  const f = h("form", { class: "form grid2", autocomplete: "off" });
  const unit = select("reward_unit", [["CASHBACK", "Cashback (₹)"], ["POINTS", "Points"]], c?.reward_unit ?? "CASHBACK");
  const preview = h("small", { class: "hint" });
  const num = textInput("num", String(c?.unit_value_paise_num ?? 1), { inputmode: "numeric", required: true });
  const den = textInput("den", String(c?.unit_value_paise_den ?? 1), { inputmode: "numeric", required: true });
  const upd = () => {
    const n = /^\d+$/.test(num.value) ? Number(num.value) : NaN;
    const d = /^\d+$/.test(den.value) ? Number(den.value) : NaN;
    preview.textContent = n > 0 && d > 0 ? `1 reward unit = ${n}/${d} paise (${n === d ? "1 unit = 1 paise" : `${n} paise per ${d} units`}).` : "Both must be positive whole numbers.";
  };
  num.addEventListener("input", upd); den.addEventListener("input", upd); upd();

  f.append(
    field("Card ID", textInput("card_id", c?.card_id ?? "", { required: true, disabled: !!c }), existing ? "ID cannot change" : "Letters, digits, _ . - (max 64)"),
    field("Display name", textInput("display_name", c?.display_name ?? "", { required: true, maxLength: 120 })),
    field("Issuer", textInput("issuer", c?.issuer ?? "", { required: true, maxLength: 120 })),
    field("Network (optional)", textInput("network", c?.network ?? "", { maxLength: 120 })),
    field("Currency", textInput("currency", c?.currency ?? "INR", { required: true, maxLength: 3 }), "3-letter code"),
    field("Cycle start day", textInput("cycle_start_day", String(c?.cycle_start_day ?? 1), { inputmode: "numeric", required: true }), "1–28; a cycle ends the day before the next start"),
    field("Due days after cycle end", textInput("due_days", String(c?.due_days_after_cycle_end ?? 20), { inputmode: "numeric", required: true }), "0–60"),
    field("Reward unit", unit),
    field("Unit value numerator (paise)", num), field("Unit value denominator", den),
    h("div", { class: "span2" }, preview),
    h("div", { class: "span2" }, disclosure("EMI terms (optional)",
      h("div", { class: "form grid2" },
        field("Processing fee %", textInput("fee_pct", bpsToInput(c?.emi.processing_fee_bps ?? 0), { inputmode: "decimal" })),
        field("Minimum fee ₹", textInput("fee_min", paiseToInput(c?.emi.processing_fee_min_paise ?? 0), { inputmode: "decimal" })),
        field("Interest % per year", textInput("interest_pct", bpsToInput(c?.emi.interest_rate_bps_annual ?? 0), { inputmode: "decimal" })),
        field("Allowed tenures (months)", textInput("tenures", (c?.emi.allowed_tenures_months ?? []).join(", "), { placeholder: "3, 6, 9, 12" }), "Comma-separated; empty = EMI not offered")))),
    ...(c ? [h("div", { class: "span2" }, check("is_active", c.is_active, "Active (inactive cards keep history but refuse new purchases)"))] : []),
    h("div", { class: "row end span2" },
      h("button", { type: "button", class: "btn", onclick: close }, "Cancel"),
      h("button", { type: "submit", class: "btn primary" }, existing ? "Save card" : "Create card")));

  submitter(f, async () => {
    const tenures = val(f, "tenures").split(",").map((s) => s.trim()).filter(Boolean).map((s) => parseWholeNumber(s, "Tenure"));
    const body: Card = {
      card_id: existing ? existing.card_id : val(f, "card_id").trim(),
      display_name: val(f, "display_name").trim(),
      issuer: val(f, "issuer").trim(),
      network: val(f, "network").trim() || null,
      currency: val(f, "currency").trim().toUpperCase(),
      cycle_start_day: parseWholeNumber(val(f, "cycle_start_day"), "Cycle start day"),
      due_days_after_cycle_end: parseWholeNumber(val(f, "due_days"), "Due days"),
      reward_unit: val(f, "reward_unit") as Card["reward_unit"],
      unit_value_paise_num: parseWholeNumber(val(f, "num"), "Unit value numerator"),
      unit_value_paise_den: parseWholeNumber(val(f, "den"), "Unit value denominator"),
      emi: {
        processing_fee_bps: val(f, "fee_pct").trim() ? parsePercentToBps(val(f, "fee_pct")) : 0,
        processing_fee_min_paise: val(f, "fee_min").trim() ? parseRupeesToPaise(val(f, "fee_min")) : 0,
        interest_rate_bps_annual: val(f, "interest_pct").trim() ? parsePercentToBps(val(f, "interest_pct")) : 0,
        allowed_tenures_months: tenures,
      },
      is_active: existing ? checked(f, "is_active") : true,
    };
    const r = existing ? await api.updateCard(ctx.user.user_id, body) : await api.createCard(ctx.user.user_id, body);
    close();
    lint(r.lint_warnings);
    await ctx.afterWrite(`Card ${body.card_id} ${existing ? "saved" : "created"}`, r.pipeline);
  });
  return f;
}

async function deleteCard(ctx: Ctx, c: Card): Promise<void> {
  const ok = await confirmDialog(`Delete card ${c.card_id}?`,
    "A card with no history is deleted. If it has transactions it is only deactivated (history is kept). A card that still has reward rules cannot be deleted until its rules are removed.", "Delete", true);
  if (!ok) return;
  try {
    const r = await api.deleteCard(ctx.user.user_id, c.card_id);
    await ctx.afterWrite(reportDelete("Card", c.card_id, r).what, r.pipeline);
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) toast("error", "Card not deleted — it still has reward rules", [String(e.detail), "Delete or deactivate those rules first, or deactivate the card instead."], 10000);
    else toastError(e);
  }
}

async function toggleCard(ctx: Ctx, c: Card): Promise<void> {
  const r = await api.updateCard(ctx.user.user_id, { ...c, is_active: !c.is_active });
  await ctx.afterWrite(`Card ${c.card_id} ${c.is_active ? "deactivated" : "reactivated"}`, r.pipeline);
}

// --- rules ----------------------------------------------------------------------------------------
const WINDOWS: [CapWindowType, string][] = [
  ["CYCLE", "Billing cycle"], ["MONTH", "Calendar month"], ["QUARTER", "Calendar quarter"], ["YEAR", "Calendar year"], ["ROLLING_90D", "Rolling 90 days"],
];

function ruleForm(ctx: Ctx, cards: Card[], existing: Rule | null, close: () => void): HTMLElement {
  const r = existing;
  const f = h("form", { class: "form grid2", autocomplete: "off" });
  const matchType = select("match_type", [["MERCHANT", "Merchant"], ["CATEGORY", "Category"], ["DEFAULT", "Default (everything else)"]], r?.match_type ?? "MERCHANT");
  const matchValue = textInput("match_value", r?.match_value ?? "", { placeholder: "e.g. AMAZON or GROCERY" });
  const rate = textInput("rate", bpsToInput(r?.reward_rate_bps ?? 0), { inputmode: "decimal", required: true });
  const excluded = check("is_excluded", r?.is_excluded ?? false, "Excluded (earns nothing; rate forced to 0%)");
  const capped = check("is_capped", r?.is_capped ?? false, "Capped");
  const capAmt = textInput("cap_amount", r?.cap_amount_paise ? paiseToInput(r.cap_amount_paise) : "", { inputmode: "decimal", placeholder: "₹ per window" });
  const capWin = select("cap_window", WINDOWS, r && r.cap_window_type !== "NONE" ? r.cap_window_type : "CYCLE");
  const capGroup = textInput("cap_group", r?.cap_group ?? "", { placeholder: "shared bucket id" });
  const q = <T extends HTMLElement>(el: HTMLElement, n: string) => el.querySelector<T>(`[name=${n}]`)!;

  const sync = () => {
    const isDefault = matchType.value === "DEFAULT";
    matchValue.disabled = isDefault;
    if (isDefault) matchValue.value = "";
    const ex = q<HTMLInputElement>(excluded, "is_excluded").checked;
    const cap = q<HTMLInputElement>(capped, "is_capped");
    if (ex) { cap.checked = false; rate.value = "0"; }
    cap.disabled = ex;
    rate.disabled = ex;
    const on = cap.checked && !ex;
    capAmt.disabled = capWin.disabled = capGroup.disabled = !on;
  };

  f.append(
    field("Rule ID", textInput("rule_id", r?.rule_id ?? "", { required: true, disabled: !!r }), r ? "ID cannot change" : "Letters, digits, _ . -"),
    field("Card", select("card_id", cards.map((c) => [c.card_id, `${c.display_name} (${c.card_id})${c.is_active ? "" : " — inactive"}`]), r?.card_id ?? cards[0]?.card_id ?? "")),
    field("Rule name", textInput("rule_name", r?.rule_name ?? "", { required: true, maxLength: 120 })),
    field("Priority", textInput("priority", String(r?.priority ?? 10), { inputmode: "numeric", required: true }), "Lower number wins; give DEFAULT the highest"),
    field("Match on", matchType),
    field("Match value", matchValue, "Canonical merchant or category (stored upper-case)"),
    field("Reward rate %", rate, "e.g. 1.5 for 1.5% — max 2 decimals"),
    field("Minimum transaction ₹", textInput("min_txn", paiseToInput(r?.min_txn_paise ?? 0), { inputmode: "decimal" }), "Smaller transactions fall through to the next rule"),
    h("div", { class: "span2 row wrap" }, excluded, capped),
    field("Cap amount ₹", capAmt), field("Cap window", capWin),
    field("Cap group", capGroup, "Rules sharing a group (per card) share one cap bucket and must use the same amount and window"),
    h("div", { class: "span2" }, check("is_active", r?.is_active ?? true, "Active")),
    h("div", { class: "row end span2" },
      h("button", { type: "button", class: "btn", onclick: close }, "Cancel"),
      h("button", { type: "submit", class: "btn primary" }, existing ? "Save rule" : "Create rule")));
  matchType.addEventListener("change", sync);
  f.addEventListener("change", sync);
  sync();

  submitter(f, async () => {
    const isCapped = checked(f, "is_capped");
    const isExcluded = checked(f, "is_excluded");
    const isDefault = val(f, "match_type") === "DEFAULT";
    const body: Rule = {
      rule_id: existing ? existing.rule_id : val(f, "rule_id").trim(),
      card_id: val(f, "card_id"),
      rule_name: val(f, "rule_name").trim(),
      match_type: val(f, "match_type") as MatchType,
      match_value: isDefault ? null : val(f, "match_value").trim() || null,
      priority: parseWholeNumber(val(f, "priority"), "Priority"),
      reward_rate_bps: isExcluded ? 0 : parsePercentToBps(val(f, "rate")),
      is_excluded: isExcluded,
      min_txn_paise: val(f, "min_txn").trim() ? parseRupeesToPaise(val(f, "min_txn")) : 0,
      is_capped: isCapped,
      cap_amount_paise: isCapped ? parseRupeesToPaise(val(f, "cap_amount")) : null,
      cap_window_type: isCapped ? (val(f, "cap_window") as CapWindowType) : "NONE",
      cap_group: isCapped ? val(f, "cap_group").trim() || null : null,
      is_active: checked(f, "is_active"),
    };
    const res = existing ? await api.updateRule(ctx.user.user_id, body) : await api.createRule(ctx.user.user_id, body);
    close();
    lint(res.lint_warnings);
    await ctx.afterWrite(`Rule ${body.rule_id} ${existing ? "saved" : "created"}`, res.pipeline);
  });
  return f;
}

async function deleteRule(ctx: Ctx, r: Rule): Promise<void> {
  if (!(await confirmDialog(`Delete rule ${r.rule_id}?`, "If rewards were already granted under this rule it is deactivated instead of deleted. Rewards are recomputed.", "Delete", true))) return;
  const res = await api.deleteRule(ctx.user.user_id, r.rule_id);
  await ctx.afterWrite(reportDelete("Rule", r.rule_id, res).what, res.pipeline);
}

// --- merchant mappings --------------------------------------------------------------------------
function mappingForm(ctx: Ctx, existing: Mapping | null, close: () => void): HTMLElement {
  const m = existing;
  const f = h("form", { class: "form grid2", autocomplete: "off" });
  f.append(
    field("Mapping ID", textInput("map_id", m?.map_id ?? "", { required: true, disabled: !!m })),
    field("Match kind", select("match_kind", [["EXACT", "Exact"], ["PREFIX", "Starts with"], ["CONTAINS", "Contains"]], m?.match_kind ?? "CONTAINS")),
    field("Merchant text pattern", textInput("pattern", m?.merchant_pattern ?? "", { required: true }), "Matched against the upper-cased statement text"),
    field("Canonical merchant", textInput("canonical", m?.canonical_merchant ?? "", { required: true }), "What reward rules match on"),
    field("Category", textInput("category", m?.category ?? "", { required: true })),
    field("MCC (optional)", textInput("mcc", m?.mcc_code ?? "", { inputmode: "numeric", maxLength: 4, placeholder: "4 digits" })),
    field("Priority", textInput("priority", String(m?.priority ?? 10), { inputmode: "numeric", required: true }), "Lower number wins"),
    h("div", null, check("is_active", m?.is_active ?? true, "Active")),
    h("div", { class: "row end span2" },
      h("button", { type: "button", class: "btn", onclick: close }, "Cancel"),
      h("button", { type: "submit", class: "btn primary" }, existing ? "Save mapping" : "Create mapping")));
  submitter(f, async () => {
    const body: Mapping = {
      map_id: existing ? existing.map_id : val(f, "map_id").trim(),
      match_kind: val(f, "match_kind") as MatchKind,
      merchant_pattern: val(f, "pattern").trim(),
      canonical_merchant: val(f, "canonical").trim(),
      category: val(f, "category").trim(),
      mcc_code: val(f, "mcc").trim() || null,
      priority: parseWholeNumber(val(f, "priority"), "Priority"),
      is_active: checked(f, "is_active"),
    };
    const res = existing ? await api.updateMapping(ctx.user.user_id, body) : await api.createMapping(ctx.user.user_id, body);
    close();
    lint(res.lint_warnings);
    await ctx.afterWrite(`Mapping ${body.map_id} ${existing ? "saved" : "created"}`, res.pipeline);
  });
  return f;
}

// --- page -----------------------------------------------------------------------------------------
const act = (label: string, fn: (b: HTMLButtonElement) => Promise<void>, cls = "") =>
  h("button", { class: `btn sm ${cls}`, onclick: (e: Event) => { void busy(e.currentTarget as HTMLButtonElement, () => fn(e.currentTarget as HTMLButtonElement)); } }, label);

export async function renderSetup(ctx: Ctx): Promise<HTMLElement> {
  const uid = ctx.user.user_id;
  const [cards, rules, maps] = await Promise.all([api.listCards(uid), api.listRules(uid), api.listMappings(uid)]);
  const root = h("div", { class: "stack" });

  // cards
  const cardsSec = h("section", { class: "panel" },
    h("div", { class: "row between" }, h("h2", null, "Cards"),
      h("button", { class: "btn primary", onclick: () => openModal("New card", (close) => cardForm(ctx, null, close)) }, "+ Add card")));
  if (!cards.length) cardsSec.append(empty("No cards yet. Add your first card to start tracking spend and rewards."));
  else cardsSec.append(table<Card>([
    { head: "Card", cell: (c) => h("div", null, h("strong", null, c.display_name), h("div", { class: "muted" }, `${c.card_id} · ${c.issuer}${c.network ? " · " + c.network : ""}`)) },
    { head: "Billing", cell: (c) => `Cycle starts day ${c.cycle_start_day}, due +${c.due_days_after_cycle_end}d` },
    { head: "Rewards", cell: (c) => `${c.reward_unit === "POINTS" ? "Points" : "Cashback"} · ${c.unit_value_paise_num}/${c.unit_value_paise_den} paise per unit` },
    { head: "EMI", cell: (c) => c.emi.allowed_tenures_months.length ? `${c.emi.allowed_tenures_months.join("/")} mo · fee ${formatBps(c.emi.processing_fee_bps)} (min ${formatPaise(c.emi.processing_fee_min_paise)}) · ${formatBps(c.emi.interest_rate_bps_annual)} p.a.` : "—" },
    { head: "Status", cell: (c) => badge(c.is_active ? "Active" : "Inactive", c.is_active ? "ok" : "off") },
    { head: "", cls: "actions", cell: (c) => h("div", { class: "row wrap" },
      h("button", { class: "btn sm", onclick: () => openModal(`Edit ${c.card_id}`, (close) => cardForm(ctx, c, close)) }, "Edit"),
      act(c.is_active ? "Deactivate" : "Reactivate", () => toggleCard(ctx, c)),
      act("Delete", () => deleteCard(ctx, c), "danger")) },
  ], cards));

  // rules
  const rulesSec = h("section", { class: "panel" },
    h("div", { class: "row between" }, h("h2", null, "Reward rules"),
      h("button", { class: "btn primary", disabled: !cards.length, title: cards.length ? "" : "Create a card first", onclick: () => openModal("New reward rule", (close) => ruleForm(ctx, cards, null, close)) }, "+ Add rule")));
  if (!rules.length) rulesSec.append(empty(cards.length ? "No reward rules yet. Without rules, purchases earn 0 rewards." : "Create a card first, then add its reward rules."));
  else {
    rulesSec.append(table<Rule>([
      { head: "Rule", cell: (r) => h("div", null, h("strong", null, r.rule_name), h("div", { class: "muted" }, `${r.rule_id} · card ${r.card_id}`)) },
      { head: "Matches", cell: (r) => r.match_type === "DEFAULT" ? "Everything else" : `${r.match_type.toLowerCase()} ${r.match_value}` },
      { head: "Prio", cls: "num", cell: (r) => r.priority },
      { head: "Rate", cls: "num", cell: (r) => r.is_excluded ? badge("Excluded", "off") : formatBps(r.reward_rate_bps) },
      { head: "Cap", cell: (r) => r.is_capped ? `${formatPaise(r.cap_amount_paise)} / ${r.cap_window_type.toLowerCase().replace("_", " ")} · group ${r.cap_group}` : "—" },
      { head: "Min txn", cls: "num", cell: (r) => r.min_txn_paise ? formatPaise(r.min_txn_paise) : "—" },
      { head: "Status", cell: (r) => badge(r.is_active ? "Active" : "Inactive", r.is_active ? "ok" : "off") },
      { head: "", cls: "actions", cell: (r) => h("div", { class: "row wrap" },
        h("button", { class: "btn sm", onclick: () => openModal(`Edit ${r.rule_id}`, (close) => ruleForm(ctx, cards, r, close)) }, "Edit"),
        act(r.is_active ? "Deactivate" : "Reactivate", async () => {
          const res = await api.updateRule(uid, { ...r, is_active: !r.is_active });
          await ctx.afterWrite(`Rule ${r.rule_id} ${r.is_active ? "deactivated" : "reactivated"}`, res.pipeline);
        }),
        act("Delete", () => deleteRule(ctx, r), "danger")) },
    ], rules));
  }

  // mappings
  const mapSec = h("section", { class: "panel" },
    h("div", { class: "row between" }, h("h2", null, "Merchant mappings"),
      h("button", { class: "btn primary", onclick: () => openModal("New merchant mapping", (close) => mappingForm(ctx, null, close)) }, "+ Add mapping")),
    h("p", { class: "muted" }, "Turn raw statement text into a canonical merchant and category, which reward rules then match on."));
  if (!maps.length) mapSec.append(empty("No mappings yet. Transactions are matched to rules using their raw merchant text only."));
  else mapSec.append(table<Mapping>([
    { head: "Mapping", cell: (m) => h("strong", null, m.map_id) },
    { head: "When text", cell: (m) => `${m.match_kind.toLowerCase()} “${m.merchant_pattern}”` },
    { head: "Merchant", cell: (m) => m.canonical_merchant },
    { head: "Category", cell: (m) => m.category },
    { head: "MCC", cell: (m) => m.mcc_code ?? "—" },
    { head: "Prio", cls: "num", cell: (m) => m.priority },
    { head: "Status", cell: (m) => badge(m.is_active ? "Active" : "Inactive", m.is_active ? "ok" : "off") },
    { head: "", cls: "actions", cell: (m) => h("div", { class: "row wrap" },
      h("button", { class: "btn sm", onclick: () => openModal(`Edit ${m.map_id}`, (close) => mappingForm(ctx, m, close)) }, "Edit"),
      act(m.is_active ? "Deactivate" : "Reactivate", async () => {
        const res = await api.updateMapping(uid, { ...m, is_active: !m.is_active });
        await ctx.afterWrite(`Mapping ${m.map_id} ${m.is_active ? "deactivated" : "reactivated"}`, res.pipeline);
      }),
      act("Delete", async () => {
        if (!(await confirmDialog(`Delete mapping ${m.map_id}?`, "Mappings are removed permanently and silver/gold are rebuilt.", "Delete", true))) return;
        const res = await api.deleteMapping(uid, m.map_id);
        await ctx.afterWrite(`Mapping ${m.map_id} deleted`, res.pipeline);
      }, "danger")) },
  ], maps));

  root.append(cardsSec, rulesSec, mapSec);
  return root;
}
