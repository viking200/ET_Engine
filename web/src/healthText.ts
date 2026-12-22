// Plain-English wording for System Health, Setup checks and the "figures may be wrong" banner. Pure (no DOM).
// The server's check ids, layers and "key=count" details are never shown; this turns them into a title, what is
// wrong and how to fix it. Severity is kept as the server set it.
import type { ConfigCheck, DqResult } from "./types";

export interface PlainCheck { title: string; problems: string[]; fixes: string[] }

export const SEVERITY_LABEL: Record<DqResult["severity"], string> = { ERROR: "Error", WARN: "Warning" };

/** WARN has no fixed label: it reads "<N> Warnings" with the warnings still active (healthWarnings.runBadge). */
export const RUN_STATUS_LABEL: Record<string, string> = {
  SUCCESS: "All good", DQ_FAILED: "Needs attention", FAILED: "Update failed", RUNNING: "Updating",
};

/** "1 refund" / "3 refunds"; `verbs` picks the matching verb form. */
const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const is = (n: number, one: string, many: string): string => (n === 1 ? one : many);

type Problem = (n: number) => [problem: string, fix: string];

const RECALC = "Edit the card in Setup and save it again to recalculate.";
const STATEMENT_FIX = `${RECALC} If this stays, rely on your bank's statement for this card.`;
const CAP_FIX = "In Setup, check the reward rate and cap of this card's rules, then save the rule again to recalculate.";
const COPY_FIX = "On Transactions, delete the extra copy. If it came from a file, give every row its own Reference.";

const CHECKS: Record<string, { title: string; problems: Record<string, Problem> }> = {
  STATEMENT_RECONCILIATION: {
    title: "Statement totals",
    problems: {
      totals_vs_silver: (n) => [`${count(n, "statement")} ${is(n, "does", "do")} not add up to the transactions in ${is(n, "it", "them")}.`, STATEMENT_FIX],
      balance_formula: (n) => [`${count(n, "statement")} ${is(n, "has", "have")} a closing balance that does not match ${is(n, "its", "their")} own figures.`, STATEMENT_FIX],
      opening_chain: (n) => [`${count(n, "statement")} ${is(n, "does", "do")} not start where the previous one ended.`, STATEMENT_FIX],
      missing_cycle: (n) => [`${count(n, "billing cycle")} ${is(n, "is", "are")} missing a statement or ${is(n, "has", "have")} an extra one.`, STATEMENT_FIX],
    },
  },
  ORPHAN_REFUND: {
    title: "Refunds matched to purchases",
    problems: {
      rejected_unlinked_refunds: (n) => [`${count(n, "refund")} could not be matched to a purchase, so ${is(n, "it is", "they are")} not counted.`,
        "If the purchase is in another statement file, import that file and the refund links up by itself. Otherwise add the purchase, then add the refund again and pick it under “Original purchase”."],
      refund_without_purchase: (n) => [`${count(n, "refund")} ${is(n, "points", "point")} to a purchase that is not there.`,
        "On Transactions, delete the refund, then add it again and pick its purchase."],
      refund_without_clawback_entry: (n) => [`${count(n, "refund")} ${is(n, "has", "have")} not had the reward taken back.`,
        `${RECALC} Until then, do not rely on the reward totals.`],
    },
  },
  REWARD_BOUNDS: {
    title: "Reward limits",
    problems: {
      negative_or_overgranted: (n) => [`${count(n, "reward")} ${is(n, "is", "are")} below zero or larger than the rule allows.`, CAP_FIX],
      over_cap_windows: (n) => [`${count(n, "reward cap")} ${is(n, "has", "have")} been exceeded.`, CAP_FIX],
      over_cap_rolling_windows: (n) => [`${count(n, "90-day reward cap")} ${is(n, "has", "have")} been exceeded.`, CAP_FIX],
    },
  },
  DUPLICATE_TXN: {
    title: "Duplicate entries",
    problems: {
      duplicate_txn_id: (n) => [`${count(n, "transaction")} ${is(n, "appears", "appear")} more than once.`, COPY_FIX],
      duplicate_row_hash: (n) => [`${count(n, "transaction")} ${is(n, "was", "were")} recorded twice.`, COPY_FIX],
      duplicate_source_txn_ref: (n) => [`${count(n, "entry", "entries")} ${is(n, "reuses", "reuse")} a reference number already used on the same card.`, COPY_FIX],
      duplicate_ledger_entry: (n) => [`${count(n, "reward")} ${is(n, "is", "are")} counted twice.`, RECALC],
    },
  },
  UNMAPPED_MERCHANT_RATE: {
    title: "Merchant category codes (MCC)",
    problems: {
      conflicting_rule_mccs: (n) => [`${count(n, "merchant")} ${is(n, "has", "have")} reward rules with different MCCs on the same card.`,
        "In Setup, give those rules the same MCCs, or clear them. The MCC does not change how rewards are worked out."],
      txn_mcc_contradicts_rule: (n) => [`${count(n, "purchase")} ${is(n, "has", "have")} an MCC that is not on the merchant's reward rule.`,
        "If the purchase's MCC is right, edit the rule in Setup and add it (tick “Multiple MCC” to keep the others). If it is wrong, delete the purchase and add it again with the correct MCC."],
    },
  },
  REFUND_EXCEEDS_PURCHASE: {
    title: "Refund amounts",
    problems: {
      over_refunded_purchases: (n) => [`${count(n, "purchase")} ${is(n, "was", "were")} refunded for more than ${is(n, "it", "they")} cost.`,
        "On Transactions, delete the extra refund."],
    },
  },
  BRONZE_QUARANTINE: {
    title: "Unreadable import rows",
    problems: {
      quarantined_rows: (n) => [`${count(n, "row")} from your last import could not be read and ${is(n, "was", "were")} left out.`,
        "Correct those rows in your file and import it again; Quarantine lists which rows and why. Rows already added are not duplicated."],
    },
  },
  SILVER_REJECTS: {
    title: "Entries that could not be recorded",
    problems: {
      PARSE_ERROR: (n) => [`${count(n, "entry", "entries")} ${is(n, "has", "have")} a value that could not be read.`,
        "Correct the date or amount in your file and import it again."],
      UNKNOWN_CARD: (n) => [`${count(n, "entry", "entries")} ${is(n, "names", "name")} a card that is not set up.`,
        "Remove the Card ID column from your file, choose the card in Import CSV, and import it again."],
      EMI_TENURE_NOT_ALLOWED: (n) => [`${count(n, "EMI purchase")} ${is(n, "uses", "use")} a tenure the card does not offer.`,
        "In Setup, edit the card and add that tenure under EMI terms; the purchase is then picked up by itself."],
      EMI_PRINCIPAL_TOO_SMALL: (n) => [`${count(n, "EMI purchase")} ${is(n, "is", "are")} too small to split over the chosen tenure.`,
        "Add the purchase again without EMI or with a shorter tenure. This notice stays, but the rejected entry is never counted."],
    },
  },
};

const GENERIC_FIX = "Add or edit any transaction to run the checks again. If this stays, double-check your figures against your bank's statement.";

/** A check in plain words. Passed checks have no problems or fixes. A detail in a form this app does not know (an
 *  older run, a newer server) still reads plainly. */
export function plainCheck(d: Pick<DqResult, "check_name" | "passed" | "detail" | "failed_rows">): PlainCheck {
  const known = CHECKS[d.check_name];
  const title = known?.title ?? "Other data check";
  if (d.passed) return { title, problems: [], fixes: [] };
  const problems: string[] = [], fixes: string[] = [];
  for (const part of d.detail.split(";")) {
    // one mismatch spelled out: the purchase's MCC, the codes the rule allows, the merchant
    const x = /^\s*mcc_mismatch=([0-9]{4})\|([0-9]{4}(?:, [0-9]{4})*)\|(.+?)\s*$/.exec(part);
    if (x) { problems.push(`${x[3]}: a purchase has MCC ${x[1]}, but its reward rule allows ${x[2]}.`); continue; }
    const m = /^\s*([A-Za-z_]+)=([0-9]+)\s*$/.exec(part);
    const say = m && known?.problems[m[1]!];
    if (!m || !say) continue;
    const [problem, fix] = say(Number(m[2]));
    problems.push(problem);
    if (!fixes.includes(fix)) fixes.push(fix);
  }
  if (!problems.length) {
    problems.push(`${count(d.failed_rows, "item")} ${is(d.failed_rows, "needs", "need")} a look.`);
    fixes.push(GENERIC_FIX);
  }
  return { title, problems, fixes };
}

const CONFIG: Record<string, { title: string; fix: string }> = {
  LABEL_RATE: { title: "Rule name and reward rate differ", fix: "In Setup, edit the rule and change the reward rate or the name so they match." },
  LABEL_WINDOW: { title: "Rule name and cap reset differ", fix: "In Setup, edit the rule and choose the matching “Cap resets” option, or rename the rule." },
  LABEL_EXCLUDED: { title: "Rule name and exclusion differ", fix: "In Setup, edit the rule: set “Rule applies to” correctly, or rename the rule." },
  LABEL_SHARED_CAP: { title: "Rule name mentions a shared cap", fix: "In Setup, rename the rule without the word “shared” (a rule made here has its own cap)." },
  DEAD_RULE: { title: "Rule may never apply", fix: "In Setup, edit the rule and pick an existing merchant or category from the list, or check its spelling." },
  NO_DEFAULT_RULE: { title: "Card has no base rule", fix: "If this card rewards other spending, add a “Base / Default (everything else)” rule. If not, nothing to change." },
};

/** A Setup check in plain words; the sentence itself comes from the server. */
export function plainConfigCheck(c: Pick<ConfigCheck, "code" | "detail">): PlainCheck {
  const known = CONFIG[c.code] ?? { title: "Setting to review", fix: "In Setup, open this item and check its settings." };
  return { title: known.title, problems: [c.detail], fixes: [known.fix] };
}

/** A server timestamp (UTC, written without a zone) as local "18 Dec 2026, 14:05". */
export function localDateTime(iso: string): string {
  const d = new Date(/(Z|[+-]\d{2}:?\d{2})$/.test(iso) ? iso : `${iso.replace(" ", "T")}Z`);
  if (Number.isNaN(d.getTime())) return iso;
  const two = (n: number) => String(n).padStart(2, "0");
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()];
  return `${d.getDate()} ${month} ${d.getFullYear()}, ${two(d.getHours())}:${two(d.getMinutes())}`;
}
