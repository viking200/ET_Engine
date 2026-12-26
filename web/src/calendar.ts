// Calendar arithmetic for the date picker (datePicker.ts). Pure: ISO dates in, ISO dates out, counted in UTC so that no
// time zone or clock change can move a day. Nothing here is billing logic: it only decides what a click or key means.

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** Sunday is 0, as in `Date.getUTCDay`. */
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function utc(year: number, month: number, day: number): Date {
  const d = new Date(0);
  d.setUTCFullYear(year, month, day); // `Date.UTC` would read the years 0 to 99 as 1900 to 1999
  return d;
}
/** Null outside the years a date box can hold in four digits. */
function iso(d: Date): string | null {
  const y = d.getUTCFullYear();
  return y < 1 || y > 9999 ? null : `${String(y).padStart(4, "0")}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

/** A real date written YYYY-MM-DD, else null (30 February included). */
export function parseIso(text: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const d = m && utc(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d && iso(d) === text ? d : null;
}

/** `date` moved by whole days; as it was at either end of the calendar. */
export function addDays(date: string, days: number): string {
  const d = parseIso(date)!;
  d.setUTCDate(d.getUTCDate() + days);
  return iso(d) ?? date;
}

/** `date` moved by whole months; a day the new month does not have becomes its last (31 Jan -> 28 Feb). */
export function addMonths(date: string, months: number): string {
  const d = parseIso(date)!, year = d.getUTCFullYear(), month = d.getUTCMonth() + months;
  const last = utc(year, month + 1, 0).getUTCDate();
  return iso(utc(year, month, Math.min(d.getUTCDate(), last))) ?? date;
}

export interface Day { iso: string; day: number; /** Belongs to the month before or after. */ outside: boolean }

/** The month of `date` in six weeks, always, so the panel keeps its height from month to month. */
export function monthWeeks(date: string, firstDay: number): Day[][] {
  const month = parseIso(date)!.getUTCMonth(), first = `${date.slice(0, 8)}01`;
  const lead = (parseIso(first)!.getUTCDay() - firstDay + 7) % 7;
  return Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, i) => {
    const d = parseIso(first)!;
    d.setUTCDate(1 + w * 7 + i - lead);
    return { iso: iso(d) ?? "", day: d.getUTCDate(), outside: d.getUTCMonth() !== month };
  }));
}

export const monthTitle = (date: string): string => `${MONTHS[parseIso(date)!.getUTCMonth()]} ${date.slice(0, 4)}`;
/** "Saturday, 26 December 2026": how a day is read out. */
export function dayName(date: string): string {
  const d = parseIso(date)!;
  return `${WEEKDAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${date.slice(0, 4)}`;
}
/** Column heads, starting at `firstDay`. */
export const weekdayNames = (firstDay: number): string[] => WEEKDAYS.map((_, i) => WEEKDAYS[(firstDay + i) % 7]!);

/** Where a key takes the focus from `date`; null when the key is not the calendar's. */
export function keyMove(key: string, shift: boolean, date: string, firstDay: number): string | null {
  const intoWeek = (parseIso(date)!.getUTCDay() - firstDay + 7) % 7;
  switch (key) {
    case "ArrowLeft": return addDays(date, -1);
    case "ArrowRight": return addDays(date, 1);
    case "ArrowUp": return addDays(date, -7);
    case "ArrowDown": return addDays(date, 7);
    case "Home": return addDays(date, -intoWeek);
    case "End": return addDays(date, 6 - intoWeek);
    case "PageUp": return addMonths(date, shift ? -12 : -1);
    case "PageDown": return addMonths(date, shift ? 12 : 1);
    default: return null;
  }
}

/** Where the panel goes: under the box, above it when there is no room below, and never past an edge of the window. */
export function panelSpot(box: { left: number; top: number; bottom: number }, panel: { width: number; height: number }, view: { width: number; height: number }): { left: number; top: number } {
  const GAP = 4, EDGE = 8;
  const below = box.bottom + GAP, above = box.top - GAP - panel.height;
  const top = below + panel.height <= view.height - EDGE ? below : above >= EDGE ? above : Math.max(EDGE, view.height - EDGE - panel.height);
  return { left: Math.max(EDGE, Math.min(box.left, view.width - EDGE - panel.width)), top };
}
