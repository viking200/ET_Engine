// What Help says (helpView.ts shows it): the three things that no single page can explain, because they go from one to the next. What is done on
// one page is said there, where it is done, and in the tour of that page (tour.ts). Plain data, so that help.test.ts can hold it to the app: every
// name in “quotes” is one the app uses, and every place in **bold** is there. Imported like any other part and never loaded later: the service worker
// keeps only the files that index.html names, and Help has to open without a network too.

/** One answer: what it is about, and what there is to say, a paragraph at a time. */
export interface Topic { title: string; text: readonly string[] }

export const TOPICS: readonly Topic[] = [
  { title: "How a purchase gets its reward", text: [
    "The merchant comes first. An entry in **Setup → Merchants** gives it a name and a category. Without one it keeps its own name, with the category of the statement or else “Other”.",
    "Then one rule of the card applies, the first that fits: Excluded, Merchant, Category, Base. A purchase below a rule's minimum goes on to the next. If none fits, it earns nothing, so a “Base / Default (everything else)” rule is worth having: **Setup → Reward rules**.",
    "The cap of that rule comes last. What is over it earns nothing until the cap starts over: **Rewards → Reward cap usage**.",
    "An MCC never decides. It is only compared with the rule, and a difference is a warning: **System Health → Latest update**.",
    "Which rule it was, “View Details” says in **Transactions → Transaction history**.",
  ] },
  { title: "Refunds and cap room", text: [
    "A refund takes the reward of its purchase back in proportion: half the amount, half the reward. It is a “Reversal” on the date of the refund: **Rewards → Reward ledger**.",
    "Room that the purchase took in a cap is free again, for purchases after the refund in the same period. What was capped before stays capped: **Rewards → Reward cap usage**.",
    "A refund imported with “Add anyways” has no purchase to go by. It takes back the usual reward for its merchant, and no cap gets room back.",
  ] },
  { title: "Importing again, and Quarantine", text: [
    "Rows that are here already are not added twice. A row is known by its card, date, merchant, amount, type and reference, or by its description where it has no reference. A new category or MCC alone is ignored.",
    "So a row you corrected is added beside the old one. Delete the old one first: **Transactions → Transaction history**. A row you deleted comes back when you import its file again.",
    "Unclear rows are left out unless you fix them in the import. One that is refused after that is listed in **System Health → Quarantine**. It stays there after you have corrected it: the list is a record of what was left out.",
  ] },
];

/** On the entry screen, which has no menu and so no Help button. */
export const ENTRY_HELP: Topic = { title: "Your profile is not listed?", text: ["The list is kept per browser. Type the same name again, and CardLedger on your own computer offers the profile that is already there."] };

/** Under the title of Quarantine itself, because that is where people look for it. */
export const QUARANTINE_NOTE = "A row stays in this list after you have corrected it: the list is a record of what was left out.";
