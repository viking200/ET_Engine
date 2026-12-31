// What Help says (helpView.ts shows it): for each page two or three questions, about what that page does not show by itself. What a button does is not
// among them; that is said at the button, and in the tour of the page (tour.ts). Only the questions of the page that is open are shown. Where something
// happens on another page, that place is in **bold**. Plain data, so that help.test.ts can hold it to the app and to the server: every name in “quotes” is
// on that page or on one it points to, and every place in **bold** is there. Imported like any other part and never loaded later: the service worker
// keeps only the files that index.html names, and Help has to open without a network too.

/** One answer: the question, and what there is to say, a paragraph at a time. */
export interface Topic { title: string; text: readonly string[] }

/** The questions of each page, by its route. */
export const TOPICS: Readonly<Record<string, readonly Topic[]>> = {
  overview: [
    { title: "What does “Mark cleared” settle, and can I undo it?", text: [
      "It records one payment, dated today, for this statement and every older unpaid one of the same card.",
      "To undo it, delete that repayment in **Transactions → Transaction history**. Every statement it settled is unpaid again.",
    ] },
    { title: "Which statement does a payment or a refund lower?", text: [
      "A payment (**Transactions → Record a card payment**) goes to the oldest unpaid statement first, whichever one you meant. The rest goes to the next.",
      "A refund lowers the statement of its own date, not the one its purchase is on.",
      "Paid too much? “Amount due” turns negative. That credit lowers the next bill of this card only.",
    ] },
    { title: "When does “Notify me” remind me of a payment?", text: [
      "Once when a statement is due within 7 days, and once more when it is overdue. It does not repeat every day.",
      "It looks only when you open Overview, so nothing comes while CardLedger is closed.",
      "Reminders pause while there is an error or an update has failed: **System Health → Latest update**.",
    ] },
  ],
  transactions: [
    { title: "What happens to rows that I import again?", text: [
      "Rows that are here already are not added twice. A row is the same when its card, date, merchant, amount, type and reference are.",
      "Without a reference, its description counts. A new category or MCC alone is ignored.",
      "Corrected a row? Delete the old one first, or you have both.",
    ] },
    { title: "What does a refund do to my rewards?", text: [
      "It takes back its share, on its own date: half the amount, half the reward. You find that in **Rewards → Reward ledger**.",
      "“Add anyways” is for a refund whose purchase is not here. It takes back the usual reward for that merchant, and no cap gets room back.",
    ] },
    { title: "Can I get a deleted entry back?", text: [
      "A row of a file comes back when you import that file again. An entry you typed in is gone for good. You are told which it is before you delete.",
      "After a delete your figures are worked out again: **Overview → Statements** and **Rewards → Reward ledger**.",
    ] },
  ],
  rewards: [
    { title: "How does a purchase get its reward?", text: [
      "Its merchant sets the category: **Setup → Merchants**. Without an entry there, it is the statement's category or “Other”.",
      "Then one rule of the card applies, the first that fits: Excluded, Merchant, Category, Base. If none fits, it earns nothing.",
      "The cap comes last. What is over it earns nothing until the cap starts over. Both are set in **Setup → Reward rules**.",
    ] },
    { title: "What does a refund do to a cap?", text: [
      "The reward it takes back is room in the cap again, for purchases after the refund in the same period. What was capped before stays capped.",
      "The “Reversal” has the date of the refund, so it can lower a later month than the one that earned the reward.",
      "A refund without its purchase frees no room: one that you added with “Add anyways” in **Transactions → Import CSV**.",
    ] },
    { title: "What do “Unsettled”, “Ended” and zero mean?", text: [
      "“Unsettled”: its statement is not paid off yet (**Overview → Statements**). The reward counts in your total all the same.",
      "An EMI purchase stays unsettled until its last instalment is paid.",
      "“Ended”: that period of a cap is over. What was left does not carry over to the next.",
      "A zero reward usually says why: “Excluded”, “Capped” or “No rule matched”. For the last, add a base rule in **Setup → Reward rules**.",
    ] },
  ],
  budget: [
    { title: "What does a saved draft keep?", text: [
      "Your target and your priorities, in this browser. The window, left-out months and sorted merchants go when you reload the page.",
      "It keeps no figures. They come from **Transactions → Transaction history** each time, so a new import changes the plan.",
      "Once a newer month is in, the page asks whether the draft still suits you. Target and priorities stay until you change them.",
    ] },
    { title: "Which categories does the plan cut?", text: [
      "Only those set to Low, and never below their lowest month. High is never cut, Medium only if you choose to.",
      "One without a priority is not cut either. “Apply suggested tiers” fills those in, and only “Save draft” keeps them.",
      "With a range as your target, only its upper end counts as over.",
    ] },
    { title: "How many months does the plan need?", text: [
      "4 complete calendar months for a savings estimate; until then it says “Paused”. The current month never counts: it is not over.",
      "Confidence is High from 7 complete months on, if the window you chose is full. Older statements help: **Transactions → Import CSV**.",
      "“Leave out” an odd month, and the next older one takes its place.",
    ] },
  ],
  setup: [
    { title: "Which rule applies when several fit?", text: [
      "One only, the first that fits: Excluded, Merchant, Category, Base. Rewards of several rules are never added up.",
      "A purchase below a rule's minimum goes on to the next rule.",
      "Without a “Base / Default (everything else)” rule the rest earns nothing, and **System Health → Setup checks** warns you. Dismiss that if it is right for the card.",
    ] },
    { title: "How do “Deactivate” and “Delete…” differ?", text: [
      "“Delete…” removes only what was never used. A card with transactions, or a rule that has applied, is switched off instead.",
      "A rule that is off no longer counts, for past purchases either: **Rewards → Reward ledger** is worked out again. “Reactivate” brings it back.",
      "A card that is off keeps its history and refuses purchases you type in. An imported file still adds them.",
    ] },
    { title: "Does a wrong MCC cost me the reward?", text: [
      "No. The MCCs of a merchant rule are only compared with the purchase. One that is not on the list still earns, with a warning.",
      "The warning is in **System Health → Latest update**, with a button that adds the code to the rule.",
      "A purchase or a rule without an MCC never causes one.",
    ] },
  ],
  health: [
    { title: "How do an error and a warning differ?", text: [
      "An error: some figures may be wrong. It cannot be dismissed, and reminders on **Overview** and **Budget Plotter** pause until it is gone.",
      "A warning: your figures add up, but something was left out or looks odd. It is worth a look.",
    ] },
    { title: "Why is a warning back that I dismissed?", text: [
      "You dismissed what it said then. One more purchase, row or rule in it makes it a new warning.",
      "“Dismissed warnings” keeps the old text. A warning is hidden for this profile in this browser only.",
    ] },
    { title: "What is lost when an update fails?", text: [
      "Nothing you saved before. Statements and rewards may be missing or out of date until “Try again” works.",
      "The entry, file or delete that set it off is taken back, so do it again. A change in **Setup** is kept.",
    ] },
  ],
  quarantine: [
    { title: "Why is a row still here after I corrected it?", text: [
      "This list is a record of what imports left out, so a row stays as it was. The corrected one is in **Transactions → Transaction history**.",
      "The warning in **System Health → Latest update** is only about your last import, and goes with the next update.",
    ] },
    { title: "What do I correct before I import again?", text: [
      "“Details” says in full what is wrong. Correct that in your own file.",
      "Look for the row by its date and amount. Its number counts only the rows that were ready to import, so it can be lower than in your file.",
      "Then import the whole file again: **Transactions → Import CSV**. Rows that are in already are not added twice.",
    ] },
  ],
};

/** On the entry screen, which has no menu and so no Help button. */
export const ENTRY_HELP: Topic = { title: "Your profile is not listed?", text: ["The list is kept per browser. Type the same name again, and CardLedger on your own computer offers the profile that is already there."] };

/** Under the title of Quarantine itself, because that is where people look for it. */
export const QUARANTINE_NOTE = "A row stays in this list after you have corrected it: the list is a record of what was left out.";
