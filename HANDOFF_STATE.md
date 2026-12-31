# HANDOFF_STATE

## Status
**Phase 1, Phase 2, Stage 3A and Stage 3B complete and passing (2026-12-16).**
**DE hardening in progress: PR B to PR G are merged to `main` (`311e385`, 2026-12-21). Next: not chosen yet.**
**V3 hardening (V3-1 to V3-7) and the MatchKey pass after it are complete, committed and pushed on
`feat/budget-draft-persistence` (`defc179`, 2026-12-26), not merged to `main` yet.**
Baseline on the branch: **756 pytest**, **1364/1364 vitest**, typecheck and web build green. On `main` (`efb53ad`, PR #16, up to
`4cc3a79`): 620 pytest, 941 vitest.
Older sections still headed "uncommitted" (Overview Phase 3.2 and below), or with a "Next" that says to commit, were written
before their commit; all of that work is on `main`.

**Next:** manual QA, then a pull request to `main`.

## Open items after V3 (none blocks the pull request)
- **Cut merchant list (V3-5):** `dataset.merchant_categories` has the 1,000 merchants used last and does not say when it was
  cut, so a category change of one that was left out can go unnoticed. An indicator needs a new `dataset` field.
  - How many left-out merchants a saved draft keeps is parked at 0: they are dropped on save.
  - One exception: a category whose merchants are all left out keeps its last list (`rebased` in `budgetBaseline.ts`).
- **Two rules that differ only in spaces:** one card may hold both as active rules (`models.RuleTarget` keeps typed spaces,
  `models.MatchKey` does not). Among rules of one rank, the one written as the purchase has it applies. DQ warns only when their
  MCC lists differ. Refusing the second on save would change `test_mcc.py` and needs a decision on pairs already stored.
- **One mapping (V3-4):** `GET /merchant-map/{map_id}` stays endpoint-only: a contract, and on purpose no call in `api.ts`.
- **Alerts without the lock (V3-3):** without Web Locks, or after the 2 s wait, tabs do not take turns at `localStorage`. The
  same alert sent twice shows once (same tag); of two different ones sent at the same moment, one record can be lost, so
  that alert may go out again.
- **Commit title:** `01dbf6b` (V3-6) keeps its original remote subject, `<commit-message>`. Deferred to PR/merge cleanup.

## A tour and questions of its own on each page, notes where things happen (2026-12-31)
The rework of the two sections below, from `.claude_reports/accessibility_help_tierlist.md`. **2399/2399 vitest** (2241 + 158, 68 files), typecheck and web build green; **187/187 pytest** in the four files that read
web sources (the full suite was not run). Frontend only: no SQL, config, contract or service worker change. **Next:** a round by hand with a screen reader (NVDA) and on a phone, then a pull request to `main`.
- **Each page has a tour of its own** (`tour.ts` has the words, `tourView.ts` runs it): Next, Skip, Escape. It is offered the first time someone comes to a page that has something to show, and "Help" starts it at any
  time. It never leads to another page. What became of it is kept page by page in `cc.tour.<user_id>` and goes with the profile.
- **Its parts are found by class or id on the page as it is.** Whoever renames one that `tour.ts` uses corrects it there: `tour.test.ts` looks for the name in the source, `pageTruth.test.ts` for the part on the drawn page,
  in the order of the page.
- **A place in `**bold**` is a promise:** "**Page → Section**" in a note has to be there (`placeOf` in `sourceTestUtil.ts`; `bold()` shows it). What a control changes on another page is said where it is used, and in the tour.
- **Help has two or three questions for each page and shows only those of the page that is open** (`TOPICS` in `help.ts`, by route). They took the place of three topics that were the same everywhere; the index of 31 entries went before
  them. They are about what a page does not show by itself, never about what a button plainly does. A new page needs its own. `help.test.ts` holds them to the app and the server: a name in “quotes” has to be on that page or on one the
  answer points to (`onPage` in `sourceTestUtil.ts`), a place in bold is always on another page, a paragraph stays under 170 characters, and 7 days, 4 and 7 months and the order of the rules are compared with the code.
- **A row number in Quarantine counts the rows that were sent** (`uploadedRows`), so it is lower than in the user's own file when rows were skipped or not ready in the import. Help says so; the details of a row still say only “not
  counting the header or empty lines”.
- **Said where it is used:** the delete question tells an entry that was typed in (`api-…` reference) from a row of a file, which that file brings back; "View Details" says when no rule matched (the ledger has `APPLIED` and
  0 then); and so do the type "Refund", "Add anyways", the import and "Mark cleared" with what they do.
- **A row that is imported again:** without a reference of its own another date, merchant, amount, type **or description** makes it a second row (`exportRefs` puts the description into the reference it makes). Another category
  or MCC alone changes nothing. Checked on the real engine.
- **The text size is in every window again, for every profile** (it was limited to the installed app in `b3cc668`, so nobody found it in a tab): Small (scale 1), Default (1.1) and Larger (1.2). A kept "large" of before
  reads as Default. `cc.shape` goes by the width of the window alone.
- **The profile menu has two parts:** the profiles with their actions, then under a line how it looks (`.menu-display`: dark level, text size). In Light there is only the text size.
- **A dialog in which nothing can be lost closes when the address changes** (`closeOnLeave` in `ui.ts`), before the leave guard looks: over a dialog it asks nobody.
- **Quiet surfaces** (look only, 2026-12-31): Help, the tour with its offer and the profile menu share four colours that are mixed from the look (`--hair`, `--soft`, `--glow`, `--glow-line` in `style.css`), so nothing is said for one
  dark level alone. They have no coloured rail: that is for figures and warnings. The card keeps 18px from the ring in every window (`NEAR`, `ROOM`, `ringEnd` in `tourView.ts`), also on a phone on its side.

## Help and "Where do I find…?" (H1 to H7, 2026-12-29, committed `ff9a03c`, reworked above)
From the same matrix as Accessibility below. **2241/2241 vitest** (2207 + 34, 67 files), typecheck and web build green; **187/187 pytest** in the four files that read web sources (the full suite was not run).
Frontend only: no SQL, config, contract or service worker change.
- **"Help" stands at the foot of the panel, over the profile** (`helpView.ts`). It is a button and no page: no address, no icon in `NAV_ICONS`. It opened a dialog on the page that is open: folded answers, then
  31 entries, each with one place to go to (now: the tour of the page and its questions). It remembers nothing.
- **The words are plain data in `help.ts`, and `help.test.ts` holds them to the app:** a name in “quotes” has to be a whole string in the source, the control of an entry has to be on the page it leads to, and the numbers
  (7 days, 80%, 75%, 90%, 10 rules, 1,000 rows, 5 MB) are compared with the code. Whoever renames a control or changes one of these corrects the text with it.
- **What is picked is gone to once the dialog has closed, not before** (`openHelp`): while one is open, `createLeaveGuard` asks nobody about unsaved edits and the way there ends without a word. In a narrow window the drawer closes first.
- **Never load it lazily:** the service worker keeps only the files that `index.html` names.
- The entry screen has no panel, so "Your profile is not listed?" is folded under its form. Quarantine says under its title that a corrected row stays in the list.
- With reduced motion the dimming behind a small dialog no longer fades either; behind View Details and a Quarantine row it still did.

## Accessibility (A1 to A9, 2026-12-29, committed `9d32e99`)
From `.claude_reports/accessibility_coverage_matrix.md`. **2207/2207 vitest** (2135 + 72, 66 files), typecheck and web build green; **187/187 pytest** in the four files that read web sources
(the full suite was not run). Frontend only: no SQL, config, contract or service worker change. No screen reader, Safari or Firefox was tried.
- **Text size** (`textSize.ts`): Default, Large and Larger in the profile menu, kept as `cc.textSize`, on `<html>` as `data-text` (set by `index.html` before the first paint). The root size is
  `calc(93.75% * var(--text-scale, 1))`, so the size the browser is set to counts too. **Sizes belong in rem.** Since 2026-12-31 it is Small, Default and Larger (see above).
- **A tone has a shape besides its colour** (`--mark`): circle, triangle for due, square for late, dash for a cap period that has ended. Who sets the colours of a tone sets its shape; who draws a mark
  writes `clip-path: var(--mark, circle(50%))`. "Unsettled" has its own triangle. The count on System Health is square once an error is in it.
- **Buttons of one name are told apart by `aria-describedby`, never by `aria-label`:** after a redraw `pageKeep.ts` finds a control again by its name.
- **What is read out** stands in a `role="status"` line that stays while its words change (`spokenLine`, `historySaid`, the summary of an import). Do not make such a line anew in a redraw. Errors have `role="alert"`.
- **Names:** `nameDialog` (numbered ids, two dialogs can be open), `table(label, …)`, and `field()`, which names a box by its label alone and describes it with the hint. Every page has one `<h1>`: the shell has a
  hidden one for those without (`oneHeading` in `main.ts`). "Skip to content" is a button, because `#content` would be an address nobody knows.
- **High contrast:** what only a tint, a fill or a shadow says has a line or the system's own colours in `@media (forced-colors: active)`. Try it with Edge's `--force-high-contrast`; the emulation in DevTools forces no colour.
- **The card on the entry screen** sways once and rests.

## Two reports after Pass C (2026-12-29, committed `3acd323`)
**2135/2135 vitest** (2133 + 2, 64 files), typecheck and web build green. Frontend only; pytest was not run.
- **"Next payment" with the wrong month:** not reproduced, and its code is unchanged. Month, amount and date are read from one row (`oldestUnpaid`); the reported data now has two regression tests.
- **"Set category…" lists:** they take their own place on every width (about two and a half rows) and move the notice and the buttons down. Nothing lies under them any more.

## Pass C: many cards, every day (C1 to C4, 2026-12-29, committed `a4f9e54`)
From the same audit (F5, F7, F8). **2133/2133 vitest** (2087 + 46, 64 files), typecheck and web build green; **239/239 pytest** in the four files that were asked for (no change; the
full suite was not run). Frontend only: no SQL, config, contract, alert or service worker change. C5 (service worker) is not done and not approved.
- **Overview goes by urgency** (`byUrgency` in `cycleView.ts`): longest overdue, then by due date, then the rest; strips and statements in the same order. With several cards a line on top names
  the next statement to pay and counts the cards that owe. **No sum over cards**, there or anywhere: a credit on one does not pay another. Cards without statements are listed by name.
  At most three unpaid statements are on view (the newest); the fold over the rest says that it holds unpaid ones. Folds and "Mark cleared" name their card, because cards change places.
- **Entry forms:** the card and the date of both are kept in `ctx.desk` ("stand") until the page is left; a date nobody chose stays "today". What is typed in one form survives a save in the other,
  and an entry the server took back (failed run) is there again.
- **Leaving with something half typed** goes through `createLeaveGuard` (`homeGuard.ts`): links, buttons, Back and Forward. It goes back first and asks then. For that every history entry carries a
  number (`history.state.place`): **keep it when calling `replaceState`.** Back out of the app, a reload and closing the tab are asked about by the browser (`beforeunload`).
- **A new day:** `dayCatchUp.ts` runs the catch-up again when the tab is seen on another day, and draws the page anew by the way that waits for whoever is typing.
- **Setup:** coverage and System Health come right after the cards. Rules stand under their card, folded once there are more than 10 in all (`RULES_OPEN`).

## "Set category…" patch (2026-12-29, uncommitted, on top of the section below)
**805/805 pytest** (no change), **2087/2087 vitest** (2076 + 11, 62 files), typecheck and web build green (74 modules). Frontend only.
- **"DiningBookmyshow"** came from typing on after a pick, and on one column from a click on "Merchant name" that hit the Category list lying over it. The boxes never shared state.
  `careful: true` in `combobox` (it replaces `onFocus: false`): a pick, or the first click into the box, selects its text, so typing replaces it. The list stays until a click elsewhere is over.
- **No list lies over a box or a button.** "Applies to" is three radio buttons (`setup-choice`), not a dropdown. The two lists belong to the part that scrolls (`.setup-merchant .combo-list`) and take
  their own place there (at first in one column only; see "Two reports after Pass C").
- **An unknown category cannot be saved until "Create “…” as a new category" is ticked** (`make` in `MerchantValues`, for that name only; the box stands above the buttons). One that is a known category with a
  merchant's name on its end, nothing between them, is refused (`runTogether`) and left out of the list. The dialog for a reward rule still takes any category as typed.
- `fakeDom.ts` now has a capture phase, as a browser has.

## Fixes after testing Passes A and B (2026-12-29, uncommitted)
**805/805 pytest** (804 + 1), **2076/2076 vitest** (2066 + 10, 62 files), typecheck and web build green (74 modules). No SQL, config, contract, silver or gold change.
- **A linked refund is shown in the category of its purchase** (`_TXN_COLUMNS` in `api.py`): in `GET /silver/transactions` and in the answer to a save, as the rewards ledger and the
  Budget Plotter had it already. `silver_transactions.category` of the refund stays its own (OTHER when entered by hand): **read it through the API, not from the table.** Linked clawbacks no
  longer add a category or merchant to a cap's list. An unlinked refund keeps its own category, and rewards are worked out as before.
- **"Set category…"**: the text under "Starts with" / "Contains" may be for another merchant than the purchase it was opened from. That is remarked on, not refused. Remarks and
  the notice follow the text after a pause in typing. The two boxes with a list are in the last row, and their lists (`careful` in `combobox`) open for a click, a key or a letter only.

## Pass B: merchants with a category (2026-12-28, committed `e066867`)
From the same audit (F1). **804/804 pytest** (770 + 34), **2066/2066 vitest** (1999 + 67, 62 files), typecheck and web build green (74 modules). No SQL, contract,
API or `style.css` change. Checked in headless Edge and Chrome on scratch data; Overview, Rewards, Budget Plotter, System Health and Quarantine are the same as before, word for word and box for box.
- **Was:** a purchase entered by hand was always OTHER, and no screen could change that. The mapping API had been without one since Stage 3A.
- **"Set category…"** in the ⋮ menu of a purchase or refund, and beside the preview in the entry form. **Merchants** in Setup lists the mappings, to change or remove them.
  Both open one form: `openMerchant` in `pages/setup.ts`. A change saves through the four mapping calls of `api.ts`. The form always says that past purchases, rewards and caps
  are recalculated, and that a saved budget draft may ask again.
- **`merchantMap.ts`** says beforehand which mapping decides about a name: a copy of `silver._resolve_merchants`, for the preview only. The rows of `SAMPLES` in
  `merchantMap.test.ts` also run in `tests/test_match_key.py`, on the real one. **Change the rule in silver only together with it, and add a row.**
- **Priorities are not asked for.** The form gives them (`rank`): an exact name 0, else the longer text first, so an exception holds whatever is set for the rest. Beside a mapping with a
  number of its own (a file, the API) that says less, it takes the number before that one.
- **A mapping always sets the merchant's name too.** "Starts with" and "contains" put all their purchases under one name, and merchant rules go by it. The form says which rule that brings or takes.
- **What is typed in the two entry forms is kept** when a category is saved (`ctx.desk`, `data-typed`). A chosen import file cannot be: it is asked first.
- **Dead rules** (`config_loader.lint_config`): only a merchant rule whose merchant a mapping calls something else is reported, with that name. A rule no mapping mentions is not dead, and of a category
  rule it cannot be said, because the check does not see which categories the statements have.
- **Next:** a decision on Pass C (Overview by urgency, the entry form, a tab left open, Setup grouped by card).

## Pass A: the pages say only what is true (2026-12-28, committed `07bf50a`)
From the site audit of the same day (`.claude_reports/full_website_audit_report.md`, not in git). **1999/1999 vitest** (1929 + 70, 61 files), typecheck and web
build green (73 modules). No Python, SQL, contract or API change. Checked in headless Edge and Chrome on scratch data; outside Transactions and Rewards every word
of the pages is the same as before, for eight profiles.
- **Reads** (`readWhole` in `pageReads.ts`): every list but Quarantine (paged by itself) is read to its end, now also statements, EMI instalments and the purchases
  a refund can name. It keeps the first answer's envelope. Every answer names its run: when that changes on the way, the list is begun again; after four tries the
  page says "CardLedger is busy" instead of a mix. The server sorts by card and never says that there are more rows, so a new list belongs in `READS`, through this.
- **After an update that failed** (`failedUpdate.ts` has all the words and "Try again"): `silver.py` clears the statements and rewards before it works them out, so
  they may be whole, old or gone. A run still marked `RUNNING` was cut off and counts as failed (`createHealthFeed`), as in the Budget Plotter and the alerts. An
  empty page says so instead of "nothing yet" or ₹0.00. "Try again" (`POST /pipeline/run`) is in the callout, and on System Health, which has none. It draws the
  page anew, so it asks first when something is typed there. Reloading does not repair it: the catch-up at the start only compares dates.
- **Caps** (`endedCaps` in `rewardsView.ts`): a window exists from its first purchase on, so the newest one of a cap can be long over. Such a one is grey,
  "unused" instead of "left", and never the fullest. Only dates are compared; a billing cycle's end comes from its statement row. A running window is never put
  under "older periods", not even by one a purchase is dated ahead in.
- **Import:** the 1,000-row limit is beside the file box and said before any work. It is a copy of `DEFAULT_MAX_ROWS` (a test compares them), and the server's can be
  changed by `CARDLEDGER_MAX_UPLOAD_ROWS`, which the page cannot see: so it warns and does not refuse.
- **Categories:** the hint under Merchant no longer says that a reward rule sets one. By hand it is OTHER unless a merchant mapping sets one (a screen for those came
  with Pass B, above).
- **Tests:** `pageTruth.test.ts` draws whole pages from a stand-in server with awkward data. 25 of its 30 tests fail on the code before this pass.

## App shell: panel, looks, avatars, warnings, and pages that open without a flash (2026-12-28, uncommitted)
Four passes; this describes how it is now. **1925/1925 vitest** (1613 + 312, 59 files), typecheck and web build green (72 modules). No Python, SQL, contract or API
change. Checked in headless Edge and Chrome; every word, figure, box and control of the seven pages is the same as before the fourth pass, for eight profiles.

**How a page comes up** (no page ever starts blank or says "Loading…"):
- `pageReads.ts` keeps the last answer to each read in this tab's memory. A page that was open before is drawn from that at once; the server is asked again
  meanwhile, and only if it says something else is the page drawn anew. **Every save empties it**, and an answer older than 10 minutes is not shown. Pages read
  through `ctx.read(name)`, not through `api`; a new read goes into `READS`, and into `NEEDS` in `main.ts` (asked ahead when a link is pointed at; a test compares).
- `FRAMES` in `main.ts` has the frame of every route: the page's own headings and panels, with bars after 150 ms (`--bars-after` = `BARS_AFTER_MS`, also under
  reduced motion). A new route needs one (`pageFrames.test.ts`). `pageShape.ts` remembers list lengths and block heights, numbers only (`cc.shape.<user_id>`),
  so a frame is as large as its page and nothing moves.
- `pageStage.ts` decides what goes up when: a visit shows the frame at the next paint only if something is awaited; a save leaves the page until the new one is
  whole; a change made elsewhere waits while someone types or has something open. On a reload the workspace stands before the profile is confirmed.
- **Alerts are sent only after `ctx.confirmed()`**, never about kept figures. A part that comes later goes through `ctx.later()`.
- `pageKeep.ts` finds the focused control and the open folds again on a page that is drawn anew; `ctx.desk` keeps what a page wants back (the history's filters).

**The shell**
- **One element** (`.rail`) holds the links to six pages, System Health the last of them, and the profile at its foot. From 1240px it is docked under the bar,
  with labels or as icons only (`cc.rail`). Below that it is a drawer over a scrim. 1240px because the pages lay themselves out by the *window's* width
  and their widest layout starts at 1000px. `DOCK_QUERY` and the media query in `style.css` must stay equal (a test compares them).
- With icons only, `.rail-tip` gives the name of what is pointed at or reached with the keyboard. The browser's `title` is only on the chip of a wide panel.
- **Quarantine** (`#/quarantine`) is not in the panel. System Health leads there and a link above its heading leads back; `PARENT` in `main.ts` keeps System
  Health marked meanwhile (`aria-current="true"`, not `"page"`).
- **While the drawer is open** the page is `inert` and does not scroll (`html.nav-open`). `endShell()` gives it back before another view is drawn. Escape closes
  the profile menu or a dialog first, then the drawer. The scrollbar is always there (`html:has(.shell)`), so nothing moves sideways between pages.
- **Top bar:** sticky, 3.5rem (`--bar`), as high as the entry screen's strip. `scroll-padding-top` keeps what is scrolled to from ending up under it.
- **Pop-ups:** `closeBeside` in `ui.ts` is the one rule for a click next to a dialog (a form with something typed stays). The ⋮ menu has arrow keys, Home and End,
  and closes on Escape, Tab and a click elsewhere. `busy()` gives the focus back to its button. The profile menu is placed by CSS alone (`menuPosition.ts` is gone).

**Looks**
- **Light and Dark** (`data-theme`, `cc.theme`), and **how dark**: Soft, Slate, Pitch (`data-dark`, `cc.darkLevel`). The button in the top bar is the only thing
  that changes the mode. The profile menu picks the level, in Dark only; in Light it says nothing about it, and the level is kept. Slate is
  `:root[data-theme="dark"]` itself; Soft and Pitch are whole blocks of tokens over it. `themes.test.ts` holds the order, the contrast, the edges, and the copies of
  the canvases in `index.html` and `themes.ts`. What an earlier version kept (`dim`, `black`) is read as Soft and Pitch in `index.html` only. A colour test runs over
  all four looks with `it.each(THEME_RULES)`. **Write `[data-theme="light"]` for a rule of Light only, never "not dark".** Pitch has no washes and no visible shadows.
- Light is stronger in the workspace than on the entry screen, by one block for all pages and their dialogs (`:is(.layered, .slip)`, `STRONG_PAGES` in the tests).
- **While a look changes** (520 ms circle) the browser gives clicks to the bare page. `handOn` in `state.ts` ends the animation and passes the click on, also one
  that began during it and is let go after it; `themeReveal.ts` ends the newest animation, not the one the handler belongs to.
- **Profile badge** (`avatars.ts`): the initials, a crisp accent edge and, on the profile that is on, one still halo (`--halo`, set per look; it stays inside the
  free room around the badge). There is nothing to pick: four sets of avatars were tried and turned down. A pick from then (`cc.avatar.<user_id>`) is never read;
  it is removed when the app opens and when the profile is deleted.

**The checks on the data**
- **One reading** (`ctx.health()`) per drawing of a page. From it come
  - the **callout** above the page (`.callout-host`): coral when the update failed or found errors, amber for warnings and setup checks not dismissed. Not on
    System Health; Setup leaves out the missing base rule, which it says itself. × hides it for the visit while it says the same (`cc.calloutHidden`); a failed
    update cannot be hidden. On a phone a warning is its title only. It took the place of the red banner (`dqBanner.ts` is gone);
  - the **count** on the panel's link, and the **card** last on every page but System Health (Setup has it among its own panels).

**Tests:** `fakeDom.ts` is a small stand-in for a document (no layout), for tests that draw a page or press keys for real; `fakeEl.ts` stays for the pure views.
- **What this changes in the sections below:** no page has a light look, a `::before` canvas or an entrance animation of its own any more; Setup's health panel is
  `healthCard.ts`; there is no footer; the pages do not call `api` for what they show at first.

## Setup: tables, form checks, dialogs, coverage (2026-12-28, committed `3da1387`)
Three passes; this describes how it is now. **1613/1613 vitest** (1539 + 74), typecheck and web build green; new `tests/test_setup_limits.py` 14 passed. No Python source, SQL, contract or
API change. Checked in headless Edge and Chrome against the build before it: the same entries in both store the same cards and rules.
- **Files:** `setupForm.ts` (what is wrong with a box, when it is said, what is sent), `setupView.ts` (rows, coverage, health, delete
  question), `pages/setup.ts` (wiring). The first two are pure and tested without a DOM.
- **Checks under each box:** a value is refused exactly when it was before (the parsers of `money.ts` and `mcc.ts` decide); a test runs the old
  form's rules beside the new ones. What typing on cannot make right is said at once, the rest when the box is left. Each box keeps one
  line of its own, so Save never moves. Remarks (amber, blue) stop nothing.
- **Limits** (names 120, day 31, due 60, tenure 120) are copies of those in `models.py`; `tests/test_setup_limits.py` fails when one side changes.
- **Save** is off (dashed) while something is missing or wrong, and the line beside it says what and goes there. An edit without changes can
  still be saved, because System Health tells people to do that to recalculate. While a new one is typed in, the line reads "Typing…" until the
  box is left, a name is picked or 700 ms pass (`createTyping`); Save works meanwhile, since a button that is off would swallow the click.
- **A new form asks for nothing until someone begins** (types, picks, leaves a box or presses Enter); until then the line reads "Boxes marked
  optional can stay empty." One object per opening (`createAttempt`) knows that and which boxes were left; closing the dialog ends it.
- **An empty box that is asked for** shows no example (`exampleFor`), so none passes for a name. The boxes are read again when the focus moves and
  before the buttons are reached, because a browser can fill one in without an event.
- **Changed on purpose:** a new rule starts without a rate (it was 0); a second active rule for the same name on one card is refused in the
  form (the server refuses it anyway); a name longer than 120 characters is marked, not cut.
- **Names** in capitals are shown in normal casing (`displayCase`); the kept name is what is sent.
- **Dialogs** are `dialog.slip` through `openSlip`, which takes `beside: false` for a form: a click next to it does not close it. The notice of
  a save waits until the dialog has closed.
- **Setup coverage** counts active cards that have rules, a base rule, a limit and EMI terms, with at most one line per kind however many
  cards. A base rule dismissed in System Health is not suggested again. A rule that is switched off reads "inactive", never "no rule".
- **"Inactive" is said once:** by the heading ("1 inactive", "All 3 inactive") when it is true of every row, else by a badge on the rows it is true of.
- **System Health** has a panel here, so the link at the foot of the page is hidden on Setup only (`.content:has(> .setup-page) ~ .foot`).
- **Light mode** has the values Rewards has, in a third copy of them (`.rewards-page`, `.budget-page`, `.setup-page`); tests keep them equal.
- **Left as it was:** Escape and Cancel drop what was typed without asking.

## Budget Plotter: guards, callout, months, draft buttons (2026-12-26, committed `380606f`)
Five passes; this describes how it is now. **1539/1539 vitest** (1494 + 45), typecheck and web build green;
`tests/test_budget_advisor.py` 114 passed (it reads two of the changed files). No Python, SQL, contract, API or budget calculation
change. Checked in headless Edge and Chrome against the build before it.
- **Target boxes** (`targetProblem` in `budgetView.ts`): each box has its own line. Letters, too many decimals and too large an
  amount are named while typing; zero and a range upside down once the box is left. It only words things: `parseTarget` still
  decides. The example and hint for "to" follow "from". The place under a box keeps two lines (three
  below 360px), so no button moves under a click.
- **Draft:** a pill (`draftBadge`) says none, unsaved, saved, not ready or needs attention. "Unsaved changes" shows exactly while
  Save draft can be pressed; then the button is filled teal. Delete draft has a coral surface and edge while there is a draft to
  delete, and the amber `removed` toast. Either one is dashed and grey when off. What is stored, and when, is as before.
- **Months over target** (`OVER_BANDS`, `overBand`): four colours by the count itself, 0 / 1 / 2 / 3 and more, not by the share of the
  window. Three or more is crimson and filled (`--severe*`, used on this page only). The word under the figure names the band. Every tile
  has three lines, so they are equally high and their lines stand level.
- **Caps and priorities:** while no category is Low there is no cap, and the callout says so (`savingsText`, `uncoveredText`). The
  suggested priority is marked in the dropdown ("High (Suggested)"), always: also while it is the one picked.
- **The list of a priority** opens under its box, or above it when all of it fits among the rows, so never over "Priority order"
  (`@position-try --budget-above` in `style.css`). With room on neither side the page scrolls by what is missing (`keepListWhole` in
  `selectKeys.ts`). The other dropdowns still open to the side with more room, which is the browser's own rule.
- **Toasts of this page take turns** (`toastInTurn` in `ui.ts`, `banner.ts`): one that is up leaves in 180 ms before the next comes;
  of several in a row only the last is shown. With reduced motion they swap at once. Every other page swaps at once, as before.
- **Details of a category** is a `dialog.slip` like the one of a transaction, through `openSlip` in `ui.ts`. It leaves out the typical
  month, which is on the row. Its backdrop is darker than the shared one and blurred, because it opens over rows as wide as the
  page (`.budget-page.slip::backdrop`). The first blur after a browser start takes about 0.2 s to prepare, whatever its
  size; later ones cost nothing. Transactions still has a copy of its own (`slipDialog`); the two could become one when that page is next worked on.
- **Native menus in a capture:** a stale load, not this page. `web/public/sw.js` answers `/` from its cache and refreshes it
  behind, so the first load after a production build is the build before it. Open: whether to ask the network first.
- **"Apply suggested tiers"** changes the plan on screen at once and stores nothing; a line beside it says so.
- **Months:** a badge only for "Left out" and "Not over yet" (the current month); the count is in a pill. When one is left out the server takes the next
  older one in, so the count in the plan can stay the same.
- **Merchant names** go through `displayCase`; the stored name is still what is sent.
- **"How this is worked out"** is the last panel, in three groups, and stays open when the plan is redrawn.
- **Light mode** has the values Rewards has, in a rule of its own (`:root:not([data-theme="dark"]) .budget-page`). A test keeps
  the two equal: change both.

## Rewards: strip, cap meters, ledger (2026-12-26, committed `606d7f6`)
Rebuilt, revamped and polished the same day; this describes how it is now. **1494/1494 vitest** (1462 + 32), typecheck and web build
green. pytest not run: no Python, SQL, contract or API change. Checked in headless Edge against the build before it.
- **Cap meter** (`capMeter` in `rewardsView.ts`): three zones that part at 75% and 90%. In words: Near cap, Almost used up, Cap
  reached (only when nothing is left). The bar is solid boxes on purpose: drawn with gradients, 17 of them stalled the page.
- **Periods** (`splitPeriods`): the newest window of each cap (card + cap group + window type) is shown, the others are behind "Show
  older periods". Window keys of every type sort by time as text, so no type is special-cased. No window is merged or dropped.
- **Strip:** the violet figure is marked "All time", with whose rewards and since which month. It is the whole ledger, not the
  filters below it. Earned, zero, reversed and unsettled are counted by what an entry gave, so they match the lists and tags.
- **Ledger:** newest first, 25 at a time. A dot and a word for accrual or reversal; tags only for capped, partly capped and
  unsettled. Entries that gave nothing are in a closed fold (`splitEntries`), paged on their own. "Clawback" reads "Reversal" on
  this page; the API value is unchanged.
- **Left for a detail view:** the rate and eligible spend of an entry are no longer on the page (the API still sends them).
- **Light mode** has values of its own here (`:root:not([data-theme="dark"]) .rewards-page`): canvas, hairlines, small print,
  shadows, tints, and dark marks on the meter. Dark mode uses those of `:root`.
- **Filters:** a chip per set dropdown takes it back; "Clear all" from two on.
- **Open, for the backend session:** fixes to how several cards are queried and added up. Nothing was changed for it here.
- **Reads:** ledger and caps are read past the server's 1,000 rows per answer (a rolling 90-day cap has a window per purchase day).
- **Shared look:** dropdown and pill rules moved from `.txn-page` to `.layered`. Transactions renders as before.

## Transactions: merchant casing, removal toasts (2026-12-26)
**1462/1462 vitest** (1458 + 4), web build green. pytest not run: no Python, SQL, contract or API change.
- **Merchant list** (`combo.ts`): options read as they are then entered; names all in capitals are shown in normal casing
  (`displayCase`). `entryText` still sends the merchant's own text, so what is stored does not change.
- **Toast kind `removed`** (`actionToast.ts`): amber, for "deleted" / "removed from" acknowledgements on every page.

## Transactions final polish: focus cue, delete, toast (2026-12-26)
**1458/1458 vitest** (1455 + 3), web build green. pytest not run: no Python, SQL, contract or API change.
- **Focus cue:** underline, glow and tinted label on every box in use but the amounts. To take it out: delete the block between
  the `FOCUS CUE` comments in `style.css`, the class `focus-cue` in `pages/transactions.ts` and its tests in
  `transactionsView.test.ts`.
- **Delete question:** coral whatever is deleted; Delete filled, Cancel outlined and focused first.
- **Toast:** teal, amber, coral or blue rail and title. It is one component, so every page shows it so.

## Transactions polish: dropdowns, calendar, details, delete (2026-12-26, committed `86da210`)
**1455/1455 vitest** (1432 + 23), typecheck and web build green. pytest not run: no Python, SQL, contract or API change. Checked in
headless Edge, old build against new.
- **Dropdowns** are still real `<select>` elements, drawn by CSS (`appearance: base-select`, under `.layered` since the Rewards rebuild). A browser
  without it shows its own list. Drawn so, an arrow key on a closed one would open it; `selectKeys.ts` keeps it stepping.
- **Calendar** (`datePicker.ts`, arithmetic in `calendar.ts`): the boxes stay `<input type="date">`, so display, typing and ISO
  value are the browser's. Only its popup is replaced, and only where it can be switched off (Chromium, Safari).
- **View Details** (`slipView`): rail and type pill in the row's tone, amount, a grid of six, then rule, reward, EMI and refunds.
- **Delete** (`deleteView`): the target, one line, Cancel and Delete. An EMI plan that goes with a purchase is still named.
- **Limit:** a value picked in the calendar, or stepped with an arrow key, reaches the page as a scripted event. The CardLedger
  mark's "unsaved edits" question (`createDirtyTracker`) counts only trusted ones, so such a pick alone does not raise it.

## Transactions rebuild: tones, input warnings, motion (2026-12-26, committed `86da210`)
**1432/1432 vitest** (1386 + 46), typecheck and web build green. pytest not run: no Python, SQL, contract or API change. Checked
in headless Edge, old build against new.
- **Layout** (`pages/transactions.ts`): Add a transaction (blue band) and Record a card payment (teal band), side by side from
  1000 px; history rows with a rail, type badge, category and MCC pills and a coloured amount (`txnTone` in `historyView.ts`).
- **Warnings** (`numericInput.ts`): letters in an amount or the MCC are pointed out under the box while typing; saving then
  sends nothing and goes to the box. `money.ts` and `mcc.ts` still decide what is sent.
- **Two earlier decisions changed on request:** rows show the category again, and the Add-a-transaction MCC box has
  `maxlength="4"`. A paste or fifth digit that would not fit is refused whole with a warning (`limitMccLength`), so 54112 never
  turns into 5411. The rule modal's MCC box is as it was.
- **EMI:** with no tenures on the card, the switched-off box says why. Filter, tenure, warnings and EMI schedules open through
  `slideRoom` (`ui.ts`), which clips only while it moves, so a merchant list can drop out of it.
- **Shared look:** tones, washes, slides and disclosures are now styled under `.layered`, the root class of Overview and
  Transactions. Overview renders as before.

## Overview rebuild: layers, tones, motion (2026-12-26, committed `8fb2052`)
**1386/1386 vitest** (1364 + 22 in `overviewView.test.ts`, no existing test changed), typecheck and web build green. pytest not
run: no Python, SQL, contract or API change. Checked in headless Edge, old build against new.
- **Layers** (`pages/overview.ts`): one hero panel per card (Amount due, Available credit, Cashback; Current Cycle and EMI
  principal in a quiet line), the alert bar, one Statements panel per card, EMI instalments in a panel of its own.
- **Rows** lead with one figure (`rowFacts` in `cycleView.ts`): left to pay, else spent so far, closing, billed. Billed and
  Closing are left out where they only repeat it. Past the due date a row says "Overdue since".
- **Older statements** (`splitStatements`): past the newest three only paid ones go behind "Show N older paid statements"; one
  with anything left to pay is always listed.
- **Tones** (`cycleTone`, `amountDueTone`; tokens on `:root`): late coral, due amber, clear teal, reward violet. Every rule is
  under `.overview`; the other pages render as before. A test holds the contrast (4.5:1 words, 3:1 rails) in both themes.
- **Motion:** `--motion-fast/base/slow` (150/180/220 ms ease-out). Disclosures animate `::details-content`; a browser without
  it opens them at once. The alert callout opens, closes and resizes through `slide.ts`. `*` in the reduced-motion rule does
  not reach `::details-content`, so it has a line of its own there.
- **Theme switch:** where the browser has View Transitions the app-wide circle still plays; elsewhere tiles, panels and the
  two backdrop washes cross-fade.

## After V3: names in mappings and reward rules (2026-12-26, committed `defc179`)
**756/756 pytest** (694 + 62, no existing test changed), **1364/1364 vitest** (no web file changed). No SQL, `row_hash`,
contract or API schema change.
- **Was** (reproduced through the API): a name typed with two spaces, a tab or a no-break space inside kept them
  (`models.MatchKey`). A mapping pattern or reward rule written so never matched, and a priority given to such a category
  landed on another name. An accent typed after its letter did not match one typed with it. A name that only upper case
  makes too long was a 500; it is a 422 now.
- **Stored:** a mapping's pattern, merchant and category are what `normalize_text` makes of them. A reward rule keeps the
  spaces typed inside its name (`models.RuleTarget`): `test_mcc.py` has two active rules on one card that differ only in
  those. Made equal, the second would be refused, and a config that already has such a pair could not be read any more.
- **Matched** by `parsing.match_key`, `normalize_text` + NFC, on both sides, in silver, gold, DQ and the dead-rule check.
  It is only compared, never stored, shown or hashed: `normalize_text` is still the only rule of which names are one.
- **Order** as before (mapping priority, rule rank). On a tie the one written just as the statement has it, then the ID.
- **Rows stored before** are not migrated or rewritten, but read as if they were saved now. At the next rebuild, a mapping
  or rule (an exclusion too) that never worked because of how it was typed starts to work.
- No two names in the live and demo databases, `config/` or the fixture files collide; both databases rebuild identically.

## V3-7: the web app has the server's limit on a target (2026-12-26, committed `888ccfb`)
**694/694 pytest** (692 + 2), **1364/1364 vitest** (1335 + 29), typecheck and web build green. No Python source, SQL, contract
or answer change. Checked in headless Edge, old build against new.
- **Was** (reproduced in the browser): a target above 10^13 paise could be saved. The server refuses the whole plan for it, so
  every later visit showed an error in place of the plan and the saved priorities.
- **Fix:** `MAX_TARGET_PAISE` in `budgetView.ts`, the same number and sentence as in `budget_advisor.py`; a test in
  `test_budget_advisor.py` fails when only one side changes. Exactly 10^13 paise is allowed, at either end of a range. More is
  an error under the boxes with Save and Plot off, `writeSavedDraft` refuses it, and "Raise target" is not offered above it.
- **An older draft above it** has a status of its own, `targetTooLarge` (`StoredDraft` in `budgetDraft.ts`): its priorities are
  restored and sent; its target only shows in the boxes, with the "too large" message, and is neither sent nor written
  again. Until it is saved again or deleted there is no review reminder, and Notify me is off (the choice made there is kept).
- `schemaVersion` stays 1: the stored payload has not changed.
- **Limit:** until that target is changed or cleared, Save stays off and the 3/6 month choice waits, as for any amount the boxes
  cannot read.

## V3-6: name matching, with samples both sides run (2026-12-26, committed `01dbf6b`)
**692/692 pytest** (648 + 44), **1335/1335 vitest** (1287 + 48), typecheck and web build green. No SQL, API or answer
change: the only production file is `web/src/budgetBaseline.ts`. Checked in headless Edge, old build against new.
- **Was** (reproduced in the browser): `plain()` dropped vowel signs, so "दाल" -> "दिल" read "Category formatting changed", and so
  did "&" -> "/". With only some merchants moved, the old priority was offered for what is another category.
- **Fix:** vowel signs and accents stay, in one form however they were typed (NFC), and an empty result is like no other
  name. Invisible characters go. One of them, the mark that makes a sign an emoji, is of the same Unicode class as some vowel
  signs: with it kept, "❤️" and "☀️" would still be one name, and "☕ COFFEE" two (with the mark and without it).
- `normalize_text` is as it was and stays the only rule of which names are one; `plain()` only shapes what is asked and
  suggested. Two names that are alike are still two categories, each with its own priority.
- **Shared samples:** `web/src/contracts/names.json`, written by hand. `tests/test_contracts.py` runs every row on the server's
  side (also through the real API), `budgetBaseline.test.ts` and `mcc.test.ts` on the web app's. For a new case add a row;
  `python tests/test_contracts.py` does not write this file. Any other new file there still fails a test.
- **Limit:** the final "s" is the only plural it knows, so कपड़ा -> कपड़े now reads "Looks renamed" (it was "formatting changed").
  The old priority is still suggested when the whole category moved.
- A merchant mapping's names did not go through `normalize_text` yet; they do since `defc179` (After V3, above).

## V3-5: a renamed category gets one question in every view (2026-12-26, committed `ccd8b59`)
**648/648 pytest** (641 + 7), **1287/1287 vitest** (1276 + 11), typecheck and web build green. No SQL, request or field
change. The fix is in the API alone: the built web app is byte for byte that of `2cf6e25`. Checked in headless Edge.
- **Was** (reproduced through the API and in the browser): the same data asked "Confirm" in the 3-month view and "Assign
  tier", or nothing, in the 6-month one. Leaving a month out changed it too. An answer given in the 3-month view also
  dropped the old name's own priority, which the 6-month view still used.
- **Fix:** `recorded_categories` (`budget_advisor.plan_budget`) is the stored categories with spending in the latest six
  complete months or the month in progress, whatever is asked. Before, it was those in the months on screen.
- So an old name is in use until it has had no spending for six complete months. Until then the new name reads "Assign
  tier", or is not asked about if it was there before; after that, "Confirm".
- No new field, so `contracts.py` and `contracts.ts` are as they were. `budget-plan.json` has two more real answers, one
  renamed category in both windows (`renamed_3_months`, `renamed_6_months`); the other five did not change.
- **Limit:** with months left out, a view can reach back further than six complete months and still show the old name's
  row while the question calls it renamed.
- **Not done:** the other half of V3-5 in the V3 plan, the merchant cap: parked, see Open items.

## V3-4: response contracts (2026-12-26, committed `2cf6e25`)
**641/641 pytest** (620 + 21), **1276/1276 vitest** (1223 + 53), typecheck and web build green. No SQL, request or answer
change: 20 raw answers are byte for byte what they were. Not checked in a browser.
- Server: `src/cc_engine/contracts.py`, set as `response_model` on `/budget-plan` and the five `/merchant-map` routes. An
  answer that does not fit is a 500, never sent.
- Web: `web/src/contracts.ts`, tied to `types.ts` by the compiler, used in `api.ts` by `budgetPlan` and the four mapping
  calls. An answer that does not fit is a `ContractError`: nothing is drawn or alerted on. Fields it does not know are
  ignored; `dataset` and `recorded_categories` stay optional (older API). There is no call for one mapping, on purpose.
- Both sides are tested against `web/src/contracts/*.json`, real answers written by `python tests/test_contracts.py`
  (use the `.venv` python). pytest fails on any difference and never writes them.
- **To change an answer:** `contracts.py`, then `types.ts` and `contracts.ts` (a new field as optional), then write the files again.

## V3-3: one tab at a time, and no shared tags (2026-12-26, committed `62f30ef`)
**1223/1223 vitest** (1007 + 216; `noWebLocks.test.ts` runs the alert tests a second time without Web Locks). No Python, SQL
or API change.
- **Turns:** `deliver` in `web/src/notify.ts` is async and the only way a page sends alerts. It waits for a Web Lock named after
  the scope's record (`cc.notified.v2.<scope>`), then asks for switch and figures again, and reads, decides and writes in
  that turn. While alerts are off it asks for no lock.
- **Write hold:** a turn that wrote keeps the lock 100 ms more (`LOCK_HOLD_MS`), because browsers copy `localStorage` between
  tabs in their own time. A turn that wrote nothing frees it at once.
- **Fallback:** without Web Locks, when they refuse, or after waiting 2 s (`LOCK_WAIT_MS`), it goes on without the lock. See Open
  items for what that can cost.
- **First drawing:** a page waits at most 50 ms (`FIRST_DRAW_MS`) for the outcome, then draws what is known without it.
- **Tags:** a notification is tagged with the newest statement it is news of and how often that has been news. So an older
  statement turning up, or a repeat, no longer replaces one still showing without a sound.

## V3-2: alert records v2 (2026-12-26, committed `184f9f5`)
**1007/1007 vitest** (963 + 44), typecheck and web build green. No Python, SQL or API change, so pytest not run. The
screens were not checked in a browser; the write guard was, in headless Edge with its storage full.
- `cc.notified.v2.<scope>` holds `{run, alerts: [{key, against?, live, again?, day?, upTo?}]}`. No amounts in keys: the
  budget target and credit limit sit in `against`, so changing either is still a new alert.
- **Keys** are made only by `joinKey` (`web/src/notify.ts`), which escapes `%` and `:` inside each part, so no ID can run
  into the next part; ordinary IDs look as before. v2 keys are compared, never split. Each screen's `fromV1` reads a v1
  key once, from the end, so a card ID with a `:` would upgrade in silence too (the API allows none today).
- **Repeat cap**, per record: at most 1 first send + `MAX_AGAIN` (2) repeats = 3 sends, with at most one repeat a day (a
  second one waits for a later day). A repeat needs the alert seen cleared on a healthy run no older than the last used.
  - One record is: a statement, for due soon and for overdue; a statement and month, for carry; a month, kind and target,
    for budget; a card, cycle, level and limit, for utilization, which never re-arms within a cycle and so sends once.
  - A card's overdue or carried statements share one alert. It goes out when any of them may send, and counts as a repeat
    for each of them that had cleared.
- **Retention:** at most `MAX_SENT` (100) records per scope. Over that, history goes first, then cleared records, each
  oldest first. History is what no check can bring up again (`Check.watched`): its month, cycle or due date is over, or
  its statement is gone. Active records stay however many: live and not history, or true right now. A cleared record
  that was dropped starts its cap over.
- **Write guard:** a write the storage refuses is tried once more without history; active and cleared records are never
  given up for it. Refused again, nothing is written, the old record stays, and the alert shows on the page only.
- v1 keys are taken over in silence at the first check and left in place; profile deletion removes both.
- One read, decide and write (`send` in `web/src/notify.ts`), called only by `deliver`, which is async since V3-3 and gives it
  one tab at a time.
- **Two audit findings left as they are**, in neither V3-2's rules nor its preserve list. They come from the read-only
  audit of `4cc3a79`, whose report is not in the repo. Both were reproduced on this code on 2026-12-26 with a scratch
  test; the suite covers only the credit limit half of the first.
  1. Settings edits: changing a card's credit limit (utilization) or its due-date offset, `due_days_after_cycle_end`
     (due soon, overdue), sends a new alert for the same condition. Carry-forward does not: its key has no due date.
  2. Improvement: going from over the limit down to high use sends "High utilization", once, if it was not sent before
     in that cycle.

## V3-1: "Notify me" held back by the latest run (2026-12-26, committed `30c7670`)
**963/963 vitest** (941 + 22), typecheck and web build green. No Python, SQL or API change, so pytest not run. Not
checked in a browser.
- `pauseFor(run, dq_failed)` in `web/src/notify.ts`, used by both screens: sends for SUCCESS, WARN or no run.
  DQ_FAILED keeps the lines and adds a data-quality note; FAILED, RUNNING or an unknown status shows the pause note only.
  While held, nothing is sent and no key is recorded, so the alert goes out after the next good run.

## Overview Phase 3.2: "Notify me" (2026-12-26, uncommitted, `feat/budget-draft-persistence` on `84ca3c1`)
**941/941 vitest** (892 + 49), typecheck and web build green, `tests/test_budget_advisor.py` 105/105. Full pytest not
re-run: no Python, SQL, API or pipeline change. Layout checked in headless Edge at 375px against a scratch database.
- `web/src/overviewAlerts.ts` + `overviewAlertText.ts` + `overviewNotifyView.ts`, wired in `pages/overview.ts`. Three
  independent switches, all off: payment due dates (main), high utilization / limit breach, unpaid carry-forward.
- Due dates: a statement with a balance is reminded once from 7 days before (`DUE_SOON_DAYS`), and once more when
  overdue (one alert per card for all overdue statements). Utilization: at 80% (`HIGH_UTILIZATION_BPS`) and over the
  limit, once per card, cycle, level and limit. Carry-forward: past-due balance, once per calendar month and again when
  another statement goes past due. It goes by due date, not by cycle rows: a quiet month has no row.
- With due dates and carry-forward both on, a newly overdue statement notifies twice (once for each).
- `notify.ts` now also holds `deliver` (fallback status) and `readFlag` / `writeFlag` / `setFlag`, used by both screens.
  Overview's sent keys are in their own scope, `cc.notified.v1.overview.<userId>`; choices in
  `cc.overviewNotify.v1.<kind>.<userId>`; profile deletion drops both.
- Which runs hold alerts back: see V3-1 above. Checked only when Overview loads.
- **Next:** manual QA of 3.1 and 3.2, then commit.

## Budget Plotter Phase 3.1: "Notify me" (2026-12-25, uncommitted, `feat/budget-draft-persistence` on `84ca3c1`)
**892/892 vitest** (844 + 48), `tests/test_budget_advisor.py` **105/105** (1 new; full pytest suite not re-run, no
Python source changed), typecheck and web build green. No API, SQL or pipeline change.
- `web/src/notify.ts`: shared, knows nothing of budgets. Permission is asked for only by `askPermission` (from a click);
  `notifyOnce(scope, {key,title,body}, env)` records the key in `cc.notified.v1.<scope>` and returns a status, never throws.
- `web/src/budgetAlerts.ts` + `budgetNotifyView.ts`: off by default, needs a saved draft with a target. Holds the server's
  net spend against the saved target (upper end of a range): month in progress (MTD) and latest complete month (Final).
  One alert per month, kind and target. Opt-in in `cc.budgetNotify.v1.<userId>`; Delete draft turns it off; a deleted
  profile loses both keys.
- Limits: checked only when Budget Plotter loads (no background delivery). Chrome on Android refuses `new Notification`
  from a page, so it gets the in-app note; `sw.js` was not touched. A refund counts in the month the money came back.
- **Next:** manual QA, then commit.

## Budget Plotter drafts, Phase 2 polish: sorted categories, spelling changes, future-date line (2026-12-25, uncommitted, `feat/budget-draft-persistence`)
**619/619 pytest** (617 + 2), **844/844 vitest** (822 + 22), typecheck and web build green. No SQL, pipeline, reward or
date-cutoff change.
- Fixed: a merchant sorted into an unused category, then Save or Keep, noted that category as existing, and a later real
  move into it was not asked about. The plan now has `recorded_categories` (stored categories with spending in the latest six
  complete months or the current one since V3-5, whatever the request's `category_overrides`), and `budgetBaseline.inUse`
  uses it instead of the rows on screen.
- Spelling changes: names alike once case, spaces, punctuation and a final "s" are ignored (`budgetBaseline.plain`; short
  names keep the "s") are one category: "Category formatting changed (A -> B). Prior tier was X - confirm if you want to
  keep it.", stored names as they are, the tier suggested and not applied, also while rows are left under the old spelling.
  Merchants that went to another category keep the old wording. "&" / "and" and "-ies" plurals count as different names.
- `FUTURE_ROWS_NOTE` under the page title: "Future-dated transactions are excluded until their date." One line at 375 px.
- Checked in headless Edge on scratch data (16 checks), desktop and 375 px; 13 deliberate mistakes are each caught.
- **Next:** manual QA, then commit all the Budget Plotter work together. Phase 3 not started.

## Budget Plotter drafts, Phase 2: review reminder, renamed and split categories (2026-12-24, uncommitted, `feat/budget-draft-persistence`)
**617/617 pytest** (610 + 7), **822/822 vitest** (762 + 60), typecheck and web build green. No SQL, pipeline or reward
change. The Phase 1 tests pass as they were (one Python test, the failed rebuild, gained an assertion).
- API, additive: the plan has `dataset` (`budget_advisor._dataset`): `transaction_months` (sorted, each once; purchases,
  refunds and fees up to today), `latest_period_id`, and `merchant_categories` (merchant -> category of its latest purchase,
  the 1,000 merchants used last). Null after a failed update. Nothing in the request changes it.
- Stored draft: optional `baseline` `{latestPeriodId, categories, merchants: category -> names}`, the merchants only of
  categories with a priority, so those names are now in `localStorage`. `schemaVersion` stays 1 (not released); a draft
  without a baseline still loads and counts from `savedPeriodId`.
- Reminder (`budgetBaseline.draftReview`): due when `latest_period_id` is past the baseline's, nothing else. January
  imported after February changes nothing; `data_state` (cold start) plays no part. "Keep draft as it is" moves the baseline
  on, and so does Save draft, whose gating is unchanged.
- Renames and splits (`budgetBaseline.questions`): nothing in the app records them, so they are read off the merchants that
  were under a category with a priority at the last Save or Keep. Old name gone and one heir: a rename, the old priority
  suggested, not applied, "Confirmation needed". Several heirs: a split, every part "Assign tier", nothing suggested. An
  old name still in use keeps its priority and only the new part is asked about. Several into one: a suggestion only if
  their priorities agree. A category with the user's own priority is never asked about.
- Until answered, a marked category counts as having no priority (said above the figures) and the old one stays in the
  draft, also through a save. Marked rows are never behind Show more, and "Apply suggested tiers" skips them.
- **Limit:** a priority saved before its category had any transactions, or whose merchants were renamed as well, has nothing
  to be recognised by. It stays in the draft but nothing is asked. The next Save or Keep closes the first case.
- Checked in headless Edge on scratch data (35 checks: months imported out of order, real category changes), desktop and
  375 px, light and dark; 47 deliberate mistakes in the new code are each caught by a test.
- **Next:** see the polish section above. Phase 3, not started: browser notifications and month-to-date / final alerts.

## Budget Plotter: button gating, blank-form note, copy (2026-12-24, uncommitted, `feat/budget-draft-persistence`)
**759/759 vitest** (731 + 28), typecheck and web build green. Web only; the target input contract is unchanged, and no
Python file was touched in this step (610/610 pytest is from the section below).
- `buttonStates` (`budgetDraft.ts`): Delete needs something stored (an unreadable draft counts, so it can be cleared).
  Save needs a loaded plan, a readable target or a priority, and a difference from the saved draft (or from the
  defaults). Plot needs a readable target. Merchant moves, left-out months and the 3/6 window never make Save dirty.
- Buttons follow every keystroke in the target boxes, not only `change`: a disabled button would swallow the click.
- With no target in the boxes, with or without priorities, one note says why Plot is off: "Enter a monthly target to
  plot a budget. A target or a category priority can be saved as a draft." New wording also for the saved-draft line
  and both toasts. After Save or Delete the focus goes to the target panel, as the pressed button is then disabled.
- The "Draft saved" toast names only what was saved: target and priorities, priorities only ("no target set"), or target
  only (`draftSavedNote`).
- Checked in headless Edge on scratch data (34 checks), desktop and 375 px, including that Plot with both boxes empty
  is disabled and a click on it sends no request.
- Toast jitter fixed, for every toast in the app: **762/762 vitest**, 18 frame-by-frame browser checks, 34 flow checks.
  Causes: the host flashed a scrollbar during the enter shift and was as wide as its widest child. Now one width
  (420 px, or the screen less 2rem), no scrolling host, transform-only motion, always opaque (`style.css`,
  `toastStyle.test.ts`). On a 375 px phone the save notice is 3 lines from the first frame.
- **Next:** see Phase 2 above.

## Budget Plotter: optional upper end of the target (2026-12-24, uncommitted, `feat/budget-draft-persistence`)
**610/610 pytest** (594 + 16), **731/731 vitest** (722 + 9), typecheck and web build green.
- "Monthly target from ₹" is the target; "to ₹ (optional)" makes it a range. A single amount has no upper end anywhere:
  `target.max_paise` is `null` in the plan response and in the saved draft, and `target_max` is not sent.
- The math holds spend against the **ceiling**: `target_max` if given, else `target_min`. Gap, months over target, the
  high-spike note, avoided overrun and `target_to_close_paise` all use it (older text below saying `target_max` means
  this). No formula uses the width of a range.
- Page: "to" below "from" is an inline error (no swap); "to" alone is a muted hint and nothing is plotted or saved. Raise
  target replaces a single amount (leaving "to" blank) and moves only the upper end of a range.
- API: `target_max` without `target_min` is now a 422 ("Enter a starting monthly target first."); before, a lone amount
  became both ends. Web and API may be deployed in either order.
- Draft schema stays `schemaVersion` 1, widened in place because it has not been released. A draft saved with equal ends
  reads back as a single amount.
- Checked in headless Edge on scratch data (13 checks), desktop and 375 px.
- **Next:** review, then commit this together with the Save / Delete work below (they share files).

## Budget Plotter drafts, Phase 1: Save / Delete (2026-12-24, uncommitted, `feat/budget-draft-persistence`)
**594/594 pytest**, **722/722 vitest** (671 + 51), web build green. Web only: no API, schema or Python change.
- `web/src/budgetDraft.ts`: one opt-in draft per profile in `localStorage` (`cc.budgetDraft.<userId>`):
  `{schemaVersion: 1, targetAmount: {min_paise, max_paise | null} | null, overridesByCategory: category -> priority,
  savedPeriodId: YYYY-MM from the plan, updatedAt}`. Merchant moves, left-out months and the 3/6 window are not saved.
- Only `schemaVersion` 1 is restored. Damaged, older or newer payloads are ignored with a one-line note and stay until
  Save replaces them or Delete removes them. A future version 2 needs its own migration from 1.
- Delete draft removes the stored one, resets the plotter and shows a toast. Deleting a profile removes its draft too.
- Checked in headless Edge on scratch data (17 checks), desktop and 375 px.
- Not in this phase: staleness banners and category rename/split migration (Phase 2, above), notifications.

## Budget & Savings Plotter — read-only advice (2026-12-23, merged, `feat/budget-advisor-plan`)
Full suites: **594/594 pytest** (515 + 79), **669/669 vitest** (635 + 34), web build green. No schema, pipeline, CapBook,
reward-rule or `connect()` change; `sql/`, Bronze/Silver/Gold code, CSV import and transaction entry are untouched.
- `budget_advisor.py`: `plan_budget` is pure (rows + `as_of` in, plan out); `get_budget_plan` only SELECTs from silver and
  the latest run. `GET /users/{id}/budget-plan` (`target_min`, `target_max`, `months` 3|6, `priority_overrides`,
  `category_overrides`, `exclude_months`): the choices shape one answer and are stored nowhere. A test compares every row of
  every table before and after the call. Every refusal is a plain sentence (422).
- **`category_overrides` stay request-only on purpose:** reward rules match on `silver.category`, so saving a category
  would change rewards.
- Spend is per calendar month: refunds take their purchase's category in the refund's month; EMIs count per instalment by
  `posts_on` and, like fees, have no priority; repayments are ignored. A refunded EMI cancels that plan's later instalments
  and the rest is a credit in the refund's month.
- Window = latest 3 or 6 complete months, anchored on the full-window median. Caps, savings and the floor need 4 complete
  months. A high month is noted only at >= 1.4x the median AND above `target_max` AND (once calibrated) the floor above the
  median; a low one at <= 0.4x. Nothing is left out unless the user does it.
- Choices the spec left open: the floor is the 30th percentile (nearest rank) of the month-to-month changes, because one
  odd month spoils two of the three changes that 4 months give; confidence is High from 7 complete months with a full
  window; `savings.kind` has a fourth value, `WITHIN_TARGET`; the recommended tiers are the `RECOMMENDED_TIERS` table.
- Web: `budgetText.ts` (all wording), `budgetView.ts` (pure views + draft), `pages/budget.ts`. The draft is kept per
  profile until a reload; an answer that was overtaken is dropped.
- **Deviation from the earlier "nav = Overview / Transactions / Rewards / Setup only" decision (Web shell, below):** one
  line in the `TABS` array of `web/src/main.ts` (declared at line 31 before this change) adds Budget Plotter as a fifth tab.
  At 375 px the tab bar now scrolls sideways to reach Setup.
- Checked in headless Edge on scratch data (22 checks): copy per state, quick tier changes, Retry, Esc and focus return,
  the dialog without scrolling on desktop and at 375x667.
- **Next:** review and commit. The live profile has no complete month yet, so it shows the no-history state until
  1 January 2027 or an import of older statements.

## DE hardening — PR G: CapBook running totals (merged, `perf/capbook-lookup`)
Files: `gold.py` (+44/-34), `tests/test_rewards_and_caps.py`. No schema, API, reward-rule or rounding change. Full suite:
**515/515 passed**.
- Cause, confirmed by profiling: for every capped purchase `CapBook` re-read all earlier purchases of that card's cap group
  (`headroom` -> `_used` -> `_window_sum`), O(n^2) per group: 2.61 billion re-reads at 1M rows, 90% of Gold's processing.
- Fix: each cap group keeps running totals per cap window, or per day for `ROLLING_90D` (a lookup adds up at most 90 days).
  Relies on all rules of a cap group having the same window type, which `models.py` enforces.
- Gold at 1M rows (single runs): processing without inserts and commits 208.7 s -> 22.7 s, whole stage 303.7 s -> 93.5 s,
  peak memory 1,587 -> 1,598 MB.
- Output identical to the old code: all Silver/Gold tables at 100k and 1M rows, plus a 6,000-row run over all six window
  types with shared caps, linked and unlinked refunds and same-day ties.
- 6 new regression tests (one per window type) compare the running totals with a full rescan.
- A second 1M run whose Gold commit took 98 s instead of 6 s is explained and reproduced (90 s): it rebuilt Gold over an
  existing ledger, and DuckDB does the key-index work for deleted rows at COMMIT (an empty ledger commits in 5-6 s).
  Checkpoint, WAL and memory were ruled out. The pipeline pays the same cost in `silver._clear_tier` before every rebuild.
  - Root cause: DuckDB 2.0.1 deletes rows of keyed tables very slowly (foreign-key check and index upkeep) when their
    text columns are compressed with `DICT_FSST`. Cleanup took 41 s at 100k rows and 211 s at 1M; 2.6 s and 16 s without it.
  - Fix (merged, `perf/disable-dict-fsst`): `pipeline.connect`, used by the API and the CLI, runs
    `SET disabled_compression_methods='dict_fsst'`. A 100k rebuild through the CLI: 65 s -> 24 s, identical output.
  - Trade-off: larger files. Silver, Gold and config tables at 100k rows: ~45 MB -> ~81 MB; the whole database file:
    69-102 MB -> 129-188 MB, depending on rebuilds (it levels off).
  - An existing database is still slow on its first rebuild (63 s), then fast (24 s).
  - `scripts/bench_scale.py` opens DuckDB through `pipeline.connect` too: its wipe stage at 100k rows now takes 2.9 s.

## DE hardening — PR F: batched inserts (merged, `perf/batched-inserts`)
Files: `control.py`, `bronze.py`, `silver.py`, `gold.py`, `scripts/bench_scale.py`. No schema, reward-rule, `CapBook` or
API change. Full suite: **509/509 passed**.
- Row-by-row `executemany` in Bronze, Silver and Gold is replaced by one shared helper, `control.insert_rows`: column
  batches via `INSERT ... SELECT unnest(?)`, `INSERT_BATCH_ROWS = 10_000`. Chunking `executemany` would not help: DuckDB
  still runs it one row at a time. The caller owns the transaction, so a failing batch rolls back the earlier ones.
- 100k-row build: ~18 min -> ~38-41 s (Bronze 14.3 s, Silver 14.0 s, Gold 12.6 s in the last run); peak memory about the
  same (277-372 MB). 1M rows, measured during PR G: Bronze 140 s, Silver 144 s (Gold: see PR G).
- Every Silver/Gold table and the `row_hash`/`txn_id` digests at 100k are identical to the old row-by-row run.
- `bench_scale.py`: `--bulk-inserts` removed (production now does this itself); `insert` times the batched statements.
- `CARDLEDGER_MAX_UPLOAD_ROWS` stays at 1000. Its reason (comment at `bronze.py:64`) is now the store lock, which the API
  holds for the whole import and rebuild.

## DE hardening — PR E: benchmark harness (merged, `chore/bench-100k-1m`)
New `scripts/bench_scale.py` only: synthetic data in a temporary directory, never collected by pytest, no real database.
- Times Bronze, Silver, Gold, then a wipe and replay, each stage in its own process for its peak memory, and checks 12
  invariants (counts, paise totals, re-ingest, identical `row_hash`es and rows after the replay).
- Respects the row cap by splitting files; `--override-row-cap` raises it in the harness's child processes only.
- Baseline before PR F (Windows 11, 8 CPUs, 8 GB RAM; single runs): 100k rows Bronze 313 s, Silver 325 s, Gold 444 s;
  1M rows Bronze 2,880 s / 1,988 MB peak (Silver and Gold were not run at 1M on that path).
- Gold grows faster than the data: without inserts and commits, 5.6 s at 100k but 209 s at 1M (both with the harness's
  then batched-insert mode). Fixed in PR G.

## DE hardening — PR D: deterministic wipe-and-replay tests (merged, `feat/wipe-and-replay`)
Tests only: new `tests/test_wipe_and_replay.py` (8 tests); no `src/`, schema or API change. No determinism bug found.
Targeted suite (with `test_pipeline_idempotency.py`, `test_delete_transaction.py`, `test_silver.py`): **40/40 passed**.
- Repeated full Silver/Gold wipes, replayed from Bronze alone or with the inbox, give identical rows, `txn_id`s,
  `row_hash`es, statuses and counts (only `run_id` and timestamps differ).
- Same result after a wipe cut off between tiers, and with Bronze stored in reverse order on 1 and 4 threads.
- Tombstones survive: deleted rows stay out after a replay, an overlapping export, and a re-landing of the original
  files after Bronze itself was wiped.
- `ctl_file_ingest` is unchanged by a replay; known files are still skipped and overlaps still counted.
- Wiping and replaying one user leaves every row of another user unchanged, in all per-user tables.
- `BRONZE_QUARANTINE` is left out of the comparison: by design it covers only what that run landed. So a run whose only
  problem is quarantined rows is WARN, and the next run or replay is SUCCESS (the rows stay in `bronze_quarantine`).

## DE hardening — PR C: Bronze ingress & quarantine (merged, `feat/bronze-ingress-quarantine`)
Files: `parsing.py`, `bronze.py`, `api.py`, `tests/test_bronze.py`, new `tests/test_bronze_ingress.py`. No schema change;
`row_hash` unchanged.
- Parser limits (shared by Bronze and Silver), each quarantining the row: `BAD_DATE` outside 1970-01-01..2099-12-31;
  `BAD_AMOUNT` above 10^12 paise, with the digit length checked before `int()` (EMI tenures get the same length check,
  `BAD_EMI`); `BAD_TEXT` on NUL bytes. A row landed earlier that breaks a limit becomes a Silver `PARSE_ERROR` reject.
- File-level problems raise `BronzeFileError` -> HTTP 422 with nothing stored: malformed CSV (`csv.Error`), or more rows
  than `CARDLEDGER_MAX_UPLOAD_ROWS` (default 1000; an invalid value falls back to it). The cap also applies to new files
  ingested by the CLI.
- A failed upload or manual entry is rolled back (`bronze.rollback_ingestion`): only the rows that run landed from that
  file, its inbox CSV and its `ctl_file_ingest` row go; lifted tombstones return; Silver/Gold are rebuilt without it.
  It takes two transactions (DuckDB FK limitation); an interrupted rollback is healed when that file is next ingested.
- Manual entries outside the limits get 422. New read-only, user-scoped `GET /users/{id}/quarantine` (`reason_code`,
  `limit`, `offset`; 404 for an unknown user).

## DE hardening — PR B: CI gate (merged, `chore/ci-gate`)
- DuckDB pinned `>=2.0.1,<2.1.0` in `pyproject.toml`.
- `.github/workflows/ci.yml` runs on pull requests and pushes to `main`: pytest (Python 3.11 and 3.13, two shards) and
  web (vitest + build). The aggregate job `ci` is a required status check on `main`.

## Transaction history: MCC badge, correlation IDs, View Details (2026-12-18, uncommitted)
- Scope: `Transactions -> Transaction history` only (Rewards, Setup, DQ and the backend are untouched). New pure module `web/src/txnDetail.ts` + `txnDetail.test.ts`; wiring in `pages/transactions.ts`; CSS in `style.css`; `api.rewardLedger` gained an optional `offset` so the ledger can be paged.
- Each row shows an MCC badge (`MCC 5311` / `No MCC`; purchase's own code, else its merchant mapping's), the matched reward rule's name when its ledger entry has one, and short IDs `#t_<8 chars>` (transaction) / `#r_<8 chars>` (reward-ledger entry) with the full ID in the tooltip. The data already comes from `GET /silver/transactions` (`txn_mcc_code`, `mcc_code`, `row_hash`, `source_file`, `run_id`) and `GET /gold/reward-ledger`; no schema or route change.
- Clicking an ID tag highlights that row, the purchase a refund points at, and refunds pointing at a purchase (view state only: no write, no toast); click again to clear. The Reward ledger itself lives on the Rewards page and was not changed, so "highlight" stays within the history list.
- `View Details` is the first item of each row's ⋮ menu: a read-only dialog with every registered field (IDs, card, date, paise, MCC and its source, rule, ledger entries, source file / run / row hash). `Delete…` is unchanged; no bulk select or inline edit.
- Deferred: bulk delete and audited edit in the public UI.
- Local verification (pytest, vitest, `npm run build`) must pass before any commit/push, and before the Render (API) / Vercel (web) redeploys.

## UI / UX / messaging refinements (2026-12-18, uncommitted)
Tests: **395 pytest**, **435 vitest**, `npm run build` 0 errors. No schema changes. Checked in headless Chrome on a
scratch DB (1280px and 375px), no console errors.
- Read API: reward-ledger rows now carry `mcc_code` (accruals only: the transaction's code, else its mapping's).
- Config-lint messages are plain English (`config_loader.lint_config`); DQ wording lives in `web/src/healthText.ts`.
- One foreground banner (`banner.ts`); a DQ_FAILED save now shows a plain acknowledgement, the page banner warns.
- Theme switch uses View Transitions (`themeReveal.ts`), falling back to the old cross-fade.
- Follow-up, same day (**398 pytest**, **441 vitest**, build 0 errors): to Light the circle now opens out of the toggle
  (to Dark it still closes into it). `GET /merchants` also lists active merchant rules (`source: RULE`, blank category)
  and returns per-merchant `mcc_codes`, offered as quick-picks in the rule modal and Add-a-transaction MCC boxes.
- **Next:** hands-on local testing of the uncommitted tree (with billing quarter + MCC), then commit.

## Multiple MCCs per rule + rule-name suggestions (2026-12-18, uncommitted)
Tests: **423 pytest**, **457 vitest**, `npm run build` 0 errors. Checked in headless Chrome on a scratch DB (1280px and
375px), no console errors.
- **Schema:** `cfg_reward_rules.mcc_code` now holds one code or a canonical list (`5311, 5411`); CHECK relaxed. Older
  database files are rebuilt in place on open (`_STALE_CHECKS`), rows kept. Transactions and merchant mappings still
  take one code. Rule matching and the duplicate-active-rule check are unchanged.
- `models.canonical_mcc_list` trims, de-duplicates and refuses any non-4-digit entry by name (`web/src/mcc.ts` mirrors it).
- `UNMAPPED_MERCHANT_RATE`: the list is an allowlist; detail also names up to 3 mismatches
  (`mcc_mismatch=<code>|<allowed>|<merchant>`), worded in `healthText.ts`.
- Rule modal: "Multiple MCC" tick with inline Undo (local draft until Save); Rule name is a free-text combobox
  (`web/src/ruleNames.ts`).
- Neither MCC box (rule modal, Add a transaction) has a `maxLength`: a too-long code is refused, never cut short.

## One-click MCC allowlist fix in System Health (2026-12-18, uncommitted)
Tests: **435 pytest**, **468 vitest**, `npm run build` 0 errors. No schema changes. Checked in headless Chrome on a
scratch DB (1280px and 375px), no console errors.
- `GET /users/{id}/mcc-mismatches`: read only, one entry per rule and code, with its purchases.
- `POST /users/{id}/reward-rules/{rule_id}/mcc-codes` `{add|remove: [codes]}`: changes only that rule's `mcc_code`,
  re-runs the pipeline, returns the previous list and the purchases cleared. Nothing else ever edits a rule.
- `dq.mcc_mismatches` is shared by the check and both endpoints, so the offers match the warning's count.
- `web/src/mccFix.ts`: offers, receipt (added code bold, 8 rows then "Show all"), Undo (removes only what was added).
  Receipts live in memory until dismissed or the page is reloaded.

## System Health: one apply notice, session dismissals, `<N> Warnings` (2026-12-18, uncommitted)
Tests: **435 pytest** (unchanged: no backend change), **493 vitest**, `npm run build` 0 errors. Checked in headless
Chrome on a scratch DB (1280px and 375px), no console errors. Web only, no schema or API change.
- Applying an MCC fix shows the receipt only (`mccFix.applyFix`); a failed run and "already on the rule" still toast.
- ONE dismissal engine, `web/src/dismissals.ts` (`createDismissals`, `visibleItems`, `dismissAllConfirmed`), instantiated
  per section in `healthWarnings.ts` (`latestUpdate`, `setupChecks`: own state and keys). Only WARN rows can be
  dismissed; errors never. (Persistence since the next section: they were session-only at first.)
- Fingerprints (`dqFingerprint`, `configFingerprint`): check + what it found (MCC: each rule, code and a digest of the
  purchase ids), not the run. A new mismatch is a new fingerprint, so it is shown again.
- `healthView.ts` builds the rows, `Dismiss all` (2+ active, after a confirm dialog) and the read-only log, with `h`
  injected so they are tested without a DOM (`fakeEl.ts`). The badge is `runBadge`; the footer count uses
  `activeWarningCount`. Dismissed warnings and applied-fix receipts are separate stores.

## System Health dismissals now persist (2026-12-18, uncommitted)
Tests: **452 pytest** (+1), **538 vitest** (+28), `npm run build` 0 errors. Checked in headless
Chrome on a scratch DB (1280px and 375px), no console errors. Web only; the one new pytest only checks a payload.
- `dismissals.ts` keeps each section's dismissals in `localStorage` under `cc.dismissed.<section>.<userId>` (one key
  per profile and section; JSON `{v, entries:[{key, item}]}`), written through on every change and read back with a
  safe parse (bad JSON / wrong shape / unknown items are dropped; a missing or blocked store means this page only).
  At most `MAX_DISMISSED` (200) per key, oldest first out. Data warnings are stored without their purchases.
- Deleting a profile (`users.remove`) or finding it gone (`verifyUsers`, 404) drops its keys (`forgetDismissals`).
  Forget (log out) keeps them. Receipts of applied fixes stay in memory only and are never mixed in.
- Copy: the log is `Dismissed warnings (N)` (read only, no restore); the Dismiss all dialog says they stay hidden
  after a reload. There is no way to bring one back except a changed warning or clearing the site's data.
- `NO_DEFAULT_RULE` (Card has no base rule) is keyed by code + card name + fixed wording, so adding an MCC, changing a
  rate or adding another rule does not revive it (`tests/test_mcc.py` pins the server payload). Renaming the card does.

## CSV import: a row may name its card by display name (2026-12-18, uncommitted)
Tests: **451 pytest** (+16), **510 vitest** (+17), `npm run build` 0 errors. Checked in headless Chrome with the user's
own `sampleTransactionsTesting.csv` (kept as `tests/fixtures/sampleTransactionsTesting.csv`): 12 rows ready, imported
onto the card, no rejects.
- Cause: the preview (`csvImport.validateRow`) matched a row's card cell against internal card IDs only, exactly. Setup
  derives the ID from the name (`F_AXIS` -> `f-axis`), so a file naming the card by its name was `Unknown card`. An
  untouched engine-format file was also uploaded as is, and `silver.py` matches `card_id` exactly too, so it would have
  landed and been dropped silently (`UNKNOWN_CARD`).
- Fix: `csvImport.resolveCard` (exact ID first, then ID or display name, trimmed, any case, spaces collapsed; several
  cards fitting is ambiguous, never guessed). Rows carry the resolved ID; `cardsRewritten` makes the import send
  `toEngineCsv` rows instead of the original file. The message now lists the cards expected.
- Backend: `api._resolve_card_names` rewrites such cells to the ID at `POST /ingest/csv`, before the refund checks and
  storage; a file needing no change is stored byte for byte; unknown / ambiguous cells still reach silver unchanged.
  The pipeline CLI (`--input-dir`) is unchanged: there `card_id` is still an ID.

## Diagnosis — live "Cannot reach CardLedger" (2026-12-16)
Tests: **355 pytest** (+2 CORS cases for the Vercel origin), **379 vitest**, build 0 errors. No app code change.
- Live `GET /health` is 200; CORS rejects `https://et-engine-three.vercel.app` ("Disallowed CORS origin").
- **Next (Render dashboard):** set `CARDLEDGER_EXTRA_CORS_ORIGINS=https://et-engine-three.vercel.app` and redeploy.
  This also turns on hosted mode, so duplicate names stop returning another profile's `user_id`.

## Fix — hosted build without a usable API address (2026-12-16)
Tests: **379 vitest**, `npm run build` 0 errors; backend unchanged.
- On a non-loopback page, a blank `VITE_API_BASE` (or one without `http(s)://` or a leading `/`) now shows
  "CardLedger is not configured" and sends no request (`api.ConfigurationError`). Loopback pages still default to
  `http://127.0.0.1:8000`.
- The reported Vercel-origin `/health` 404 was not reproduced: the live bundle had the Render URL built in.

## Fix — UTF-8 BOM broke the Vercel build (2026-12-16)
Removed the BOM from `web/package.json` and `web/tsconfig.json`. Keep JSON files BOM-free (Windows PowerShell 5.1's
`-Encoding utf8` adds one).

## Deployment prep — Vercel frontend + hosted API (2026-12-16)
Tests: **350 pytest**, **369 vitest**, `tsc --noEmit` and `npm run build` 0 errors. No schema changes.
- Root `requirements.txt` (`-e .`; editable because `sql/` and `data/` are resolved from the checkout). Start:
  `uvicorn cc_engine.api:app --host 0.0.0.0 --port ${PORT:-8000}`; health check `GET /health`.
- `VITE_API_BASE` is trimmed (blank = on-device API); a non-loopback base shows the dismissible demo notice.
- Hosted mode (`api.is_hosted`: any `https://` origin in the extra CORS variable): `PROFILE_NAME_TAKEN` omits the
  existing `user_id`/name. Now **353 pytest**.
- **Open before real public use:** no authentication; anyone who has a `user_id` can read or delete that profile.

## Stage 3B — PWA, emulator CORS, safe areas (2026-12-16)
Tests: **348 pytest**, **357 vitest**, `tsc --noEmit` and `npm run build` 0 errors. No schema changes.
- Manifest + icons in `web/public/`, `web/public/sw.js` (shell only, registered in production builds), safe-area and
  44px touch-target CSS, `safeText` error sanitizing, `CARDLEDGER_EXTRA_CORS_ORIGINS`, `VITE_HOST`.
- **Emulator verification:** standalone mode verified on `emulator-5554`, passing (reported by the user; not re-run
  in the implementation session).
- **Emulator setup notes:** preview (port 4173) needs its origin in the extra CORS variable. `http://10.0.2.2` is not
  a secure context, so the service worker will not register there; use `adb reverse` for 4173 and 8000 and open
  `http://localhost:4173`.

## Fix — files of an interrupted profile deletion (2026-12-15)
Tests: **341 pytest** (+3 in `test_profile_delete.py`); `web/` unchanged.
- The `profile_deletions` row is now removed only after `data/inbox/<id>/` is gone: `init_schema(purge_files=)` (the
  API passes `Store.purge_inbox`) finishes a crashed or failed removal at the next start. An opener without it (CLI)
  deletes the rows and keeps the journal row; `register_user` refuses that id meanwhile. `DELETE /users/{id}` adds
  `inbox_files_pending`.

## Stage 3A — Forget profile / Delete profile (2026-12-15)
Tests: **338 pytest** (+7 `tests/test_profile_delete.py`), **240 vitest** (+`web/src/profileActions.test.ts`),
`tsc --noEmit` and `npm run build` 0 errors. Headless Edge (CDP), 375x812 and 1280x800, light and dark: 31 checks each,
no console errors, no horizontal overflow (tables' visually hidden `thead` at left:-9999px is intentional).
- **Schema**: `profile_deletions(user_id PK, requested_at)` journal (no FK). **API**: `DELETE /users/{id}` -> 200
  `{deleted, rows_deleted: {table: n}, inbox_files_deleted}`, 404 unknown, 422 malformed id; also removes
  `data/inbox/<id>/`.
- `config_loader.delete_profile`: every statement `DELETE FROM <t> WHERE user_id = ?` over all 21 per-profile tables,
  child-first from the live FK graph (`profile_tables_child_first`). **DuckDB checks FKs against committed state**
  (verified on 2.0.1: child + parent delete in one transaction fails), so it is not one BEGIN/COMMIT: journal row +
  snapshot of the profile's rows (one tx) -> one committed tx per table -> on error the emptied tables are refilled
  from the snapshot (one tx) and the journal removed (all-or-nothing); a crash leaves the journal and `init_schema`
  (`resume_profile_deletions`) finishes the deletion. Last-profile deletion leaves an empty, healthy DB.
- Web: menu has **Forget profile** and **Delete profile** (`.menu-item.danger`, `--err` #dc2626 / #f87171) after
  Add profile. Forget = log out on this browser (active cleared, profile stays in the selector list, data kept).
  Delete = danger panel, Confirm disabled until the profile name is typed (trimmed, case-insensitive), then
  `api.deleteUser`; only on success: removed from list, session reset. `resetSession` clears `window.onhashchange`
  (old shell listener), bumps the render token, clears the per-run DQ-banner dismissal and the route hash.
  "Remove from this device" item replaced by Forget.

## Checkpoint — Stage 3A cleanup committed (2026-12-15)
All cleanup work logged below (up to the CSV import batch fixes) is committed together. Verified before the commit:
**331 pytest**, **234 vitest**, `tsc --noEmit` and `npm run build` 0 errors. No browser re-check in this step.
Next: user review of Stage 3A (see "Next task").

## Stage 3A — Light/Dark palette + CSS transitions (2026-12-15)
Tests: **234 vitest**, `tsc --noEmit` and `npm run build` 0 errors (no `src/`/`sql/` changes; pytest not re-run).
Headless Chrome (scratch DB) at 375px and 1280px, both themes: no horizontal page overflow, no console errors.
- `web/src/style.css`: semantic tokens ("Crisp Fintech" / "Midnight Slate"); small text and pills use `--ok-text` /
  `--warn-text`; `tabular-nums` on body; CSS-only hover, reveal and bar animations; reduced-motion rule.
- Panels get a border change on hover, never a transform (it would mis-place the fixed ⋮ menu); only buttons lift.
- `pages/rewards.ts`: cap bar passes `--pct`, filled with `transform: scaleX()`.
- Fixed: 34px overflow on Transactions at 375px with a long card name (`.history-controls`).
- Light contrast (user decision): secondary text is `#617188` (4.6:1 on `#F4F6F9`); inputs/selects use
  `--field-border` `#CBD5E1` (hover `#94A3B8`), cards/panels keep `#E2E8F0`. No text below AA on the screens checked.
  Field outlines are about 1.5:1 on white, under the 3:1 non-text guideline.

## Stage 3A — Import CSV batch fixes: re-import after delete, refund bounds, DQ banner (2026-12-14)
Tests: **331 pytest** (+6 in `test_csv_import_refunds.py`, on the tester's `sampleTransactionsTesting_02.csv`), **234
vitest** (+5 sample-CSV cases, +3 `dqBanner.test.ts`), `tsc --noEmit` / `npm run build` 0 errors. Headless Chrome (CDP,
scratch DB, the tester's CSV) at 375px and 1280px: no horizontal overflow; Cases 2/3/4 and the banner flows pass.
- Root cause of "ORPHAN_REFUND after linking" and "Add anyways drops the batch": rows the user had deleted are
  tombstoned, so re-importing them was silently skipped (identical bytes: whole file SKIPPED; otherwise each deleted
  row quarantined DELETED_BY_USER), leaving the refund without its purchase / only the new refund landing.
- Fix: `POST /ingest/csv` form field `restore_deleted` (sent by the web import only): `bronze.ingest_file(revive=True)`
  re-lands the tombstoned rows of that upload and lifts their tombstones in the same transaction; for byte-identical
  re-uploads only those rows are landed (`run_pipeline(revive_files=...)`). CLI / other uploads keep tombstones
  (`test_deleted_row_is_not_relanded_by_an_overlapping_statement` unchanged).
- `_csv_refund_problems`: a refund naming a deleted purchase that the upload does not bring back -> 422 (it could only
  ever become an orphan). Over-refund bound (0 < amount <= remaining refundable) unchanged and covered.
- Import UI: refunds are bounded by recorded purchases too (`RecordedPurchases`: date + remaining refundable), in file
  order. A file row that is already recorded is offered only under "Already recorded" (its recorded refunds count).
  NEEDS FIX rows never reach the upload.
- DQ banner: `×` dismiss (per run, sessionStorage), status re-read on every navigation as well as after writes; a later
  failing run shows it again, a passing one clears it (`dqBanner.showDqBanner`).
- Decision to review: a web import re-adds a previously deleted transaction if it is in the uploaded rows (e.g. an
  overlapping statement); the preview does not mark such rows yet.

## Stage 3A — Import CSV: column picks, Category, same-file refunds, "Add anyways" (2026-12-14)
Tests: **325 pytest** (+8 `test_csv_import_refunds.py`), **226 vitest** (+14 `csvImport.test.ts`), `tsc --noEmit` and
`npm run build` 0 errors. Headless Chrome (CDP, scratch DB) at 375px and 1280px: no horizontal overflow; Vendor ->
Merchant and Spend Type -> Category picks kept on the same `<select>` (focus kept, keyboard arrows register per press);
06 Dec refund linked to the 02 Dec purchase of the same file; "Add anyways" refund imported unlinked.
- Column editor: a user pick beats an auto-detected column (that one falls back to unmatched and is listed); the latest
  of two picks wins (`withRole`). Listed columns never vanish (`pinnedColumns` + `editorColumns`), and the selects are
  patched in place instead of re-rendered. New role/alias **Category** (`category`, `merchant category`, ...).
- Same-file refunds: picker groups "In this file" (ready purchases, same card, dated on/before the refund; `ref_line`)
  and "Already recorded". Refundable room in the file is counted in file order (as `_csv_refund_problems`). Export fills
  the purchase's (generated) reference.
- "Add anyways": on a refund row with no purchase picked; mutually exclusive with "Skip this row" (`setSkip` /
  `setUnlinked`); exported as `is_unlinked_refund = true`, blank `ref_txn_id`. History shows "Refund · unlinked".
- **Schema:** bronze `category_raw`, `is_unlinked_refund_raw`; silver `is_unlinked_refund` (CHECK: a refund is linked
  XOR unlinked); gold `CLAWBACK` may have NULL `ref_txn_id` / `ref_billing_cycle`. Older files upgrade through
  `rebuild_schema` (`config_loader._ADDED_COLUMNS` / `missing_columns`). Neither new CSV column enters `business_key`.
- Category: silver uses the file's category (normalized like cfg match keys) only when no merchant mapping applies.
- Unlinked clawback (gold): rule of the refund's own merchant/category at its amount, floor(amount*bps/10000); EXCLUDED /
  no rule = 0; capped rules bounded by what the window granted less earlier unlinked claws. No accrual, cap slot or
  purchase refundable is touched. DQ ORPHAN_REFUND skips `is_unlinked_refund`.
- Next concrete task: none open from this step. Decision to review: an unlinked refund under a capped rule does not
  restore cap headroom (the reversed purchase is unknown).

## Stage 3A UX & backend cleanup — Overview "Mark cleared" + cycle status badge (2026-12-14)
Tests: **317 pytest**, **212 vitest**, `tsc --noEmit` and `npm run build` 0 errors. Headless Chrome (CDP, scratch DB:
open Dec + unpaid Nov + part-paid Oct) at 375px and 1280px: no horizontal overflow; Mark cleared on Nov recorded ₹900.00
(Oct + Nov), then Amount due ₹0.00 "All statements paid", both statements Paid, Dec still "Not billed yet".
- "Mark paid" -> "Mark cleared" (matches the Transactions note). Shown only when `cycleView.canMarkCleared`: a generated
  statement (not OPEN, started) with `outstanding_paise > 0`. Never on the open cycle, a paid statement or a surplus.
- Cycle badge via `cycleView.cycleStatusLabel`: an OPEN cycle shows "Not billed yet" (never "Unpaid"; it is outside
  Amount due); generated statements keep the server payment status. Amount due sub-line says "No statement yet"
  when no statement exists yet.
- No API/SQL change: the existing `POST .../cycles/{card}/{cycle}/clear` already records one exact payment and 409s on
  OPEN. Contract now covered by 3 new tests in `test_payment_status.py` (billed, open, surplus).

## Stage 3A UX & backend cleanup — profile menu at narrow widths (2026-12-14)
Tests: **120 vitest**, **296 pytest**, `npm run build` 0 errors. Headless Edge (mocked API) at 320/375/1280px with
short and long names: menu fully inside the viewport, no horizontal overflow.
- `web/src/menuPosition.ts` (`menuLeft`) right-aligns the menu with its trigger and clamps it to an 8px gutter; re-placed
  on resize. CSS caps the width at the viewport and wraps long labels.

## Stage 3A UX & backend cleanup — Overview date labels (2026-12-14)
Tests: **296 pytest**, **116 vitest**, `npm run build` 0 errors. Layout check not re-run (ports busy).
- Current Cycle card no longer repeats the closing date. Rows: "Statement date" (current cycle = billing date) and
  "Due date" (`due_date`, any cycle with something outstanding). Amount due sub-line reads "Due date …".

## Stage 3A UX & backend cleanup — Overview copy trim (2026-12-14)
Tests: **296 pytest**, **113 vitest**, `npm run build` 0 errors. Layout check not re-run (ports busy).
- "This cycle so far" -> "Current Cycle"; removed the cashback sub-note and the formula paragraph under Statement
  details. "Credit surplus" now appears only under a negative Closing in Statement details: cycle rows omit a negative
  closing, and a negative Opening shows signed (`-₹…`) in rows and table. Supersedes the labelling notes below.

## Stage 3A UX & backend cleanup — Phase 4 declutter + sign alignment on Overview (2026-12-14)
Tests: **296 pytest**, **111 vitest**, `npm run build` 0 errors. Headless Edge (temp DB, two cards incl. surplus, EMI,
large amounts, all sections open): no horizontal overflow at 375px or 1280px, no console errors.
- Removed the cashback clawback sub-lines (KPI and Statement details; history is on Rewards) and the duplicate
  "Credit — lowers your next bill." row note. The note under a negative Amount due remains.
- Cycle rows show Refunds/Payments as positive amounts, like Statement details. Negative Opening/Closing show as a
  positive amount labelled "credit surplus" (`cycleView.balanceView` / `cycleFacts`). Amount due stays signed.
- No DOM test env: declutter is guarded by source-text checks in `cycleView.test.ts` (`overview.ts?raw`).

## Stage 3A UX & backend cleanup — Phase 5: Rewards page (2026-12-14)
Tests: **296 pytest passed**, **107 vitest** (`rewardsView.test.ts`), `npm run build` 0 errors. Headless Edge at 375px and
1280px: no horizontal overflow (one-card seed).
- API (additive, no SQL schema change): reward-ledger rows add `merchant`, `category`, `txn_amount_paise`, `rule_name`;
  cap-usage rows add `rule_names`, `merchants`, `categories`.
- Page: names only (no internal ids), Cashback Earned / "X of Y cap", cap filters Card/Merchant/Category/Window,
  accrual/clawback note; breakdown, cap explainer and cap-status filter removed.

## Stage 3A UX & backend cleanup — Phase 4 fixes 1A/1B: balance reconciliation, clawbacks, negative amount due (2026-12-14)
Tests: **296 pytest passed** (`test_payment_status.py` 35), `npm run build` 0 errors, **101 vitest**
(`cycleView.test.ts` 10). Delete regressions (7 + 2 API) pass unchanged. NOT re-checked in a browser (tools unavailable).
- **Root cause (1A)**: Overview rows showed the settlement view (as-of charges, payments *applied* FIFO, net_due) while
  Statement details showed the booking view (every txn, payments *received*, running closing); an extra payment or
  post-bill refund appeared in only one. Now gold's statement CTE counts only txns posted by the build's as-of date
  (same ledger as `silver_cycle_status`; `build_gold` reads `max(as_of_date)`), and a CHECK enforces
  `billed_paise = purchases + emi_installments + fees`, so `closing = opening + billed - refunds - payments` on every
  row. `refunded_paise` dropped (equal to `refunds_paise`). DQ STATEMENT_RECONCILIATION recomputes with the same
  as-of filter. A future-posted txn now enters gold balances once it posts (catch-up), like EMI installments.
- **gold_cycle_summary** + `amount_due_paise` (signed: closing when < 0, else outstanding of generated statements up
  to the cycle; `settlement.amount_due` mirror; CHECK `>= 0 OR = closing`) and `reward_units_clawed_back`.
  Upgrade marker `("gold_cycle_summary", "amount_due_paise")`.
- **Overview**: Amount due = latest started row's `amount_due_paise`; negative renders e.g. `-₹5,799.00` in green with
  inline note "Lowers your next bill; credit limit stays unchanged". Rows: Opening, Billed, Refunds, Payments,
  Closing (same numbers as Statement details), Left to pay, Due by; negative closing note "Credit — lowers your next
  bill.". Statement details "Cashback (net)" adds "−₹X clawback" under refund cycles; cashback KPI sub "After ₹X
  clawed back on refunds". Available credit unchanged (server clamp at the limit).
- Gold reward ledger / clawback math unchanged.

## Stage 3A UX & backend cleanup — Phase 4: Overview, ordered settlement, credit rollover, credit limit (2026-12-13)
Tests: **291 pytest passed** (`tests/test_payment_status.py` 30), `npm run build` 0 errors, **100 vitest**
(`cycleView.test.ts` 9). Delete regressions (7 `test_delete_transaction.py` + 2 API delete tests) pass unchanged.
Visual check (desktop + 375 px, no horizontal overflow, Mark paid flow) was done on the first Phase 4 iteration
(2026-12-12); the credit-note / available-credit additions were NOT re-checked in a browser (tools unavailable).
- **New `src/cc_engine/settlement.py`** (pure): per cycle `billed` (non-EMI purchases + fees + posted EMI
  installments) and `refunds` (in the refund's own cycle), posted by as_of. Settlement events = payments + surplus
  refund credit (refunds > billed), walked by **(effective_date, event_rank [CHARGE 0 < REFUND_CREDIT 1 < PAYMENT 2],
  id)**; each settles the oldest cycle with a due first, the rest rolls forward (also to cycles billed later).
  `net_due = billed - refunds - credit_applied - payments_applied`; PAID `net_due <= 0`, PARTIALLY_PAID payments > 0,
  UNPAID otherwise (**carried credit is not a payment**). `available_credit = min(limit, limit - max(0, outstanding))`.
  Totals per cycle are identical to the old SQL FIFO pool; only the payment/credit split is order-dependent.
- **silver_cycle_status** + `billed_paise`, `refunds_paise`, `payments_applied_paise`, `credit_applied_paise`,
  `net_due_paise` (old columns kept; `paid_applied = payments + credit`). BILLED/PARTIAL now keyed on payments:
  a cycle covered partly by refund credit only is **BILLED** (was PARTIAL) — 2 tests updated
  (`test_silver` FIFO credit, `test_rewards_and_caps` refund of unpaid cycle). CLEARED = net_due <= 0.
- **gold_cycle_summary** + `as_of_date`, `billed_paise`, `refunded_paise`, `payments_applied_paise`,
  `credit_applied_paise`, `net_due_paise`, `outstanding_paise`, `payment_status`, `credit_limit_paise`,
  `available_credit_paise` (exposure = closing + EMI principal not billed yet). DDL CHECKs tie them together.
- **cfg_cards.credit_limit_paise** (nullable, > 0; `CardSpec`, YAML schema comment, API create/PUT, Setup form
  field + fact; `init_schema` ALTER for old files). Only reported, never changes balances.
- **Upgrade**: `_STALE_DERIVED_COLUMNS` (silver_cycle_status / gold_cycle_summary missing `net_due_paise` /
  `available_credit_paise`) -> derived data cleared, tables recreated, rebuilt by the next run / catch-up.
- API: `GET /gold/cycle-summary?payment_status=`. clear-cycle unchanged (sums `outstanding_paise`).
- **Overview**: KPIs Amount due (+ inline "Credit balance ₹X — offsets your next statement" when the latest closing
  is negative), This cycle so far (billed), Available credit "of ₹limit" (only with a limit), EMI principal left,
  cashback. Cycle rows: Billed, Refunds, Credit used, Paid, Balance (negative in green) + inline "₹X credit carried
  forward to your next statement.", Due by, Mark paid. Not-started cycles excluded. No ids, no tooltips.
- Not changed: reward-ledger ordering (already `(txn_date, posted, purchase-before-refund, txn_id)`), delete logic.
- Open: the current (open) cycle also shows a payment badge (tagged "Current cycle").
## Stage 3A — Phase 3 Fix 2A: refund flow, remaining-refundable bound (2026-12-14)
Tests: **299 pytest passed** (incl. 3 new refund-bound API tests), `npm run build` 0 errors, **141 vitest** (incl.
21 in `refund.test.ts`). 375 px + 1280 px checked with headless Edge on a temp DB (temporary harness page, deleted):
0 px horizontal overflow, pre-fill, boundaries, inline errors, submit blocked with no request, exact-remaining refund.
- **Bound**: `0 < refund_amount_paise <= remaining_refundable_paise`, remaining = purchase amount - refunds recorded
  against it in silver (so a deleted refund frees exactly its amount; a purchase with refunds still cannot be deleted).
  API (`api._refund_problem`): manual REFUND -> 422 with a ₹ message (zero/negative already 422 from the model); a
  refund whose original purchase is not on that card -> 422 (was: stored, then silver-rejected). CSV upload ->
  422 listing rows; partial refunds in one file accumulate; rows already landed (re-upload / overlapping export) or
  tombstoned are skipped by row_hash so idempotent re-uploads stay accepted; unresolved refs still go to silver as
  before. Messages carry no internal references. Engine (silver/gold) unchanged: CLI loads stay tolerant
  (REFUND_EXCEEDS_PURCHASE WARN, over-refund claws back 0).
- `/silver/transactions` adds `refunded_paise` / `refundable_paise` (purchases only).
- Web: single Refund type; "Original purchase" now sits right under Type; options show `₹X refundable`, fully refunded
  ones are listed disabled. Picking a purchase pre-fills Amount with the remaining refundable amount (editable; a
  user-typed amount is never overwritten on re-pick — bug found by the harness and fixed), hint "Up to ₹X refundable
  (₹Y already refunded)", live inline error (`aria-invalid`), submit blocked locally; API 422s for refunds are shown
  inline too. Pure logic in `web/src/refund.ts`. Import editor rows are bounded by the API's upload check (no
  client-side over-refund flag there yet).

## Stage 3A cleanup — Phase 3 follow-up: delete any transaction, time-aware EMI (2026-12-12)
Tests: **261 pytest passed** (+17: `test_delete_transaction.py` 7, EMI posting/refund-date 5, API 4, schema upgrade 1),
`npm run build` 0 errors, **91 vitest**. Desktop + 375 px smoke test on the previous (old-schema) smoke DB: live
upgrade + catch-up, refund-blocked delete, refund delete, EMI delete (balances dropped by exactly the plan), API 422
for an early refund, schedule expand, no horizontal overflow.
- **Delete a transaction** (`pipeline.delete_transaction`, `DELETE /users/{id}/transactions/{txn_id}`): refused with
  409 while silver refunds point at the purchase (`DeleteRefused HAS_REFUNDS`; 404 NOT_FOUND). Otherwise every bronze
  copy of the row_hash is deleted + tombstoned in **new `ctl_deleted_transactions`** (one transaction,
  `bronze.remove_landed_rows`), then the pipeline rebuilds silver/gold: EMI plan + all installments, ledger rows,
  cap headroom (later txns re-evaluated), cycles/balances. Failed rebuild -> rows + tombstone restored and the old state
  rebuilt, 500 with the run body. Tests assert the rebuilt silver/gold equal a fresh DB that never had the row
  (regular, capped, EMI). A tombstoned row met in a later file is quarantined `DELETED_BY_USER` (not a DQ warning).
  Inbox CSVs are left as uploaded (the tombstone, not the file, keeps the row out).
- **Refund dated before its purchase** is rejected: manual POST 422, CSV upload pre-validated 422 (same-file or recorded
  purchase; nothing stored), silver reject `REFUND_REF_BEFORE_PURCHASE` (counted by ORPHAN_REFUND, ERROR) for anything
  else in bronze; UI picker/import editor flag it too. Also fixed gold ordering: a same-day refund of a later-*posted*
  purchase was processed before it (no clawback); the refund now sorts after its purchase on both date keys.
- **Time-aware EMI**: `silver_emi_schedules` keeps the full schedule + `posts_on` (cycle start; installment 1 = the
  purchase's posting date) + `is_posted` (`posts_on <= as_of`); its FK to `silver_billing_cycles` is gone, and billing
  cycles cover transactions + posted installments only (no future cycles). Status/gold/DQ count posted installments
  only. **New `silver_emi_plans`** (OPEN while posted < tenure, CLOSED at tenure/tenure; posted_paise, remaining
  principal, next_cycle/next_posts_on). `refresh_cycle_status` does not re-post (needs `build_silver`).
- **Schema upgrade**: `init_schema` detects the old FK (`stale_derived_tables`), empties every user's derived tables
  (`silver.clear_derived`, tiered), drops + recreates `silver_emi_schedules`; data is rebuilt by the next run.
  **`POST /users/{id}/pipeline/catch-up`** re-runs as of today when silver's as-of date is older (or missing) and the
  inbox has files; the web app calls it on load, so new cycles/installments appear without a write.
- New reads: `/silver/transactions` adds `emi_id`, `emi_status`, `emi_installments_posted`, `refund_count`;
  `GET /silver/emi-plans`; `/silver/emi-schedules?txn_id=` used by the UI.
- **Web**: "Transaction history" = every transaction, 25 per page + Show more, card filter, ⋮ Delete… on each row with a
  confirm describing what goes (a purchase with refunds explains to delete them first). EMI rows show `EMI <n>m` +
  OPEN/CLOSED + posted count; "Schedule ▸" loads the schedule on demand (posted vs upcoming with post dates).
  Overview's EMI table shows Posted/Upcoming.
- Gap: silver-*rejected* rows (e.g. a legacy early refund) are not in the history, so they cannot be deleted from the
  UI and keep DQ_FAILED until removed (pre-existing for unresolved refunds).

## Stage 3A UX & backend cleanup — Phase 3: Transactions page (2026-12-12)
Tests: **244 pytest passed** (+2 API), `npm run build` 0 errors, **90 vitest** (+47 `csvImport.test.ts`). Desktop +
375 px smoke test on a temp DB (fee note, merchant combobox, refund picker, EMI tenures incl. after a Setup change,
EMI purchase, statement import with preamble/Debit-Credit/flagged rows; no horizontal overflow at 375 px).
- **New read routes (no schema change)**: `GET /users/{id}/silver/transactions` (`card_id`, `txn_type`, newest first)
  and `GET /users/{id}/merchants` (history merchants + active mappings: `name`, `category`, `entry_text`, `uses`,
  `source`). `entry_text` = the latest raw text seen, or the mapping's own pattern, so submitting it makes silver resolve
  the same merchant/category (tested).
- **Transactions page**: removed Posted date, Custom txn ref, As-of date, the Pipeline re-run block and the raw
  file/row-count tables (writes still trigger the run; outcome via toast). Type = Purchase / Refund / Card fee; a Card
  fee note (0% rewards) shows only for Card fee. Merchant = searchable combobox (`ui.combobox`, ARIA, click/keyboard,
  no hover) with free text. Refund shows **Original purchase** picker (recent purchases on the card with a
  `source_txn_ref`, **only those dated on/before the refund**: gold processes by date, so an earlier-dated refund is an
  orphan -> ORPHAN_REFUND DQ_FAILED; seen in smoke test before the filter). EMI tenures load fresh from `GET /cards/{id}`
  on toggle/card change. New Recent transactions list (10, Show more).
- **Import CSV** = highlighted secondary button opening an inline panel. `web/src/csvImport.ts` (pure): header aliases
  (Date/Txn Date/Narration/Debit/Credit/Dr-Cr…), preamble skip, DD/MM + named-month dates, Dr/Cr/minus/brackets
  amounts (string -> paise via money.ts), debit -> PURCHASE (fee text -> FEE), payment-like credit -> PAYMENT, other
  credits flagged. Only unrecognised columns and invalid rows are shown for editing (date, amount, type incl. Refund
  with picker, skip); ready rows go straight through. Output = engine-format CSV, deterministic, rows without a ref get
  `csv-<FNV-1a of row+occurrence>` (re-import is de-duplicated; imported purchases are refundable). An untouched
  engine-format file is uploaded byte-for-byte.
- Not done: no server-side guard rejecting a refund dated before its purchase (UI prevents it; API/CSV still accept it
  and the run ends DQ_FAILED). No DOM/component tests for the page (vitest has no DOM env).

## Stage 3A UX & backend cleanup — Phase 1 (2026-12-11)
Tests: **237 pytest passed** (was 196; +41: clamping/property cases for start days 29-31, auto rule rank, fee
zero-reward, no manual PAYMENT, API day-31 card). `npm run build` 0 errors, **43 vitest** passed. Desktop smoke test
on a temp DB: register -> Add profile -> switch via menu -> day-31 card (cycle 2025-02-28..2025-03-30) -> WARN run
(no banner, footer "System Health · 1 warning") -> System Health page -> rule created without priority.
- **cycle_start_day 1-31** (`CardSpec`, DDL CHECK). `silver.cycle_start_date` clamps the start to the month's last day
  per month (31 -> Feb 28/29, Apr 30, back to the 31st in 31-day months); end = day before the next clamped start.
  Older DB files with the stale `BETWEEN 1 AND 28` CHECK are **upgraded automatically by `init_schema`**
  (`stale_checks` reads `duckdb_constraints()`; `rebuild_schema` copies every DDL table to temp, drops child-first,
  recreates from `sql/`, refills parent-first by column name, all in one transaction; `tests/test_schema_upgrade.py`).
  Verified on a copy of the old warehouse file (all rows kept). `data/warehouse/cc_engine.duckdb` was then deleted and
  recreated blank on 2026-12-12; cards with day 29/30/31 registered via the API (verification profile removed after).
  The old `data/inbox/u_*` CSVs belong to profiles that no longer exist. The `duckdb.ConstraintException` -> 422
  handler stays as a safety net.
- **Repayment removed from manual entry**: `POST /transactions` accepts `PURCHASE | REFUND | FEE` only; PAYMENT rows
  are written only by `POST /cards/{card}/payments` and the clear-cycle route (internal `_PaymentTxn`). CSV statement
  uploads still accept PAYMENT rows (bank exports contain repayments).
- **Card Fee = 0 rewards**: gold only accrues on PURCHASE (`EARNING_TXN_TYPES`) and claws back on REFUND; FEE/PAYMENT
  never reach rule matching (no ledger row, no cap headroom used). Behaviour was already so; now explicit + tested.
- **Rule precedence auto-assigned**: `models.rule_rank(match_type, is_excluded)`: excl. MERCHANT 10 < excl. CATEGORY 20
  < MERCHANT 30 < CATEGORY 40 < DEFAULT 100 (an excluded DEFAULT still ranks last). `RewardRuleSpec.priority` is
  optional and always overwritten with the rank (old clients/YAML may still send it); gold orders by the derived rank
  then rule_id; `init_schema` re-ranks stored rows in place (verified on a copy of the live DB). Lint
  `DEFAULT_NOT_LAST` removed (impossible now). Note: an excluded CATEGORY now beats a positive MERCHANT rule.
- **Web shell**: nav = Overview / Transactions / Rewards / Setup only; `+ User` and `Forget` removed from the top bar;
  `<name> ▾` click menu (no hover) lists profiles to switch, **Add profile** (register / reconnect) and "Remove <name>
  from this device"; toast `Welcome <name>` (no user id) on register / switch / reconnect; yellow WARN banner removed
  (red FAILED / DQ_FAILED banners kept); footer **System Health** link (`#/health`, old `#/dq` still works) with a
  muted warning count. Rule form has no priority input (rules listed in applied order); card form hint says 1-31;
  manual txn types are Purchase / Refund / Card fee. All `title=` tooltips removed.
- **Follow-up cleanup**: the reconnect-by-`user_id` form is gone (onboarding screen and Add profile dialog); the
  onboarding profile list shows names only. The Setup page no longer shows Merchant mappings (section + `+ Add mapping`);
  the `/merchant-map` API routes, the `api.ts` client methods and pipeline mapping logic are unchanged. With no
  reconnect UI, "Remove <name> from this device" now warns that the profile cannot be re-added from the app.

## Fix 5A — profile-name uniqueness (2026-12-14)
- Key = `models.profile_name_key(name) = name.strip().casefold()`. **Schema**: new `user_name_keys(name_key PK,
  user_id UNIQUE FK users)` (separate table so a rename never updates an indexed `users` column). `register_user`
  stores the trimmed name, raises `ProfileNameTaken`; new `rename_user`. API: `POST /users` and new
  `PUT /users/{id}` answer 409 `{code: PROFILE_NAME_TAKEN, message, existing: {user_id, display_name}}`.
- `dedupe_profiles(con, apply=)` (run by `init_schema` on every open): per collision group removes only profiles
  owning no row in any user-scoped table; profiles with data are all kept, the later ones renamed "<name> (2)";
  untrimmed names trimmed; backfills keys. Live DB had 1 profile, no duplicates (backup in scratchpad before upgrade).
- Web: `src/profiles.ts` (key mirror, dedupe, 409 parsing, inline warning); Add-profile form blocks local duplicates
  before any request and shows the server's 409 the same way, with "Use <name>" to switch; `users.add` replaces
  same-name entries; `verifyUsers` dedupes (active wins). Tests: `tests/test_profiles.py` (12), `web/src/profiles.test.ts`.
  Headless-Edge check at 375x812 and 1280x800: no horizontal overflow, menu inside viewport, warning + switching OK.

## Stage 3A (`web/`)
Run: `cd web; npm install; npm run dev` (http://127.0.0.1:5173, strict port: the API's CORS allows only
`localhost:5173`/`127.0.0.1:5173`) with `uvicorn cc_engine.api:app` on :8000 (override with `VITE_API_BASE`).
Checks: `npm run build` (= `tsc --noEmit && vite build`, 0 errors), `npm test` -> **43 vitest tests** (money parsing/format).
Backend suite untouched: 196 pytest (not re-run this step; no `src/`/`sql/` changes).
- `src/money.ts`: ₹/% text -> integer paise/bps by string/BigInt digit handling only (no floats; max 2 decimals;
  rate <= 100%), Indian-grouped `formatPaise`. `src/api.ts`: typed client + `describeError` (404/409/413/422/503/500).
  Strips server-added `user_id` from PUT/POST bodies (models are `extra=forbid`; this was a real bug caught in smoke test).
- Users: local registry in `localStorage` (the API has no list-users route); verified via `GET /users/{id}` on load.
  Register, switch, forget-on-device, reconnect by id. Theme toggle persisted (`cc.theme`).
- Tabs: Overview (cycle summary per card, mark-cleared, EMI schedules), Transactions (manual entry incl. refund/EMI,
  payment, CSV upload, manual pipeline re-run), Rewards (cap usage, filterable ledger with per-row breakdown),
  Setup (cards / reward rules incl. caps + cap_group + min txn + excluded / merchant mappings: create, edit via PUT,
  activate/deactivate, delete with soft-delete explanation), Data quality (latest run checks).
- `dq_failed` / FAILED runs show a persistent red banner with failing checks on every tab; Gold tables stay visible.
- Smoke-tested against a live API on a temp DB (register -> card -> capped rule -> mapping -> txns incl. EMI and refund ->
  clear cycle -> deactivate/reactivate -> 409 card-with-rules, 409 purchase-on-inactive, 422 bad MCC, rule soft-delete).
- Not verified end-to-end: DQ_FAILED banner and 503 DB-lock toast (code paths only). No frontend component tests beyond money.
- No service worker, manifest, offline cache or Android work (3B boundary respected).

## Tests
`.\.venv\Scripts\python -m pytest -v` -> **196 passed** (154 Phase 1 + 42 API; ~70 s; Python 3.13, duckdb 2.0.1,
pydantic 2.14, fastapi 0.166, pytest 9.2; deps in a gitignored `.venv`:
`python -m venv .venv; .\.venv\Scripts\python -m pip install -e .`).
- `test_api.py` (42, incl. 12 hardening tests: env/override DB path on a tmp file, 12-thread concurrent run, rollback,
  FK update/delete/deactivate before and after ingestion): registration, CORS, card/rule/mapping CRUD + strict int paise/bps (floats, numeric strings,
  bools -> 422), per-user isolation, manual txn / refund / EMI / payment, CSV upload idempotency + bad-CSV handling,
  DQ_FAILED still serves gold with `dq_failed: true`, clear-cycle, config edit -> rebuild, fixtures loadable via API.
- `test_cycle_mapper.py` (58): strict-label fixture load + header claims; cycle boundaries; exhaustive properties.
- `test_bronze.py` (39): parsers, landing, idempotency, quarantine codes, negative-amount refunds, scoping.
- `test_silver.py` (8): dedup/determinism, merchant+MCC, rejects, refund links, cycle status walk, FIFO credit.
- `test_refunds_and_emi.py` (15): EMI amortization invariants + DB schedules.
- `test_rewards_and_caps.py` (17): rule precedence (priority -> specificity -> min_txn fall-through), 0 bps
  fallback, all 4 cards (SLICE exclusions + CYCLE cap; FLIPKART/MYNTRA pooled QUARTER cap with FOOD separate and
  calendar-quarter vs billing-cycle; AURORA POINTS, min gate, MONTH + YEAR caps; NOVA CYCLE-not-month reset +
  QUARTER), user-created ROLLING_90D rule sliding window, proportional/partial/over-refund clawbacks, headroom
  restore without retro re-grant, PARTIAL_CAP clawback, negative-amount reversal, cross-cycle refund on a
  CLEARED cycle leaves history intact, EMI billing in the summary, settlement sync, deterministic rebuild.
- `test_pipeline_idempotency.py` (17): full 4-card run SUCCESS, same-input re-run changes only run_id, overlapping
  export adds nothing, incremental == one-shot rebuild, user isolation, DQ gates (orphan refund, duplicate source
  ref, unmapped-rate WARN + threshold, quarantine WARN, tampered statement / over-cap / oversized clawback),
  FAILED run on exception, unregistered user, changed config refused, blank-slate `config/`, CLI exit codes.

## Schema / API changes this step
- `cfg_reward_rules.cap_window_type` (+ models, lint word "rolling"): added **`ROLLING_90D`** (90 days ending on
  txn_date, inclusive). Window names kept as-is; mapping to the names used in the request:
  `CYCLE` = BILLING_CYCLE, `QUARTER` = CALENDAR_QUARTER, `YEAR` = ANNUAL (calendar year), `MONTH` = calendar month.
- `ctl_pipeline_runs.status`: `RUNNING | SUCCESS | WARN | DQ_FAILED | FAILED`. `ctl_dq_results` removed ->
  **`gold_dq_results`** (per run/check: layer, severity, passed, checked/failed rows, metric/threshold bps, detail).
- `gold_reward_ledger` redesigned: `entry_type ACCRUAL | CLAWBACK`, `match_type` (incl. `NONE`, nullable
  `rule_id`), `signed_reward_paise/units`, `cap_window_type`, `cap_amount_paise`, `cap_headroom_before_paise`,
  `ref_txn_id`, `ref_billing_cycle`, `clawback_on_cleared_cycle`. cap_status adds **`PARTIAL_CAP`** (APPLIED is the
  "uncapped/full" status per CLAUDE.md rule 3, which was updated to list PARTIAL_CAP).
- `gold_cap_usage`: accrued / clawed_back / used / remaining per bucket window (rolling: one row per accrual date).
- `gold_cycle_summary`: + `cycle_status`, `net_spend_paise`, reward columns (earned / clawed back / net /
  cleared-cycle clawback / net units, informational only), CHECKs for the balance formula. `gold_reward_summary`
  dropped (folded into the cycle summary).
- Bronze: a leading `-` is accepted on REFUND rows and on PURCHASE rows with `ref_txn_id` (normalized to REFUND).
- `config_loader.import_config`: idempotent YAML import (new ids inserted, identical skipped, changed refused).
- `pipeline.py` CLI: `--user-id` is required (CLAUDE.md command updated).

## Decisions to review
Earlier (bronze/silver): row_hash includes occurrence-in-file; structural vs referential rejects; cycle anchor =
posted_date else txn_date; EMI installment 1 in the purchase cycle with the whole fee; FIFO cycle status; tiered
rebuild for the DuckDB FK limitation. New in gold/dq/pipeline:
1. **Rewards on EMI purchases** are earned once on the principal at purchase time (no config flag exists to exclude
   EMI conversions; add one if a card needs it).
2. **Rounding**: raw reward and points are floored per transaction; clawbacks are floored on the cumulative refunded
   amount, so a full refund always claws back exactly what was granted; refunds beyond the purchase claw back 0.
3. **min_txn_paise** gates a rule out and falls through to the next rule (e.g. DEFAULT), rather than earning 0.
4. **Window dates**: CYCLE uses the silver billing_cycle; MONTH/QUARTER/YEAR/ROLLING_90D use txn_date.
5. **Clawbacks** are booked in the refund's cycle; restored headroom helps only later transactions (no retroactive
   re-grant). `clawback_on_cleared_cycle` = original cycle CLEARED (as of the run's as_of) and refund in a later cycle.
6. **DQ gates do not roll back**: on an ERROR failure gold stays written and the run is DQ_FAILED (CLI exit 2);
   Phase 2 should decide whether to serve gold from a DQ_FAILED run.
7. `refresh_cycle_status` (silver) changes `is_settled`; gold `settlement_status` follows only after `build_gold`.

## Phase 2 API (`src/cc_engine/api.py`; `uvicorn cc_engine.api:app`, DB `$CC_ENGINE_DB`, inbox `$CC_ENGINE_INBOX`)
No schema changes. New deps: `python-multipart` (upload), `httpx` (TestClient). `create_app(db_path, sql_dir, inbox_dir)`
is the factory; one DuckDB connection serialised by a lock. CORS: `http://localhost:5173`, `http://127.0.0.1:5173`.
All routes are under `/users/{user_id}` (404 for unknown user):
- `POST /users`, `GET /users/{id}`; id generated (`u_<hex>`) when omitted; duplicate -> 409.
- CRUD (`POST` create, `GET` list/one, `PUT` full replace, `DELETE`) on `/cards`, `/reward-rules`, `/merchant-map`.
  Deactivate = `PUT` with `is_active=false` (rules, mappings; cards have no flag). Each write validates the *whole*
  resulting `UserConfig` (422), returns `{card|rule|mapping, lint_warnings, pipeline}`. Deleting a card with rules -> 409.
- `POST /transactions` (single entry, auto `txn_ref` `api-<hex>` if omitted), `POST /ingest/csv` (multipart `file`,
  optional form `as_of`), `POST /pipeline/run`, `GET /runs/latest`, `POST /cards/{card}/payments`,
  `POST /cycles/{card}/{YYYY-MM}/clear`. Run response: `status`, `dq_results` (gold_dq_results rows), ingest/silver/gold
  counts; HTTP 200 for SUCCESS/WARN/DQ_FAILED, **500 with the same body for FAILED**.
- Reads (envelope `{run, dq_failed, failing_checks, warnings, count, data}`, `limit`/`offset`): `/gold/cycle-summary`,
  `/gold/reward-ledger`, `/gold/cap-usage`, `/silver/emi-schedules`, `/silver/cycle-status`, `/gold/dq-results`.

## Phase 2 design decisions to review
1. **Inbox**: uploads and manual entries are stored as CSVs in `data/inbox/<user_id>/` (gitignored); every run
   re-ingests the whole inbox (file-hash dedup => idempotent). A CSV that fails header/UTF-8 validation is rejected
   with 422 before being stored; a stored file whose run FAILED is deleted again.
2. **Config edits (FK-safe, hardened)**: plain columns are updated in place and derived data is NOT cleared (it is stale
   until the rebuild, which runs automatically if the inbox has files; `?rebuild=false` skips it). DuckDB runs an UPDATE
   of an FK column or LIST column as delete+insert, so only two cases detach children (separate transactions, never
   same-transaction): `PUT` card with changed `emi.allowed_tenures_months` (derived cleared, the card's rules removed
   and restored in `finally`) and `PUT` rule with a changed `card_id` (derived cleared first).
   `DELETE` card/rule is **soft** when history references it: card = any bronze/silver/gold row for it; rule = any
   `gold_reward_ledger` row. Response `{deleted, deactivated, action: "deleted"|"deactivated", pipeline}`. Unreferenced
   ones are hard-deleted child-first (card with rules -> 409; its derived rows purged tier by tier). Mappings have no
   FKs (plain update/delete).
   **Schema change**: `cfg_cards.is_active BOOLEAN NOT NULL DEFAULT TRUE` (+ `CardSpec.is_active`; `init_schema` adds the
   column to older DBs with `ALTER ... IF NOT EXISTS`). A deactivated card keeps its history and still builds silver/gold;
   the API refuses new PURCHASEs on it (409) but accepts payments/refunds/fees; `PUT is_active=true` reactivates.
   Deactivating a rule changes gold on rebuild (inactive rules are ignored), as the pipeline always did.
2b. **Concurrency**: one connection per app behind `Store.session()` (`threading.Lock`, rollback on error); upload and all
   routes are sync (thread pool). DB path: `create_app(db_path)` > `$CC_ENGINE_DB` > `data/warehouse/cc_engine.duckdb`;
   `get_store` dependency is overridable; a DB file locked by another process (e.g. the CLI) -> HTTP 503.
3. **Payments / "mark CLEARED"** are modelled as `PAYMENT` transactions (no direct status write; silver status stays
   derived). `clear` pays everything outstanding on the card up to and including that cycle (payments apply
   oldest-first), 409 if the cycle is OPEN. Gold books a payment in the cycle of its own date, so the paid cycle's
   `cycle_status` flips to CLEARED while its `closing_balance_paise` is settled in the payment's cycle.
4. **DQ_FAILED reads** return the data plus `dq_failed: true` + `failing_checks` (ERROR) and `warnings` (WARN).
   A FAILED latest run is visible via `run.status` / `run.error_message`; the data then is whatever the last
   successful rebuild left (possibly empty).

## Phase plan
- Phase 1: **done**. Phase 2: **done**. Stage 3A: **done, awaiting user confirmation**.
- **Stage 3A (default Phase 3 target):** plain responsive web app in `web/` with light/dark toggle and progressive
  disclosure; zero service workers, zero web app manifests, zero Android emulator tasks; every flow tested on desktop.
- **Stage 3B (deferred, BLOCKED):** PWA layer (service worker, manifest, offline/install), Vercel device deploy,
  Android emulator testing. Starts only after the user confirms 3A is complete AND explicitly says go for 3B.
- `web/` has no PWA artefacts.

## Next task
**Not chosen yet**: PR B to PR G and the `DICT_FSST` fix for slow cleanups (see PR G) are done.

Still open from Stage 3A: user review of the Stage 3A cleanup (Phase 1 shell/rules + Phase 3 Transactions page, delete + time-aware EMI,
Phase 4 Overview + settlement/credit) on desktop incl. a 375 px re-check of the credit notes; decide whether the open cycle should show a payment badge; decide whether rejected rows (System Health) should get a delete action. 3B still needs the user's explicit
go-ahead.
