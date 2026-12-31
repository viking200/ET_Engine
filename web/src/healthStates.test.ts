/// <reference types="vite/client" />
// System Health, end to end at the level of its parts: what a warning says and offers, and how fix, Undo and Dismiss
// move it along. Rendered with the fake `h`, without a DOM.
import { describe, expect, it, vi } from "vitest";
import dqSrc from "./pages/dq.ts?raw";
import { createDismissals, DISMISSED_LOG_LABEL, visibleItems } from "./dismissals";
import { all, type El, h, press, tags, text } from "./fakeEl";
import { plainCheck } from "./healthText";
import { canDismiss, type DqWarning, dqFingerprint, dqWarnings, MCC_CHECK } from "./healthWarnings";
import { dismissalControls, findingRow, QUARANTINE_CHECK, quarantineOffer } from "./healthView";
import { applyFix, fixOffers, type MccApi, receiptsFor, receiptView, undoMccFix } from "./mccFix";
import type { DqResult, MccChange, MccMismatch } from "./types";

const check = (name: string, detail: string, o: Partial<DqResult> = {}): DqResult => ({
  run_id: "run1", check_name: name, layer: "SILVER", severity: "WARN", passed: false, checked_rows: 5, failed_rows: 1,
  metric_bps: null, threshold_bps: null, detail, checked_at: "2026-03-05T10:00:00", ...o,
});
const mismatch: MccMismatch = {
  rule_id: "r1", rule_name: "Dining", card_id: "c1", card_name: "My Card", merchant: "CAFE", mcc_code: "5814", rule_mcc_code: "5812",
  purchases: [{ txn_id: "t1", txn_date: "2026-03-05", amount_paise: 45_000, merchant: "Cafe" }],
};
const changed = (o: Partial<MccChange>): MccChange => ({
  rule: { rule_id: "r1", rule_name: "Dining", mcc_code: "5812, 5814" }, previous_mcc_code: "5812", added: ["5814"], removed: [],
  purchases: mismatch.purchases, pipeline: null, ...o,
}) as MccChange;
const labels = (n: El) => tags(n, "button").map(text);

describe("System Health wording", () => {
  it("the unreadable-rows warning refers to Quarantine with a quiet link, never a second Open Quarantine button", () => {
    const p = plainCheck(check(QUARANTINE_CHECK, "quarantined_rows=2"));
    expect(p).toMatchObject({ title: "Unreadable import rows", problems: ["2 rows from your last import could not be read and were left out."] });
    expect(p.fixes[0]).toMatch(/Quarantine lists which rows and why/);
    const row = findingRow<El>(h, p, "WARN", { offers: quarantineOffer<El>(h, "#/quarantine"), onDismiss: () => undefined });
    expect(labels(row)).toEqual(["Dismiss"]);
    expect(text(row)).not.toContain("Open Quarantine");
    expect(tags(row, "a").map((a) => [text(a), a.attrs.href, a.attrs.class])).toEqual([["See the rows in Quarantine", "#/quarantine", "text-link"]]);
  });

  it("an error has no Dismiss; a warning has, and says what it is in words, never the check's code", () => {
    const p = plainCheck(check("REFUND_EXCEEDS_PURCHASE", "over_refunded_purchases=1"));
    const err = findingRow<El>(h, p, "ERROR"), warn = findingRow<El>(h, p, "WARN", { onDismiss: () => undefined });
    expect(labels(err)).toEqual([]);
    expect(labels(warn)).toEqual(["Dismiss"]);
    expect(tags(err, "span").map(text)).toEqual(["Error"]);
    expect([err, warn].map((row) => [row.attrs.class, tags(row, "span")[0]!.attrs.class])).toEqual([["check-item tone-late", "badge tone-badge tone-late"], ["check-item tone-due", "badge tone-badge tone-due"]]); // a rail and a pill in its tone
    expect(text(warn)).toBe("Refund amountsWarningDismiss1 purchase was refunded for more than it cost.How to fix: On Transactions, delete the extra refund.");
  });
});

describe("several buttons of one name", () => {
  /** What the element that a button is described by says. */
  const about = (view: El, b: El): string => text(all(view, (x) => x.attrs.id === b.attrs["aria-describedby"])[0]!);

  it("every “Dismiss” is called that, by which the next one is found once one has gone, and is described by its own finding", () => {
    const p = (name: string, detail: string) => plainCheck(check(name, detail)), on = { onDismiss: () => undefined };
    const view = h("ul", null, findingRow<El>(h, p("REFUND_EXCEEDS_PURCHASE", "over_refunded_purchases=1"), "WARN", on), findingRow<El>(h, p(QUARANTINE_CHECK, "quarantined_rows=2"), "WARN", { ...on, subject: "Card “A”" }));
    const buttons = tags(view, "button");
    expect(buttons.map((b) => [text(b), b.attrs["aria-label"], about(view, b)])).toEqual([["Dismiss", undefined, "Refund amounts"], ["Dismiss", undefined, "Card “A”: Unreadable import rows"]]);
  });

  it("two rules that lack the same code have the same offer: each is described by its line", () => {
    const view = fixOffers<El>(h, [mismatch, { ...mismatch, rule_id: "r2", rule_name: "Snacks", merchant: "KIOSK" }], () => undefined), buttons = tags(view, "button");
    expect(buttons.map(text)).toEqual(Array(2).fill("Add MCC 5814 to rule"));
    expect(buttons.map((b) => about(view, b).split(" on ")[0])).toEqual(["CAFE", "KIOSK"]);
  });

  it("“Dismiss all” says of which section, where there are two", () => {
    const all_ = dismissalControls<El, string>(h, { activeCount: 2, log: [], describe: (heading) => ({ heading, text: "" }), onDismissAll: () => undefined, title: "setup-checks-title" }).dismissAll!;
    expect([text(all_), all_.attrs["aria-describedby"]]).toEqual(["Dismiss all", "setup-checks-title"]);
    for (const id of ["latest-update-title", "setup-checks-title"]) expect(dqSrc.split(`"${id}"`), id).toHaveLength(3); // on the heading and on the button
  });
});

describe("fix → receipt → Undo", () => {
  it("offers, applies, shows what changed, and takes back only what it added", async () => {
    const user = "u-health-flow";
    const changeRuleMccs = vi.fn<MccApi["changeRuleMccs"]>()
      .mockResolvedValueOnce(changed({}))
      .mockResolvedValueOnce(changed({ added: [], removed: ["5814"], rule: { rule_id: "r1", rule_name: "Dining", mcc_code: "5812" } as MccChange["rule"] }));
    const onFix = vi.fn();
    const offers = fixOffers<El>(h, [mismatch], onFix);
    expect(text(offers)).toBe("CAFE on My Card: 1 purchase with MCC 5814. Rule “Dining” allows 5812.Add MCC 5814 to rule");
    press(offers, "Add MCC 5814 to rule");
    expect(changeRuleMccs).not.toHaveBeenCalled();  // the page runs the fix; the offer only reports the click

    const ui = { toast: vi.fn(), refresh: vi.fn(async () => undefined) };
    await applyFix({ changeRuleMccs }, user, onFix.mock.calls[0]![0] as MccMismatch, ui);
    expect(ui.toast).not.toHaveBeenCalled();
    const [receipt] = receiptsFor(user);
    const view = receiptView<El>(h, receipt!, { undo: () => undefined, dismiss: () => undefined });
    expect(text(tags(view, "h2")[0]!)).toBe("MCC 5814 added to a rule");
    expect(labels(view)).toEqual(["Hide receipt", "Undo"]);  // not "Dismiss": hiding it is for this visit only
    const hide = vi.fn();
    press(receiptView<El>(h, receipt!, { undo: () => undefined, dismiss: hide }), "Hide receipt");
    expect(hide).toHaveBeenCalledWith(receipt, expect.anything());

    await undoMccFix({ changeRuleMccs }, user, receipt!);
    expect(changeRuleMccs.mock.calls.map((c) => c[2])).toEqual([{ add: ["5814"] }, { remove: ["5814"] }]);
    expect(receiptsFor(user)).toEqual([]);
  });

  it("a failed fix leaves no receipt behind, so nothing claims it was done", async () => {
    const user = "u-health-fail";
    await expect(applyFix({ changeRuleMccs: async () => { throw new Error("offline"); } }, user, mismatch,
      { toast: vi.fn(), refresh: vi.fn(async () => undefined) })).rejects.toThrow("offline");
    expect(receiptsFor(user)).toEqual([]);
  });
});

describe("Dismiss", () => {
  const section = () => createDismissals<DqWarning>("health-flow", dqFingerprint);
  const warnings = dqWarnings([check("DUPLICATE_TXN", "duplicate_txn_id=1"), check(MCC_CHECK, "txn_mcc_contradicts_rule=1")], [mismatch]);

  it("hides a warning into the read-only log; Dismiss all appears only with two or more", () => {
    const d = section(), user = "u";
    const before = visibleItems(d, user, warnings, (w) => canDismiss(w.check.severity));
    expect(dismissalControls<El, DqWarning>(h, { activeCount: before.warnings.length, log: d.log(user),
      describe: (w) => ({ heading: plainCheck(w.check).title, text: "" }), onDismissAll: () => undefined }).dismissAll).not.toBeNull();

    d.dismiss(user, warnings[0]!);
    const after = visibleItems(d, user, warnings, (w) => canDismiss(w.check.severity));
    expect(after.shown).toEqual([warnings[1]]);
    const controls = dismissalControls<El, DqWarning>(h, { activeCount: after.warnings.length, log: d.log(user),
      describe: (w) => ({ heading: plainCheck(w.check).title, text: plainCheck(w.check).problems.join(" ") }), onDismissAll: () => undefined });
    expect(controls.dismissAll).toBeNull();
    expect(text(tags(controls.log!, "summary")[0]!)).toBe(`${DISMISSED_LOG_LABEL} (1)`);
    expect(all(controls.log!, (x) => x.tag === "button")).toEqual([]);
  });

  it("a dismissed warning that comes back with something new in it is shown again", () => {
    const d = section(), user = "u";
    d.dismiss(user, warnings[1]!);
    const more = dqWarnings([warnings[1]!.check], [{ ...mismatch, purchases: [...mismatch.purchases, { ...mismatch.purchases[0]!, txn_id: "t2" }] }]);
    expect(d.active(user, more)).toEqual(more);
    expect(d.active(user, [warnings[1]!])).toEqual([]);
  });
});
