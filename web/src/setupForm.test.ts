/// <reference types="vite/client" />
// The two forms of Setup: a box is refused exactly when the form refused its value before, what is sent has not changed, and
// what is said comes at the right moment and fits on one line. No DOM here: the page is read as text where it matters.
import { describe, expect, it, vi } from "vitest";
import { displayCase, ruleTargetOptions, targetText } from "./combo";
import { mccDraft, ruleMcc, toggleMultiple } from "./mcc";
import { bpsToInput, ParseError, parsePercentToBps, parseRupeesToPaise, parseWholeNumber } from "./money";
import pageSrc from "./pages/setup.ts?raw";
import { RULE_NAME_POOL } from "./ruleNames";
import {
  BASE_RULE_NAME, cardBody, type CardBox, cardNotes, cardProblems, type CardValues, cardValues, createAttempt, createTyping, DAY_MAX, DUE_MAX, emiLine, exampleFor, EXCLUDE_BY, FEE_KINDS, firstToFix, isChanged, isSaid,
  mccProblem, NAME_MAX, type Note, type Problem, RULE_KINDS, ruleBody, type RuleBox, type RuleContext, ruleNotes, ruleProblems, type RuleValues, ruleValues, saveState, SETTLE_MS, START_NOTE,
  slugId, targetOf, tenuresProblem, WINDOWS,
} from "./setupForm";
import type { Card, KnownMerchant, Rule } from "./types";

const card = (o: Partial<Card> = {}): Card => ({
  card_id: "first", display_name: "First Card", issuer: "Some Bank", network: "VISA", currency: "INR", cycle_start_day: 12, due_days_after_cycle_end: 18, reward_unit: "POINTS",
  unit_value_paise_num: 25, unit_value_paise_den: 1, emi: { processing_fee_bps: 100, processing_fee_min_paise: 9900, processing_fee_flat_paise: 0, interest_rate_bps_annual: 1550, allowed_tenures_months: [3, 6] },
  is_active: true, credit_limit_paise: 12_345_678, user_id: "u1", ...o,
});
const rule = (o: Partial<Rule> = {}): Rule => ({
  rule_id: "r1", card_id: "first", rule_name: "Myntra offer", match_type: "MERCHANT", match_value: "MYNTRA", priority: 30, reward_rate_bps: 750, is_excluded: false, min_txn_paise: 0,
  is_capped: false, cap_amount_paise: null, cap_window_type: "NONE", cap_group: null, is_active: true, mcc_code: null, user_id: "u1", ...o,
});
const CARD = cardValues(null), NEW_CARD: CardValues = { ...CARD, display_name: "New Card" };
const NEW_RULE: RuleValues = { ...ruleValues(null, [card()]), rule_name: "New rule", match_value: "Somewhere", rate: "2" };
const at = <K extends string>(problems: Partial<Record<K, Problem>>, key: K): string | null => problems[key]?.text ?? null;

// --- the form as it was, for comparison: it refused by throwing, on Save --------------------------------------------------
const before = {
  card(v: CardValues, existing: Card | null, cards: Card[]): Card {
    const nonEmpty = (s: string) => s.trim() !== "", day = parseWholeNumber(v.cycle_start_day, "Day"), due = parseWholeNumber(v.due_days, "Due days");
    if (day < 1 || day > 31 || due > 60) throw new ParseError("range");
    const tenures = [...new Set(v.tenures.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean).map((s) => parseWholeNumber(s, "Tenure")))].sort((a, b) => a - b);
    if (tenures.some((t) => t < 1 || t > 120)) throw new ParseError("tenure");
    const flat = v.fee_kind === "FLAT" && nonEmpty(v.fee_flat) ? parseRupeesToPaise(v.fee_flat) : 0, bps = v.fee_kind === "PERCENT" && nonEmpty(v.fee_pct) ? parsePercentToBps(v.fee_pct) : 0;
    const min = v.fee_kind === "PERCENT" && nonEmpty(v.fee_min) ? parseRupeesToPaise(v.fee_min) : 0;
    if ((v.fee_kind === "FLAT" && !flat) || (v.fee_kind === "PERCENT" && !bps)) throw new ParseError("fee");
    const limit = nonEmpty(v.credit_limit) ? parseRupeesToPaise(v.credit_limit) : null;
    if (limit === 0) throw new ParseError("limit");
    return {
      ...(existing ?? { issuer: "Unspecified", network: null, currency: "INR", reward_unit: "CASHBACK" as const, unit_value_paise_num: 1, unit_value_paise_den: 1 }),
      card_id: existing ? existing.card_id : slugId(v.display_name.trim(), cards.map((x) => x.card_id), "card"), display_name: v.display_name.trim(), cycle_start_day: day, due_days_after_cycle_end: due,
      emi: { processing_fee_flat_paise: flat, processing_fee_bps: bps, processing_fee_min_paise: min, interest_rate_bps_annual: nonEmpty(v.interest_pct) ? parsePercentToBps(v.interest_pct) : 0, allowed_tenures_months: tenures },
      is_active: existing ? v.is_active : true, credit_limit_paise: limit,
    };
  },
  rule(v: RuleValues, existing: Rule | null, rules: Rule[]): Rule {
    const excluded = v.kind === "EXCLUDED", type = targetOf(v), value = v.match_value.trim();
    if (type !== "DEFAULT" && !value) throw new ParseError("name");
    const capped = !excluded && v.is_capped, name = v.rule_name.trim(), id = existing ? existing.rule_id : slugId(name, rules.map((x) => x.rule_id), "rule", `${v.card_id}-`);
    const body: Rule = {
      rule_id: id, card_id: v.card_id, rule_name: name, match_type: type, match_value: type === "DEFAULT" ? null : value, reward_rate_bps: excluded ? 0 : parsePercentToBps(v.rate), is_excluded: excluded,
      min_txn_paise: v.min_txn.trim() ? parseRupeesToPaise(v.min_txn) : 0, is_capped: capped, cap_amount_paise: capped ? parseRupeesToPaise(v.cap_amount) : null, cap_window_type: capped ? v.cap_window : "NONE",
      cap_group: capped ? (existing?.cap_group ?? id) : null, is_active: existing ? v.is_active : true, mcc_code: ruleMcc(type, v.mcc, v.mcc_multiple),
    };
    if (capped && !body.cap_amount_paise) throw new ParseError("cap");
    return body;
  },
};
/** What a function returns, or "refused" when it throws the parsers' error. */
const outcome = (run: () => unknown): unknown => { try { return run(); } catch (e) { if (e instanceof ParseError) return "refused"; throw e; } };

const NUMBERS = ["", " ", "0", "00", "0.0", "1", "007", "1.5", "1.", ".5", ".", "1.555", "20", " 20 ", "31", "32", "60", "61", "100", "100.01", "101", "120", "121", "1,234.50", "₹1,234", "Rs. 500", "rs500", "INR 7", "₹", "5%", "5 %", "1,5", "1 000",
  "-1", "+3", "1e3", "abc", "2 lakh", "12abc", "½", "٣", "9007199254740991", "90071992547409.92", "99999999999999999999", "0x10", "1..2", "3/6"];
const LISTS = ["", " ", "3", "3, 6, 9, 12", "3 6 9", "12,3,,3", "3, 6,", "0", "3, 0", "121", "120", "3.5", "3, x", "3;6", "03", "1e1", "٣", ",", "3\t6\n9", "99999999999999999999"];
const CODES = ["", " ", "5411", " 5411 ", "541", "54112", "54a1", "5311, 5411", "5311,5411,5311", "5311, 54", "54, 5311", "5311 5411", "5311; 5411", ",", "5311,", "abcd", "٥٤١١"];

describe("what is refused", () => {
  it.each(["cycle_start_day", "due_days", "credit_limit", "interest_pct"] as const)("%s: exactly what the form refused before", (box) => {
    for (const text of NUMBERS) { const v = { ...NEW_CARD, [box]: text }; expect(at(cardProblems(v), box) !== null, `“${text}”`).toBe(outcome(() => before.card(v, null, [])) === "refused"); }
  });
  it("the fee, its minimum and the tenures too, and only for the kind that is picked", () => {
    for (const [fee_kind] of FEE_KINDS) for (const text of NUMBERS) for (const box of ["fee_flat", "fee_pct", "fee_min"] as const) {
      const v = { ...NEW_CARD, fee_kind, fee_flat: "499", fee_pct: "1", [box]: text }; expect(at(cardProblems(v), box) !== null, `${fee_kind} ${box} “${text}”`).toBe(outcome(() => before.card(v, null, [])) === "refused");
    }
    for (const tenures of LISTS) { const v = { ...NEW_CARD, tenures }; expect(tenuresProblem(tenures) !== null, `“${tenures}”`).toBe(outcome(() => before.card(v, null, [])) === "refused"); }
  });
  it("a rule's rate, minimum, cap and MCC, in every kind of rule", () => {
    for (const [kind] of RULE_KINDS) for (const [excl_by] of EXCLUDE_BY) for (const is_capped of [true, false]) {
      const base: RuleValues = { ...NEW_RULE, kind, excl_by, is_capped, cap_amount: "1000" };
      for (const box of ["rate", "min_txn", "cap_amount"] as const) for (const text of NUMBERS) { const v = { ...base, [box]: text }; expect(at(ruleProblems(v, []), box) !== null, `${kind} ${box} “${text}”`).toBe(outcome(() => before.rule(v, null, [])) === "refused"); }
    }
    for (const mcc_multiple of [true, false]) for (const mcc of CODES) { const v = { ...NEW_RULE, mcc, mcc_multiple }; expect(mccProblem(mcc, mcc_multiple) !== null, `${mcc_multiple} “${mcc}”`).toBe(outcome(() => before.rule(v, null, [])) === "refused"); }
  });
  it("a name that is missing or longer than the server takes; one that is pasted is not cut", () => {
    for (const [text, says] of [["", "Give the card a name"], ["  ", "Give the card a name"], ["x".repeat(NAME_MAX), null], [` ${"x".repeat(NAME_MAX)} `, null], ["x".repeat(134), "At most 120 characters (now 134)"], ["💳".repeat(NAME_MAX), null]] as const) expect(at(cardProblems({ ...NEW_CARD, display_name: text }), "display_name"), text.slice(0, 9)).toBe(says);
    expect(at(ruleProblems({ ...NEW_RULE, rule_name: "" }, []), "rule_name")).toBe("Give the rule a name");
    expect(at(ruleProblems({ ...NEW_RULE, match_value: "y".repeat(121) }, []), "match_value")).toBe("At most 120 characters (now 121)");
    expect(pageSrc).not.toContain("maxLength");
  });
  it("a second active rule for the same name on the same card, which the server refuses", () => {
    const rules = [rule(), rule({ rule_id: "base", match_type: "DEFAULT", match_value: null }), rule({ rule_id: "off", match_value: "SWIGGY", is_active: false }), rule({ rule_id: "wide", match_value: "BIG  BAZAAR" })];
    const name = (o: Partial<RuleValues>, id?: string) => { const p = ruleProblems({ ...NEW_RULE, ...o }, rules, id); return at(p, "match_value") ?? at(p, "kind") ?? at(p, "excl_by"); };
    expect([name({ match_value: " myntra " }), name({ match_value: "Myntra", card_id: "other" }), name({ match_value: "Myntra", kind: "CATEGORY" }), name({ match_value: "Swiggy" }), name({ match_value: "Big Bazaar" }), name({ match_value: "big  bazaar" })])
      .toEqual(["This card already has an active rule for it", null, null, null, null, "This card already has an active rule for it"]);
    expect([name({ match_value: "Myntra" }, "r1"), name({ match_value: "Myntra", is_active: false }, "x")]).toEqual([null, null]); // itself, and one that is switched off
    expect([name({ kind: "DEFAULT" }), name({ kind: "EXCLUDED", excl_by: "DEFAULT" }), name({ kind: "DEFAULT" }, "base")]).toEqual(["This card already has a base rule", "This card already has a base rule", null]);
  });
});

describe("when it is said", () => {
  const says = (box: CardBox, text: string, left = false) => { const p = cardProblems({ ...NEW_CARD, [box]: text })[box]; return isSaid(p, left) ? p!.text : null; };
  it("at once when typing on cannot make it right, else once the box is left", () => {
    expect([says("cycle_start_day", "32"), says("cycle_start_day", "2o"), says("due_days", "61"), says("credit_limit", "12.345"), says("credit_limit", "2 l"), says("tenures", "3, 6, abc")])
      .toEqual([`Enter a day from 1 to ${DAY_MAX}`, "Digits only, e.g. 20", `Enter 0 to ${DUE_MAX} days`, "At most 2 decimal places", "Numbers only, e.g. 200000", "“abc” is not a number of months"]);
    for (const [box, text] of [["cycle_start_day", ""], ["cycle_start_day", "0"], ["credit_limit", "0"], ["credit_limit", "₹"], ["credit_limit", "."], ["display_name", ""], ["tenures", "3, 0"]] as const) expect([says(box, text), says(box, text, true) !== null], `${box} “${text}”`).toEqual([null, true]);
  });
  it("an MCC on its way is not wrong yet; one that is too long, or a list without the tick, is", () => {
    const now = (text: string, multiple = false) => mccProblem(text, multiple)?.now ?? null;
    expect([now("54"), now("5411"), now("54112"), now("54a"), now("5311,"), now("5311, 54", true), now("54, 5311", true), now("5311, 54x", true)]).toEqual([false, null, true, true, true, false, true, true]);
    expect(mccProblem("5311 5411", true)!.text).toBe("Put commas between the codes");
  });
  it("Save is off while anything is missing or wrong, and says which; an unchanged edit can be saved, to recalculate", () => {
    const boxes = (...list: [string, Problem][]) => list.map(([label, problem]) => ({ label, problem })), need: Problem = { text: "", now: false, empty: true }, bad: Problem = { text: "", now: true, empty: false };
    expect(saveState(boxes(["Rule name", need], ["Merchant", need], ["Reward rate", need]), null)).toEqual({ ready: false, text: "Still needed: Rule name and 2 more", tone: "" });
    expect(saveState(boxes(["Rule name", need], ["MCC", bad], ["Reward rate", bad]), true)).toEqual({ ready: false, text: "To fix: MCC and Reward rate", tone: "late" }); // what is wrong before what is missing
    expect([saveState([], null), saveState([], true), saveState([], false)].map((s) => [s.ready, s.text])).toEqual([[true, "Ready to create"], [true, "Unsaved changes"], [true, "No changes yet. Saving recalculates."]]);
  });
  it("the line goes to the box it names first", () => {
    const go = (v: Partial<CardValues>) => { const p = cardProblems({ ...CARD, ...v }), keys = Object.keys(p) as CardBox[]; return [firstToFix(keys, (k) => p[k]), saveState(keys.map((k) => ({ label: k, problem: p[k]! })), null).text]; };
    expect([go({ due_days: "x", tenures: "abc" }), go({ due_days: "" }), go({ display_name: "Card" })]).toEqual([["due_days", "To fix: due_days and tenures"], ["display_name", "Still needed: display_name and due_days"], [undefined, "Ready to create"]]);
  });
  it("tells an edit from an untouched form, whatever the order of the stored fields", () => {
    const stored = card(), turned = { ...stored, emi: Object.fromEntries(Object.entries(stored.emi).reverse()) } as unknown as Card;
    expect(isChanged(cardBody(cardValues(stored), stored, [stored]), turned)).toBe(false);
    expect(isChanged(cardBody({ ...cardValues(stored), due_days: "19" }, stored, [stored]), stored)).toBe(true);
    const r = rule({ mcc_code: "5311, 5411", is_capped: true, cap_amount_paise: 50_000, cap_window_type: "MONTH", cap_group: "shared" });
    expect(isChanged(ruleBody(ruleValues(r, [card()]), r, [r], ruleTargetOptions("MERCHANT", [], [r])), r)).toBe(false);
    expect(isChanged(ruleBody({ ...ruleValues(r, [card()]), rate: "7.51" }, r, [r], []), r)).toBe(true);
  });
});

describe("a name, what is said of it and the line beside Save agree", () => {
  const card_ = (display_name: string, typing = false) => { const p = cardProblems({ ...CARD, display_name }); return saveState(Object.values(p).map((problem) => ({ label: "Display name", problem: problem! })), null, typing); };
  const rule_ = (rule_name: string, typing = false) => { const p = ruleProblems({ ...NEW_RULE, rule_name }, []); return saveState(Object.values(p).map((problem) => ({ label: "Rule name", problem: problem! })), null, typing); };

  it("an example is never seen beside “Give the … a name”, and is back once there is nothing to say", () => {
    const card = cardProblems(CARD).display_name!, name = ruleProblems({ ...NEW_RULE, rule_name: " " }, []).rule_name!;
    expect([card, name].map((p) => [p.text, exampleFor("e.g. HDFC Regalia", p)])).toEqual([["Give the card a name", ""], ["Give the rule a name", ""]]);
    expect(exampleFor("e.g. HDFC Regalia", null)).toBe("e.g. HDFC Regalia");
    expect(exampleFor("e.g. 200000", { text: "Numbers only", now: true, empty: false })).toBe("e.g. 200000"); // hidden by what is in the box anyway
  });
  it("a name that is there from the start has nothing said against it", () => {
    for (const name of ["First Card", BASE_RULE_NAME]) expect([cardProblems({ ...CARD, display_name: name }).display_name, ruleProblems({ ...NEW_RULE, rule_name: name }, []).rule_name]).toEqual([undefined, undefined]);
    expect([cardProblems(cardValues(card())), ruleProblems(ruleValues(rule(), [card()]), [rule()], "r1")]).toEqual([{}, {}]);
  });
  it("the first letters are not called ready, but can be saved; without a name it is never ready", () => {
    for (const state of [card_, rule_]) expect([state("F", true), state("F"), state("", true), state("")].map((s) => [s.ready, s.text.split(":")[0]])).toEqual([[true, "Typing…"], [true, "Ready to create"], [false, "Still needed"], [false, "Still needed"]]);
    expect([saveState([], true, true).text, saveState([], false, true).text]).toEqual(["Unsaved changes", "No changes yet. Saving recalculates."]); // of an edit that is true at every letter
  });
  it("a box is settled after a pause, or at once when it is left or something is picked", () => {
    vi.useFakeTimers();
    try {
      const settled = vi.fn(), typing = createTyping(settled, { set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>) });
      typing.typed(); vi.advanceTimersByTime(SETTLE_MS - 1); typing.typed(); vi.advanceTimersByTime(SETTLE_MS - 1);
      expect([typing.on(), settled.mock.calls.length]).toEqual([true, 0]); // every letter starts the wait again
      vi.advanceTimersByTime(1);
      expect([typing.on(), settled.mock.calls.length]).toEqual([false, 1]);
      typing.typed(); typing.settle(); vi.advanceTimersByTime(SETTLE_MS * 2);
      expect([typing.on(), settled.mock.calls.length]).toEqual([false, 2]); // and not once more by the clock
    } finally { vi.useRealTimers(); }
  });
  it("the page reads the boxes again wherever the focus goes and before the buttons, so a value filled in without an event counts (source text)", () => {
    expect(pageSrc).toContain('form.addEventListener("focusin", () => sync());');
    expect(pageSrc).toContain('form.querySelector(".setup-foot")!.addEventListener("pointerenter", () => sync());');
    const out = pageSrc.slice(pageSrc.indexOf('form.addEventListener("focusout"'), pageSrc.indexOf('form.addEventListener("focusin"'));
    expect(out).toContain("if (b) attempt.leave(b.key);\n      typing.settle();"); // also for a box that was left before
    expect(pageSrc).toMatch(/typing\.typed\(\);\n    \}, true\);\n    form\.addEventListener\("input", \(\) => sync\(\)\);/); // it is typing before anything looks
    expect(pageSrc).toContain("input.placeholder = exampleFor(example, problem);");
  });
});

describe("cancelled, then opened again", () => {
  /** What a form says of itself: the line, and the message under each box, as the page puts them together. */
  const says = <K extends string>(problems: Partial<Record<K, Problem>>, attempt: ReturnType<typeof createAttempt<K>>) => ({
    line: saveState((Object.keys(problems) as K[]).map((k) => ({ label: k, problem: problems[k]! })), null, false, attempt.begun()).text,
    messages: (Object.keys(problems) as K[]).filter((k) => isSaid(problems[k], attempt.hasLeft(k))).map((k) => problems[k]!.text),
  });
  const FRESH = { line: START_NOTE, messages: [] };
  const NEW: [string, () => Partial<Record<string, Problem>>, () => Partial<Record<string, Problem>>, string[]][] = [
    ["+ Add card", () => cardProblems(CARD), () => cardProblems({ ...CARD, due_days: "" }), ["Give the card a name", "Enter 0 to 60 days"]],
    ["+ Add rule", () => ruleProblems(ruleValues(null, [card()]), []), () => ruleProblems(ruleValues(null, [card()]), []), ["Give the rule a name", "Choose or type a merchant", "Enter a rate, e.g. 1.5"]],
  ];

  it.each(NEW)("%s: nothing is asked for or marked, whatever the time before had left behind", (_, start, spoilt, messages) => {
    const first = createAttempt<string>();
    expect(says(start(), first)).toEqual(FRESH);
    first.leave(...Object.keys(spoilt()));
    expect(says(spoilt(), first)).toEqual({ line: expect.stringMatching(/^Still needed: /), messages });
    first.end(); // Cancel, × or Escape
    expect(says(start(), first)).toEqual(FRESH);
    first.leave(...Object.keys(spoilt())); first.begin(); // the focus leaves the last box as the dialog goes
    expect(says(spoilt(), first)).toEqual(FRESH);
    expect(says(start(), createAttempt<string>())).toEqual(FRESH); // the next opening
  });
  it("what is missing is asked for once someone has begun, and what is wrong is said in any case", () => {
    const attempt = createAttempt<CardBox>();
    attempt.begin();
    expect(says(cardProblems(CARD), attempt)).toEqual({ line: "Still needed: display_name", messages: [] });
    expect(says(cardProblems({ ...NEW_CARD, due_days: "99" }), createAttempt<CardBox>())).toEqual({ line: "To fix: due_days", messages: ["Enter 0 to 60 days"] });
    expect(says(cardProblems(NEW_CARD), createAttempt<CardBox>()).line).toBe("Ready to create");
  });
  it("every opening has a new one, and every way of closing ends it (source text)", () => {
    const fn = pageSrc.slice(pageSrc.indexOf("function openForm<"), pageSrc.indexOf("/** The acknowledgement of a delete"));
    expect(fn).toContain("const attempt = createAttempt<K>(), f = make(() => sync(), attempt)");
    expect(fn).toContain("() => { attempt.end(); closed(); }, false);");
    expect(pageSrc.match(/createAttempt</g)).toHaveLength(2); // the type and the call, both of openForm: none is kept between openings
    expect(pageSrc.slice(0, pageSrc.indexOf("function openForm<"))).not.toMatch(/^(let|var) /m);
  });
});

describe("what is sent", () => {
  it("a card: the same as before, for a new one and an edit", () => {
    const cards = [card(), card({ card_id: "new-card" })], shapes: Partial<CardValues>[] = [{}, { display_name: "  Ünïque Card! " }, { cycle_start_day: "31", due_days: "0", credit_limit: "₹2,00,000.50" }, { fee_kind: "FLAT", fee_flat: "499", tenures: "12, 3 6,3" },
      { fee_kind: "PERCENT", fee_pct: "1.25%", fee_min: "99", interest_pct: "15.5", tenures: "24" }, { fee_kind: "NONE", fee_flat: "499", fee_pct: "x", is_active: false }];
    for (const o of shapes) { expect(cardBody({ ...NEW_CARD, ...o }, null, cards)).toEqual(before.card({ ...NEW_CARD, ...o }, null, cards)); const v = { ...cardValues(cards[0]!), ...o }; expect(cardBody(v, cards[0]!, cards)).toEqual(before.card(v, cards[0]!, cards)); }
    expect(cardBody(NEW_CARD, null, cards).card_id).toBe("new-card-2");
    expect(cardBody(cardValues(card()), card(), [card()])).toMatchObject({ issuer: "Some Bank", network: "VISA", reward_unit: "POINTS", unit_value_paise_num: 25 }); // what the form does not ask for stays
  });
  it("a rule: the same as before, in every kind; a pooled cap keeps its group", () => {
    const rules = [rule({ card_id: "other" })];
    for (const [kind] of RULE_KINDS) for (const [excl_by] of EXCLUDE_BY) for (const [cap_window] of WINDOWS) {
      const v: RuleValues = { ...NEW_RULE, kind, excl_by, is_capped: true, cap_amount: "1,000", cap_window, min_txn: "200", mcc: "5311,5411", mcc_multiple: true };
      expect(ruleBody(v, null, rules, [])).toEqual(before.rule(v, null, rules));
    }
    const pooled = rule({ is_capped: true, cap_amount_paise: 50_000, cap_window_type: "MONTH", cap_group: "shared" });
    expect(ruleBody(ruleValues(pooled, []), pooled, [pooled], []).cap_group).toBe("shared");
    expect(ruleBody({ ...NEW_RULE, is_capped: true, cap_amount: "5" }, null, [], [])).toMatchObject({ cap_group: "first-new-rule", rule_id: "first-new-rule" });
  });
  it("a merchant is shown in normal casing and sent as it is kept; what is typed is sent as typed", () => {
    const known = ruleTargetOptions("MERCHANT", [{ name: "CRED RENT PAYMENTS", category: "RENT" }, { name: "KFC", category: "DINING" }] as KnownMerchant[], [rule()]);
    expect(known.map((o) => [o.value, o.label])).toEqual([["CRED RENT PAYMENTS", "Cred Rent Payments"], ["KFC", "KFC"], ["MYNTRA", "Myntra"]]);
    expect(["Myntra", "Cred Rent Payments", "myntra", "Somewhere New"].map((t) => targetText(known, t))).toEqual(["MYNTRA", "CRED RENT PAYMENTS", "myntra", "Somewhere New"]);
    const odd = rule({ match_value: "BIG  BAZAAR" }); // two spaces, kept apart from one with a single space
    expect(ruleValues(odd, []).match_value).toBe("Big  Bazaar");
    const single = ruleTargetOptions("MERCHANT", [{ name: "BIG BAZAAR", category: "SHOPPING" }] as KnownMerchant[], [odd]);
    expect(single.map((o) => o.value)).toEqual(["BIG BAZAAR"]); // the list has it once, so the rule's own spelling is not in it
    expect(ruleBody(ruleValues(odd, []), odd, [odd], single).match_value).toBe("BIG  BAZAAR");
    expect(ruleBody({ ...ruleValues(odd, []), match_value: "Big Bazaar" }, odd, [odd], single).match_value).toBe("BIG BAZAAR");
  });
  it("a new rule has no rate until one is typed, and neither has an exclusion that is turned into a rule", () => {
    expect([ruleValues(null, [card()]).rate, ruleValues(rule({ is_excluded: true, reward_rate_bps: 0 }), []).rate, ruleValues(rule({ reward_rate_bps: 0 }), []).rate]).toEqual(["", "", bpsToInput(0)]);
    expect(ruleBody({ ...NEW_RULE, rate: "0" }, null, [], []).reward_rate_bps).toBe(0); // 0% typed on purpose is still taken
    expect(RULE_NAME_POOL).toContain(BASE_RULE_NAME);
  });
  it("refuses to be called with something wrong", () => {
    expect(() => cardBody({ ...NEW_CARD, due_days: "61" }, null, [])).toThrow(ParseError);
    expect(() => ruleBody({ ...NEW_RULE, rate: "" }, null, [], [])).toThrow(ParseError);
  });
});

describe("what stands under a box", () => {
  const context = (o: Partial<RuleContext> = {}): RuleContext => ({ cards: [card()], known: ruleTargetOptions("MERCHANT", [], [rule()]), named: true, picks: [], sharing: [], cleared: null, ...o });
  const rules = (o: Partial<RuleValues> = {}, c: Partial<RuleContext> = {}) => ruleNotes({ ...NEW_RULE, ...o }, context(c));

  it("an amount as the app shows it, and a decimal comma that would be read as something else", () => {
    const n = (o: Partial<CardValues>) => cardNotes({ ...NEW_CARD, ...o }, []);
    expect(n({ credit_limit: "200000" }).credit_limit.text).toBe("₹2,00,000.00, for available credit on Overview.");
    expect(n({ interest_pct: "1,5" }).interest_pct).toEqual({ text: "Read as 15%. Use a point for decimals.", tone: "due" });
    expect(rules({ rate: "7,5" }).rate.text).toBe("Read as 75%. Use a point for decimals.");
    expect(rules({ cap_amount: "1,000", cap_window: "BILLING_QUARTER" }).cap_amount.text).toBe("At most ₹1,000.00 per billing quarter."); // here it is a separator
  });
  it("things worth a look that do not stop a save", () => {
    const n = cardNotes({ ...NEW_CARD, display_name: " first  CARD ", cycle_start_day: "31", interest_pct: "15" }, ["First Card"]);
    expect([n.display_name, n.cycle_start_day, n.tenures].map((x) => [x.text, x.tone])).toEqual([["Another card has this name. You can still save.", "due"], ["In shorter months it starts on the last day.", "now"], ["No EMI is offered until you add a tenure.", "due"]]);
    expect(rules({ rate: "0" }).rate).toEqual({ text: "At 0% these purchases earn nothing.", tone: "due" });
    expect(rules({}, { cards: [card({ is_active: false })] }).card_id.tone).toBe("due");
  });
  it("a new name only once it cannot be the start of a known one, or the box was left", () => {
    const text = (match_value: string, named: boolean) => rules({ match_value }, { named }).match_value.text.slice(0, 8);
    expect([text("Myn", false), text("Mynz", false), text("Myn", true), text("MYNTRA", true)]).toEqual(["As on yo", "New name", "New name", "As on yo"]);
  });
  it("what unticking “Multiple MCC” took out, with Undo, before anything else about the code", () => {
    const off = toggleMultiple(mccDraft("5311, 5411"), false);
    expect(rules({}, { cleared: off.cleared, sharing: ["Zomato"] }).mcc).toEqual({ text: "Cleared “5311, 5411”.", tone: "now", undo: true });
    expect(rules({}, { cleared: "5311, 5411, 5811" }).mcc.text).toBe("Cleared 3 codes.");
    expect([rules({}, { sharing: ["Zomato"] }), rules({}, { sharing: ["Zomato", "Swiggy", "KFC"] })].map((n) => n.mcc.text)).toEqual(["“Zomato” uses it too. That is fine.", "“Zomato” and 2 more use it too. That is fine."]);
  });
  it("the EMI terms in the line of the closed section, and that something in them is wrong", () => {
    expect([emiLine(NEW_CARD), emiLine({ ...NEW_CARD, tenures: "3, 6", fee_kind: "FLAT", fee_flat: "199", interest_pct: "15" }), emiLine({ ...NEW_CARD, tenures: "3", interest_pct: "x" })]).toEqual(["Not offered", "3, 6 months · ₹199.00 fee · 15% p.a.", null]);
    expect(emiLine({ ...NEW_CARD, display_name: "", tenures: "1" })).toBe("1 month · No fee · 0% p.a."); // what is wrong elsewhere does not matter here
  });
  it("fits on one line under its box, whatever it is about", () => {
    const long = "x".repeat(40), texts: string[] = [], add = (all: Partial<Record<string, Note | Problem>>) => texts.push(...Object.values(all).map((n) => n!.text));
    for (const [fee_kind] of FEE_KINDS) for (const text of [...NUMBERS, long]) { const v: CardValues = { display_name: text, cycle_start_day: text, due_days: text, credit_limit: text, fee_kind, fee_flat: text, fee_pct: text, fee_min: text, interest_pct: text, tenures: text, is_active: true }; add(cardProblems(v)); add(cardNotes(v, [text])); }
    for (const [kind] of RULE_KINDS) for (const [cap_window] of WINDOWS) for (const text of [...NUMBERS, ...CODES, long]) {
      const v: RuleValues = { ...NEW_RULE, kind, excl_by: "CATEGORY", rule_name: text, match_value: text, mcc: text, mcc_multiple: text.length % 2 === 0, rate: text, min_txn: text, is_capped: true, cap_amount: text, cap_window };
      add(ruleProblems(v, [])); add(rules(v, { sharing: [displayCase("CRED RENT PAYMENTS PRIVATE LIMITED"), "B"], picks: text ? ["5411"] : [], cleared: text === long ? "5311, 5411" : null }));
    }
    expect(texts.length).toBeGreaterThan(500);
    const usual = texts.filter((t) => !/₹[\d,]{14,}/.test(t)); // an amount of billions may take a second line
    expect([...new Set(usual)].sort((a, b) => b.length - a.length)[0]!.length).toBeLessThanOrEqual(52); // 353 px at .85em on a desktop
  });
});

describe("the page puts it together (source text)", () => {
  it("every box has one place for a hint or what is wrong, tied to it and read out once", () => {
    expect(pageSrc).toContain('h("div", { class: "setup-slot" }, words, bad)');
    expect(pageSrc).toContain("told.setAttribute(\"aria-describedby\", `${id}-hint ${id}-error`);"); // the box itself, or the group of choices
    expect(pageSrc).toContain('if (bad.textContent !== (problem?.text ?? "")) bad.textContent = problem?.text ?? "";');
    const kinds = { card: ["display_name", "cycle_start_day", "due_days", "credit_limit", "fee_kind", "fee_flat", "fee_pct", "fee_min", "interest_pct", "tenures"], rule: ["rule_name", "card_id", "kind", "excl_by", "match_value", "mcc", "rate", "min_txn", "cap_amount", "cap_window"] } satisfies { card: (CardBox | "fee_kind")[]; rule: RuleBox[] };
    for (const key of [...kinds.card, ...kinds.rule]) expect(pageSrc.match(new RegExp(`= box\\("${key}",`, "g")), key).toHaveLength(1);
  });
  it("a box in the closed EMI section is reached whenever it can take the focus, not after a fixed wait", () => {
    expect(pageSrc).toContain("first.input.focus(); if (document.activeElement !== first.input && tries-- > 0) requestAnimationFrame(reach);");
  });
  it("Save follows every change, is off only for a reason, and nothing is sent before the checks agree", () => {
    expect(pageSrc).toContain('form.addEventListener("input", () => sync());\n    form.addEventListener("change", typing.settle);');
    expect(pageSrc).toContain('if (!save.classList.contains("loading")) save.disabled = !s.ready;');
    for (const call of ["api.updateCard(uid, body)", "api.createCard(uid, body)", "api.updateRule(uid, body)", "api.createRule(uid, body)"]) expect(pageSrc.split(call)).toHaveLength(2);
    expect(pageSrc).toMatch(/const body = cardBody\(read\(\), existing, cards\)/);
    expect(pageSrc).toMatch(/const body = ruleBody\(read\(\), existing, rules, known\)/);
  });
  it("no money or reward arithmetic in the page, the forms or the views", async () => {
    const sources = import.meta.glob<string>("./{setupForm,setupView,pages/setup}.ts", { query: "?raw", import: "default", eager: true });
    expect(Object.keys(sources)).toHaveLength(3);
    for (const [file, text] of Object.entries(sources)) expect(text.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, ""), file).not.toMatch(/parseFloat|toFixed|\bNumber\(|_paise\s*[*/+-]|_bps\s*[*/+-]|\* 100\b/);
  });
});
