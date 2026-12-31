// The tour of a page: a few of its parts, one after the other, and what each is for. It is offered the first time a page is come to, and “Help” starts it
// at any time (tourView.ts shows it). Each page has its own and none leads to another: where a part changes something elsewhere, its note says what and
// where, the place in **bold**, and nobody is taken there. Plain data, so that tour.test.ts can hold it to the app.
import { CLEARED_NOTE } from "./cycleView";
import { browserStore, type KeyValueStore } from "./dismissals";

export interface Slice {
  /** Where the part is on its page: of these selectors the first that finds something to see. A part that is not there is left out. */
  at: readonly string[];
  title: string; text: string;
  /** One line on what it has to do with another page. */
  note?: string;
}

/** The parts of each page, by its route, from the top down. */
export const SLICES: Readonly<Record<string, readonly Slice[]>> = {
  overview: [
    { at: [".due-bar"], title: "Next payment", text: "The statement to pay first, over all your cards. The cards below stand in the same order: the longest overdue first, then the next due date." },
    { at: [".hero"], title: "Where a card stands", text: "“Amount due” is what is left of the statements that are out. The current cycle is not billed yet, so it is not in it.", note: "For “Available credit” the card needs a credit limit: **Setup → Cards**." },
    { at: [".alert-bar"], title: "Reminders", text: "Switched on, “Notify me” reminds you from 7 days before a payment is due, and when it is overdue. It looks when you open Overview, so nothing comes while CardLedger is closed." },
    { at: [".statements .cycle"], title: "Statements", text: "One row for each: what is left to pay, by when, and what was billed. “Statement details” under them has every figure.", note: "The entries behind it are in **Transactions → Transaction history**." },
    { at: [".cycle-act .btn"], title: "Mark cleared", text: "For a statement you have paid in full. Older unpaid ones of the card are settled with it.", note: CLEARED_NOTE },
  ],
  transactions: [
    { at: [".page-head .btn"], title: "Import CSV", text: "Adds a whole statement at once. Unclear rows are shown to you first, and rows that are here already are not added twice.", note: "A row that is refused after that is listed in **System Health → Quarantine**." },
    { at: [".txn-entry .tone-spend"], title: "Add a transaction", text: "One purchase, refund or card fee. The category comes from the merchant: once one is typed, “Set category…” stands beside it.", note: "It counts at once in **Overview → Statements** and **Rewards → Reward ledger**." },
    { at: [".emi-row"], title: "Convert to EMI", text: "Splits a purchase over months. Each instalment is billed in its own statement, the processing fee with the first.", note: "The months on offer are set in **Setup → Cards**." },
    { at: [".txn-entry .tone-clear"], title: "Record a card payment", text: "Money you paid to the card, also part of a bill. The oldest unpaid statement is settled first.", note: "It lowers what is left to pay in **Overview → Statements**." },
    { at: [".history-controls"], title: "Find an old entry", text: "Sort the list, or press “Filter” for type, category, merchant and dates." },
    { at: [".txn-list .kebab-btn"], title: "What can be done with an entry", text: "“View Details” says which reward rule matched. “Set category…” is for all purchases at that merchant. “Delete…” takes the entry out.", note: "The category is kept in **Setup → Merchants**. A delete changes **Overview** and **Rewards**." },
  ],
  rewards: [
    { at: [".rw-strip"], title: "At a glance", text: "What you have earned in all, less what refunds took back, and how full the fullest cap is.", note: "A reward is settled once its statement is paid: **Overview → Statements**." },
    { at: [".caps .cap"], title: "Reward cap usage", text: "How much of a cap is used in its latest period. What goes unused does not carry over to the next.", note: "Caps are set with the rules in **Setup → Reward rules**." },
    { at: [".led-list .led-row"], title: "Reward ledger", text: "An “Accrual” was earned on a purchase. A “Reversal” was taken back by a refund.", note: "“View Details” in **Transactions → Transaction history** shows the purchase behind it." },
    { at: [".led-zeros summary"], title: "Zero rewards", text: "Folded away here is what earned nothing: a rule excludes it, its cap was used up, or no rule matched.", note: "For what no rule matches, add a base rule in **Setup → Reward rules**." },
  ],
  budget: [
    { at: [".budget-target"], title: "Your target", text: "The most you want to spend in a month. A second amount makes it a range, and only its upper end counts as over." },
    { at: [".budget-save"], title: "Save draft", text: "Keeps your target and priorities for this profile, in this browser. Everything else you choose here goes when you reload the page." },
    { at: [".budget-notify-row"], title: "Notify me", text: "Watches the saved target. It looks when you open Budget Plotter." },
    { at: [".budget-months .item"], title: "Complete months", text: "The plan rests on these. “Leave out” takes an odd one out of it." },
    { at: [".budget-order"], title: "Categories and priorities", text: "High is never cut. Medium is only cut if you say so. Low is cut first, but never below its lowest month." },
    { at: [".budget-merchants .item"], title: "Sort merchants into categories", text: "For this plan only: your transactions and rewards stay as they are.", note: "To do it for good, use “Set category…” in **Transactions → Transaction history**." },
  ],
  setup: [
    { at: [".setup-cards .item", ".setup-page .panel"], title: "Cards", text: "Each card has the day its statement starts, the days until it is due, a credit limit, and the months it offers for an EMI.", note: "The days decide the statements and due dates in **Overview → Statements**." },
    { at: [".setup-coverage"], title: "Setup coverage", text: "What your cards still lack, with a button for each." },
    { at: [".setup-rules .item", ".setup-page > .panel:nth-of-type(2)"], title: "Reward rules", text: "One rule applies to each purchase, the first that fits: Excluded, Merchant, Category, Base. Without a base rule the rest earns nothing.", note: "Saving a rule works past rewards out again, in **Rewards → Reward ledger**." },
    { at: [".setup-list:not(.setup-cards, .setup-rules) .item", ".setup-page > .panel:nth-of-type(3)"], title: "Merchants", text: "The category that purchases at a merchant get, on all your cards. Rules and the Budget Plotter go by it.", note: "You add one with “Set category…” in **Transactions → Transaction history**." },
  ],
  health: [
    { at: [".health-page a.btn"], title: "Open Quarantine", text: "Rows of an import that were refused, each with the reason. None of them is in your figures.", note: "They have a page of their own: **System Health → Quarantine**." },
    { at: ["#latest-update-title"], title: "Latest update", text: "Every save and every import has your data checked again. This is how it went the last time." },
    { at: [".check-item"], title: "What was found", text: "An error means that some figures may be wrong. A warning is only worth a look. “How to fix” says what to do." },
    { at: [".check-item .dismiss"], title: "Dismiss", text: "Hides a warning until something about it changes. “Dismissed warnings” keeps it to read." },
    { at: ["#setup-checks-title"], title: "Setup checks", text: "Cards and rules whose names or settings do not fit together. They still work.", note: "They are put right in **Setup → Reward rules**." },
  ],
  quarantine: [
    { at: [".q-row"], title: "A row that was refused", text: "Why it was, the row as it stands in your file, and which file it was. It is not in your figures." },
    { at: [".q-row .btn"], title: "Details", text: "Says in full what is wrong with the row.", note: "To add it, correct it in your file and import that again: **Transactions → Import CSV**. It stays in this list." },
  ],
};

export const TOUR_START = "Show me around";
/** So many parts have to be there for the tour to be offered. An empty page has little to show, and explains itself. */
export const OFFER_FROM = 2;

// --- what became of it, page by page ------------------------------------------------------------------------------------------
/** Gone through to its last part, or not: broken off, or not wanted when it was offered. After either it is not offered again. */
export type TourEnd = "seen" | "skipped";
export const tourKey = (userId: string): string => `cc.tour.${userId}`;

/** Kept per profile, in this browser: the tour is for whoever is new here, and a new profile is someone new. */
export function createTourMemory(userId: string, store: KeyValueStore = browserStore) {
  const stored = (): [string, TourEnd][] => {
    try { return Object.entries(JSON.parse(store.getItem(tourKey(userId)) ?? "{}") as object).filter((e): e is [string, TourEnd] => e[1] === "seen" || e[1] === "skipped"); } catch { return []; } // damaged: it is offered once more
  };
  const ends = new Map(stored());
  return {
    of: (page: string): TourEnd | null => ends.get(page) ?? null,
    keep(page: string, end: TourEnd): void {
      if (ends.get(page) === "seen") return; // broken off the second time, it was still seen once
      for (const [other, its] of stored()) if (!ends.has(other)) ends.set(other, its); // from another tab
      ends.set(page, end);
      try { store.setItem(tourKey(userId), JSON.stringify(Object.fromEntries(ends))); } catch { /* for this visit only */ }
    },
  };
}
export const forgetTours = (userId: string): void => browserStore.removeItem(tourKey(userId));
