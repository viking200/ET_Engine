// Suggestion lists for the Merchant / Category comboboxes. Pure (no DOM).
import type { KnownMerchant, MatchType, Rule } from "./types";

export interface ComboOption { value: string; label: string; meta?: string; keywords?: string }

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();

/** An empty query (the box was just focused or clicked) lists everything; typing narrows the list. */
export function comboMatches(options: ComboOption[], query: string): ComboOption[] {
  const t = norm(query);
  return t ? options.filter((o) => norm(`${o.label} ${o.value} ${o.keywords ?? ""}`).includes(t)) : [...options];
}

/** Shown in place of a category for a merchant that so far only a reward rule names. */
export const RULE_ONLY = "Reward rule";

/** The Add-transaction Merchant box: every known merchant (history, mappings, rules); picking one enters the text
 *  the pipeline resolves back to it. */
export function entryOptions(merchants: KnownMerchant[]): ComboOption[] {
  return merchants.map((m) => ({ value: m.entry_text, label: m.name, meta: m.category || RULE_ONLY, keywords: m.entry_text }));
}

/** What a merchant or category rule can name: what the user's history and merchant mappings already use, plus what
 *  their other rules name (so a rule made before any transaction is still offered). One entry per name, A to Z. */
export function ruleTargetOptions(target: MatchType, merchants: KnownMerchant[], rules: Rule[]): ComboOption[] {
  if (target === "DEFAULT") return [];
  const known = merchants.map((m) => (target === "MERCHANT" ? m.name : m.category));
  const ruled = rules.filter((r) => r.match_type === target).map((r) => r.match_value ?? "");
  const byKey = new Map<string, string>();
  for (const name of [...known, ...ruled]) if (name && !byKey.has(norm(name))) byKey.set(norm(name), name);
  return [...byKey.values()].sort((a, b) => a.localeCompare(b)).map((v) => ({ value: v, label: v }));
}
