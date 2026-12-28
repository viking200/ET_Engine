// Suggestion lists for the Merchant / Category comboboxes. Pure (no DOM).
import type { KnownMerchant, MatchType, Rule } from "./types";

/** `hint`: what stands under the box once this one is in it. */
export interface ComboOption { value: string; label: string; meta?: string; keywords?: string; hint?: string }
/** `entry`: the text to send for this merchant. The box shows it in display casing. */
export interface EntryOption extends ComboOption { entry: string }

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();

/** An empty query (the box was just focused or clicked) lists everything; typing narrows the list. */
export function comboMatches(options: ComboOption[], query: string): ComboOption[] {
  const t = norm(query);
  return t ? options.filter((o) => norm(`${o.label} ${o.value} ${o.keywords ?? ""}`).includes(t)) : [...options];
}

/** Shown in place of a category for a merchant that so far only a reward rule names. */
export const RULE_ONLY = "Reward rule";

/** A name written all in capitals (a statement's, or one the server keeps so), as one would write it: "CORNER SHOP" ->
 *  "Corner Shop". Mixed case is left as typed, and so are short names, mostly initials ("KFC"). Only letter case changes. */
export function displayCase(name: string): string {
  if (name.trim().length <= 3 || name !== name.toUpperCase()) return name;
  const shown = name.toLowerCase().replace(/(^|[\s\-_/&(])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase());
  return shown.toUpperCase() === name ? shown : name; // a letter whose case does not convert back
}

/** The category of a purchase that is entered by hand is the one its merchant mapping sets, else OTHER (silver.py). A reward rule never
 *  gives it one, nor does what earlier purchases there were imported with: so theirs is only sure where a mapping is behind it. */
export const NEW_MERCHANT = "New merchant · category OTHER unless a merchant mapping sets one";
export function merchantHint(m: Pick<KnownMerchant, "category" | "source">): string {
  if (!m.category) return "In your reward rules · no transactions yet";
  if (m.source === "MAPPING" || m.category === "OTHER") return `Known merchant · category ${m.category}`;
  return `Known merchant · ${m.category} so far, but OTHER when entered here unless a merchant mapping sets one`;
}

/** The Add-transaction Merchant box: every known merchant (history, mappings, rules), shown as it is then entered. Typing
 *  finds it by its name too. */
export function entryOptions(merchants: KnownMerchant[]): EntryOption[] {
  return merchants.map((m) => {
    const shown = displayCase(m.entry_text);
    return { value: shown, label: shown, meta: m.category || RULE_ONLY, keywords: `${m.name} ${m.entry_text}`, entry: m.entry_text, hint: merchantHint(m) };
  });
}

/** What is sent for the text in the box: a known merchant's own text, which the pipeline resolves back to it, else as typed. */
export const entryText = (options: EntryOption[], typed: string): string => options.find((o) => o.value === typed)?.entry ?? typed;

/** What a merchant or category rule can name: what the user's history and merchant mappings already use, plus what
 *  their other rules name (so a rule made before any transaction is still offered). One entry per name, A to Z: the name as
 *  it is kept, shown in normal casing. */
export function ruleTargetOptions(target: MatchType, merchants: KnownMerchant[], rules: Rule[]): ComboOption[] {
  if (target === "DEFAULT") return [];
  const known = merchants.map((m) => (target === "MERCHANT" ? m.name : m.category));
  const ruled = rules.filter((r) => r.match_type === target).map((r) => r.match_value ?? "");
  const byKey = new Map<string, string>();
  for (const name of [...known, ...ruled]) if (name && !byKey.has(norm(name))) byKey.set(norm(name), name);
  return [...byKey.values()].sort((a, b) => a.localeCompare(b)).map((v) => ({ value: v, label: displayCase(v) }));
}

/** What is sent for the text in a rule's box: the name as it is kept when the box shows one from the list, else as typed. */
export const targetText = (options: readonly ComboOption[], typed: string): string => options.find((o) => o.label === typed)?.value ?? typed;
