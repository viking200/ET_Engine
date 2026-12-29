import { api } from "../api";
import { displayCase } from "../combo";
import { shortDate, type Tone } from "../cycleView";
import { loadInto, placeIn } from "../errorView";
import { NO_REWARDS, updateFailed } from "../failedUpdate";
import { formatPaise } from "../money";
import { readAll } from "../pageReads";
import {
  type CapFilter, capMeter, capReadout, cardName, endedCaps, entryMarks, entryName, filterCaps, fullestCap, LEDGER_NOTE, ledgerMeta, ledgerTotals,
  type LedgerTotals, rewardText, splitEntries, splitPeriods, windowPeriod, windowType, windowValue,
} from "../rewardsView";
import { keepArrowStep } from "../selectKeys";
import { bone, pageFrame, skeleton } from "../skeleton";
import type { Ctx, FrameCtx } from "../state";
import type { CapUsage, Card, CycleSummary, LedgerRow } from "../types";
import { empty, freshId, h, select, slideRoom, spokenLine, todayIso } from "../ui";

/** Ledger entries shown at a time, as in the transaction history. */
const PAGE = 25;

const toned = (base: string, tone: Tone): string => (tone ? `${base} tone-${tone}` : base);
/** In order of weight: filled (coral), tinted (amber), outlined (no tone: worth knowing, nothing to do). */
const pill = (text: string, tone: Tone): HTMLElement => h("span", { class: toned("badge tone-badge", tone) }, text);
const dot = (text: string, tone: Tone): HTMLElement => h("span", { class: toned("rw-dot", tone) }, text);

/** In layers: what was earned, how full the caps are (the latest period of each first), and the entries behind it. */
export async function renderRewards(ctx: Ctx): Promise<HTMLElement> {
  const uid = ctx.user.user_id;
  const entries = ctx.read("ledger"); // asked for along with the rest, not after it
  entries.catch(() => undefined);     // said further down, where they would stand
  const [cards, caps, cycles] = await Promise.all([ctx.read("cards"), ctx.read("caps"),
    ctx.read("cycles").then((e) => e.data).catch(() => [] as CycleSummary[])]); // only for when a cycle ends: the page works without
  const root = h("div", { class: "stack rewards-page layered" });
  if (!cards.length) { root.append(h("div", { class: "panel" }, empty("No cards yet — add one in Setup."))); return root; }
  // no cap and no entry: after an update that failed that does not say that nothing was earned
  if (!caps.length && (await entries.catch(() => null))?.length === 0 && updateFailed((await ctx.health()).env?.run)) {
    root.append(h("section", { class: "panel" }, empty(NO_REWARDS)));
    return root;
  }
  keepArrowStep(root);
  const ended = endedCaps(caps, cycles, todayIso());
  const cardOptions: [string, string][] = [["", "All cards"], ...cards.map((c) => [c.card_id, c.display_name] as [string, string])];

  const strip = h("section", { class: "panel rw-strip", "aria-label": "Rewards at a glance" });
  const host = h("div"), place = placeIn<HTMLElement>(h, host, 4);
  const found = spokenLine(); // what came of the choice, above the entries that take each other's place
  const filter = { card_id: "", entry_type: "" };
  const zeros = { open: false }; // closed to start with; as the user left it when a filter redraws the list
  let latest = 0;
  let first: Promise<LedgerRow[]> | null = entries;
  // a filter change that fails says why, with Retry, instead of leaving the entries of the choice before
  const load = (): Promise<void> => {
    const turn = ++latest, whole = !filter.card_id && !filter.entry_type, known = first;
    first = null; // Retry, and every choice made later, asks anew
    if (!known) found.say(""); // so that the same number is said again of another choice, and nothing of one that fails
    return loadInto<HTMLElement, LedgerRow[]>(h, { wait: place.wait, show: (n) => { if (turn === latest) place.show(n); } }, "The reward ledger",
      async () => (await (known ?? readAll((offset) => api.rewardLedger(uid, { ...filter, offset })))).reverse(), // the server lists the oldest first
      (rows) => {
        if (whole) strip.replaceChildren(...glance(cards, caps, ended, ledgerTotals(cards, rows))); // the strip is about everything, not the filters
        if (turn === latest) found.say(...foundWords(rows));
        return ledger(cards, rows, zeros);
      });
  };
  strip.append(...glance(cards, caps, ended, null)); // the caps are known even if the ledger cannot be read
  await load();

  root.append(strip, capSection(cards, caps, ended, cardOptions),
    h("section", { class: "panel" }, h("h2", null, "Reward ledger"),
      h("p", { class: "muted" }, LEDGER_NOTE),
      filterBar([
        { name: "card", label: "Card", options: cardOptions, set: (v) => { filter.card_id = v; } },
        { name: "type", label: "Entry type", options: [["", "All entries"], ["ACCRUAL", "Accruals"], ["CLAWBACK", "Reversals"]], set: (v) => { filter.entry_type = v; } },
      ], () => void load(), "Filter the reward ledger"), found.el, host));
  return root;
}

/** The page until its figures have come. */
export function rewardsFrame({ shape }: FrameCtx): HTMLElement {
  if (!shape.count("cards", 1)) return pageFrame<HTMLElement>(h, "rewards-page", h("section", { class: "panel" }));
  const b = (text: string): HTMLElement => bone<HTMLElement>(h, text), box = (text: string): HTMLSelectElement => select("", [["", text]], ""), filters = (...of: string[]) => h("div", { class: "rw-filters", inert: true }, h("div", { class: "filter-grid" }, of.map(box)));
  return pageFrame<HTMLElement>(h, "rewards-page",
    h("section", { class: "panel rw-strip" }, h("div", { class: "rw-tiles" },
      tile(h("span", { class: "rw-heading" }, "Rewards earned (net)", h("span", { class: "rw-when" }, "All time")), b("₹0,000.00"), "reward", b("All cards, since Mon 0000")),
      tile(b("Fullest of 0 caps"), b("00%"), "clear", h("div", { class: "cap-track" }), b("The card, Mon 0000 · ₹0,000.00 left")),
      tile("Entries that earned", b("00 of 00"), "clear", b("0 entries at zero")))),
    h("section", { class: "panel" }, h("h2", null, "Reward cap usage"), ...(shape.count("caps", 1) ? [capLegend(), filters("All cards", "All merchants", "All categories", "All windows"), skeleton<HTMLElement>(h, shape.count("caps", 1, 3))] : [])),
    h("section", { class: "panel" }, h("h2", null, "Reward ledger"), h("p", { class: "muted" }, LEDGER_NOTE), filters("All cards", "All entries"), skeleton<HTMLElement>(h, shape.count("ledger", 4, 8))));
}

// --- filters ---------------------------------------------------------------------------------------------------------
interface Picker { name: string; label: string; options: [string, string][]; set(value: string): void }

/** The dropdowns of a section and, once any of them is set, a chip for each that takes it back (and a button for all). `name`: of the group
 *  they are. Both of the page have one for the card. */
function filterBar(pickers: Picker[], changed: () => void, name: string): HTMLElement {
  const selects = pickers.map((p) => {
    const s = select(p.name, p.options, "");
    s.setAttribute("aria-label", p.label);
    s.addEventListener("change", () => { p.set(s.value); update(); });
    return s;
  });
  const chips = slideRoom();
  const update = (): void => {
    const on = selects.map((_, i) => i).filter((i) => selects[i]!.value);
    chips.replaceChildren(...(on.length ? [h("div", { class: "rw-chips", role: "group", "aria-label": "Active filters" },
      on.map((i) => {
        const words = `${pickers[i]!.label}: ${selects[i]!.selectedOptions[0]!.text}`;
        return h("button", { type: "button", class: "rw-chip", "aria-label": `Remove filter ${words}`, onclick: () => clear([i]) }, words, h("span", { "aria-hidden": "true" }, "×"));
      }),
      on.length > 1 ? h("button", { type: "button", class: "btn ghost sm", onclick: () => clear(on) }, "Clear all") : null)] : []));
    changed();
  };
  const clear = (which: number[]): void => {
    for (const i of which) { selects[i]!.value = ""; pickers[i]!.set(""); }
    selects[which[0]!]!.focus(); // the chip goes: on to the dropdown it was about
    update();
  };
  return h("div", { class: "rw-filters", role: "group", "aria-label": name }, h("div", { class: "filter-grid" }, selects), chips.el);
}

// --- at a glance -----------------------------------------------------------------------------------------------------
const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

const tile = (label: HTMLElement | string, value: HTMLElement | string, tone: Tone, ...below: (HTMLElement | string)[]): HTMLElement => h("div", { class: toned("rw-tile", tone) },
  h("div", { class: "rw-label" }, label), h("div", { class: "rw-value" }, value), below.map((b) => (typeof b === "string" || b.matches(".bone") ? h("div", { class: "rw-sub" }, b) : b)));

function glance(cards: Card[], caps: CapUsage[], ended: ReadonlySet<CapUsage>, t: LedgerTotals | null): HTMLElement[] {
  const top = fullestCap(caps, ended), meter = top && capMeter(top.cap);
  const earned = !t ? "—" : [t.cashback_paise === null ? "" : formatPaise(t.cashback_paise), t.points === null ? "" : `${t.points} pts`].filter(Boolean).join(" + ") || formatPaise(0);
  const whose = cards.length === 1 ? cards[0]!.display_name : "All cards";
  return [
    h("div", { class: "rw-tiles" },
      // how far the figure reaches, at a glance: all time, whose, and since when
      tile(h("span", { class: "rw-heading" }, "Rewards earned (net)", h("span", { class: "rw-when" }, "All time")), earned, "reward",
        h("div", { class: "rw-scope" }, `${whose}${t?.since ? `, since ${t.since}` : ""}`),
        ...(!t ? ["The ledger could not be read"] : t.reversals ? [`After ${count(t.reversals, "reversal", "reversals")}`] : [])),
      top && meter
        ? tile(top.of > 1 ? `Fullest of ${top.of} current caps` : "Cap used", meter.label, meter.tone, track(meter.percent),
          `${cardName(cards, top.cap.card_id)}, ${windowPeriod(top.cap.cap_window_key)} · ${meter.note || capReadout(top.cap).left}`)
        : tile("Cap used", "—", "", caps.length ? "Nothing used in the current period" : "No capped rewards yet"),
      tile("Entries that earned", t ? `${t.earning} of ${t.earning + t.zero}` : "—", "clear", ...(t ? [`${count(t.zero, "entry", "entries")} at zero`] : []))),
    ...(t?.unsettled ? [h("p", { class: "rw-quiet" }, dot(`${count(t.unsettled, "reward is", "rewards are")} not settled yet.`, "due"))] : []),
  ];
}

// --- caps ------------------------------------------------------------------------------------------------------------
/** The bar alone, its three zones marked; whoever draws it says the percentage in words beside it. */
const track = (percent: number): HTMLElement => h("div", { class: "cap-track", "aria-hidden": "true" }, h("div", { class: "cap-fill", style: `--pct:${percent}` }), h("div", { class: "cap-marks" }));

/** One cap window. Each is an entry of its own, also where its figures equal its neighbour's: a cap starts over each time. One that has
 *  ended is history, in grey. `tagged`: it says so, or how near the cap it is; among older periods, all of them ended, that is no news. */
function capItem(cards: Card[], c: CapUsage, ended: boolean, tagged: boolean): HTMLLIElement {
  const m = capMeter(c, ended), money = capReadout(c, ended);
  return h("li", { class: ended ? "cap ended" : `cap tone-${m.tone}` },
    h("div", { class: "cap-window" }, h("strong", null, windowPeriod(c.cap_window_key)), h("div", { class: "muted" }, `Per ${windowType(c.cap_window_type)}`)),
    h("div", { class: "cap-card" }, cards.length > 1 ? h("div", null, cardName(cards, c.card_id)) : null, h("div", { class: cards.length > 1 ? "muted" : "" }, c.rule_names.join(", "))),
    h("div", { class: "cap-meter" }, h("div", { class: "cap-share" }, h("strong", null, m.label), h("span", null, money.used)), track(m.percent)),
    h("div", { class: "cap-left" }, h("strong", null, money.left), tagged && m.note ? pill(m.note, m.tone) : null));
}

/** `ended`: one of the periods listed first has, which is said only then. */
const capLegend = (ended = false): HTMLElement => h("p", { class: "cap-legend" }, h("span", null, "The last period each cap was used in."),
  dot("Under 75% used: plenty left", "clear"), dot("From 75%: near cap", "due"), dot("From 90%: almost or fully used", "late"), ended ? h("span", { class: "rw-dot ended" }, "Ended: nothing used since") : null);

function capSection(cards: Card[], caps: CapUsage[], ended: ReadonlySet<CapUsage>, cardOptions: [string, string][]): HTMLElement {
  const sec = h("section", { class: "panel" }, h("h2", null, "Reward cap usage"));
  if (!caps.length) { sec.append(h("p", { class: "muted" }, "No capped reward rules have been used yet.")); return sec; }
  const capFilter: CapFilter = { card_id: "", merchant: "", category: "", window: "" };
  const capHost = h("div"), found = spokenLine();
  const list = (rows: CapUsage[], cls: "latest" | "older") => h("ul", { class: `caps ${cls}` }, rows.map((c) => capItem(cards, c, ended.has(c), cls === "latest")));
  let olderOpen = false; // closed to start with; as the user left it when a filter redraws the list
  const show = () => {
    const { latest, older } = splitPeriods(filterCaps(caps, capFilter), ended);
    capHost.replaceChildren(...(latest.length ? [list(latest, "latest")] : []));
    if (latest.length) found.say(`${count(latest.length, "cap", "caps")}${older.length ? `, ${count(older.length, "older period", "older periods")}` : ""}`); else found.say("No caps match.", true);
    if (older.length) {
      capHost.append(h("details", { class: "disclosure show-all", open: olderOpen, ontoggle: (e: Event) => { olderOpen = (e.currentTarget as HTMLDetailsElement).open; } },
        h("summary", null, h("span", { class: "when-closed" }, `Show older periods (${older.length})`), h("span", { class: "when-open" }, "Hide older periods")),
        h("div", { class: "disclosure-body" }, list(older, "older"))));
    }
  };
  const unique = (values: string[], shown = (v: string) => v): [string, string][] => [...new Set(values)].sort().map((v) => [v, shown(v)]);
  const windows = new Map(caps.map((c) => [windowValue(c), `${windowPeriod(c.cap_window_key)} · ${windowType(c.cap_window_type)}`]));
  const picker = (key: keyof CapFilter, label: string, options: [string, string][]): Picker => ({ name: `cap_${key}`, label, options, set: (v) => { capFilter[key] = v; } });
  sec.append(
    capLegend(splitPeriods(caps, ended).latest.some((c) => ended.has(c))),
    filterBar([
      picker("card_id", "Card", cardOptions),
      picker("merchant", "Merchant", [["", "All merchants"], ...unique(caps.flatMap((c) => c.merchants), displayCase)]),
      picker("category", "Category", [["", "All categories"], ...unique(caps.flatMap((c) => c.categories))]),
      picker("window", "Window", [["", "All windows"], ...[...windows].sort((a, b) => b[0].localeCompare(a[0]))]),
    ], show, "Filter the caps"), found.el, capHost);
  show();
  return sec;
}

// --- ledger ----------------------------------------------------------------------------------------------------------
function entryItem(cards: Card[], r: LedgerRow): HTMLLIElement {
  const { kind, aside, flags } = entryMarks(r);
  return h("li", { class: `${toned("led-row", kind.tone)}${kind.tone ? "" : " zero"}` },
    h("div", { class: "led-who" }, h("div", { class: "led-name" }, entryName(r)),
      h("div", { class: "muted" }, dot(kind.text, kind.tone), ` · ${[aside, shortDate(r.txn_date), ledgerMeta(cards, r, cards.length > 1)].filter(Boolean).join(" · ")}`)),
    flags.length ? h("div", { class: "led-flags" }, flags.map((f) => pill(f.text, f.tone))) : null,
    h("div", { class: "led-reward num" }, rewardText(cards, r)));
}

/** Entries a page at a time, with how many of them are on screen. "Show more" is there twice once the second list is unfolded: of which it is, is
 *  in its description. */
function pagedEntries(cards: Card[], rows: LedgerRow[], label: string): HTMLElement[] {
  let shown = 0;
  const list = h("ul", { class: "led-list", id: freshId("entries"), "aria-label": label }), status = h("p", { class: "muted list-count" });
  const more = h("button", { type: "button", class: "btn sm", "aria-describedby": list.id, onclick: () => {
    const next = list.children.length;
    showMore();
    if (!more.hidden) return;
    const entry = list.children[next] as HTMLElement; // the button has gone: go on from the first new entry
    entry.tabIndex = -1;
    entry.focus({ preventScroll: true });
  } }, "Show more");
  const showMore = (): void => {
    list.append(...rows.slice(shown, shown + PAGE).map((r) => entryItem(cards, r)));
    shown = Math.min(shown + PAGE, rows.length);
    more.hidden = shown >= rows.length;
    status.textContent = `Showing ${shown} of ${rows.length}`;
  };
  showMore();
  return [list, h("div", { class: "row between led-foot" }, status, more)];
}

/** What a choice in the ledger comes to, for `spokenLine`: seen only where there is no entry to see. */
function foundWords(rows: LedgerRow[]): [words: string, shown?: boolean] {
  const { moving, zero } = splitEntries(rows);
  return rows.length ? [`${count(moving.length, "entry", "entries")} with a reward, ${zero.length} at zero`] : ["No ledger entries match.", true];
}

/** What gave or took something back; what came to nothing is kept apart, folded away. */
function ledger(cards: Card[], rows: LedgerRow[], zeros: { open: boolean }): HTMLElement {
  if (!rows.length) return h("div"); // `foundWords` says it
  const { moving, zero, capped } = splitEntries(rows);
  return h("div", null,
    moving.length ? pagedEntries(cards, moving, "Reward entries, newest first") : h("p", { class: "muted" }, "None of these entries earned or reversed a reward."),
    zero.length ? h("details", { class: "disclosure show-all led-zeros", open: zeros.open, ontoggle: (e: Event) => { zeros.open = (e.currentTarget as HTMLDetailsElement).open; } },
      h("summary", null,
        h("span", { class: "when-closed" }, `Transactions with zero rewards earned (${zero.length})`),
        h("span", { class: "when-open" }, "Hide zero-reward transactions"),
        capped ? h("span", { class: "led-why when-closed" }, `${capped} because of a cap`) : null), // the one reason worth opening it for
      h("div", { class: "disclosure-body" }, pagedEntries(cards, zero, "Entries with zero rewards, newest first"))) : null);
}
