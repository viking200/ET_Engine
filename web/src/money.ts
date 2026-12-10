// Deterministic ₹/% <-> integer paise/bps conversion. Pure string/integer handling: no float arithmetic
// (no parseFloat, no `* 100`, no toFixed) is ever applied to a money or rate value.

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

export class ParseError extends Error {}

/** Strip a leading ₹/Rs symbol, thousands separators and spaces; returns the bare decimal text. */
function cleanDecimal(input: string, symbol: RegExp): string {
  return input.trim().replace(symbol, "").replace(/[,\s_]/g, "");
}

/** "1,234.5" -> [ "1234", "50" ] (fraction right-padded to `places` digits). Throws on anything else. */
function splitDecimal(text: string, places: number, what: string): [string, string] {
  if (!/^\d*(\.\d*)?$/.test(text) || text === "" || text === ".") throw new ParseError(`Enter the ${what} as a plain number, e.g. 1250 or 1250.50`);
  const [whole = "", frac = ""] = text.split(".");
  if (frac.length > places) throw new ParseError(`The ${what} allows at most ${places} decimal place${places === 1 ? "" : "s"}`);
  return [whole === "" ? "0" : whole, frac.padEnd(places, "0")];
}

function toSafeInt(digits: string, what: string): number {
  const n = BigInt(digits);
  if (n > MAX_SAFE) throw new ParseError(`${what} is too large`);
  return Number(n);
}

/** "₹1,234.50" -> 123450 (integer paise). At most 2 decimals; non-negative. */
export function parseRupeesToPaise(input: string): number {
  const text = cleanDecimal(input, /^(₹|rs\.?|inr)\s*/i);
  const [whole, frac] = splitDecimal(text, 2, "amount in ₹");
  return toSafeInt(`${whole}${frac}`.replace(/^0+(?=\d)/, ""), "Amount");
}

/** "1.5%" -> 150 (integer basis points). At most 2 decimals, 0..100%. */
export function parsePercentToBps(input: string): number {
  const text = cleanDecimal(input, /^$/).replace(/%$/, "");
  const [whole, frac] = splitDecimal(text, 2, "percentage");
  const bps = toSafeInt(`${whole}${frac}`.replace(/^0+(?=\d)/, ""), "Percentage");
  if (bps > 10_000) throw new ParseError("A rate cannot exceed 100%");
  return bps;
}

/** Strict non-negative integer text -> number ("007" ok, "1.0" / "-1" / "1e3" rejected). */
export function parseWholeNumber(input: string, what: string): number {
  const t = input.trim();
  if (!/^\d+$/.test(t)) throw new ParseError(`${what} must be a whole number`);
  return toSafeInt(t, what);
}

function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  let rest = digits.slice(0, -3);
  const parts: string[] = [];
  while (rest.length > 2) {
    parts.unshift(rest.slice(-2));
    rest = rest.slice(0, -2);
  }
  if (rest) parts.unshift(rest);
  return `${parts.join(",")},${last3}`;
}

/** 123450 -> "₹1,234.50" (Indian digit grouping); negatives render as "-₹…". Integer math only. */
export function formatPaise(paise: number | null | undefined): string {
  if (paise === null || paise === undefined) return "—";
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const whole = Math.trunc(abs / 100);
  const frac = abs - whole * 100;
  return `${neg ? "-" : ""}₹${groupIndian(String(whole))}.${String(frac).padStart(2, "0")}`;
}

/** 150 -> "1.5%", 100 -> "1%", 25 -> "0.25%". */
export function formatBps(bps: number | null | undefined): string {
  if (bps === null || bps === undefined) return "—";
  const whole = Math.trunc(bps / 100);
  const frac = String(bps - whole * 100).padStart(2, "0").replace(/0+$/, "");
  return `${whole}${frac ? "." + frac : ""}%`;
}

/** paise -> editable text for a ₹ input ("1234.5" style kept exact: 123450 -> "1234.50", 123400 -> "1234"). */
export function paiseToInput(paise: number): string {
  const whole = Math.trunc(paise / 100);
  const frac = String(paise - whole * 100).padStart(2, "0");
  return frac === "00" ? String(whole) : `${whole}.${frac}`;
}

export function bpsToInput(bps: number): string {
  return formatBps(bps).replace("%", "");
}
