import { ApiError, api } from "../api";
import { formatPaise, ParseError, parseRupeesToPaise, parseWholeNumber } from "../money";
import type { Ctx } from "../state";
import type { Card, RunPayload, TransactionBody, TxnType } from "../types";
import { badge, busy, check, checked, disclosure, empty, field, h, select, table, textInput, todayIso, toast, toastRun, val } from "../ui";

let lastRun: RunPayload | null = null;
let lastRunUser = "";

function cardOptions(cards: Card[]): [string, string][] {
  return cards.map((c) => [c.card_id, `${c.display_name} (${c.card_id})${c.is_active ? "" : " — inactive"}`]);
}

function wire(form: HTMLFormElement, fn: () => Promise<void>): void {
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const btn = form.querySelector<HTMLButtonElement>("button[type=submit]");
    void busy(btn, async () => {
      try { await fn(); } catch (e) {
        if (e instanceof ParseError) toast("warn", "Check your input", [e.message]);
        else if (e instanceof ApiError && e.status === 409 && /deactivated/i.test(String(e.detail)))
          toast("error", "Card is deactivated — purchase not recorded", [String(e.detail), "Reactivate it on the Setup tab, or record a payment/refund/fee instead."], 10000);
        else throw e;
      }
    });
  });
}

/** A run that finished with status FAILED comes back as HTTP 500 with the normal run body. */
function runFromError(e: unknown): RunPayload | null {
  return e instanceof ApiError && e.status === 500 && e.body && typeof e.body === "object" ? (e.body as RunPayload) : null;
}

function resultPanel(res: RunPayload): HTMLElement {
  const rejected = res.txn_ref !== undefined && !res.transaction;
  return h("div", { class: "result" },
    h("div", { class: "row wrap" }, badge(res.status ?? "—"),
      res.txn_ref ? h("span", null, "Reference ", h("code", null, res.txn_ref), " (use it as “Original txn ref” when recording a refund)") : null),
    rejected ? h("p", { class: "warn-text" }, "The entry was stored but silver rejected it (unknown card, EMI tenure not offered, refund pointing at nothing…). See Data quality for details.") : null,
    res.ingest?.length ? table([
      { head: "File", cell: (i: NonNullable<RunPayload["ingest"]>[number]) => i.source_file },
      { head: "Status", cell: (i) => i.status },
      { head: "Read", cls: "num", cell: (i) => i.rows_read },
      { head: "Loaded", cls: "num", cell: (i) => i.rows_loaded },
      { head: "Duplicate", cls: "num", cell: (i) => i.rows_duplicate },
      { head: "Quarantined", cls: "num", cell: (i) => i.rows_quarantined },
    ], res.ingest) : null,
    res.rows ? h("p", { class: "muted" }, `Rows — bronze ${res.rows.bronze}, silver ${res.rows.silver}, gold ${res.rows.gold}`) : null);
}

export async function renderTransactions(ctx: Ctx): Promise<HTMLElement> {
  const uid = ctx.user.user_id;
  const cards = await api.listCards(uid);
  const root = h("div", { class: "stack" });
  if (!cards.length) {
    root.append(h("section", { class: "panel" }, empty("Create a card before adding transactions.",
      h("button", { class: "btn primary", onclick: () => ctx.go("setup") }, "Go to Setup"))));
    return root;
  }

  const lastResult = h("div", { class: "result-host" });
  // writes re-render the page, so the last outcome is kept at module level and re-attached
  if (lastRunUser !== uid) { lastRun = null; lastRunUser = uid; }
  const show = (res: RunPayload) => { lastRun = res; lastResult.replaceChildren(resultPanel(res)); };
  if (lastRun) lastResult.replaceChildren(resultPanel(lastRun));

  // --- manual entry
  const f = h("form", { class: "form grid2", autocomplete: "off" });
  const type = select("txn_type", [["PURCHASE", "Purchase"], ["REFUND", "Refund"], ["FEE", "Fee"], ["PAYMENT", "Payment"]], "PURCHASE");
  const cardSel = select("card_id", cardOptions(cards), (cards.find((c) => c.is_active) ?? cards[0]!).card_id);
  const refField = field("Original txn ref", textInput("ref_txn_id", "", { placeholder: "txn_ref of the purchase" }), "Required for refunds");
  const emiBox = check("emi", false, "Convert to EMI");
  const tenure = select("tenure", [], "");
  const emiRow = h("div", { class: "span2 row wrap" }, emiBox, field("Tenure (months)", tenure));
  const syncTenures = () => {
    const card = cards.find((c) => c.card_id === cardSel.value);
    const ts = card?.emi.allowed_tenures_months ?? [];
    tenure.replaceChildren(...ts.map((t) => h("option", { value: String(t) }, `${t} months`)));
    emiBox.querySelector("input")!.disabled = ts.length === 0 || type.value !== "PURCHASE";
    if (ts.length === 0) emiBox.querySelector("input")!.checked = false;
    tenure.disabled = !emiBox.querySelector("input")!.checked;
  };
  const sync = () => {
    const t = type.value as TxnType;
    refField.hidden = t !== "REFUND";
    emiRow.hidden = t !== "PURCHASE";
    syncTenures();
  };
  f.addEventListener("change", sync);
  f.append(
    field("Card", cardSel), field("Type", type),
    field("Transaction date", textInput("txn_date", todayIso(), { type: "date", required: true })),
    field("Posted date (optional)", textInput("posted_date", "", { type: "date" }), "Cycle is anchored on the posted date when given"),
    field("Merchant", textInput("merchant", "", { maxLength: 200 })),
    field("Description", textInput("description", "", { maxLength: 400 })),
    field("Amount ₹", textInput("amount", "", { inputmode: "decimal", required: true, placeholder: "1250.50" }), "Always positive; the type sets the direction"),
    refField, emiRow,
    h("div", { class: "span2" }, disclosure("Advanced",
      h("div", { class: "form grid2" },
        field("Custom txn ref (optional)", textInput("txn_ref", "", { maxLength: 64 }), "Generated if empty"),
        field("As-of date (optional)", textInput("as_of", "", { type: "date" }), "Cycle statuses are evaluated as of this date (default today)")))),
    h("div", { class: "row end span2" }, h("button", { type: "submit", class: "btn primary" }, "Add transaction")));
  sync();
  wire(f, async () => {
    const t = val(f, "txn_type") as TxnType;
    const emi = t === "PURCHASE" && checked(f, "emi");
    const body: TransactionBody = {
      card_id: val(f, "card_id"),
      txn_date: val(f, "txn_date"),
      posted_date: val(f, "posted_date") || null,
      merchant: val(f, "merchant").trim(),
      description: val(f, "description").trim(),
      amount_paise: parseRupeesToPaise(val(f, "amount")),
      txn_type: t,
      txn_ref: val(f, "txn_ref").trim() || null,
      ref_txn_id: t === "REFUND" ? val(f, "ref_txn_id").trim() || null : null,
      is_emi_converted: emi,
      emi_tenure_months: emi ? parseWholeNumber(val(f, "tenure"), "Tenure") : null,
      as_of: val(f, "as_of") || null,
    };
    if (body.amount_paise === 0) throw new ParseError("Amount must be greater than ₹0");
    try {
      const res = await api.addTransaction(uid, body);
      show(res);
      toastRun(res, `${t.toLowerCase()} of ${formatPaise(body.amount_paise)} added`);
      f.reset(); (f.elements.namedItem("txn_date") as HTMLInputElement).value = todayIso(); sync();
      await ctx.refresh();
    } catch (e) {
      const run = runFromError(e);
      if (run) { show(run); await ctx.refresh(); }
      throw e;
    }
  });

  // --- payment
  const pf = h("form", { class: "form grid2", autocomplete: "off" },
    field("Card", select("card_id", cardOptions(cards), cardSel.value)),
    field("Amount ₹", textInput("amount", "", { inputmode: "decimal", required: true })),
    field("Payment date", textInput("payment_date", todayIso(), { type: "date", required: true })),
    h("div", { class: "row end" }, h("button", { type: "submit", class: "btn primary" }, "Record payment")));
  wire(pf, async () => {
    const paise = parseRupeesToPaise(val(pf, "amount"));
    if (paise === 0) throw new ParseError("Amount must be greater than ₹0");
    const res = await api.recordPayment(uid, val(pf, "card_id"), paise, val(pf, "payment_date") || undefined);
    show(res);
    toastRun(res, `Payment of ${formatPaise(paise)} recorded`);
    pf.reset(); (pf.elements.namedItem("payment_date") as HTMLInputElement).value = todayIso();
    await ctx.refresh();
  });

  // --- CSV upload
  const file = h("input", { type: "file", name: "file", accept: ".csv,text/csv", required: true });
  const uf = h("form", { class: "form grid2" },
    field("CSV file", file, "Max 5 MB, UTF-8. Re-uploading the same file adds nothing."),
    field("As-of date (optional)", textInput("as_of", "", { type: "date" })),
    h("div", { class: "span2" }, disclosure("CSV format",
      h("p", null, "Header row with these columns (order free):"),
      h("p", null, h("code", null, "card_id, txn_date, amount, txn_type"), " (required) and ", h("code", null, "posted_date, merchant, description, txn_ref, ref_txn_id, is_emi_converted, emi_tenure_months"), " (optional)."),
      h("p", { class: "muted" }, "Dates are YYYY-MM-DD, amounts are in ₹ as decimals, txn_type is PURCHASE | REFUND | PAYMENT | FEE."))),
    h("div", { class: "row end span2" }, h("button", { type: "submit", class: "btn primary" }, "Upload and run pipeline")));
  wire(uf, async () => {
    const chosen = file.files?.[0];
    if (!chosen) throw new ParseError("Choose a CSV file first");
    try {
      const res = await api.uploadCsv(uid, chosen, val(uf, "as_of") || undefined);
      show(res);
      toastRun(res, `Uploaded ${chosen.name}`);
      uf.reset();
      await ctx.refresh();
    } catch (e) {
      const run = runFromError(e);
      if (run) { show(run); await ctx.refresh(); }
      throw e;
    }
  });

  // --- manual re-run
  const asOf = textInput("as_of", "", { type: "date" });
  const runBtn = h("button", { class: "btn", onclick: (e: Event) => {
    void busy(e.currentTarget as HTMLButtonElement, async () => {
      try {
        const res = await api.runPipeline(uid, asOf.value || undefined);
        show(res);
        toastRun(res, "Pipeline re-run");
        await ctx.refresh();
      } catch (err) {
        const run = runFromError(err);
        if (run) { show(run); await ctx.refresh(); }
        throw err;
      }
    });
  } }, "Re-run pipeline");

  root.append(
    h("section", { class: "panel" }, h("h2", null, "Add a transaction"), f),
    h("section", { class: "panel" }, h("h2", null, "Record a card payment"), pf,
      h("p", { class: "muted" }, "To settle a whole statement in one go, use “Mark cleared” on a billed cycle in Overview.")),
    h("section", { class: "panel" }, h("h2", null, "Import CSV"), uf),
    h("section", { class: "panel" }, h("h2", null, "Pipeline"),
      h("p", { class: "muted" }, "Rebuilds silver and gold from everything you have entered or uploaded. Safe to repeat: results are identical, nothing is duplicated."),
      h("div", { class: "row wrap" }, field("As-of date (optional)", asOf), runBtn)),
    lastResult);
  return root;
}


