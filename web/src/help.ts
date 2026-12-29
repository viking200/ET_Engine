// What Help says (helpView.ts shows it): a few short answers for each page, and where each thing is found. Plain data, so that help.test.ts can
// hold it to the app: every page has its answers, every entry leads to a place that is there, and every name in “quotes” is one the app uses.
// Imported like any other part and never loaded later: the service worker keeps only the files that index.html names, and Help has to open
// without a network too.
import { QUARANTINE_ROUTE } from "./quarantineView";

/** One answer: what it is about, and what there is to say, a paragraph at a time. */
export interface Topic { title: string; text: readonly string[] }

/** On Transactions and on Setup, which both have the form for it. */
const MERCHANT_CATEGORIES: Topic = { title: "Merchant categories", text: [
  "A purchase you type in is “Other” until its merchant has a category. Open the ⋮ menu of a purchase and pick “Set category…”. It applies to past and future purchases on all your cards, and rewards are worked out again.",
  "Setup lists them under “Merchants”, to change or remove. “Exactly this name” wins over “Names that start with” and “Names that contain”; between those two, the longer text wins.",
] };

/** The answers of each page, by its route. */
export const TOPICS: Readonly<Record<string, readonly Topic[]>> = {
  overview: [
    { title: "Which card comes first", text: ["The card that has been overdue longest, then the next due date, then cards with nothing to pay. Cards change places once you pay."] },
    { title: "Amount due and credit", text: ["“Amount due” covers statements that are out. The current cycle is not billed yet, so it is not in it. A minus means credit, which lowers your next bill."] },
    { title: "Mark cleared", text: [
      "It records one payment, dated today, for this statement and every older unpaid one on that card. The oldest is settled first.",
      "To undo it, delete that payment on Transactions. The current cycle has no button, because its statement is not out yet.",
    ] },
    { title: "Reminders", text: [
      "“Notify me” tells you about a payment from 7 days before it is due, and when it is overdue. “More alerts” adds credit use from 80% of the limit and unpaid balances that carry over.",
      "They are checked when you open Overview, so nothing comes while CardLedger is closed.",
    ] },
  ],
  transactions: [
    { title: "Refunds", text: [
      "Pick the original purchase: its merchant, its description and the amount that can still be refunded are filled in. You can change them. The refund always has the category of its purchase; to change that, set the category of the purchase.",
      "The reward is taken back in proportion, in the cycle of the refund. That frees room in the cap for later purchases, not for earlier ones.",
    ] },
    { title: "A refund without its purchase", text: ["It can only come from a CSV import, with “Add anyways”. It keeps its own category."] },
    MERCHANT_CATEGORIES,
    { title: "EMI", text: ["Tick “Convert to EMI” and pick the months. The months on offer are set on the card, in Setup. Each instalment is billed in its own statement, the processing fee with the first."] },
    { title: "Importing a statement", text: [
      "Choose the card and a CSV file. Rows that can be read are ready. The others are shown for you to fix or skip, and are left out if you do neither.",
      "One file can have up to 1,000 rows and 5 MB. Importing the same file again adds nothing twice.",
    ] },
    { title: "What stays after a save", text: ["The card and the date stay for the next entry until you leave the page."] },
    { title: "Deleting", text: ["Delete the refunds of a purchase first. An EMI purchase takes its plan with it. Rewards and balances are worked out again. If you import the file again, the deleted row comes back."] },
  ],
  rewards: [
    { title: "Ended caps and the four marks", text: [
      "A grey cap marked “Ended” is from a period that is over. It shows the last period in which you used that cap; a new one appears with your next purchase that counts towards it. What went “unused” does not carry over.",
      "The marks: a circle means plenty left, a triangle from 75% used, a square from 90%, and a dash that the period is over.",
    ] },
    { title: "Why something earned nothing", text: ["A rule excludes it, no rule gives it anything, or the cap was used up. “View Details” on Transactions says which. These entries are folded at the end of the ledger."] },
    { title: "Accrual, reversal, unsettled", text: ["An accrual is a reward for a purchase. A reversal takes it back after a refund. Unsettled means that the statement it is on is not paid yet."] },
  ],
  budget: [
    { title: "The target", text: ["The most you want to spend in a month. With a second amount it is a range, and only the upper end counts as over. “How this is worked out” explains the figures."] },
    { title: "Priorities", text: ["High is never cut. Medium is only cut if you say so. Low is cut first, but never below its lowest month."] },
    { title: "Drafts", text: [
      "“Save draft” keeps your target and priorities, for this profile, in this browser. The 3 or 6 month window, left-out months and sorted merchants are not part of it and go when you reload.",
      "“Notify me” watches the saved target, so save one first.",
    ] },
  ],
  setup: [
    { title: "Card settings", text: ["The start day is the first day of a statement period. Due days count from its last day. Without a credit limit, Overview cannot show the credit left. The EMI months are the ones you can pick on Transactions."] },
    { title: "Which rule wins", text: [
      "One rule applies to each purchase, in this order: Excluded, Merchant, Category, Base. A purchase below a rule's minimum goes on to the next one.",
      "With several cards, rules are grouped by card, and the groups start folded when there are more than 10 rules in all.",
    ] },
    MERCHANT_CATEGORIES,
    { title: "Deactivate or delete", text: ["A card with transactions is only switched off: its history stays and new purchases are refused. A card without any can be deleted once its rules are gone. A rule that has given rewards is only switched off too."] },
  ],
  health: [
    { title: "Errors and warnings", text: ["An error means some figures may be wrong. A warning is only worth a look. What you dismiss is kept under “Dismissed warnings” and comes back if something about it changes."] },
    { title: "When an update fails", text: ["Nothing you saved is lost, but statements and rewards may be missing or out of date. Press “Try again”."] },
  ],
  [QUARANTINE_ROUTE]: [
    { title: "What lands here", text: ["Rows an import could not read: a wrong date or amount, a missing value, an unknown type. None of them is in your figures."] },
    { title: "What to do about a row", text: ["“Details” says what is wrong. Correct the row in your file, then open Transactions, press “Import CSV” and import the file again. Rows that are already there are not added twice."] },
    { title: "Why a corrected row stays", text: ["This list is a record of what was left out. It keeps the row after you have corrected it."] },
  ],
};

/** What no single page is about: the profile is at the foot of the menu, wherever one is. */
export const PROFILE_TOPICS: readonly Topic[] = [
  { title: "Forget or delete a profile", text: ["Forget only logs you out in this browser; everything stays saved. Delete removes the profile and all its data for good."] },
];

/** On the entry screen, which has no menu and so no Help button. */
export const ENTRY_HELP: Topic = { title: "Your profile is not listed?", text: ["The list is kept per browser. Type the same name again, and CardLedger on your own computer offers the profile that is already there."] };

/** Under the title of Quarantine itself, because that is where people look for it. */
export const QUARANTINE_NOTE = "A row stays in this list after you have corrected it: the list is a record of what was left out.";

// --- where do I find…? -------------------------------------------------------------------------------------------------------
/** Where an entry leads: to a page, or to the menu of the profile, which is no page and has no address. */
export type HelpTarget = { page: string } | { menu: "size" | "profile" };
/** `want`: what someone is after. `at`: the control it is done with, by the name it has there. */
export interface HelpEntry { want: string; at: string; to: HelpTarget }

const on = (page: string, rows: [want: string, at: string][]): HelpEntry[] => rows.map(([want, at]) => ({ want, at, to: { page } }));

export const INDEX: readonly HelpEntry[] = [
  ...on("overview", [
    ["See what is due, and when", "Amount due"],
    ["Mark a whole statement as paid", "Mark cleared"],
    ["See older statements", "Show … older statements"],
    ["See every figure of a statement", "Statement details"],
    ["Get payment reminders", "Notify me"],
    ["Be told about high credit use", "More alerts"],
  ]),
  ...on("transactions", [
    ["Add a purchase, refund or card fee", "Add a transaction"],
    ["Record part of a payment", "Record a card payment"],
    ["Undo a payment or delete an entry", "⋮ › Delete…"],
    ["Turn a purchase into an EMI", "Convert to EMI"],
    ["See the instalments of an EMI", "Schedule"],
    ["Import a statement", "Import CSV"],
    ["Get a sample file", "Import CSV › Supported columns and a sample"],
    ["Find an old transaction", "Filter"],
    ["Give a merchant a category", "⋮ › Set category…"],
    ["See which rule gave a reward", "⋮ › View Details"],
  ]),
  ...on("rewards", [
    ["See how much of a cap is left", "Reward cap usage"],
    ["See what earned nothing", "Transactions with zero rewards earned"],
  ]),
  ...on("budget", [
    ["Set a monthly target", "Your target"],
    ["Choose what to cut first", "Categories and priorities"],
    ["Keep my target and priorities", "Save draft"],
    ["Leave an odd month out", "Leave out"],
  ]),
  ...on("setup", [
    ["Change credit limit, cycle day, due days or EMI months", "⋮ of the card › Edit"],
    ["Add a reward rule, cap or exclusion", "+ Add rule"],
    ["Change or remove a merchant's category", "Merchants"],
    ["See what is still missing", "Setup coverage"],
  ]),
  ...on("health", [
    ["Find out what a warning means", "How to fix"],
    ["See warnings I dismissed", "Dismissed warnings"],
  ]),
  ...on(QUARANTINE_ROUTE, [["See rows an import left out", "Details"]]),
  { want: "Change the text size", at: "Text size", to: { menu: "size" } },
  { want: "Switch, rename, forget or delete a profile", at: "Your name", to: { menu: "profile" } },
];
