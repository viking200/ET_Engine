/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { contrast, css, hex, mix, onStrongPage, rule, STRONG_LIGHT, THEME_RULES } from "./cssTestUtil";
import pageSrc from "./pages/rewards.ts?raw";
import {
  capMeter, capReadout, capStatusLabel, cardName, endedCaps, entryMarks, entryName, entryTone, filterCaps, fullestCap, LEDGER_NOTE, ledgerMeta, ledgerTotals,
  NEAR_CAP_PERCENT, rewardText, SPENT_CAP_PERCENT, splitEntries, splitPeriods, windowPeriod, windowValue,
} from "./rewardsView";
import type { CapUsage, Card, LedgerRow } from "./types";

const cap = (o: Partial<CapUsage> = {}): CapUsage => ({
  card_id: "C1", cap_group: "c1-online", cap_window_type: "CYCLE", cap_window_key: "2026-03", cap_amount_paise: 400_000,
  accrued_paise: 18_995, clawed_back_paise: 0, used_paise: 18_995, remaining_paise: 381_005,
  rule_names: ["Online 5%"], merchants: ["AMAZON"], categories: ["ECOM"], ...o,
});
const entry = (o: Partial<LedgerRow> = {}) => ({
  ledger_id: "ACCRUAL:t-123", txn_id: "t-123", card_id: "C1", txn_date: "2026-03-05", entry_type: "ACCRUAL",
  merchant: "AMAZON", txn_amount_paise: 120_000, eligible_spend_paise: 120_000, reward_rate_bps: 500, signed_reward_units: 6_000,
  cap_status: "APPLIED", settlement_status: "UNSETTLED", ...o,
}) as LedgerRow;
const NONE = { card_id: "", merchant: "", category: "", window: "" };

describe("cap usage", () => {
  it("says what is used of the cap, and what is left", () => {
    expect(capReadout(cap())).toEqual({ used: "₹189.95 of ₹4,000.00", left: "₹3,810.05 left" });
  });
  it("filters by card, merchant, category and window together", () => {
    const rows = [cap(), cap({ card_id: "C2", merchants: ["SWIGGY"], categories: ["DINING"], cap_window_type: "MONTH" })];
    expect(filterCaps(rows, NONE)).toHaveLength(2);
    expect(filterCaps(rows, { ...NONE, card_id: "C2" })).toEqual([rows[1]]);
    expect(filterCaps(rows, { ...NONE, merchant: "AMAZON" })).toEqual([rows[0]]);
    expect(filterCaps(rows, { ...NONE, category: "DINING" })).toEqual([rows[1]]);
    expect(filterCaps(rows, { ...NONE, window: windowValue(rows[1]!) })).toEqual([rows[1]]);
    expect(filterCaps(rows, { ...NONE, card_id: "C1", category: "DINING" })).toEqual([]);
  });
  it("names every window key form", () => {
    expect(windowPeriod("2026-03")).toBe("Mar 2026");
    expect(windowPeriod("2026-Q1")).toBe("Q1 2026");
    expect(windowPeriod("2026")).toBe("2026");
    expect(windowPeriod("2026-01-01..2026-03-31")).toBe("1 Jan 2026 – 31 Mar 2026");
  });
});

describe("cap meter", () => {
  const at = (used_paise: number, cap_amount_paise = 100_000) => { const m = capMeter({ used_paise, cap_amount_paise }); return [m.label, m.tone, m.note]; };
  it("has three zones, parting at 75% and 90%, and names the last two in words", () => {
    expect([at(0), at(74_999), at(75_000), at(89_999), at(90_000), at(99_999), at(100_000)]).toEqual([
      ["0%", "clear", ""], ["74%", "clear", ""], ["75%", "due", "Near cap"], ["89%", "due", "Near cap"], ["90%", "late", "Almost used up"], ["99%", "late", "Almost used up"], ["100%", "late", "Cap reached"]]);
  });
  it("never shows a used cap as untouched, one with room as full, or more than 100%", () => {
    expect([at(1), at(100_001), at(5, 0)]).toEqual([["<1%", "clear", ""], ["100%", "late", "Cap reached"], ["0%", "clear", ""]]);
  });
});

describe("the latest period of each cap first, the older ones behind one toggle", () => {
  // two or three windows of every type there is, as the server sends them (sorted by key)
  const KEYS: Record<string, string[]> = {
    CYCLE: ["2026-09", "2026-11", "2026-12"], BILLING_QUARTER: ["2026-06-20..2026-09-19", "2026-09-20..2026-12-19"], MONTH: ["2025-12", "2026-01"],
    QUARTER: ["2025-Q4", "2026-Q1"], YEAR: ["2025", "2026"], ROLLING_90D: ["2026-07-04..2026-10-01", "2026-08-23..2026-11-20", "2026-09-17..2026-12-15"],
  };
  const all = Object.entries(KEYS).flatMap(([cap_window_type, keys]) => keys.map((cap_window_key) => cap({ cap_group: `g-${cap_window_type}`, cap_window_type, cap_window_key })));
  const names = (rows: CapUsage[]) => rows.map((c) => c.cap_window_key);

  it.each(Object.keys(KEYS))("%s: the newest is shown, the rest are older, newest first", (type) => {
    const { latest, older } = splitPeriods(all.filter((c) => c.cap_window_type === type));
    expect([names(latest), names(older)]).toEqual([KEYS[type]!.slice(-1), KEYS[type]!.slice(0, -1).reverse()]);
  });
  it("one of each cap, whatever the mix, and nothing is merged or lost", () => {
    const { latest, older } = splitPeriods(all);
    expect(names(latest)).toEqual(Object.values(KEYS).map((k) => k.at(-1)));
    expect(new Set([...latest, ...older])).toEqual(new Set(all));
    expect(latest.length + older.length).toBe(all.length);
  });
  it("five cycles with the same amounts are still five, and two cards never share a period", () => {
    const cycles = ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11"].map((cap_window_key) => cap({ cap_window_key }));
    expect([names(splitPeriods(cycles).latest), names(splitPeriods(cycles).older)]).toEqual([["2026-11"], ["2026-10", "2026-09", "2026-08", "2026-07"]]);
    expect(splitPeriods([cap(), cap({ card_id: "C2" })]).latest).toHaveLength(2);
    expect(splitPeriods([])).toEqual({ latest: [], older: [] });
  });
  it("a period chosen in the filter is shown, not hidden as an older one", () => {
    const picked = filterCaps(all, { ...NONE, window: windowValue(all[0]!) });
    expect(splitPeriods(picked)).toEqual({ latest: [all[0]], older: [] });
  });
  it("the toggle starts closed, names no window type, and is left out when there is nothing older", () => {
    expect(pageSrc).toContain("let olderOpen = false;");
    expect(pageSrc).toContain("if (older.length) {");
    expect(pageSrc).toContain("`Show older periods (${older.length})`");
    expect(pageSrc).toContain('"Hide older periods"');
    expect(pageSrc.slice(pageSrc.indexOf("function capSection"), pageSrc.indexOf("// --- ledger -"))).not.toMatch(/older (month|cycle|quarter|year)|"(CYCLE|MONTH|QUARTER|YEAR|BILLING_QUARTER|ROLLING_90D)"/);
  });
  it("the strip names the fullest of the latest periods", () => {
    const other = [cap({ cap_group: "g2", cap_window_key: "2026-10", used_paise: 400_000 }), cap({ cap_group: "g2", cap_window_key: "2026-11", used_paise: 200_000 })];
    const top = fullestCap([cap(), ...other])!;
    expect([top.cap, top.of]).toEqual([other[1], 2]); // the full October window is over
    expect(fullestCap([])).toBeNull();
  });
});

describe("a cap period that has ended", () => {
  const cycle = (billing_cycle: string, cycle_end_date: string, card_id = "C1") => ({ card_id, billing_cycle, cycle_end_date });
  /** Which of these windows of one cap are over on `today`. */
  const over = (type: string, keys: string[], today: string, cycles: ReturnType<typeof cycle>[] = []) => {
    const rows = keys.map((cap_window_key) => cap({ cap_window_type: type, cap_window_key })), ended = endedCaps(rows, cycles, today);
    return rows.filter((c) => ended.has(c)).map((c) => c.cap_window_key);
  };

  it.each([
    ["MONTH", "2026-12", "2026-12-31", "2027-01-01"], ["QUARTER", "2026-Q4", "2026-12-31", "2027-01-01"], ["QUARTER", "2026-Q1", "2026-03-31", "2026-04-01"], ["YEAR", "2026", "2026-12-31", "2027-01-01"],
    ["BILLING_QUARTER", "2026-09-20..2026-12-19", "2026-12-19", "2026-12-20"],
  ])("%s %s: runs to its last day, and is over the day after", (type, key, last, next) => {
    expect([over(type, [key], last), over(type, [key], next)]).toEqual([[], [key]]);
  });

  it("a billing cycle ends on the day its own card's statement says, not with the month in its name", () => {
    const cycles = [cycle("2026-11", "2026-12-24"), cycle("2026-11", "2026-11-30", "C2"), cycle("2026-12", "2027-01-24")];
    expect([over("CYCLE", ["2026-11"], "2026-12-24", cycles), over("CYCLE", ["2026-11"], "2026-12-25", cycles), over("CYCLE", ["2026-11", "2026-12"], "2026-12-28", cycles)]).toEqual([[], ["2026-11"], ["2026-11"]]);
  });

  it("where the statements could not be read the newest cycle is not called over, and the ones before it are", () => {
    expect(over("CYCLE", ["2026-09", "2026-10", "2026-11"], "2027-06-01")).toEqual(["2026-09", "2026-10"]);
  });

  it("rolling 90 days move along with the day: over once used again later, or once the last purchase in them is out of the 90 days up to today", () => {
    const first = "2026-08-23..2026-11-20", last = "2026-09-17..2026-12-15";
    expect(over("ROLLING_90D", [first, last], "2026-12-28")).toEqual([first]);
    expect([over("ROLLING_90D", [last], "2027-03-14"), over("ROLLING_90D", [last], "2027-03-15")]).toEqual([[], [last]]); // 15 Dec is the first of the 90 days up to 14 Mar
    const ahead = "2026-10-23..2027-01-20"; // a purchase dated in January
    expect(over("ROLLING_90D", [first, last, ahead], "2026-12-28")).toEqual([first]);
  });

  it("each card and each cap is looked at by itself", () => {
    const rows = [cap({ cap_window_type: "ROLLING_90D", cap_window_key: "2026-08-23..2026-11-20" }), cap({ card_id: "C2", cap_window_type: "ROLLING_90D", cap_window_key: "2026-09-17..2026-12-15" })];
    expect(endedCaps(rows, [], "2026-12-28").size).toBe(0);
  });

  it("is in none of the zones, however full it was, and what was left of it is unused, not left", () => {
    expect([100, 90, 75, 10].map((p) => { const m = capMeter({ used_paise: p, cap_amount_paise: 100 }, true); return [m.label, m.tone, m.note]; }))
      .toEqual([["100%", "", "Ended"], ["90%", "", "Ended"], ["75%", "", "Ended"], ["10%", "", "Ended"]]);
    expect(capReadout(cap(), true)).toEqual({ used: "₹189.95 of ₹4,000.00", left: "₹3,810.05 unused" });
  });

  it("is never the fullest: that is among the periods still running, and nothing when there is none", () => {
    const full = cap({ cap_group: "old", cap_window_key: "2026-11", used_paise: 400_000 }), some = cap({ cap_group: "now", cap_window_key: "2026-12", used_paise: 40_000 }), rows = [full, some];
    const ended = endedCaps(rows, [cycle("2026-11", "2026-12-24"), cycle("2026-12", "2027-01-24")], "2026-12-28");
    expect(fullestCap(rows, ended)).toEqual({ cap: some, of: 1 });
    expect(fullestCap([full], ended)).toBeNull();
  });

  it("stays where a cap has no other, with its older ones behind the toggle; a running one is never put behind it, not even by one a purchase is dated ahead in", () => {
    const rows = ["2026-10", "2026-11", "2026-12", "2027-01"].map((cap_window_key) => cap({ cap_window_type: "MONTH", cap_window_key })), names = (list: CapUsage[]) => list.map((c) => c.cap_window_key);
    const on = (today: string) => { const { latest, older } = splitPeriods(rows, endedCaps(rows, [], today)); return [names(latest), names(older)]; };
    expect(on("2026-12-28")).toEqual([["2026-12", "2027-01"], ["2026-11", "2026-10"]]);
    expect(on("2027-02-01")).toEqual([["2027-01"], ["2026-12", "2026-11", "2026-10"]]);
    for (const today of ["2026-09-01", "2026-11-15", "2030-01-01"]) expect(on(today).flat().sort()).toEqual(names(rows)); // none is lost
  });

  it("is drawn in grey: no zone behind it, no mark, no coral, and words that can be read", () => {
    expect(rule(".rewards-page .cap.ended .cap-track::before, .rewards-page .cap.ended .cap-track::after, .rewards-page .cap.ended .cap-marks")).toContain("display: none");
    expect(rule(".rewards-page .cap.ended .tone-badge")).toBe(" border-color: var(--border-hover); color: var(--off); ");
    for (const [theme, block] of THEME_RULES) {
      const c = onStrongPage(theme, block), panel = hex(block, "panel");
      for (const words of ["off", "muted"]) expect(contrast(c(words), panel), `${theme}: ${words}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(mix(hex(block, "off"), 70, hex(block, "off-bg")), hex(block, "off-bg")), `${theme}: the bar`).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("what the ledger's note says", () => {
  it("explains the tag most new entries have, instead of calling it an exception", () => {
    expect(LEDGER_NOTE).toBe("Accrual: earned on a purchase. Reversal: taken back when it is refunded. Unsettled: its statement is not paid off yet.");
    expect(entryMarks(entry()).flags.map((f) => f.text)).toEqual(["Unsettled"]); // an ordinary purchase of a cycle in progress
  });
});

describe("rewards at a glance", () => {
  const cards = [{ card_id: "C1", reward_unit: "CASHBACK" }, { card_id: "P", reward_unit: "POINTS" }] as Card[];
  const rows = [entry(), entry({ signed_reward_units: 0 }), entry({ entry_type: "CLAWBACK", signed_reward_units: -1_000, settlement_status: "SETTLED" }), entry({ card_id: "P", signed_reward_units: 40 })];
  it("adds up what the rows say, cashback and points apart", () => {
    expect(ledgerTotals(cards, rows)).toEqual({ cashback_paise: 5_000, points: 40, earning: 2, zero: 1, reversals: 1, unsettled: 2, since: "Mar 2026" });
    expect(ledgerTotals(cards, rows.slice(0, 1))).toMatchObject({ cashback_paise: 6_000, points: null });
    expect(ledgerTotals(cards, [])).toMatchObject({ cashback_paise: null, points: null, earning: 0, zero: 0, since: "" });
    expect(ledgerTotals(cards, [entry({ txn_date: "2026-12-21" }), entry(), entry({ txn_date: "2025-11-05" })]).since).toBe("Nov 2025");
    expect([rewardText(cards, rows[2]!), rewardText(cards, rows[3]!)]).toEqual(["-₹10.00", "40 pts"]);
  });
  it("counts by what an entry gave, so the strip, the tags and the folded list agree", () => {
    const refundOfNothing = entry({ entry_type: "CLAWBACK", signed_reward_units: 0 });
    expect(ledgerTotals(cards, [entry(), refundOfNothing])).toMatchObject({ earning: 1, zero: 1, reversals: 0, unsettled: 1 });
    const { zero, moving } = splitEntries(rows), t = ledgerTotals(cards, rows);
    expect([zero.length, moving.length]).toEqual([t.zero, t.earning + t.reversals]);
    expect(t.unsettled).toBe(rows.flatMap((r) => entryMarks(r).flags).filter((f) => f.text === "Unsettled").length);
  });
  it("says how far the figure reaches at a glance: all time, whose, since when, and no date range", () => {
    expect(pageSrc).toContain('h("span", { class: "rw-when" }, "All time")');
    expect(pageSrc).toContain('const whose = cards.length === 1 ? cards[0]!.display_name : "All cards";');
    expect(pageSrc).toContain("`${whose}${t?.since ? `, since ${t.since}` : \"\"}`");
    expect(pageSrc).not.toMatch(/all periods|\.span\b/);
  });
  it("covers the whole ledger, whatever the filters under it are set to", () => {
    expect(pageSrc).toContain("whole = !filter.card_id && !filter.entry_type, known = first;");
    expect(pageSrc).toContain("if (whole) strip.replaceChildren(");
  });
});

describe("a ledger entry", () => {
  const marks = (o: Partial<LedgerRow> = {}) => { const m = entryMarks(entry(o)); return [`${m.kind.text}:${m.kind.tone}`, m.aside, m.flags.map((f) => `${f.text}:${f.tone}`).join()]; };
  it("says what it is with a dot, and tags only what is out of the ordinary", () => {
    expect(marks()).toEqual(["Accrual:reward", "", "Unsettled:"]);
    expect(marks({ settlement_status: "SETTLED" })).toEqual(["Accrual:reward", "", ""]); // applied in full and settled: nothing to say
    expect(marks({ cap_status: "PARTIAL_CAP", settlement_status: "SETTLED" })[2]).toBe("Partial cap:due");
    expect(marks({ entry_type: "CLAWBACK", signed_reward_units: -5 })).toEqual(["Reversal:late", "", "Unsettled:"]);
  });
  it("is quiet at zero, but still says why: a cap, an exclusion, or that no rule matched", () => {
    expect(marks({ signed_reward_units: 0, reward_rate_bps: 0 })).toEqual(["Accrual:", "", ""]);
    expect(marks({ signed_reward_units: 0, cap_status: "EXCLUDED" })).toEqual(["Accrual:", "Excluded", ""]);
    expect(marks({ signed_reward_units: 0, reward_rate_bps: 0, match_type: "NONE", rule_name: null })).toEqual(["Accrual:", "No rule matched", ""]);
    expect(marks({ signed_reward_units: 0, cap_status: "CAPPED" })).toEqual(["Accrual:", "", "Capped:late"]);
    expect(entryTone(entry({ signed_reward_units: 0 }))).toBe("");
  });
  it("leaves the card's name out where there is only one", () => {
    const one = [{ card_id: "C1", display_name: "My Card" } as Card], r = entry({ rule_name: "Dining 5%", mcc_code: "5814" });
    expect([ledgerMeta(one, r), ledgerMeta(one, r, false)]).toEqual(["My Card · Dining 5% · MCC 5814", "Dining 5% · MCC 5814"]);
    expect(pageSrc).toContain("ledgerMeta(cards, r, cards.length > 1)");
  });
  it("has no rate or spend on it (left for a detail view)", () => {
    expect(pageSrc).not.toMatch(/reward_rate_bps|eligible_spend_paise|formatBps|led-basis/);
  });
});

describe("entries that earned nothing are folded away", () => {
  const rows = [entry({ ledger_id: "1" }), entry({ ledger_id: "2", signed_reward_units: 0 }), entry({ ledger_id: "3", signed_reward_units: -5, entry_type: "CLAWBACK" }),
    entry({ ledger_id: "4", signed_reward_units: 0, cap_status: "CAPPED" }), entry({ ledger_id: "5", signed_reward_units: 0, cap_status: "EXCLUDED" })];
  const ids = (r: LedgerRow[]) => r.map((x) => x.ledger_id);
  it("every entry is in one of the two lists, in its order, and none is changed", () => {
    const before = JSON.stringify(rows), s = splitEntries(rows);
    expect([ids(s.moving), ids(s.zero), s.capped]).toEqual([["1", "3"], ["2", "4", "5"], 1]);
    expect(JSON.stringify(rows)).toBe(before);
    expect(splitEntries([])).toEqual({ moving: [], zero: [], capped: 0 });
  });
  it("the fold starts closed, says how many, and is left out when there are none", () => {
    expect(pageSrc).toContain("const zeros = { open: false };");
    expect(pageSrc).toContain("`Transactions with zero rewards earned (${zero.length})`");
    expect(pageSrc).toContain('"Hide zero-reward transactions"');
    expect(pageSrc).toContain('zero.length ? h("details", { class: "disclosure show-all led-zeros", open: zeros.open');
  });
});

describe("Rewards page source and styling", () => {
  it("lists the newest first, 25 at a time, and reads past the first 1,000 entries", () => {
    expect(pageSrc).toContain("(await (known ?? readAll((offset) => api.rewardLedger(uid, { ...filter, offset })))).reverse(), // the server lists the oldest first");
    expect(pageSrc).toMatch(/const PAGE = 25;/); // the ledger and the caps are read to their end: pageReads.test.ts
  });
  it("asks for the ledger along with the caps, and shows the entries of a choice before, faded, until the new ones have come", () => {
    expect(pageSrc.indexOf('const entries = ctx.read("ledger");')).toBeLessThan(pageSrc.indexOf("await Promise.all("));
    expect(pageSrc).toContain('const host = h("div"), place = placeIn<HTMLElement>(h, host, 4);');
    expect(pageSrc).toContain("show: (n) => { if (turn === latest) place.show(n); }"); // the last choice counts, whichever answer comes first
  });
  it("every set filter has a chip that takes it back, and two or more a way to clear all", () => {
    expect(pageSrc).toContain('"aria-label": `Remove filter ${words}`');
    expect(pageSrc).toContain('on.length > 1 ? h("button", { type: "button", class: "btn ghost sm", onclick: () => clear(on) }, "Clear all") : null');
    expect(pageSrc.match(/filterBar\(\[/g)).toHaveLength(2);
  });
  it("draws the zones where the numbers say they are", () => {
    const zone = (sel: string, name: string) => { expect(rule(sel), sel).toContain(`background: color-mix(in srgb, var(--${name}) 14%, var(--panel))`); return rule(sel); };
    zone(".rewards-page .cap-track", "clear");
    expect(zone(".rewards-page .cap-track::before", "due")).toContain(`left: ${NEAR_CAP_PERCENT}%; right: ${100 - SPENT_CAP_PERCENT}%`);
    expect(zone(".rewards-page .cap-track::after", "late")).toContain(`left: ${SPENT_CAP_PERCENT}%; right: 0`);
    expect(rule(".rewards-page .cap-marks")).toContain(`inset: 0 ${100 - SPENT_CAP_PERCENT}% 0 ${NEAR_CAP_PERCENT}%`);
  });
  it("draws it from solid boxes: gradients and clips on every row made the page stall", () => {
    const bar = [...css.matchAll(/^\.rewards-page[^{]*\.cap-(?:track|fill|marks)[^{]*\{([^}]*)\}/gm)].map((m) => m[1]!);
    expect(bar.length).toBeGreaterThan(5);
    expect(bar.join()).not.toMatch(/gradient|overflow|mask|clip-path|filter/);
  });
  it.each(THEME_RULES)("%s: fills reach 3:1 on every zone, words 4.5:1 on what they stand on", (theme, block) => {
    const panel = hex(block, "panel");
    for (const fill of ["clear", "due", "late"]) for (const zone of ["clear", "due", "late"])
      expect(contrast(hex(block, fill), mix(hex(block, zone), 14, panel)), `${fill} on the ${zone} zone`).toBeGreaterThanOrEqual(3);
    const scoped = onStrongPage(theme, block);
    for (const on of [panel, hex(block, "off-bg")]) expect(contrast(scoped("muted"), on), "small print").toBeGreaterThanOrEqual(theme === "light" ? 6.5 : 4.5);
    for (const [words, on] of [["due-text", "panel"], ["due-text", "due-bg"], ["late-text", "late-bg"], ["clear-text", "clear-bg"], ["reward-text", "reward-bg"], ["danger-cta-text", "danger-cta"], ["spend-text", "spend-bg"],
      ["reward-text", "panel"], ["late-text", "panel"], ["accent", "panel"]] as const)
      expect(contrast(scoped(words), scoped(on)), `${words} on ${on}`).toBeGreaterThanOrEqual(4.5);
  });
  it("light mode: surfaces and hairlines stand out as on the pages that share the look, the marks at 75% and 90% here only; the other themes have no values of their own", () => {
    const own = rule(':root[data-theme="light"] .rewards-page'), light = rule(":root"), panel = hex(light, "panel");
    expect(contrast(hex(STRONG_LIGHT, "canvas"), panel)).toBeGreaterThan(contrast(hex(light, "bg"), panel));
    expect(contrast(hex(STRONG_LIGHT, "border"), panel)).toBeGreaterThanOrEqual(1.6);
    expect(contrast(hex(light, "border"), panel)).toBeLessThan(1.3); // what it was
    for (const tone of ["clear", "due", "late"]) {
      expect(contrast(hex(own, "tick"), hex(light, tone)), `mark on the ${tone} fill`).toBeGreaterThanOrEqual(3);
      expect(contrast(hex(own, "tick"), mix(hex(light, tone), 14, panel)), `mark on the ${tone} zone`).toBeGreaterThanOrEqual(7);
    }
    expect(css).not.toMatch(/:root\[data-theme="(?!light)\w+"\] [^{}]*\.rewards-page/);
  });
  it("static rows do not react to the pointer, keep no focus ring and stay out of a selection but for the words", () => {
    expect(css).not.toMatch(/\.rewards-page[^{},]*(led-row|\.cap):hover/);
    expect(css).toContain(".rewards-page .led-row:focus { outline: none; }");
    expect(css).toMatch(/\.rewards-page \.led-row \.rw-dot, \.rewards-page \.tone-badge, \.rewards-page summary \{ user-select: none; \}/);
  });
  it("draws the bar in the row's tone, and keeps every rule to itself", () => {
    expect(rule(".rewards-page .cap-fill")).toContain("background: var(--tone)");
    for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/[^{};]*\.(?:caps?|cap-[a-z]+|led-[a-z]+|rw-[a-z]+|zero)\b[^{};]*(?=\{)/g))
      for (const part of m[0].split(/,(?![^(]*\))/)) expect(part.trim()).toMatch(/^\.rewards-page\b/);
  });
});

describe("attribution", () => {
  it("is the merchant as one writes it, with no internal id; a refund says so", () => {
    expect(entryName(entry())).toBe("Amazon");
    expect(entryName(entry({ entry_type: "CLAWBACK" }))).toBe("Refund from Amazon");
    expect(entryName(entry({ merchant: null }))).toBe("Unknown merchant");
  });
  it("never falls back to a card id", () => {
    expect(cardName([{ card_id: "C1", display_name: "My Card" } as Card], "C1")).toBe("My Card");
    expect(cardName([], "FK_001")).toBe("Unknown card");
  });
  it("words the cap status", () => {
    expect(capStatusLabel("PARTIAL_CAP")).toBe("Partial cap");
  });
});
