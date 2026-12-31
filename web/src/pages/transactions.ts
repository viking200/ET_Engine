import { done } from "../actionToast";
import { bold } from "../bold";
import {
  categoriesIn, categoryOf, cycleForDate, filterCount, filterHistory, type HistoryFilter, merchantName, NO_FILTER, paidCycleText,
  SORT_OPTIONS, type SortKey, sortHistory, txnTone, TYPE_NAMES,
} from "../historyView";
import { futureDateNote } from "../futureDate";
import { ApiError, api, safeText } from "../api";
import {
  AGAIN_NOTE, batchOf, batchPurchasesFor, type BatchPurchase, buildRows, canAddUnlinked, cardsRewritten, claimsBefore, type ColRole, detectMapping,
  editorColumns, type ImportRow, IMPORT_TYPE_LABELS, type ImportType, linkValue, type Mapping, parseCsv, parseStatementDate,
  pickLink, pinnedColumns, type RecordedPurchases, recordedKey, REFERENCE_NOTE, refKey, ROLE_LABELS, SAMPLE_CSV, setSkip, setUnlinked,
  toEngineCsv, uploadedRows, validateAll, withRole,
} from "../csvImport";
import { loadError, loadInto, placeIn, uploadProblems, uploadProblemsView } from "../errorView";
import { displayCase, entryOptions, entryText, RULE_ONLY } from "../combo";
import { dateBox } from "../datePicker";
import { isFailedRun, NO_PURCHASES, NO_TRANSACTIONS, updateFailed } from "../failedUpdate";
import { deleteDiscards } from "../homeGuard";
import { mccHelp, mccSuggestions, txnMcc } from "../mcc";
import { categoryPreview, type MerchantEntry, merchantLookup, ofPurchase, OTHER, purchasesByName, sameName, storedName } from "../merchantMap";
import { formatPaise, ParseError, paiseToInput, parseRupeesToPaise, parseWholeNumber } from "../money";
import { amountSaveError, amountTextError, limitMccLength, MCC_DIGITS_ONLY, MCC_LENGTH, mccSaveError, mccTextError } from "../numericInput";
import {
  AMOUNT_PLACEHOLDER, amountPlaceholder, autofillRefund, dropPrefills, linkedFields, lockFields, NO_FIELDS, overrideNotes, REFUND_NOTE, type RefundFields, refundableHint, refundAmountError,
  refundLock, remainingRefundable, UNLINKED_NOTE,
} from "../refund";
import { readAll, READ_LIMIT } from "../pageReads";
import { fileProblem, fileProblemView, QUARANTINE_ROUTE } from "../quarantineView";
import { keepArrowStep } from "../selectKeys";
import { BARS_AFTER_MS, skeleton } from "../skeleton";
import type { Ctx, FrameCtx } from "../state";
import { deleteView, dialogTone, isFromFile, type LedgerEntry, ledgerByTxn, mccBadge, slipFor, slipView, type TxnRow, wireReadMore } from "../txnDetail";
import type { Card, CycleSummary, EmiRow, KnownMerchant, Rule, RunPayload, SilverTxn, TransactionBody, TxnType } from "../types";
import {
  badge, busy, checked, closeBeside, combobox, confirmDialog, disclosure, empty, field, h, kebab, select, slideRoom, table, textInput,
  todayIso, toast, toastError, toastRun, val,
} from "../ui";
import { openMerchant } from "./setup";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
/** Rows the server takes in one file, unless it is set up otherwise (`DEFAULT_MAX_ROWS` in bronze.py), which the page cannot know. So this is
 *  said before any work goes into a longer file, but refusing it is left to the server. */
const MAX_IMPORT_ROWS = 1000;
const grouped = (n: number): string => n.toLocaleString("en-IN");
const DESC_MAX = 100, DESC_HINT = "100 characters max allowed", DESC_FULL = "Max character limit reached";
const SLIP_MS = 180;  // keep in step with --slip-ms in style.css
const TYPE_LABEL: Record<SilverTxn["txn_type"], string> = { PURCHASE: "Purchase", REFUND: "Refund", FEE: "Card fee", PAYMENT: "Repayment" };

/** replaceChildren that skips null/false (conditional children). */
function put(el: Element, ...kids: (Node | string | null | false | undefined)[]): void {
  el.replaceChildren(...kids.filter((k): k is Node | string => k !== null && k !== false && k !== undefined));
}

function cardOptions(cards: Card[]): [string, string][] {
  return cards.map((c) => [c.card_id, `${c.display_name}${c.is_active ? "" : " (inactive)"}`]);
}

/** A labelled box with things of its own under it (hints, a warning). */
function boxed(label: string, input: HTMLElement, id: string, control: HTMLElement, ...below: (HTMLElement | null)[]): HTMLElement {
  input.id = id;
  return h("div", { class: "field" }, h("label", { class: "lbl", for: id }, label), control, below);
}

/** The warning under a box: slides in under it, is read out, and marks the box while it is up. */
function inputWarning(input: HTMLInputElement, id: string): { el: HTMLElement; show(msg: string | null): void } {
  const room = slideRoom({ id, role: "alert" });
  let shown: string | null = null;
  return {
    el: room.el,
    show(msg) {
      if (msg) input.setAttribute("aria-invalid", "true"); else input.removeAttribute("aria-invalid");
      if (msg === shown) return; // the same words are not read out again
      shown = msg;
      room.replaceChildren(...(msg ? [h("small", { class: "field-error" }, msg)] : []));
    },
  };
}

/** The head of an entry panel: a band in the panel's colour, with what it records and one line on it. Its title (`id`) names the form under it:
 *  both have a box for the card and one for the amount. */
const bandHead = (title: string, tag: string, line: string, id: string): HTMLElement =>
  h("div", { class: "band-head" }, h("div", { class: "row between wrap" }, h("h2", { id }, title), badge(tag, "tone-badge")), h("p", null, line));

function shortDate(iso: string): string {
  const d = parseStatementDate(iso);
  if (!d) return iso;
  const [y, m, day] = d.split("-");
  return `${day} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m) - 1]} ${y}`;
}

function refundableNote(left: number, amount: number): string {
  return left === 0 ? " · fully refunded" : left < amount ? ` · ${formatPaise(left)} refundable` : "";
}

function purchaseLabel(t: SilverTxn, left = remainingRefundable(t)): string {
  return `${shortDate(t.txn_date)} · ${t.merchant_raw || t.merchant_key} · ${formatPaise(t.amount_paise)}${refundableNote(left, t.amount_paise)}`;
}

/** A purchase row of the file being imported, as offered to a refund row of the same file. */
function batchLabel(p: BatchPurchase): string {
  const r = p.row;
  return `Line ${r.line} · ${shortDate(r.txn_date)} · ${r.merchant || "—"} · ${formatPaise(r.amount_paise)}${refundableNote(p.refundable, r.amount_paise ?? 0)}`;
}

function wire(form: HTMLFormElement, fn: () => Promise<void>): void {
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const btn = form.querySelector<HTMLButtonElement>("button[type=submit]");
    void busy(btn, async () => {
      try { await fn(); } catch (e) {
        if (e instanceof ParseError) toast("warn", "Check your input", [e.message]);
        else if (e instanceof ApiError && e.status === 409 && /deactivated/i.test(String(e.detail)))
          toast("error", "Card is deactivated — purchase not recorded", ["Reactivate it on the Setup tab, or record a payment, refund or fee instead."], 10000);
        else throw e;
      }
    });
  });
}

/** Saves, reports the automatic pipeline run, refreshes. FAILED runs are reported, then rethrown as errors. `hand` is called before the
 *  page is drawn anew, to hand on what is still to be typed: with false after a run that failed, because the server then takes back
 *  what was sent. */
async function save(ctx: FrameCtx, what: string, call: () => Promise<RunPayload>, hand: (stored: boolean) => void): Promise<RunPayload | null> {
  try {
    const res = await call();
    toastRun(res, what);
    if (res.txn_ref !== undefined && !res.transaction)
      toast("warn", "Saved, but the entry was not accepted", ["It may point at a missing purchase or an EMI tenure the card does not offer. See System Health for details."], 10000);
    hand(true);
    await ctx.refresh();
    return res;
  } catch (e) {
    if (isFailedRun(e)) { hand(false); await ctx.refresh(); }
    throw e;
  }
}

/** What the page is drawn from. The history comes by itself. `mapped`: the merchants with a category; null when they could not be loaded. */
interface Basis { cards: Card[]; merchants: KnownMerchant[]; cycles: CycleSummary[]; mapped: MerchantEntry[] | null; rules: Rule[] }
/** What someone made of the history: found again when a save draws the page anew. */
interface HistoryView { card: string; sort: SortKey; filter: HistoryFilter; open: boolean; shown: number }
/** What is typed in the two forms. When something else is saved meanwhile, the page that is drawn anew has it again. */
interface Typed {
  card: string; type: TxnType; date: string; fields: RefundFields; mcc: string; emi: boolean; tenure: string; original: string;
  payment: { card: string; date: string; amount: string };
}
/** Something that would have to be typed again. The card, the date and the type alone are no entry yet. */
const isEntry = (t: Typed): boolean => t.emi || [...Object.values(t.fields), t.mcc, t.original, t.payment.amount].some((v) => v.trim() !== "");
/** The card and the date the two forms are at. They stay for the next entry, until the page is left. A date of null is today's, whatever
 *  day that is by then. */
interface Stand { card: string; date: string | null; payCard: string; payDate: string | null }

export async function renderTransactions(ctx: Ctx): Promise<HTMLElement> {
  const history = Promise.all([ctx.read("history"), ctx.read("ledger").catch(() => null)]); // asked for along with the rest, not after it
  history.catch(() => undefined); // said further down, where it would stand
  const [cards, merchants, cycles, mapped, rules] = await Promise.all([ctx.read("cards"), ctx.read("merchants").catch(() => [] as KnownMerchant[]),
    ctx.read("cycles").then((e) => e.data).catch(() => [] as CycleSummary[]), ctx.read("mappings").catch(() => null), ctx.read("rules").catch(() => [] as Rule[])]);
  return page(ctx, { cards, merchants, cycles, mapped, rules }, ctx.shape.count("history", 5, 10), { history, later: ctx.later, failed: () => ctx.health().then((r) => updateFailed(r.env?.run)) });
}

/** The page until its cards have come: the forms as they will be, with nothing in them to choose from, and out of reach. */
export function transactionsFrame(ctx: FrameCtx): HTMLElement {
  const { shape } = ctx, known = shape.count("cards", 1), card = { card_id: "", display_name: "\u00a0", is_active: true, emi: { allowed_tenures_months: [3] } } as unknown as Card;
  const el = page(ctx, { cards: known ? [card] : [], merchants: [], cycles: [], mapped: [], rules: [] }, shape.count("history", 5, 10));
  el.setAttribute("aria-busy", "true");
  for (const block of el.children) (block as HTMLElement).inert = true;
  if (!known) el.firstElementChild!.replaceChildren(); // what is said without a card is not known to be true yet
  return el;
}

/** What comes after the page itself. `failed`: whether the last update did, which matters only where something is missing. */
interface Coming { history: Promise<[SilverTxn[], LedgerEntry[] | null]>; later: Ctx["later"]; failed(): Promise<boolean> }

/** `coming`: every transaction and what is known of its rewards, on their way; left out for the frame. `rows` of bars stand there until then. */
function page(ctx: FrameCtx, { cards, merchants, cycles, mapped, rules }: Basis, rows: number, coming?: Coming): HTMLElement {
  const uid = ctx.user.user_id;
  /** Nothing is listed at all, and the last update failed: it may have been stopped before the transactions were put back. So an empty
   *  list says nothing here, neither of the history nor of a card's purchases. */
  const unlisted: Promise<boolean> = coming ? coming.history.then(([every]) => !every.length && coming.failed()).catch(() => false) : Promise.resolve(false);
  /** A soft warning under a date field while it holds a date after today. Never blocks saving. */
  const futureNote = (input: HTMLInputElement) => {
    const el = h("small", { class: "soft-warn", role: "status", hidden: true });
    const show = () => {
      const t = futureDateNote(input.value, todayIso());
      el.textContent = t ?? "";
      el.hidden = !t;
    };
    input.addEventListener("input", show);
    input.addEventListener("change", show);
    show();
    return el;
  };
  /** Fix 2B: a muted, non-blocking line under a date field when that card's cycle for the date is already paid. */
  const paidNote = () => h("small", { class: "hint paid-note", hidden: true });
  const showPaid = (el: HTMLElement, card: string, date: string) => {
    const t = paidCycleText(cycleForDate(cycles, card, date));
    el.textContent = t ? t.charAt(0).toUpperCase() + t.slice(1) : "";
    el.hidden = !t;
  };
  const root = h("div", { class: "stack txn-page layered focus-cue" });
  keepArrowStep(root);
  if (!cards.length) {
    root.append(h("section", { class: "panel" }, empty("Create a card before adding transactions.",
      h("button", { class: "btn primary", onclick: () => ctx.go("setup") }, "Go to Setup"))));
    return root;
  }
  // what a file's card cell may name: a card's ID, or its name as Setup shows it
  const knownCards = cards.map((c) => ({ card_id: c.card_id, display_name: c.display_name }));
  const cardName = (id: string) => cards.find((c) => c.card_id === id)?.display_name ?? id;
  const defaultCard = (cards.find((c) => c.is_active) ?? cards[0]!).card_id;

  // Where the forms were on the page before this one: someone who enters the purchases of one card, or of one day, chooses it once
  const today = todayIso(), stood = ctx.desk.get("stand") as Stand | undefined;
  const cardOr = (id: string | undefined): string => (cards.some((c) => c.card_id === id) ? id! : defaultCard);
  const startCard = cardOr(stood?.card), startPayCard = cardOr(stood?.payCard);
  /** Kept as soon as one of them is changed, so that every new drawing of the page has it, whatever the reason for that is. */
  const keepStand = (): void => {
    const dated = (date: string): string | null => (date && date !== today ? date : null);
    ctx.desk.set("stand", { card: cardSel.value, date: dated(dateIn.value), payCard: payCard.value, payDate: dated(payDate.value) } satisfies Stand);
  };

  // What is typed in the forms, for when something else is saved from this page: that draws it anew, and must not cost anyone their entry
  const typed = ctx.desk.get("typed") as Typed | undefined;
  ctx.desk.delete("typed");
  const handOn = (t: Typed): void => { ctx.desk.set("typed", t); };
  const readTyped = (): Typed => ({ card: cardSel.value, type: type.value as TxnType, date: dateIn.value, fields: readFields(), mcc: mcc.input.value, emi: emiInput.checked, tenure: emiInput.checked ? tenure.value : "",
    original: type.value === "REFUND" ? refSel.value : "", payment: { card: payCard.value, date: payDate.value, amount: payAmount.value } });
  const fileChosen = (): boolean => (importPanel.querySelector(".import-body")?.children.length ?? 0) > 1; // the line that says how it went is always there
  /** The form for the category of a merchant (Setup has it too): the one of a purchase below, or of the one that is being entered. */
  const setCategory = async (name: string, category: string): Promise<void> => {
    // a file that was chosen, also when its panel is closed for the moment, cannot be handed on
    if (fileChosen()
      && !(await confirmDialog("Leave the import?", "Saving a category draws this page anew. The file under Import CSV then has to be chosen again, and what you corrected in it is gone.", "Leave it", true))) return;
    const known = mapped ?? (await api.listMappings(uid)); // the page was drawn without them
    openMerchant({ user: ctx.user, afterWrite: (...saved) => { handOn(readTyped()); return ctx.afterWrite(...saved); } }, ofPurchase(name, category, known, rules, merchants), merchants, coming?.history.then(([every]) => purchasesByName(every), () => null));
  };

  // every purchase of a card, for refund pickers (cached for this render; every write re-renders the page): of a part of them it could not be
  // said that there is none. null: they could not be loaded, or not be listed. The first is not cached, so the next look tries again, and
  // neither is ever read as "no purchases".
  const purchaseCache = new Map<string, Promise<SilverTxn[] | null>>();
  const purchasesFor = (card: string): Promise<SilverTxn[] | null> => {
    if (!purchaseCache.has(card))
      purchaseCache.set(card, readAll((offset) => api.transactions(uid, { card_id: card, txn_type: "PURCHASE", limit: READ_LIMIT, offset }))
        .then(async (rows) => (rows.length || !(await unlisted) ? rows.filter((t) => t.source_txn_ref) : null)).catch(() => { purchaseCache.delete(card); return null; }));
    return purchaseCache.get(card)!;
  };
  const NOT_LOADED = "Purchases could not be loaded. Change the date or card to try again.", CHOOSE = "Choose the original purchase";
  const whyNone = async (): Promise<string> => ((await unlisted) ? NO_PURCHASES : NOT_LOADED);
  /** Empties a picker while its purchases are on their way. It says so only when that takes a moment. */
  const awaitPurchases = (sel: HTMLSelectElement): (() => void) => {
    const first = h("option", { value: "" }, CHOOSE);
    sel.replaceChildren(first);
    sel.disabled = true;
    const late = setTimeout(() => { first.textContent = "Loading purchases…"; }, BARS_AFTER_MS);
    return () => clearTimeout(late);
  };
  /** Fills a <select> with the card's purchases made on or before the refund date (a refund can only reverse an
   *  earlier purchase), the newest first; value = the purchase's reference. Fully refunded purchases are shown, disabled.
   *  Returns the purchases offered; null when it was `overtaken` by another card or date: the many of one card may come
   *  after the few of the next. */
  const fillPurchases = async (sel: HTMLSelectElement, card: string, refundDate: string, overtaken: () => boolean, keep = sel.value): Promise<SilverTxn[] | null> => {
    const here = awaitPurchases(sel);
    const loaded = await purchasesFor(card), none = loaded ? "" : await whyNone();
    here();
    if (overtaken()) return null;
    if (!loaded) { put(sel, h("option", { value: "" }, none)); return []; }
    const all = loaded;
    const list = refundDate ? all.filter((t) => t.txn_date <= refundDate) : all;
    const open = list.filter((t) => remainingRefundable(t) > 0);
    put(sel, h("option", { value: "" }, open.length ? CHOOSE
      : list.length ? "Every purchase up to this date is fully refunded"
        : all.length ? "No purchases on or before this date" : "No purchases on this card yet"),
      ...list.map((t) => h("option", { value: t.source_txn_ref!, disabled: remainingRefundable(t) === 0 }, purchaseLabel(t))));
    sel.disabled = open.length === 0;
    sel.value = open.some((t) => t.source_txn_ref === keep) ? keep : "";
    if (sel.value !== keep) sel.dispatchEvent(new Event("change")); // a pick that no longer fits is cleared
    return list;
  };

  // ---------------------------------------------------------------------------------------------
  // Add a transaction
  // ---------------------------------------------------------------------------------------------
  const f = h("form", { class: "form grid2", autocomplete: "off", "aria-labelledby": "txn-add-title" });
  const cardSel = select("card_id", cardOptions(cards), startCard);
  const type = select("txn_type", [["PURCHASE", "Purchase"], ["REFUND", "Refund"], ["FEE", "Card fee"]], "PURCHASE");
  // what the type means for the rewards, under its box, for the two that do not simply earn one
  const typeNote = h("small", { class: "note", id: "txn-type-note", hidden: true });
  const TYPE_NOTE: Partial<Record<TxnType, string>> = { FEE: "For card charges such as annual, late-payment or processing fees. Card fees earn 0% rewards / cashback.", REFUND: REFUND_NOTE };
  const typeField = field("Type", type);
  type.setAttribute("aria-describedby", typeNote.id);
  typeField.append(typeNote);

  // merchant combobox: history + mappings + reward rules. The category comes from the merchant's name alone, so what a purchase will get can be
  // said here, as the server will decide it (merchantMap.ts), beside each merchant in the list too
  const lookup = mapped && merchantLookup(mapped), preview = categoryPreview(merchants, mapped);
  const mOptions = entryOptions(merchants).map((o, i) => ({ ...o,
    meta: lookup?.(o.entry)?.category ?? (o.meta === RULE_ONLY ? RULE_ONLY : lookup ? OTHER : undefined),
    entry: merchants[i]!.source === "MAPPING" ? o.value : o.entry })); // nobody has bought there yet, so there is no text to repeat, only the capitals it is kept in
  /** What is sent for what is in the box. */
  const merchantSent = () => entryText(mOptions, merchant.input.value.trim());
  const catHint = h("small", { class: "hint", id: "txn-category" });
  const catLine = h("div", { class: "row between", style: "min-height: 2.2rem; line-height: 1.3" }, catHint); // room for two lines and the button, so nothing moves when they come
  const catButton = h("button", { type: "button", class: "btn sm outlined", style: "flex: none", onclick: () => {
    const name = merchantSent(), before = merchants.find((m) => sameName(m.entry_text, name)); // what earlier ones there came with is a good guess
    void setCategory(name, before?.category || OTHER).catch(toastError);
  } }, "Set category…");
  const showCategory = () => {
    const name = merchantSent(), offer = type.value === "PURCHASE" && storedName(name) !== ""; // a refund has the category of its purchase, whatever its merchant is called
    const orig = pickedOriginal();
    catHint.textContent = type.value === "REFUND" ? (orig ? `Category ${displayCase(orig.category)}, as its purchase` : "") : preview(name);
    if (offer && !catButton.parentElement) catLine.append(catButton); else if (!offer) catButton.remove();
  };
  const merchant = combobox("merchant", mOptions, {
    placeholder: mOptions.length ? "Search or type a merchant" : "e.g. Swiggy", maxLength: 200,
    onChange: () => { showCategory(); syncMcc(); syncRefund(false); },  // a pick fires no input event
  });
  const merchantField = h("div", { class: "field" }, h("label", { class: "lbl", for: "txn-merchant" }, "Merchant"), merchant.el, catLine);
  merchant.input.id = "txn-merchant";

  const refSel = h("select", { name: "ref_txn_id" });
  const refField = field("Original purchase", refSel, "The purchase this refund reverses");
  refField.classList.add("span2");

  const emiInput = h("input", { type: "checkbox", name: "emi" });
  const emiBox = h("label", { class: "check" }, emiInput, h("span", null, "Convert to EMI"));
  const tenure = select("tenure", [], "");
  const tenureField = field("Tenure (months)", tenure);
  const tenureRoom = slideRoom(), emiWhy = slideRoom({ id: "txn-emi-why", role: "status" });
  emiInput.setAttribute("aria-describedby", "txn-emi-why");
  const emiRow = h("div", { class: "emi-row" }, emiBox, tenureRoom.el, emiWhy.el);
  /** The tenure is asked for only while the box is ticked. */
  let tenureShown = false;
  const syncTenure = () => {
    const show = emiInput.checked;
    tenure.disabled = !show;
    if (show === tenureShown) return; // putting it in again would take the focus off it
    tenureShown = show;
    tenureRoom.replaceChildren(...(show ? [tenureField] : []));
  };
  let whyShown = "";
  const showEmiWhy = (why: string) => {
    if (why === whyShown) return;
    whyShown = why;
    emiWhy.replaceChildren(...(why ? [h("p", { class: "emi-why" }, h("strong", null, "Not available for this card. "), why)] : []));
  };

  let tenureLoad = 0;
  const setTenures = (ts: number[]) => {
    const keep = tenure.value;
    tenure.replaceChildren(...ts.map((t) => h("option", { value: String(t) }, `${t} months`)));
    if (ts.map(String).includes(keep)) tenure.value = keep;
    emiInput.disabled = ts.length === 0;
    if (ts.length === 0) emiInput.checked = false;
    emiBox.classList.toggle("unavailable", ts.length === 0);
    showEmiWhy(ts.length ? "" : `${cardName(cardSel.value)} has no EMI tenures, so there is no number of months to choose. Add them to the card in Setup.`);
    syncTenure();
  };
  /** Loads the selected card's configured tenures fresh from Setup (never a stale list). */
  const loadTenures = async () => {
    const card = cardSel.value, seq = ++tenureLoad;
    setTenures(cards.find((c) => c.card_id === card)?.emi.allowed_tenures_months ?? []);
    try {
      const fresh = await api.getCard(uid, card);
      if (seq !== tenureLoad) return;
      const i = cards.findIndex((c) => c.card_id === card);
      if (i >= 0) cards[i] = fresh;
      setTenures(fresh.emi.allowed_tenures_months);
    } catch { /* keep the list from page load */ }
  };

  // MCC: a 4-digit code (or blank); clicking it lists the codes known for the entered merchant. A code that is too long
  // is refused as it is typed or pasted, never cut short to another one.
  const mcc = combobox("mcc_code", [], { placeholder: "e.g. 5411", inputMode: "numeric", maxLength: MCC_LENGTH, onChange: () => mccWarning.show(mccTextError(mcc.input.value)) });
  const mccWarning = inputWarning(mcc.input, "txn-mcc-error");
  const mccHint = h("small", { class: "hint", id: "txn-mcc-hint" });
  const mccField = boxed("MCC (optional)", mcc.input, "txn-mcc", mcc.el, mccHint, mccWarning.el);
  mcc.input.setAttribute("aria-describedby", "txn-mcc-hint txn-mcc-error");
  mcc.input.addEventListener("blur", () => mccWarning.show(mccSaveError(mcc.input.value)));
  limitMccLength(mcc.input, () => mccWarning.show(MCC_DIGITS_ONLY), () => mccWarning.show(mccTextError(mcc.input.value)));
  function syncMcc(): void {
    const codes = mccSuggestions(merchants, merchant.input.value);
    mcc.setOptions(codes.map((c) => ({ value: c, label: c })));
    mccHint.textContent = mccHelp("4-digit merchant category code, if your statement shows one.", codes);
  }
  syncMcc();

  const sync = () => {
    const t = type.value as TxnType;
    mccField.hidden = t !== "PURCHASE";
    typeNote.replaceChildren(...bold<HTMLElement>(h, TYPE_NOTE[t] ?? ""));
    typeNote.hidden = !TYPE_NOTE[t];
    catHint.hidden = t === "FEE"; // which has no category
    showCategory();
    refField.hidden = t !== "REFUND";
    emiRow.hidden = t !== "PURCHASE";
    if (t !== "PURCHASE") emiInput.checked = false;
    syncTenure();
  };
  const dateIn = textInput("txn_date", stood?.date ?? today, { type: "date", required: true });
  const descIn = textInput("description", "", { maxLength: 100 });
  const submitBtn = h("button", { type: "submit", class: "btn primary" }, "Add transaction");

  // Refund: picking the original purchase pre-fills Merchant, Description (when it has one) and Amount (what is
  // still refundable). All stay editable; a value changed away from the linked purchase gets a muted note under
  // that field only. Amount is checked live against 0 < amount <= remaining; the API enforces the same bound.
  const MERCHANT_PH = merchant.input.placeholder;
  const amountIn = textInput("amount", "", { inputmode: "decimal", required: true, placeholder: AMOUNT_PLACEHOLDER });
  const amountHint = h("small", { class: "hint", id: "txn-amount-hint" });
  const amountWarning = inputWarning(amountIn, "txn-amount-error");
  const overrideNote = (id: string) => h("small", { class: "override-note", id, hidden: true });
  const amountNote = overrideNote("txn-amount-note"), merchantNote = overrideNote("txn-merchant-note"), descNote = overrideNote("txn-desc-note");
  amountIn.setAttribute("aria-describedby", "txn-amount-hint txn-amount-note txn-amount-error");
  merchant.input.setAttribute("aria-describedby", "txn-category txn-merchant-note");
  descIn.setAttribute("aria-describedby", "txn-desc-limit txn-desc-note");
  const amountField = boxed("Amount ₹", amountIn, "txn-amount", amountIn, amountHint, amountNote, amountWarning.el);
  merchantField.append(merchantNote);
  const descField = field("Description (optional)", descIn);
  // Live limit hint directly under the box: muted until the 100th character, then in the error colour.
  const descLimit = h("small", { class: "hint", id: "txn-desc-limit", "aria-live": "polite" });
  const syncDescLimit = () => {
    const full = descIn.value.length >= DESC_MAX;
    descLimit.textContent = full ? DESC_FULL : DESC_HINT;
    descLimit.classList.toggle("at-limit", full);
  };
  syncDescLimit();
  descIn.addEventListener("input", syncDescLimit);  // typing, pasting, deleting
  descField.append(descLimit, descNote);

  const readFields = (): RefundFields => ({ merchant: merchant.input.value, description: descIn.value, amount: amountIn.value });
  const writeFields = (v: RefundFields) => {
    merchant.input.value = v.merchant; descIn.value = v.description; amountIn.value = v.amount;
    syncDescLimit();
    showCategory();
    syncMcc();
  };
  const setNote = (el: HTMLElement, text: string | null) => { el.textContent = text ?? ""; el.hidden = !text; };

  let refOffered: SilverTxn[] = [];
  let lastPrefill: RefundFields = { ...NO_FIELDS };
  /** Refundable purchases on/before the refund date and on the whole card; null while not in refund mode. */
  let refAvail: { onDate: number; onCard: number } | null = null;
  let loadSeq = 0;
  const showAmountError = amountWarning.show;
  /** No refundable purchase: disable the dependent fields + submit and empty them (no stale amount or placeholder). */
  const applyLock = () => {
    const lock = type.value === "REFUND" && refAvail ? refundLock(refAvail.onDate, refAvail.onCard) : { locked: false, dateLocked: false };
    if (lock.locked) { writeFields(lockFields(readFields(), lock)); lastPrefill = { ...NO_FIELDS }; }
    for (const el of [amountIn, merchant.input, descIn, submitBtn]) el.disabled = lock.locked;
    dateIn.disabled = lock.dateLocked;
    amountIn.placeholder = amountPlaceholder(lock);
    merchant.input.placeholder = lock.locked ? "" : MERCHANT_PH;
  };
  const pickedOriginal = () => (type.value === "REFUND" ? refOffered.find((t) => t.source_txn_ref === refSel.value) ?? null : null);
  const syncRefund = (prefill: boolean) => {
    const orig = pickedOriginal();
    const linked = orig ? linkedFields(orig) : null;
    amountHint.textContent = orig ? refundableHint(orig) : "";
    if (prefill) {
      if (linked) { const n = autofillRefund(readFields(), lastPrefill, linked); writeFields(n.values); lastPrefill = n.prefill; }
      else { writeFields(dropPrefills(readFields(), lastPrefill)); lastPrefill = { ...NO_FIELDS }; }
    }
    const notes = linked ? overrideNotes(readFields(), linked) : null;
    setNote(merchantNote, notes?.merchant ?? null);
    setNote(descNote, notes?.description ?? null);
    setNote(amountNote, notes?.amount ?? null);
    showAmountError(amountTextError(amountIn.value) ?? (orig && amountIn.value.trim() ? refundAmountError(amountIn.value, remainingRefundable(orig)) : null));
  };
  const loadOriginals = async (keep?: string) => {
    const seq = ++loadSeq, card = cardSel.value, overtaken = () => seq !== loadSeq;
    const list = await fillPurchases(refSel, card, dateIn.value, overtaken, keep);
    const all = await purchasesFor(card);
    if (!list || overtaken() || type.value !== "REFUND") return;  // superseded, or no longer a refund
    refOffered = list;
    if (!all) { refAvail = null; applyLock(); return; }  // not loaded: the picker says so; nothing is locked as "none"
    const open = (t: SilverTxn) => remainingRefundable(t) > 0;
    refAvail = { onDate: list.filter(open).length, onCard: all.filter(open).length };
    applyLock();
    syncRefund(true);  // fills only empty / still-ours fields, so re-entering Refund restores the autofill
  };
  refSel.addEventListener("change", () => syncRefund(true));
  for (const el of [amountIn, descIn]) el.addEventListener("input", () => syncRefund(false));  // merchant: onChange

  type.addEventListener("change", () => {
    sync();
    if (type.value === "REFUND") void loadOriginals();
    else {
      loadSeq++; refAvail = null; applyLock();
      writeFields(dropPrefills(readFields(), lastPrefill));  // drop our pre-fills, keep anything typed
      lastPrefill = { ...NO_FIELDS };
      syncRefund(false);
    }
  });
  const datePaid = paidNote();
  const syncPaid = () => showPaid(datePaid, cardSel.value, dateIn.value);
  dateIn.addEventListener("change", () => { syncPaid(); if (type.value === "REFUND") void loadOriginals(); });
  dateIn.addEventListener("input", syncPaid);
  cardSel.addEventListener("change", () => {
    syncPaid();
    void loadTenures();
    if (type.value === "REFUND") void loadOriginals("");
  });
  emiInput.addEventListener("change", () => { sync(); if (emiInput.checked) void loadTenures(); });

  if (typed) {
    if (isEntry(typed)) f.dataset.typed = "yes"; // main.ts asks before this is thrown away, as it did on the page before
    if (cards.some((c) => c.card_id === typed.card)) cardSel.value = typed.card;
    type.value = typed.type; dateIn.value = typed.date; mcc.input.value = typed.mcc;
    writeFields(typed.fields);
  }
  f.append(
    field("Card", cardSel), typeField,
    refField,  // refund: the original purchase first, since the amount pre-fill and bound depend on it
    boxed("Date", dateIn, "txn-date", dateBox(dateIn, "Date"), futureNote(dateIn), datePaid),
    amountField,
    merchantField,
    descField,
    mccField,
    emiRow,
    h("div", { class: "row end span2" }, submitBtn));
  sync();
  syncPaid();
  setTenures(cards.find((c) => c.card_id === cardSel.value)?.emi.allowed_tenures_months ?? []);
  if (typed?.emi && !emiInput.disabled) { emiInput.checked = true; tenure.value = typed.tenure; syncTenure(); }
  if (typed?.type === "REFUND") void loadOriginals(typed.original);

  wire(f, async () => {
    const t = val(f, "txn_type") as TxnType;
    const emi = t === "PURCHASE" && checked(f, "emi");
    if (t === "REFUND" && !refSel.value) throw new ParseError("Choose the original purchase this refund belongs to");
    if (t === "REFUND") {
      const orig = pickedOriginal();
      if (orig && val(f, "txn_date") < orig.txn_date)
        throw new ParseError(`A refund cannot be dated before its purchase (${shortDate(orig.txn_date)})`);
      const err = orig ? refundAmountError(amountIn.value, remainingRefundable(orig)) : null;
      if (err) { showAmountError(err); amountIn.focus(); return; }  // inline, nothing sent
    }
    // said under the box it is about, nothing sent
    const amountProblem = amountSaveError(amountIn.value), mccProblem = t === "PURCHASE" ? mccSaveError(mcc.input.value) : null;
    showAmountError(amountProblem);
    if (t === "PURCHASE") mccWarning.show(mccProblem);
    if (amountProblem || mccProblem) { (amountProblem ? amountIn : mcc.input).focus(); return; }
    if (emi && !tenure.value) throw new ParseError("Choose an EMI tenure");
    const body: TransactionBody = {
      card_id: cardSel.value,
      txn_date: val(f, "txn_date"),
      merchant: entryText(mOptions, merchant.input.value.trim()),
      description: val(f, "description").trim(),
      amount_paise: parseRupeesToPaise(val(f, "amount")),
      txn_type: t,
      ref_txn_id: t === "REFUND" ? refSel.value : null,
      is_emi_converted: emi,
      emi_tenure_months: emi ? parseWholeNumber(tenure.value, "Tenure") : null,
      mcc_code: txnMcc(t, val(f, "mcc_code")),
    };
    if (body.amount_paise === 0) throw new ParseError("Amount must be greater than ₹0");
    try {
      await save(ctx, done(`The ${TYPE_LABEL[t].toLowerCase()} of ${formatPaise(body.amount_paise)}`, t === "REFUND" ? "recorded" : "added"), () => api.addTransaction(uid, body),
        (stored) => handOn(stored ? { ...readTyped(), type: "PURCHASE", fields: NO_FIELDS, mcc: "", emi: false, tenure: "", original: "" } : readTyped()));
    } catch (e) {
      // the API's refund bound / original-purchase checks: shown next to the amount, like the local check
      if (t === "REFUND" && e instanceof ApiError && e.status === 422 && typeof e.detail === "string") {
        showAmountError(safeText(e.detail.charAt(0).toUpperCase() + e.detail.slice(1)));
        amountIn.focus();
        return;
      }
      throw e;
    }
  });

  // ---------------------------------------------------------------------------------------------
  // Record a card payment
  // ---------------------------------------------------------------------------------------------
  const payCard = select("card_id", cardOptions(cards), startPayCard);
  const payDate = textInput("payment_date", stood?.payDate ?? today, { type: "date", required: true });
  const payPaid = paidNote();
  const syncPayPaid = () => showPaid(payPaid, payCard.value, payDate.value);
  payCard.addEventListener("change", syncPayPaid);
  payDate.addEventListener("change", syncPayPaid);
  payDate.addEventListener("input", syncPayPaid);
  if (typed && cards.some((c) => c.card_id === typed.payment.card)) payCard.value = typed.payment.card;
  if (typed) payDate.value = typed.payment.date;
  for (const el of [cardSel, dateIn, payCard, payDate]) {
    el.dataset.stays = "yes"; // main.ts does not ask about it: it is not lost while the page is there, and nothing was typed yet
    for (const type of ["input", "change"]) el.addEventListener(type, keepStand);
  }
  const payDateField = boxed("Payment date", payDate, "pay-date", dateBox(payDate, "Payment date"), futureNote(payDate), payPaid);
  syncPayPaid();
  const payAmount = textInput("amount", "", { inputmode: "decimal", required: true, placeholder: AMOUNT_PLACEHOLDER });
  payAmount.value = typed?.payment.amount ?? "";
  const payWarning = inputWarning(payAmount, "pay-amount-error");
  payAmount.setAttribute("aria-describedby", "pay-amount-error");
  payAmount.addEventListener("input", () => payWarning.show(amountTextError(payAmount.value)));
  const pf = h("form", { class: "form grid2", autocomplete: "off", "aria-labelledby": "txn-pay-title" },
    field("Card", payCard),
    boxed("Amount ₹", payAmount, "pay-amount", payAmount, payWarning.el),
    payDateField,
    h("div", { class: "row end span2" }, h("button", { type: "submit", class: "btn primary" }, "Record payment")));
  wire(pf, async () => {
    const problem = amountSaveError(payAmount.value);
    payWarning.show(problem);
    if (problem) { payAmount.focus(); return; }
    const paise = parseRupeesToPaise(val(pf, "amount"));
    if (paise === 0) throw new ParseError("Amount must be greater than ₹0");
    await save(ctx, done(`The payment of ${formatPaise(paise)}`, "recorded"), () => api.recordPayment(uid, val(pf, "card_id"), paise, val(pf, "payment_date") || undefined),
      (stored) => { const now = readTyped(); handOn(stored ? { ...now, payment: { ...now.payment, amount: "" } } : now); });
  });

  // ---------------------------------------------------------------------------------------------
  // Import CSV (secondary path, opened on demand)
  // ---------------------------------------------------------------------------------------------
  const importPanel = h("section", { class: "panel import-panel", hidden: true, "aria-label": "Import CSV" });
  const importBtn = h("button", { type: "button", class: "btn highlight", "aria-expanded": "false" }, "Import CSV");
  let importBuilt = false;
  importBtn.addEventListener("click", () => {
    if (!importBuilt) { buildImport(); importBuilt = true; }
    importPanel.hidden = !importPanel.hidden;
    importBtn.setAttribute("aria-expanded", String(!importPanel.hidden));
    if (!importPanel.hidden) importPanel.scrollIntoView({ block: "nearest" });
  });

  function buildImport(): void {
    const impCard = select("import_card", cardOptions(cards), cardSel.value);
    const file = h("input", { type: "file", accept: ".csv,text/csv" });
    /** How the file was read. It is on the page before there is one and only its words change, so that they are read out, then and after every
     *  correction. All else about the file goes above and below it. */
    const summary = h("p", { class: "import-summary", role: "status" });
    const host = h("div", { class: "import-body" }, summary);
    const around = (above: HTMLElement[], below: HTMLElement[]): void => {
      for (const el of [...host.children]) if (el !== summary) el.remove();
      summary.before(...above); summary.after(...below);
    };
    const sampleUrl = URL.createObjectURL(new Blob([SAMPLE_CSV], { type: "text/csv" }));
    let state: {
      name: string; original: File; grid: string[][]; overrides: Record<number, ColRole | null>; mapping: Mapping;
      rows: ImportRow[]; edited: boolean;
      /** Columns listed for matching since the file was opened (see `editorColumns`). */
      pinned: Set<number>;
    } | null = null;
    // recorded purchases by reference (date + what is still refundable), so a refund row naming one is checked
    // before upload: not dated before it, and 0 < amount <= its remaining refundable
    let recorded: RecordedPurchases = new Map();
    const loadRecorded = async () => {
      const lists = await Promise.all(cards.map((c) => purchasesFor(c.card_id)));
      recorded = new Map(lists.flatMap((l) => l ?? []).map((t) => [refKey(t.card_id, t.source_txn_ref!), { date: t.txn_date, refundable: remainingRefundable(t) }]));
    };

    const reference = disclosure("Supported columns and a sample",
      h("p", null, "Most bank statement exports work as they are. Column names are matched automatically:"),
      h("ul", { class: "plain-list" },
        h("li", null, h("strong", null, "Date"), " — Date, Txn Date, Transaction Date (DD/MM/YYYY, YYYY-MM-DD, 05 Jan 2026)"),
        h("li", null, h("strong", null, "Amount"), " — Amount (with Dr / Cr or a minus for credits), or separate Debit and Credit columns"),
        h("li", null, h("strong", null, "Merchant"), " — Merchant, Description, Narration, Details"),
        h("li", null, h("strong", null, "Optional"), " — Category, Type, Reference, Card ID, MCC (4 digits)")),
      h("p", { class: "muted" }, "Debits import as purchases (fees as card fees); credits that read like a bill payment import as repayments. Other credits are flagged so you can mark them as a refund."),
      h("p", { class: "muted" }, REFERENCE_NOTE),
      h("a", { class: "btn sm", href: sampleUrl, download: "statement-sample.csv" }, "Download sample CSV"));

    const analyse = () => {
      if (!state) return;
      state.mapping = detectMapping(state.grid, state.overrides, state.mapping?.headerRow);
      state.rows = state.mapping.missing.length ? [] : buildRows(state.grid, state.mapping, impCard.value, knownCards, recorded);
      renderPreview();
    };

    // The column editor, the "matched" line and the rows area are separate, long-lived nodes: re-analysing the
    // file only re-renders the rows area and patches the column selects in place, so a select is never replaced
    // while the user is using it (no lost focus / open list, no value snapping back).
    const colMsg = h("p");
    const colGrid = h("div", { class: "col-map" });
    const colBox = h("div", { class: "flag-box", hidden: true }, colMsg, colGrid);
    const matchedLine = h("p", { class: "muted", hidden: true });
    const body = h("div");
    const ROLE_OPTIONS: [string, string][] = [["", "Ignore"], ...(Object.entries(ROLE_LABELS) as [string, string][])];
    let colFields = new Map<number, { el: HTMLElement; sel: HTMLSelectElement }>();

    file.addEventListener("change", () => {
      const chosen = file.files?.[0];
      state = null;
      around([], []); summary.replaceChildren();
      if (!chosen) return;
      if (chosen.size > MAX_UPLOAD_BYTES) { toast("warn", "File too large", ["The limit is 5 MB."]); file.value = ""; return; }
      void Promise.all([chosen.text(), loadRecorded()]).then(([text]) => {
        const grid = parseCsv(text);
        if (grid.length < 2) { toast("warn", "Nothing to import", ["The file has no data rows."]); return; }
        const mapping = detectMapping(grid), rows = grid.length - mapping.headerRow - 1;
        state = { name: chosen.name, original: chosen, grid, overrides: {}, mapping, rows: [], edited: false, pinned: pinnedColumns(mapping) };
        colFields = new Map();
        colGrid.replaceChildren();
        // first of all, so that nobody matches columns and corrects rows of a file that is then refused
        const tooLong = rows > MAX_IMPORT_ROWS ? [h("div", { class: "banner warn", role: "status" },
          h("strong", null, `This file has ${grouped(rows)} rows. One import takes at most ${grouped(MAX_IMPORT_ROWS)}.`),
          h("div", null, "Split it into smaller files before you correct anything below."))] : [];
        around([...tooLong, colBox, matchedLine], [body]);
        analyse();
      }, () => toast("error", "Could not read the file", ["Save it as UTF-8 CSV and try again."]));
    });
    impCard.addEventListener("change", () => {
      // a file with its own card column keeps it; otherwise every row (and any edit made to it) follows the chosen card
      if (!state || state.mapping.columns.some((c) => c.role === "card_id")) return;
      state.rows = validateAll(state.rows.map((r) => ({ ...r, card_id: impCard.value, ref_txn_id: "", ref_line: null })), knownCards, recorded);
      renderPreview();
    });

    /** Brings the column editor in line with mapping `m`, reusing each column's select. */
    function syncColumns(m: Mapping): void {
      const cols = editorColumns(m, state!.pinned);
      colBox.hidden = cols.length === 0;
      matchedLine.hidden = cols.length > 0;
      matchedLine.textContent = `Columns matched: ${m.columns.filter((c) => c.role).map((c) => `${c.header} → ${ROLE_LABELS[c.role!]}`).join(", ")}`;
      if (m.missing.length) colMsg.setAttribute("role", "alert"); else colMsg.removeAttribute("role"); // nothing can be read until then, so there is no other word of it
      colMsg.className = m.missing.length ? "warn-text" : "muted";
      colMsg.textContent = m.missing.length ? `Could not find ${m.missing.join(" or ")}. Match the columns below.`
        : "Columns that were not recognised are ignored unless you match them:";
      const els = cols.map((c) => {
        let f = colFields.get(c.index);
        if (!f) {
          const sel = select(`col_${c.index}`, ROLE_OPTIONS, c.role ?? "");
          sel.addEventListener("change", () => {
            if (!state) return;
            state.overrides = withRole(state.overrides, c.index, (sel.value || null) as ColRole | null);
            state.edited = true;
            analyse();
          });
          f = { el: field(c.header, sel), sel };
          colFields.set(c.index, f);
        }
        if (f.sel.value !== (c.role ?? "")) f.sel.value = c.role ?? "";  // e.g. another column took this role
        return f.el;
      });
      // add / drop fields without moving the ones that stay (moving a focused select would blur it)
      for (const child of [...colGrid.children]) if (!els.includes(child as HTMLElement)) child.remove();
      els.forEach((el, i) => { if (colGrid.children[i] !== el) colGrid.insertBefore(el, colGrid.children[i] ?? null); });
    }

    /** A refund row's original-purchase picker: purchases of this file dated on or before it, then recorded ones. */
    const fillImportPicker = async (sel: HTMLSelectElement, r: ImportRow): Promise<void> => {
      const here = awaitPurchases(sel);
      const loaded = await purchasesFor(r.card_id), none = loaded ? "" : await whyNone();
      here();
      if (!state || !sel.isConnected) return;
      const onCard = loaded ?? [];
      const batch = batchOf(state.rows, recorded);
      const claims = claimsBefore(batch, r.line);  // what earlier refund rows of this file already take
      const left = (t: SilverTxn) => Math.max(remainingRefundable(t) - (claims.get(recordedKey(t.card_id, t.source_txn_ref!)) ?? 0), 0);
      const listed = r.txn_date ? onCard.filter((t) => t.txn_date <= r.txn_date) : onCard;
      const inFile = batchPurchasesFor(batch, r);
      const open = listed.filter((t) => left(t) > 0).length + inFile.filter((p) => p.refundable > 0).length;
      const anyOnCard = onCard.length > 0 || state.rows.some((p) => p.txn_type === "PURCHASE" && !p.skip && p.card_id === r.card_id);
      const current = linkValue(r, batch);
      put(sel, h("option", { value: "" }, open ? CHOOSE
        : !loaded && !inFile.length ? none
        : listed.length || inFile.length ? "Every purchase up to this date is fully refunded"
          : anyOnCard ? "No purchases on or before this date" : "No purchases on this card yet"),
        inFile.length ? h("optgroup", { label: "In this file" },
          inFile.map((p) => h("option", { value: `line:${p.row.line}`, disabled: p.refundable === 0 }, batchLabel(p)))) : null,
        listed.length ? h("optgroup", { label: "Already recorded" },
          listed.map((t) => h("option", { value: `ref:${t.source_txn_ref}`, disabled: left(t) === 0 }, purchaseLabel(t, left(t))))) : null);
      sel.value = current;
      sel.disabled = open === 0 && sel.value === "";
      if (sel.value !== current) sel.dispatchEvent(new Event("change"));  // a pick that no longer fits is cleared
    };

    /** Flagged row index -> re-render of its editor (an edit can change other rows: links, refundable room). */
    const editors = new Map<number, () => void>();

    function rowEditor(i: number): HTMLElement {
      const box = h("div", { class: "flag-row", role: "group" }); // its boxes are called as those of every other row
      const render = () => {
        const cur = state!.rows[i]!;
        box.setAttribute("aria-label", `Line ${cur.line}${cur.merchant ? `, ${cur.merchant}` : ""}`);
        const now = () => state!.rows[i]!;
        const update = (next: ImportRow) => {
          const before = state!.rows.map((r) => JSON.stringify(r));
          state!.rows[i] = next;
          state!.rows = validateAll(state!.rows, knownCards, recorded);
          state!.edited = true;
          for (const [j, again] of editors)
            if (j === i || state!.rows[j]!.txn_type === "REFUND" || JSON.stringify(state!.rows[j]) !== before[j]) again();
          refreshSummary();
        };
        const typeSel = select("type", [["", "Choose…"], ...(Object.entries(IMPORT_TYPE_LABELS) as [string, string][])], cur.txn_type);
        typeSel.addEventListener("change", () => {
          const t = typeSel.value as ImportType | "";
          update({ ...now(), txn_type: t, ...(t === "REFUND" ? {} : { ref_line: null, unlinked: false }) });
        });
        const date = textInput("date", cur.txn_date, { type: "date" });
        date.addEventListener("change", () => update({ ...now(), txn_date: date.value }));
        const amt = textInput("amount", cur.amount_paise !== null ? paiseToInput(cur.amount_paise) : cur.rawAmount, { inputmode: "decimal" });
        amt.addEventListener("change", () => {
          try { update({ ...now(), amount_paise: parseRupeesToPaise(amt.value), rawAmount: amt.value }); }
          catch { update({ ...now(), amount_paise: null, rawAmount: amt.value }); }
        });
        const mcc = textInput("mcc_code", cur.mcc_code, { inputmode: "numeric", placeholder: "4 digits, or leave empty" });
        mcc.addEventListener("change", () => update({ ...now(), mcc_code: mcc.value.trim() }));
        const hasMcc = state!.mapping.columns.some((c) => c.role === "mcc_code");
        const skip = h("input", { type: "checkbox", checked: cur.skip });
        skip.addEventListener("change", () => update(setSkip(now(), skip.checked)));
        // "Add anyways": a refund with no original purchase picked can still go in, as an unlinked refund. What that means is said once it is ticked
        const means = cur.unlinked ? h("p", { class: "muted flag-means", id: `import-unlinked-${cur.line}` }, bold<HTMLElement>(h, UNLINKED_NOTE)) : null;
        const anyways = canAddUnlinked(cur) ? h("input", { type: "checkbox", checked: cur.unlinked, "aria-describedby": means?.id }) : null;
        anyways?.addEventListener("change", () => update(setUnlinked(now(), anyways.checked)));
        const refPick = h("select", { name: "ref" });
        if (cur.txn_type === "REFUND") {
          void fillImportPicker(refPick, cur);
          refPick.addEventListener("change", () => { if (refPick.isConnected) update({ ...now(), ...pickLink(refPick.value) }); });
        }
        box.classList.toggle("ok", !cur.skip && cur.issues.length === 0);
        put(box, h("div", { class: "row between wrap" },
            h("strong", null, `Line ${cur.line}`, cur.merchant ? ` · ${cur.merchant}` : ""),
            cur.skip ? badge("SKIPPED", "open") : cur.issues.length ? badge("NEEDS FIX", "warn")
              : cur.unlinked ? badge("UNLINKED REFUND", "ok") : badge("READY", "ok")),
          cur.issues.length ? h("ul", { class: "issues" }, cur.issues.map((x) => h("li", null, x))) : null,
          cur.skip ? null : h("div", { class: "form grid2 flag-fields" },
            boxed("Date", date, `import-date-${cur.line}`, dateBox(date, `Date, line ${cur.line}`), futureNote(date)), field("Amount ₹", amt), field("Type", typeSel),
            hasMcc ? field("MCC (optional)", mcc) : null,
            cur.txn_type === "REFUND" ? field("Original purchase", refPick) : null),
          h("div", { class: "row wrap flag-actions" },
            h("label", { class: "check" }, skip, h("span", null, "Skip this row")),
            anyways ? h("label", { class: "check" }, anyways, h("span", null, "Add anyways")) : null),
          means);
      };
      editors.set(i, render);
      render();
      return box;
    }

    const importNow = h("button", { type: "button", class: "btn primary" }, "Import");
    const refused = h("div");  // why the server refused the file, until the file or a row of it changes
    const refreshSummary = () => {
      if (!state) return;
      refused.replaceChildren();
      if (state.mapping.missing.length) { summary.replaceChildren(); return; }
      const ready = state.rows.filter((r) => !r.skip && !r.issues.length).length;
      const flagged = state.rows.filter((r) => !r.skip && r.issues.length).length;
      const skipped = state.rows.filter((r) => r.skip).length;
      const says = [h("strong", null, `${grouped(ready)} ready`),
        ...(ready > MAX_IMPORT_ROWS ? [h("span", { class: "warn-text" }, ` · more than the ${grouped(MAX_IMPORT_ROWS)} that one import takes`)] : []),
        ...(flagged ? [h("span", { class: "warn-text" }, ` · ${grouped(flagged)} need attention (left out unless fixed)`)] : []),
        ...(skipped ? [h("span", { class: "muted" }, ` · ${grouped(skipped)} skipped`)] : [])];
      if (says.map((s) => s.textContent).join("") !== summary.textContent) summary.replaceChildren(...says); // the same words are not read out again
      importNow.textContent = `Import ${grouped(ready)} row${ready === 1 ? "" : "s"}`;
      importNow.disabled = ready === 0;
    };

    importNow.addEventListener("click", () => {
      void busy(importNow, async () => {
        if (!state) return;
        const allReady = state.rows.every((r) => !r.skip && !r.issues.length);
        // an untouched file already in the engine's format is sent byte-for-byte (keeps re-upload de-duplication),
        // unless a row names its card by something other than its ID: then the rows with their IDs are sent
        const upload = state.mapping.isEngineFormat && allReady && !state.edited && !cardsRewritten(state.rows)
          ? state.original
          : new File([toEngineCsv(state.rows)], state.name.replace(/\.csv$/i, "") + "-import.csv", { type: "text/csv" });
        const name = state.name;
        refused.replaceChildren();
        const sent = upload === state.original ? state.rows : uploadedRows(state.rows);  // the server's "row N" is sent[N - 1]
        try { await save(ctx, done(`“${name}”`, "imported"), () => api.uploadCsv(uid, upload, undefined, true), () => handOn(readTyped())); } catch (e) {
          const why = fileProblem(e, upload.name);
          const problems = why === null ? uploadProblems(e, (n) => sent[n - 1]?.line) : null;
          if (why !== null) refused.replaceChildren(fileProblemView<HTMLElement>(h, name, why, () => ctx.go(QUARANTINE_ROUTE)));
          else if (problems) refused.replaceChildren(uploadProblemsView<HTMLElement>(h, name, problems));
          else throw e;
        }
      });
    });

    function renderPreview(): void {
      if (!state) return;
      const m = state.mapping;
      syncColumns(m);
      editors.clear();
      const flaggedIdx = state.rows.map((r, i) => (r.issues.length ? i : -1)).filter((i) => i >= 0);
      const ready = state.rows.filter((r) => !r.issues.length);
      const hasCategory = m.columns.some((c) => c.role === "category");
      const hasMcc = m.columns.some((c) => c.role === "mcc_code");
      put(body,
        m.missing.length ? null : h("div", { class: "stack tight" },
          flaggedIdx.length ? h("div", { class: "flag-list" }, flaggedIdx.map((i) => rowEditor(i))) : null,
          ready.length ? disclosure(`Show ${grouped(ready.length)} ready row${ready.length === 1 ? "" : "s"}`, table("Rows that are ready", [
            { head: "Date", cell: (r: ImportRow) => shortDate(r.txn_date) },
            { head: "Merchant", cell: (r) => r.merchant || "—" },
            ...(hasCategory ? [{ head: "Category", cell: (r: ImportRow) => r.category || "—" }] : []),
            ...(hasMcc ? [{ head: "MCC", cell: (r: ImportRow) => r.mcc_code || "—" }] : []),
            { head: "Type", cell: (r) => (r.txn_type ? IMPORT_TYPE_LABELS[r.txn_type] : "—") },
            { head: "Amount", cls: "num", cell: (r) => formatPaise(r.amount_paise) },
          ], ready)) : null,
          refused,
          h("div", { class: "row end" }, importNow)));
      refreshSummary();
    }

    importPanel.append(
      h("div", { class: "row between wrap" }, h("h2", null, "Import CSV"),
        h("button", { type: "button", class: "btn ghost sm", onclick: () => importBtn.click() }, "Close")),
      h("p", { class: "muted" }, "Bulk-add transactions from a card statement. Rows that read cleanly go straight in; only unclear rows are shown for a quick fix."),
      h("p", { class: "muted" }, bold<HTMLElement>(h, AGAIN_NOTE)),
      h("div", { class: "form grid2" },
        field("Statement for card", impCard, "Used for rows without a card column"),
        field("CSV file", file, `Max 5 MB and ${grouped(MAX_IMPORT_ROWS)} rows. Split a longer statement into several files.`)),
      reference, host);
  }

  // ---------------------------------------------------------------------------------------------
  // Transaction history: every transaction, paged; Delete on each; EMI schedule on demand
  // ---------------------------------------------------------------------------------------------
  const PAGE = 25;
  const historyList = h("ul", { class: "items txn-list", "aria-label": "Transactions, newest first" });
  const historyFoot = h("div", { class: "row end" });
  /** Under the rows, what there is to say of them: how many are shown, or why there are none. It stays on the page, whatever comes and goes
   *  above it, and changes only with what it says: so that is read out after a filter, and once. */
  const historyRows = h("div", null, skeleton<HTMLElement>(h, rows)), historySaid = h("div", { role: "status" }), historyCount = h("p", { class: "muted list-count" });
  const historyHost = h("div", { class: "history" }, historyRows, historySaid), historyPlace = placeIn<HTMLElement>(h, {
    get firstChild() { return historyRows.firstChild ?? historySaid.firstChild; },
    replaceChildren(...n) { historyRows.replaceChildren(...n); historySaid.replaceChildren(); },
    setAttribute: (name, value) => historyHost.setAttribute(name, value), removeAttribute: (name) => historyHost.removeAttribute(name),
  });
  /** Nothing is listed, and why. */
  const sayNone = (why: string, action?: HTMLElement): void => {
    historyRows.replaceChildren();
    if (historySaid.textContent !== `${why}${action?.textContent ?? ""}`) historySaid.replaceChildren(empty(why, action));
  };
  const filterSel = select("history_card", [["", "All cards"], ...cardOptions(cards)], "");
  filterSel.classList.add("filter-select");
  filterSel.setAttribute("aria-label", "Show transactions of");

  const label = (t: SilverTxn) => (t.txn_type === "PAYMENT" ? "Card payment" : t.merchant_raw || t.merchant_key);
  const signed = (t: SilverTxn) => (t.txn_type === "PURCHASE" || t.txn_type === "FEE" ? t.amount_paise : -t.amount_paise);

  async function deleteTxn(t: SilverTxn, opener: HTMLElement | null): Promise<void> {
    if (t.refund_count > 0) {
      toast("warn", "Delete the refund first", [`${t.refund_count} refund${t.refund_count === 1 ? " points" : "s point"} at this purchase. Delete ${t.refund_count === 1 ? "it" : "them"}, then the purchase.`], 8000);
      return;
    }
    if (!(await askDelete(t, opener))) return;
    // the forms, or a file under Import CSV with what was corrected in it
    if ((isEntry(readTyped()) || fileChosen()) && !(await confirmDialog(deleteDiscards.title, deleteDiscards.body, deleteDiscards.confirm, true))) return;
    try {
      const res = await api.deleteTransaction(uid, t.txn_id);
      toastRun(res, done(`The ${TYPE_LABEL[t.txn_type].toLowerCase()} of ${formatPaise(t.amount_paise)}`, "deleted"));
      await ctx.refresh();
    } catch (e) {
      if (isFailedRun(e)) await ctx.refresh();
      throw e;
    }
  }

  /** EMI schedule of one purchase, loaded when the user asks for it. */
  function emiDetail(t: SilverTxn, show: (n: HTMLElement) => void): Promise<void> {
    // a failure is said here, with Retry, rather than in a toast; the bars are as many as the instalments, so it opens once, to its height
    return loadInto<HTMLElement, EmiRow[]>(h, { wait: () => show(skeleton<HTMLElement>(h, t.emi_tenure_months ?? 3)), show }, "The schedule",
      async () => (await api.emiSchedules(uid, { txn_id: t.txn_id })).data, (rows) => {
      const posted = rows.filter((r) => r.is_posted);
      const next = rows.find((r) => !r.is_posted);
      const left = posted.length ? posted[posted.length - 1]!.remaining_principal_paise : (rows[0]?.principal_paise ?? 0);
      return h("div", null,
        h("p", { class: "emi-summary" },
          h("strong", null, `${posted.length} of ${rows.length} instalments posted`),
          ` · ${formatPaise(left)} principal left`,
          next ? ` · next on ${shortDate(next.posts_on)}` : " · plan complete"),
        h("ol", { class: "emi-sched" }, rows.map((r) => h("li", { class: r.is_posted ? "posted" : "upcoming" },
          h("span", { class: "emi-no" }, `#${r.installment_no}`),
          h("span", { class: "emi-cycle" }, r.billing_cycle),
          h("span", { class: "emi-amt" }, formatPaise(r.monthly_installment_paise)),
          r.is_posted ? badge("Posted", "ok") : badge(`Upcoming · ${shortDate(r.posts_on)}`, "open")))),
        rows.some((r) => r.fee_component_paise > 0)
          ? h("p", { class: "muted" }, `Instalment 1 includes the ${formatPaise(rows[0]!.processing_fee_paise)} processing fee.`) : null);
    });
  }

  // Reward-ledger entries per transaction, read once with the history (display only; a failure just leaves them out). Not
  // loaded is also a ledger that a failed update left empty: it does not say that a purchase earned nothing.
  let ledger = new Map<string, LedgerEntry[]>();
  let ledgerLoaded = false;

  /** A small modal about one row: it fades and settles in, and plays that back before it is removed. Esc, a click on the
   *  backdrop and the buttons inside all go through one close(), which runs once and then calls `closed`. */
  function slipDialog(t: SilverTxn, attrs: Record<string, string>, build: (close: () => void) => HTMLElement, closed: () => void): HTMLDialogElement {
    const dlg = h("dialog", { class: `slip txn-page tone-${dialogTone(t)}`, ...attrs });
    let closing = false;
    const close = () => {
      if (closing) return;
      closing = true;
      dlg.classList.remove("open");
      const finish = () => { dlg.close(); dlg.remove(); closed(); };
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { finish(); return; }
      let ended = false;
      const end = () => { if (!ended) { ended = true; finish(); } };
      dlg.addEventListener("transitionend", (e) => { if (e.target === dlg) end(); }, { once: false });
      setTimeout(end, SLIP_MS + 60);
    };
    dlg.append(build(close));
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(); });  // Esc
    closeBeside(dlg, close);
    document.body.append(dlg);
    dlg.showModal();
    requestAnimationFrame(() => requestAnimationFrame(() => { if (!closing) dlg.classList.add("open"); }));
    return dlg;
  }

  /** What is known of one transaction. Focus returns to the row's ⋮ button. */
  function showDetails(t: SilverTxn, opener: HTMLElement | null): void {
    const slip = slipFor(t as TxnRow, { title: label(t), date: shortDate(t.txn_date), cardName: cardName(t.card_id) }, ledger.get(t.txn_id), ledgerLoaded);
    const dlg = slipDialog(t, { "aria-labelledby": "slip-title" }, (close) => slipView<HTMLElement>(h, slip, close), () => opener?.focus());
    const desc = dlg.querySelector<HTMLElement>(".slip-desc"), more = dlg.querySelector<HTMLButtonElement>(".slip-more");
    if (desc && more) wireReadMore(desc, more);  // measured on screen: the button appears only for text cut at 2 lines
  }

  /** Whether to go through with a delete. Cancel is first, so it has the focus. */
  const askDelete = (t: SilverTxn, opener: HTMLElement | null): Promise<boolean> => new Promise((resolve) => {
    let agreed = false;
    const row = { type: TYPE_LABEL[t.txn_type], name: label(t), amount: formatPaise(t.amount_paise), date: shortDate(t.txn_date), emiMonths: t.is_emi_converted ? t.emi_tenure_months : null, fromFile: isFromFile(t) };
    slipDialog(t, { class: "slip txn-page tone-late", role: "alertdialog", "aria-labelledby": "delete-title", "aria-describedby": "delete-line" },
      (close) => deleteView<HTMLElement>(h, row, close, () => { agreed = true; close(); }), () => { opener?.focus(); resolve(agreed); });
  });

  function txnItem(t: SilverTxn): HTMLElement {
    const detailId = `emi-${t.txn_id}`, room = t.is_emi_converted ? slideRoom({ id: detailId }) : null;
    let open = false, content: HTMLElement | null = null; // what was loaded last: a second look asks for nothing
    const showDetail = () => room?.replaceChildren(...(open && content ? [content] : []));
    const whose = `whose-${t.txn_id}`; // every EMI has a “Schedule”: of what is in its description. Not in its name, by which it is found again on a page that is drawn anew (pageKeep.ts)
    const toggle = room ? h("button", { type: "button", class: "btn sm ghost fold emi-toggle", "aria-expanded": "false", "aria-controls": detailId, "aria-describedby": `${whose} ${whose}-when` }, "Schedule") : null;
    toggle?.addEventListener("click", () => {
      open = !open;
      toggle.setAttribute("aria-expanded", String(open));
      if (content) showDetail();
      else if (open) void emiDetail(t, (n) => { content = h("div", { class: "emi-detail" }, n); showDetail(); }).catch(() => { content = null; });
    });
    const amount = signed(t), category = categoryOf(t), mcc = mccBadge<HTMLElement>(h, t as TxnRow);
    const named = () => (t.ref_txn_id ? all.find((p) => p.txn_id === t.ref_txn_id) : null) ?? t; // a linked refund has the category of its purchase, so that is the one to set
    const menu: HTMLElement = kebab(`Actions for ${label(t)} on ${shortDate(t.txn_date)}`, [
      { label: "View Details", run: () => showDetails(t, menu.querySelector<HTMLElement>(".kebab-btn")) },
      ...(category && storedName(named().merchant_raw ?? "") ? [{ label: "Set category…", run: () => setCategory(named().merchant_raw!, category) }] : []), // it goes by the name
      { label: "Delete…", danger: true, run: () => deleteTxn(t, menu.querySelector<HTMLElement>(".kebab-btn")) }]);
    return h("li", { class: `item txn-item tone-${txnTone(t)}` },
      h("div", { class: "item-main" },
        h("div", { class: "item-title" },
          h("span", { class: "txn-name", id: whose }, label(t)),
          t.txn_type !== "PURCHASE" ? badge(t.is_unlinked_refund ? "Refund · unlinked" : TYPE_LABEL[t.txn_type], "tone-badge") : null),
        h("div", { class: "txn-meta muted", id: `${whose}-when` }, `${shortDate(t.txn_date)} · ${cardName(t.card_id)}`),
        category || mcc || toggle ? h("div", { class: "txn-tags" }, category ? badge(category, "category") : null, mcc, toggle) : null),
      h("div", { class: "txn-amt num" }, formatPaise(amount)),
      menu,
      room?.el);
  }

  // Fix 3A: the card's (or every card's) history is loaded once, then filtered and sorted here; "Show more" pages
  // the sorted result, so order never depends on which server page a row came from.
  const was = ctx.desk.get("history") as HistoryView | undefined;
  let all: SilverTxn[] = [], gone = false;
  let shown = was?.shown ?? PAGE;
  let filter: HistoryFilter = { ...(was?.filter ?? NO_FILTER) };
  if (was && cards.some((c) => c.card_id === was.card)) filterSel.value = was.card;
  const sortSel = select("history_sort", SORT_OPTIONS, was?.sort ?? "date_desc");
  sortSel.classList.add("filter-select");
  sortSel.setAttribute("aria-label", "Sort transactions");
  const fType = select("f_type", [["", "All types"], ...(Object.entries(TYPE_NAMES) as [string, string][])], filter.type);
  const fCat = select("f_category", [["", "All categories"]], "");
  const fMerchantBox = combobox("f_merchant", [], { placeholder: "Choose or search a merchant", onChange: () => onFilter() });
  const fMerchant = fMerchantBox.input;
  fMerchant.id = "history-merchant";
  fMerchant.value = filter.merchant;
  const fMerchantField = h("div", { class: "field" }, h("label", { class: "lbl", for: fMerchant.id }, "Merchant"), fMerchantBox.el);
  const fFrom = textInput("f_from", filter.from, { type: "date" });
  const fTo = textInput("f_to", filter.to, { type: "date" });
  const clearBtn = h("button", { type: "button", class: "btn ghost sm" }, "Clear filters");
  const filterForm = h("div", { class: "form grid2 history-filters" },
    field("Type", fType), field("Category", fCat), fMerchantField,
    h("div", { class: "row wrap date-range" }, boxed("From", fFrom, "history-from", dateBox(fFrom, "From")), boxed("To", fTo, "history-to", dateBox(fTo, "To"))),
    h("div", { class: "row end span2" }, clearBtn));
  const filterRoom = slideRoom({ id: "history-filters" });
  const filterBtn = h("button", { type: "button", class: "btn sm ghost fold", "aria-expanded": "false", "aria-controls": "history-filters" }, "Filter");
  const showFilter = (open: boolean): void => {
    filterBtn.setAttribute("aria-expanded", String(open));
    filterRoom.replaceChildren(...(open ? [filterForm] : [])); // the choices are kept, and still apply, while it is closed
  };
  filterBtn.addEventListener("click", () => { showFilter(filterBtn.getAttribute("aria-expanded") !== "true"); keepView(); });
  if (was?.open) showFilter(true);
  const keepView = (): void => {
    ctx.desk.set("history", { card: filterSel.value, sort: sortSel.value as SortKey, filter, open: filterBtn.getAttribute("aria-expanded") === "true", shown } satisfies HistoryView);
  };
  const readFilter = (): HistoryFilter => ({ type: fType.value as HistoryFilter["type"], category: fCat.value, merchant: fMerchant.value, from: fFrom.value, to: fTo.value });

  const renderHistory = () => {
    keepView();
    const rows = sortHistory(filterHistory(all, filter), sortSel.value as SortKey);
    const n = filterCount(filter);
    filterBtn.textContent = n ? `Filter (${n})` : "Filter";
    filterBtn.classList.toggle("on", n > 0);
    historyList.setAttribute("aria-label", `Transactions, ${SORT_OPTIONS.find(([k]) => k === sortSel.value)![1].toLowerCase()}`);
    if (!all.length) { sayNone(gone ? NO_TRANSACTIONS : filterSel.value ? "No transactions on this card yet." : "No transactions yet. Add one above or import a statement."); return; }
    if (!rows.length) { sayNone("No transactions match these filters.", h("button", { type: "button", class: "btn sm", onclick: () => { clearBtn.click(); filterBtn.focus({ preventScroll: true }); } }, "Clear filters")); return; } // it goes: on to the button of the filters
    const foot = (): void => {
      put(historyFoot, rows.length > shown ? h("button", { type: "button", class: "btn sm", onclick: () => {
        const next = shown;
        shown += PAGE;
        historyList.append(...rows.slice(next, shown).map(txnItem)); // the rows that are there stay, with what is folded open in them
        foot();
        keepView();
        historyList.children[next]?.querySelector<HTMLElement>(".kebab-btn")?.focus({ preventScroll: true }); // the button has gone: go on from the first new row
      } }, "Show more") : null);
      const count = `Showing ${Math.min(shown, rows.length)} of ${rows.length}${n ? ` (of ${all.length} in total)` : ""}`;
      if (historyCount.textContent !== count) historyCount.textContent = count;
      if (historySaid.firstChild !== historyCount) historySaid.replaceChildren(historyCount);
    };
    historyList.replaceChildren(...rows.slice(0, shown).map(txnItem));
    put(historyRows, historyList, historyFoot);
    foot();
  };
  /** The history of one card, or of all, with what is known of its rewards (display only: nothing is said when that cannot be read). */
  const readHistory = (card_id: string): Promise<[SilverTxn[], LedgerEntry[] | null]> => Promise.all([
    readAll((offset) => api.transactions(uid, { card_id: card_id || undefined, limit: READ_LIMIT, offset })),
    readAll((offset) => api.rewardLedger(uid, { card_id: card_id || undefined, offset })).catch(() => null)]);
  let turn = 0, first = filterSel.value ? undefined : coming?.history;
  /** `anew`: of another card, so from its first page on. */
  const loadHistory = async (anew: boolean): Promise<void> => {
    const mine = ++turn, known = first;
    first = undefined; // Retry, and a card chosen later, ask anew
    const [transactions, entries] = await (known ?? readHistory(filterSel.value));
    const missing = !transactions.length && (await unlisted);
    if (mine !== turn) return; // another card was chosen meanwhile
    all = transactions; gone = missing;
    ledger = entries ? ledgerByTxn(entries) : new Map();
    ledgerLoaded = entries !== null;
    if (!entries?.length) void coming?.failed().then((failed) => { if (failed && mine === turn) ledgerLoaded = false; }); // the rows do not wait for it
    const keep = fCat.value || filter.category;
    fCat.replaceChildren(...[["", "All categories"], ...categoriesIn(all).map((c) => [c, c])].map(([v, l]) => h("option", { value: v }, l)));
    fCat.value = categoriesIn(all).includes(keep) ? keep : "";
    fMerchantBox.setOptions([...new Set(all.map((t) => displayCase(merchantName(t))))].sort((a, b) => a.localeCompare(b)).map((v) => ({ value: v, label: v })));
    filter = readFilter();
    if (anew) shown = PAGE;
    historyHost.removeAttribute("aria-busy");
    renderHistory();
  };
  const onFilter = () => { filter = readFilter(); shown = PAGE; renderHistory(); };
  for (const el of [fType, fCat, fFrom, fTo]) el.addEventListener("change", onFilter);
  sortSel.addEventListener("change", () => { shown = PAGE; renderHistory(); });
  clearBtn.addEventListener("click", () => { for (const el of [fType, fCat, fMerchant, fFrom, fTo]) el.value = ""; onFilter(); });
  // what is there stays, faded, until the rows of the new choice have come; a failed load takes its place, with the reason and Retry
  const reloadHistory = async (anew: boolean): Promise<void> => {
    const mine = turn + 1;
    historyPlace.wait();
    try { await loadHistory(anew); } catch (e) { if (mine === turn) historyPlace.show(loadError<HTMLElement>(h, "Transactions", e, () => void reloadHistory(anew))); }
  };
  filterSel.addEventListener("change", () => void reloadHistory(true));
  coming?.later(reloadHistory(false));
  root.append(
    h("div", { class: "row between wrap page-head" },
      h("h1", null, "Transactions"),
      importBtn),
    importPanel,
    h("div", { class: "txn-entry" },
      h("section", { class: "panel band tone-spend" }, bandHead("Add a transaction", "New entry", "A purchase, a refund or a card fee.", "txn-add-title"), f),
      h("section", { class: "panel band tone-clear" }, bandHead("Record a card payment", TYPE_LABEL.PAYMENT, "Money you paid to the card.", "txn-pay-title"), pf,
        h("p", { class: "muted" }, "To settle a whole statement in one go, use “Mark cleared” on a billed cycle in Overview."))),
    h("section", { class: "panel" },
      h("div", { class: "row between wrap history-head" }, h("h2", null, "Transaction history"),
        h("div", { class: "row wrap history-controls" }, cards.length > 1 ? filterSel : null, sortSel, filterBtn)),
      filterRoom.el,
      historyHost));
  return root;
}
