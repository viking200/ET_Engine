/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { addDays, addMonths, dayName, keyMove, monthTitle, monthWeeks, panelSpot, parseIso, weekdayNames } from "./calendar";
import { contrast, css, hex, media, rule, THEME_RULES } from "./cssTestUtil";
import pickerSrc from "./datePicker.ts?raw";
import pageSrc from "./pages/transactions.ts?raw";
import { stepOption } from "./selectKeys";

describe("dates", () => {
  it("reads real dates only", () => {
    for (const ok of ["2026-12-26", "2028-02-29", "0026-01-01"]) expect(parseIso(ok), ok).not.toBeNull();
    for (const bad of ["", "2026-02-30", "2027-02-29", "26-12-2026", "2026-13-01", "2026-1-1", "0000-01-01"]) expect(parseIso(bad), bad).toBeNull();
  });

  it("steps over month, year and leap-day ends, and back again", () => {
    expect([addDays("2026-12-31", 1), addDays("2027-01-01", -1), addDays("2028-02-28", 1), addDays("2027-02-28", 1)]).toEqual(["2027-01-01", "2026-12-31", "2028-02-29", "2027-03-01"]);
    expect([addMonths("2027-01-31", 1), addMonths("2028-01-31", 1), addMonths("2026-12-15", 1), addMonths("2028-02-29", -12)]).toEqual(["2027-02-28", "2028-02-29", "2027-01-15", "2027-02-28"]);
  });

  it("no clock change or time zone moves a day: a whole year, one step at a time", () => {
    let d = "2026-01-01";
    const seen = new Set<string>();
    for (let i = 0; i < 365; i++) { seen.add(d); d = addDays(d, 1); }
    expect([d, seen.size]).toEqual(["2027-01-01", 365]);
  });

  it("stops at both ends of the calendar", () => {
    expect([addDays("9999-12-31", 1), addMonths("0001-01-15", -1)]).toEqual(["9999-12-31", "0001-01-15"]);
    expect(monthWeeks("9999-12-01", 1).flat().at(-1)!.iso).toBe(""); // past the end: a day that cannot be picked
  });
});

describe("the month shown", () => {
  it.each([0, 1, 6])("is always six full weeks in order, with every day of the month in it (week starts on %i)", (first) => {
    for (const month of ["2026-12-26", "2026-02-10", "2028-02-01", "2027-08-31"]) {
      const weeks = monthWeeks(month, first), days = weeks.flat();
      expect(weeks.map((w) => w.length)).toEqual([7, 7, 7, 7, 7, 7]);
      expect(weeks.every((w) => parseIso(w[0]!.iso)!.getUTCDay() === first)).toBe(true);
      days.slice(1).forEach((d, i) => expect(d.iso).toBe(addDays(days[i]!.iso, 1)));
      const inside = days.filter((d) => !d.outside);
      expect([inside[0]!.day, inside.at(-1)!.iso]).toEqual([1, addDays(addMonths(`${month.slice(0, 7)}-01`, 1), -1)]);
    }
  });

  it("is named, and so is each day and column", () => {
    expect([monthTitle("2026-12-26"), dayName("2026-12-26")]).toEqual(["December 2026", "Saturday, 26 December 2026"]);
    expect([weekdayNames(0)[0], weekdayNames(1)[0], weekdayNames(1)[6]]).toEqual(["Sunday", "Monday", "Sunday"]);
  });
});

describe("keys in the calendar", () => {
  const go = (key: string, shift = false) => keyMove(key, shift, "2026-12-26", 1); // a Saturday; the week starts on Monday
  it("arrows by day and week, Home and End within the week, Page keys by month and year", () => {
    expect(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].map((k) => go(k))).toEqual(["2026-12-25", "2026-12-27", "2026-12-19", "2027-01-02"]);
    expect([go("Home"), go("End")]).toEqual(["2026-12-21", "2026-12-27"]);
    expect([go("PageUp"), go("PageDown"), go("PageUp", true), go("PageDown", true)]).toEqual(["2026-11-26", "2027-01-26", "2025-12-26", "2027-12-26"]);
  });
  it("leaves the others alone (Enter and Space press the day, Escape closes, Tab moves on)", () => {
    for (const k of ["Enter", " ", "Escape", "Tab", "a"]) expect(go(k)).toBeNull();
  });
});

describe("where the panel goes", () => {
  const panel = { width: 296, height: 340 }, phone = { width: 375, height: 812 };
  it("under the box, above it when there is no room, and always inside the window", () => {
    expect(panelSpot({ left: 20, top: 100, bottom: 140 }, panel, phone)).toEqual({ left: 20, top: 144 });
    expect(panelSpot({ left: 200, top: 600, bottom: 640 }, panel, phone)).toEqual({ left: 71, top: 256 });
    expect(panelSpot({ left: 20, top: 150, bottom: 190 }, panel, { width: 375, height: 400 })).toEqual({ left: 20, top: 52 });
  });
});

describe("a closed dropdown still steps with the arrow keys", () => {
  it("to the next choice that can be picked, and not past the ends", () => {
    const disabled = [false, true, false, false];
    expect([stepOption(disabled, 0, 1), stepOption(disabled, 2, -1), stepOption(disabled, 3, 1), stepOption([true, false], 1, -1), stepOption([], -1, 1)]).toEqual([2, 0, -1, -1, -1]);
  });
});

describe("wiring and styling", () => {
  it("every date box on the page has the calendar, and stays a date input", () => {
    expect(pageSrc.match(/type: "date"/g)).toHaveLength(5);
    expect(pageSrc.match(/dateBox\(\w+, /g)).toHaveLength(5);
  });

  it("on a phone its button and its arrows are large enough to hit, and the panel is wider for it: the name of the longest month stays on one line", () => {
    const touch = css.slice(css.lastIndexOf("@media (max-width: 720px), (pointer: coarse) {"));
    expect(touch).toContain(".txn-page .date-btn { right: 0; top: 0; width: 44px; height: 100%; margin: 0; }");
    expect(touch).toContain(".txn-page .cal { width: min(21rem, calc(100vw - 1rem)); } .txn-page .cal-step { min-width: 40px; min-height: 44px; }");
  });

  it("a pick sets the ISO value and fires the events the page listens to; the same day again fires nothing", () => {
    expect(pickerSrc).toMatch(/if \(input\.value === date\) return;\n\s+input\.value = date;\n\s+for \(const type of \["input", "change"\]\) input\.dispatchEvent/);
  });

  it("the dropdowns are the same selects as before, drawn by CSS", () => {
    expect(css).toContain("@supports (appearance: base-select) {\n  .layered select, .layered select::picker(select) { appearance: base-select; }");
    expect(pageSrc).toContain("keepArrowStep(root);");
  });

  it("both open in 150ms from the shared token, and at once with reduced motion", () => {
    expect(rule(".txn-page .cal")).toContain("transition: opacity var(--motion-fast)");
    expect(css).toMatch(/select::picker\(select\) \{ min-width[^}]*transition: opacity var\(--motion-fast\)/);
    expect(media("(prefers-reduced-motion: reduce)")).toContain(".layered select::picker(select) { transition: none !important; }");
  });

  it.each(THEME_RULES)("%s: chosen, today, muted and Delete all reach 4.5:1", (_, block) => {
    const pairs = [["accent-text", "accent"], ["spend-text", "spend-bg"], ["spend-text", "panel"], ["muted", "panel"], ["danger-cta-text", "danger-cta"], ["clear-text", "clear-bg"], ["due-text", "due-bg"]] as const;
    for (const [words, on] of pairs) expect(contrast(hex(block, words), hex(block, on)), `${words} on ${on}`).toBeGreaterThanOrEqual(4.5);
  });
});
