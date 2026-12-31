// What Help says (helpView.ts shows it): the three things that no single page can explain, because they go from one to the next. What is done on
// one page is said there, where it is done, and in the tour of that page (tour.ts). Plain data, so that help.test.ts can hold it to the app: every
// name in “quotes” is one the app uses, and every place in **bold** is there. Imported like any other part and never loaded later: the service worker
// keeps only the files that index.html names, and Help has to open without a network too.

/** One answer: what it is about, and what there is to say, a paragraph at a time. */
export interface Topic { title: string; text: readonly string[] }

export const TOPICS: readonly Topic[] = [
  { title: "How a purchase gets its reward", text: [
    "The merchant sets the category: **Setup → Merchants**. Without an entry there, it is the statement's category or “Other”.",
    "One rule of the card applies, the first that fits: Excluded, Merchant, Category, Base. A purchase below a rule's minimum goes on to the next.",
    "If none fits, it earns nothing. A “Base / Default (everything else)” rule prevents that: **Setup → Reward rules**.",
    "Then comes the cap. What is over it earns nothing until the cap starts over: **Rewards → Reward cap usage**.",
    "An MCC never decides. A mismatch is only a warning: **System Health → Latest update**.",
    "“View Details” names the rule of a purchase: **Transactions → Transaction history**.",
  ] },
  { title: "Refunds and cap room", text: [
    "A refund takes the reward back in proportion: half the amount, half the reward. It is a “Reversal” on the date of the refund: **Rewards → Reward ledger**.",
    "The room it had in a cap is free again, for purchases after the refund in the same period. What was capped before stays capped: **Rewards → Reward cap usage**.",
    "“Add anyways” adds a refund without its purchase. It takes back the usual reward for its merchant, and no cap gets room back.",
  ] },
  { title: "Importing again, and Quarantine", text: [
    "Rows that are here already are not added twice.",
    "A row is the same when its card, date, merchant, amount, type and reference are. Without a reference, its description counts.",
    "A new category or MCC alone is ignored.",
    "Corrected a row? Delete the old one first, or you have both: **Transactions → Transaction history**.",
    "A row you deleted comes back when you import its file again.",
    "Rows that an import refuses are listed in **System Health → Quarantine**. They stay there after you have corrected them: the list is a record.",
  ] },
];

/** On the entry screen, which has no menu and so no Help button. */
export const ENTRY_HELP: Topic = { title: "Your profile is not listed?", text: ["The list is kept per browser. Type the same name again, and CardLedger on your own computer offers the profile that is already there."] };

/** Under the title of Quarantine itself, because that is where people look for it. */
export const QUARANTINE_NOTE = "A row stays in this list after you have corrected it: the list is a record of what was left out.";
