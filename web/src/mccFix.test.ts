import { describe, expect, it, vi } from "vitest";
import {
  applyFix, applyMccFix, dismissReceipt, fixOffers, LIST_LIMIT, type MccApi, mccDiff, type MccReceipt, receiptsFor, receiptView,
  undoMccFix, withoutExamples,
} from "./mccFix";
import { all, h, press, tags, text } from "./fakeEl";
import type { MccChange, MccMismatch, MccPurchase, RunPayload } from "./types";

const purchases = (n: number): MccPurchase[] => Array.from({ length: n }, (_, i) =>
  ({ txn_id: `t${i}`, txn_date: "2026-03-05", amount_paise: 10_000 + i, merchant: `Corner Cafe ${i}` }));
const offer = (o: Partial<MccMismatch> = {}): MccMismatch => ({
  rule_id: "r1", rule_name: "Dining", card_id: "c1", card_name: "My Card", merchant: "CORNER CAFE",
  mcc_code: "5999", rule_mcc_code: "5311, 5411, 5811", purchases: purchases(2), ...o,
});
const receipt = (o: Partial<MccReceipt> = {}): MccReceipt => ({
  rule_id: "r1", rule_name: "Dining", card_name: "My Card", merchant: "CORNER CAFE", added: ["5999"],
  previous: "5311, 5411, 5811", updated: "5311, 5411, 5811, 5999", purchases: purchases(2), ...o,
});
const answer = (o: Partial<MccChange> = {}) => ({
  rule: { rule_id: "r1", rule_name: "Dining", mcc_code: "5311, 5411, 5811, 5999" }, previous_mcc_code: "5311, 5411, 5811",
  added: ["5999"], removed: [], purchases: purchases(2), pipeline: null, ...o,
}) as MccChange;
const fakeApi = (res: MccChange = answer()) => {
  const changeRuleMccs = vi.fn<MccApi["changeRuleMccs"]>(async () => res);
  return { changeRuleMccs };
};
const noop = { undo: () => undefined, dismiss: () => undefined };

describe("MCC fix offers", () => {
  it("gives one button per rule and code, and writes nothing until it is pressed", () => {
    const onFix = vi.fn();
    const view = fixOffers(h, [offer(), offer({ mcc_code: "5814", purchases: purchases(1) })], onFix);
    expect(tags(view, "button").map(text)).toEqual(["Add MCC 5999 to rule", "Add MCC 5814 to rule"]);
    expect(text(tags(view, "p")[0]!)).toBe("CORNER CAFE on My Card: 2 purchases with MCC 5999. Rule “Dining” allows 5311, 5411, 5811.");
    expect(text(tags(view, "p")[1]!)).toContain("1 purchase with MCC 5814");
    expect(onFix).not.toHaveBeenCalled();
    press(view, "Add MCC 5999 to rule");
    expect(onFix).toHaveBeenCalledTimes(1);
    expect(onFix.mock.calls[0]![0].mcc_code).toBe("5999");
  });

  it("applies the one code and keeps a receipt of what changed", async () => {
    const api = fakeApi();
    await expect(applyMccFix(api, "u-apply", offer())).resolves.toEqual({ changed: true, run: null });
    expect(api.changeRuleMccs.mock.calls).toEqual([["u-apply", "r1", { add: ["5999"] }]]);
    expect(receiptsFor("u-apply")).toEqual([receipt()]);
    expect(receiptsFor("someone-else")).toEqual([]);
  });

  it("keeps no receipt when the rule already had the code", async () => {
    await expect(applyMccFix(fakeApi(answer({ added: [] })), "u-same", offer())).resolves.toMatchObject({ changed: false });
    expect(receiptsFor("u-same")).toEqual([]);
  });

  it("cuts a long list of offers behind Show more / Show less", () => {
    const view = fixOffers(h, Array.from({ length: 11 }, (_, i) => offer({ mcc_code: String(5000 + i) })), () => undefined);
    expect(tags(tags(view, "summary")[0]!, "span").map(text)).toEqual(["Show 3 more mismatches", "Show less"]);
    expect(tags(view, "button")).toHaveLength(11);
  });

  it("drops the spelled-out examples the offers replace", () => {
    expect(withoutExamples("conflicting_rule_mccs=1; txn_mcc_contradicts_rule=2; mcc_mismatch=5999|5311|CAFE"))
      .toBe("conflicting_rule_mccs=1; txn_mcc_contradicts_rule=2");
  });
});

describe("apply feedback", () => {
  const ui = () => ({ toast: vi.fn(), refresh: vi.fn(async () => undefined) });

  it("is the receipt alone: no toast repeats it, and the page is refreshed once", async () => {
    for (const status of ["SUCCESS", "WARN", "DQ_FAILED", null] as const) {
      const user = `u-quiet-${status}`, u = ui();
      await applyFix(fakeApi(answer({ pipeline: status ? ({ status } as RunPayload) : null })), user, offer(), u);
      expect(u.toast).not.toHaveBeenCalled();
      expect(u.refresh).toHaveBeenCalledTimes(1);
      expect(receiptsFor(user)).toHaveLength(1);
    }
  });

  it("still reports a run that failed", async () => {
    const u = ui();
    await applyFix(fakeApi(answer({ pipeline: { status: "FAILED" } as RunPayload })), "u-failed-run", offer(), u);
    expect(u.toast).toHaveBeenCalledTimes(1);
    expect(u.toast.mock.calls[0]![0]).toMatchObject({ kind: "error", title: "Your change could not be processed." });
  });

  it("says so when the rule already had the code, as there is no receipt to show", async () => {
    const u = ui();
    await applyFix(fakeApi(answer({ added: [] })), "u-had-it", offer(), u);
    expect(u.toast.mock.calls).toEqual([[{ kind: "info", title: "MCC 5999 was already on the rule.", lines: [] }]]);
    expect(receiptsFor("u-had-it")).toEqual([]);
  });
});

describe("MCC fix receipt", () => {
  it("shows card, rule, merchant, count and both lists, with only the added code in bold", () => {
    const view = receiptView(h, receipt(), noop);
    const facts = Object.fromEntries(all(view, (x) => x.attrs.class === "fact").map((f) => [text(tags(f, "dt")[0]!), text(tags(f, "dd")[0]!)]));
    expect(facts).toEqual({
      Card: "My Card", Rule: "Dining", Merchant: "CORNER CAFE", "Purchases affected": "2",
      "Previous MCCs": "5311, 5411, 5811", "Updated MCCs": "5311, 5411, 5811, 5999",
    });
    expect(tags(view, "strong").map(text)).toEqual(["5999"]);
    expect(tags(view, "li").map(text)[0]).toBe("5 Mar 2026 · Corner Cafe 0 · ₹100.00");
  });

  it("marks exactly the codes the previous list lacked", () => {
    expect(mccDiff("5311", "5311, 5999, 6000").filter((c) => c.added).map((c) => c.code)).toEqual(["5999", "6000"]);
    expect(mccDiff(null, "5999")).toEqual([{ code: "5999", added: true }]);
  });

  it("lists up to the limit and puts the rest behind Show N more", () => {
    const short = receiptView(h, receipt({ purchases: purchases(LIST_LIMIT) }), noop);
    expect(tags(short, "details")).toHaveLength(0);
    expect(tags(short, "li")).toHaveLength(LIST_LIMIT);
    const long = receiptView(h, receipt({ purchases: purchases(23) }), noop);
    const [first, rest] = tags(long, "ul");
    expect([tags(first!, "li").length, tags(rest!, "li").length]).toEqual([LIST_LIMIT, 23 - LIST_LIMIT]);
    const more = tags(long, "details")[0]!;
    expect(text(tags(more, "summary")[0]!)).toContain(`Show ${23 - LIST_LIMIT} more purchases`);
    expect(more.attrs.open).toBeUndefined();
    expect(all(more, (x) => x === rest)).toHaveLength(1);
  });
});

describe("MCC fix Undo", () => {
  it("has its own button, which asks before anything is written", () => {
    const undo = vi.fn();
    const r = receipt();
    press(receiptView(h, r, { undo, dismiss: () => undefined }), "Undo");
    expect(undo.mock.calls[0]![0]).toBe(r);
  });

  it("removes only the added code and takes the receipt down", async () => {
    await applyMccFix(fakeApi(), "u-undo", offer());
    const api = fakeApi(answer({ added: [], removed: ["5999"] }));
    await undoMccFix(api, "u-undo", receiptsFor("u-undo")[0]!);
    expect(api.changeRuleMccs.mock.calls).toEqual([["u-undo", "r1", { remove: ["5999"] }]]);
    expect(receiptsFor("u-undo")).toEqual([]);
  });

  it("keeps the receipt when the Undo fails, so it can be tried again", async () => {
    await applyMccFix(fakeApi(), "u-fail", offer());
    const api = { changeRuleMccs: async () => { throw new Error("offline"); } };
    await expect(undoMccFix(api, "u-fail", receiptsFor("u-fail")[0]!)).rejects.toThrow("offline");
    expect(receiptsFor("u-fail")).toHaveLength(1);
    dismissReceipt("u-fail", receiptsFor("u-fail")[0]!);
    expect(receiptsFor("u-fail")).toEqual([]);
  });
});
