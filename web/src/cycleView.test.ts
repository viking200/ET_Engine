/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { balanceView, canMarkCleared, CREDIT_NOTE, cycleFacts, cycleLabel, cycleStatusLabel, groupCycles, NOT_BILLED, payOffAmount,
  paymentStatusLabel, shortDate } from "./cycleView";
import { formatPaise } from "./money";
import overviewSource from "./pages/overview.ts?raw";
import transactionsSource from "./pages/transactions.ts?raw";
import type { CycleSummary, PaymentStatus } from "./types";

/** A gold_cycle_summary row as the API serves it (only the fields the Overview reads matter). */
function row(cycle: string, o: Partial<CycleSummary> = {}): CycleSummary {
  const [y, m] = cycle.split("-");
  return {
    card_id: "C1", billing_cycle: cycle, cycle_start_date: `${y}-${m}-01`, cycle_end_date: `${y}-${m}-28`,
    due_date: `${y}-${m}-28`, cycle_status: "BILLED", as_of_date: "2026-04-10",
    billed_paise: 0, payments_applied_paise: 0, credit_applied_paise: 0, net_due_paise: 0,
    outstanding_paise: 0, payment_status: "PAID", amount_due_paise: 0, credit_limit_paise: null, available_credit_paise: null,
    opening_balance_paise: 0, purchases_paise: 0, emi_installments_paise: 0, refunds_paise: 0, net_spend_paise: 0,
    fees_paise: 0, payments_paise: 0, closing_balance_paise: 0, total_due_paise: 0, emi_outstanding_principal_paise: 0,
    rewards_earned_paise: 0, rewards_clawed_back_paise: 0, net_rewards_paise: 0, cleared_cycle_clawback_paise: 0,
    net_reward_units: 0, reward_units_clawed_back: 0, txn_count: 0, ...o,
  };
}

/** Statement of `billed` with `paid` applied, status as the server derives it. */
function stmt(cycle: string, billed: number, paid: number, status: PaymentStatus, o: Partial<CycleSummary> = {}): CycleSummary {
  const net = billed - paid;
  return row(cycle, { billed_paise: billed, payments_applied_paise: paid, net_due_paise: net, outstanding_paise: Math.max(0, net), payment_status: status, ...o });
}

describe("paymentStatusLabel", () => {
  it("maps the server statuses to friendly labels and colours", () => {
    expect(paymentStatusLabel("PAID")).toEqual({ text: "Paid", kind: "ok" });
    expect(paymentStatusLabel("PARTIALLY_PAID")).toEqual({ text: "Partially Paid", kind: "warn" });
    expect(paymentStatusLabel("UNPAID")).toEqual({ text: "Unpaid", kind: "error" });
  });
});

describe("cycleLabel / shortDate", () => {
  it("formats cycle keys and ISO dates without timezone drift", () => {
    expect(cycleLabel("2026-03")).toBe("Mar 2026");
    expect(cycleLabel("2026-12")).toBe("Dec 2026");
    expect(cycleLabel("bad")).toBe("bad");
    expect(shortDate("2026-01-05")).toBe("5 Jan 2026");
    expect(shortDate("2026-01-31", false)).toBe("31 Jan");
    expect(shortDate("x")).toBe("x");
  });
});

describe("groupCycles", () => {
  // exact full payment, partial payment, zero payment, plus the open cycle; amount_due as the server sends it
  const rows = [
    stmt("2026-02", 50_000, 20_000, "PARTIALLY_PAID", { cycle_status: "PARTIAL", amount_due_paise: 30_000 }),
    stmt("2026-04", 20_000, 0, "UNPAID", { cycle_status: "OPEN", amount_due_paise: 60_000 }),
    stmt("2026-01", 100_000, 100_000, "PAID", { cycle_status: "CLEARED" }),
    stmt("2026-03", 30_000, 0, "UNPAID", { cycle_status: "BILLED", amount_due_paise: 60_000 }),
  ];

  it("separates the current cycle from statements (newest first)", () => {
    const g = groupCycles(rows);
    expect(g.current?.billing_cycle).toBe("2026-04");
    expect(g.statements.map((r) => r.billing_cycle)).toEqual(["2026-03", "2026-02", "2026-01"]);
    expect(g.statements.map((r) => paymentStatusLabel(r.payment_status).text)).toEqual(["Unpaid", "Partially Paid", "Paid"]);
    expect(g.upcoming).toEqual([]);
  });

  it("amount due is the server figure of the latest started cycle", () => {
    const g = groupCycles(rows);
    expect(g.amountDuePaise).toBe(60_000);
    expect(g.oldestUnpaid?.billing_cycle).toBe("2026-02");
  });

  it("never presents a cycle that starts after the as-of date as current or due", () => {
    const future = stmt("2026-05", 30_000, 0, "UNPAID", { cycle_status: "OPEN", amount_due_paise: 90_000 });
    const g = groupCycles([...rows, future]);
    expect(g.current?.billing_cycle).toBe("2026-04");
    expect(g.upcoming.map((r) => r.billing_cycle)).toEqual(["2026-05"]);
    expect(g.statements.some((r) => r.billing_cycle === "2026-05")).toBe(false);
    expect(g.amountDuePaise).toBe(60_000);
  });
});

describe("post-bill refund + extra payment (negative amount due)", () => {
  // March 1000 paid on Apr 5; Apr 10 refund 400; Apr 15 extra payment 5399 -> April closes at -5,799.00
  const march = stmt("2026-03", 100_000, 100_000, "PAID", { cycle_status: "CLEARED", closing_balance_paise: 100_000,
    purchases_paise: 100_000, rewards_earned_paise: 1_000, net_rewards_paise: 1_000, net_reward_units: 1_000 });
  const april = row("2026-04", { cycle_status: "CLEARED", opening_balance_paise: 100_000, refunds_paise: 40_000,
    payments_paise: 639_900, closing_balance_paise: -579_900, net_due_paise: -40_000, payment_status: "PAID",
    amount_due_paise: -579_900, credit_limit_paise: 20_000_000, available_credit_paise: 20_000_000,
    rewards_clawed_back_paise: 400, net_rewards_paise: -400, net_reward_units: -400, reward_units_clawed_back: 400 });
  const rows = [march, april].map((r) => ({ ...r, as_of_date: "2026-05-10" }));

  it("row figures reconcile with the statement closing", () => {
    for (const r of rows)
      expect(r.opening_balance_paise + r.billed_paise - r.refunds_paise - r.payments_paise).toBe(r.closing_balance_paise);
    expect(formatPaise(april.closing_balance_paise)).toBe("-₹5,799.00");
  });

  it("shows a negative amount due with the inline note text, limit unchanged", () => {
    const g = groupCycles(rows);
    expect(g.amountDuePaise).toBe(-579_900);
    expect(formatPaise(g.amountDuePaise)).toBe("-₹5,799.00");
    expect(CREDIT_NOTE).toBe("Lowers your next bill; credit limit stays unchanged");
    expect(CREDIT_NOTE).not.toMatch(/_/);           // no raw field names
    expect(g.availableCreditPaise).toBe(20_000_000);   // server clamps at the limit: surplus never adds to it
    expect(g.creditLimitPaise).toBe(20_000_000);
    expect(g.oldestUnpaid).toBeNull();
  });

  it("shows refunds and payments with the same (positive) sign as Statement details", () => {
    const facts = cycleFacts(rows[1]!, false);
    expect(facts.map((f) => [f.label, f.value])).toEqual([
      ["Opening", "₹1,000.00"], ["Billed", "₹0.00"], ["Refunds", formatPaise(april.refunds_paise)],
      ["Payments", formatPaise(april.payments_paise)],
    ]);
    expect(facts.every((f) => !/^[-−]/.test(f.value))).toBe(true);
  });

  it("keeps Credit surplus off cycle rows; a negative opening stays signed", () => {
    expect(balanceView(-579_900)).toEqual({ amount: "₹5,799.00", surplus: true });
    expect(balanceView(0)).toEqual({ amount: "₹0.00", surplus: false });
    const may = cycleFacts(row("2026-05", { opening_balance_paise: -579_900, billed_paise: 100_000, closing_balance_paise: -479_900 }), true);
    expect(may.map((f) => f.label)).toEqual(["Opening", "Spent so far", "Statement date"]);
    expect(may.map((f) => f.value)).toEqual(["-₹5,799.00", "₹1,000.00", "28 May 2026"]);
  });
  it("no limit set -> no available credit", () => {
    expect(groupCycles([{ ...march, as_of_date: "2026-05-10" }]).availableCreditPaise).toBeNull();
  });
});
describe("payOffAmount", () => {
  it("is the outstanding of the cycle plus older unpaid statements on the same card", () => {
    const rows = [
      stmt("2026-01", 100_000, 100_000, "PAID", { cycle_status: "CLEARED" }),
      stmt("2026-02", 50_000, 20_000, "PARTIALLY_PAID", { cycle_status: "PARTIAL" }),
      stmt("2026-03", 30_000, 0, "UNPAID"),
      stmt("2026-04", 20_000, 0, "UNPAID", { cycle_status: "OPEN" }),
      stmt("2026-02", 99_999, 0, "UNPAID", { card_id: "OTHER" }),
    ];
    expect(payOffAmount(rows, rows[2]!)).toBe(60_000);
    expect(payOffAmount(rows, rows[1]!)).toBe(30_000);
  });
});

describe("Mark cleared + cycle status badge", () => {
  const open = stmt("2026-04", 20_000, 0, "UNPAID", { cycle_status: "OPEN", amount_due_paise: 0 });
  const billed = stmt("2026-03", 30_000, 0, "UNPAID", { cycle_status: "BILLED", amount_due_paise: 30_000 });
  const partial = stmt("2026-02", 50_000, 20_000, "PARTIALLY_PAID", { cycle_status: "PARTIAL" });
  const paid = stmt("2026-01", 100_000, 100_000, "PAID", { cycle_status: "CLEARED" });
  const surplus = row("2026-03", { cycle_status: "CLEARED", payment_status: "PAID", net_due_paise: -40_000,
    closing_balance_paise: -40_000, amount_due_paise: -40_000 });

  it("is offered on billed statements with a balance left", () => {
    expect(canMarkCleared(billed)).toBe(true);
    expect(canMarkCleared(partial)).toBe(true);
  });

  it("is never offered on the open cycle, a paid statement or a credit surplus", () => {
    expect(canMarkCleared(open)).toBe(false);
    expect(canMarkCleared(paid)).toBe(false);
    expect(canMarkCleared(surplus)).toBe(false);
    expect(canMarkCleared({ ...billed, cycle_start_date: "2026-05-01" })).toBe(false); // not started yet
  });

  it("an open cycle with activity reads as not billed, never Unpaid, while Amount due is 0", () => {
    const g = groupCycles([open, paid]);
    expect(g.amountDuePaise).toBe(0);
    expect(g.oldestUnpaid).toBeNull();
    expect(cycleStatusLabel(g.current!)).toEqual(NOT_BILLED);
    expect(cycleStatusLabel(g.current!).text).not.toBe("Unpaid");
  });

  it("a billed statement with a balance shows Unpaid and is counted in Amount due", () => {
    const g = groupCycles([paid, billed, open].map((r) => ({ ...r, amount_due_paise: 30_000 })));
    expect(g.amountDuePaise).toBe(30_000);
    expect(g.oldestUnpaid?.billing_cycle).toBe("2026-03");
    expect(cycleStatusLabel(billed)).toEqual({ text: "Unpaid", kind: "error" });
    expect(cycleStatusLabel(partial).text).toBe("Partially Paid");
    expect(cycleStatusLabel(paid).text).toBe("Paid");
    expect(cycleStatusLabel(open)).toEqual(NOT_BILLED);
  });

  it("the Overview wires the action and the badge through these helpers", () => {
    expect(overviewSource).toContain('"Mark cleared"');
    expect(overviewSource).not.toContain("Mark paid");
    expect(overviewSource).toContain("canMarkCleared(r)");
    expect(overviewSource).toContain("cycleStatusLabel(r)");
    expect(overviewSource).not.toContain("paymentStatusLabel(");
    expect(transactionsSource).toContain("use “Mark cleared” on a billed cycle in Overview");
  });
});

describe("statement date vs due date", () => {
  const open = stmt("2027-01", 25_000, 0, "UNPAID", { cycle_status: "OPEN", cycle_start_date: "2026-12-13",
    cycle_end_date: "2027-01-12", due_date: "2027-01-27", closing_balance_paise: 25_000 });
  const pick = (r: CycleSummary, current: boolean) =>
    cycleFacts(r, current).filter((f) => /date/i.test(f.label)).map((f) => [f.label, f.value]);

  it("labels the current cycle's statement date and its due date separately", () => {
    expect(pick(open, true)).toEqual([["Statement date", "12 Jan 2027"], ["Due date", "27 Jan 2027"]]);
  });

  it("shows a billed statement's due date only, and none when nothing is owed", () => {
    expect(pick({ ...open, cycle_status: "BILLED" }, false)).toEqual([["Due date", "27 Jan 2027"]]);
    expect(pick({ ...open, outstanding_paise: 0 }, true)).toEqual([["Statement date", "12 Jan 2027"]]);
    expect(pick({ ...open, outstanding_paise: 0 }, false)).toEqual([]);
  });

  it("does not repeat the closing date on the Current Cycle card or use vague date wording", () => {
    expect(overviewSource).not.toMatch(/Closes |Pay by|Due by/);
    expect(overviewSource).toContain('kpi("Current Cycle", formatPaise(g.current.billed_paise))');
  });
});

// No DOM in vitest: these guard what the page source may render.
describe("Overview declutter", () => {
  it("has no clawback sub-lines", () => {
    expect(overviewSource).not.toMatch(/claw/i);
  });

  it("shows the credit note once, under Amount due only", () => {
    expect(overviewSource.match(/CREDIT_NOTE \: null/g)).toHaveLength(1);
    expect(overviewSource).not.toMatch(/lowers your next bill\.|cycle-note/i);
  });

  it("has no explanatory copy and the current cycle card is named", () => {
    expect(overviewSource).toContain('kpi("Current Cycle"');
    expect(overviewSource).not.toMatch(/This cycle so far|Tracked separately|Closing = opening/);
  });

  it("labels Credit surplus once, under Closing in Statement details", () => {
    expect(overviewSource.match(/"Credit surplus"/g)).toHaveLength(1);
    expect(overviewSource.match(/balanceCell\(r\./g)).toEqual(["balanceCell(r."]);
    expect(overviewSource).toContain("balanceCell(r.closing_balance_paise)");
  });

  it("renders cycle rows from cycleFacts and balances through balanceView", () => {
    expect(overviewSource).toContain("cycleFacts(r, isCurrent)");
    expect(overviewSource).not.toMatch(/formatPaise\(r\.closing_balance_paise\)/);
    expect(overviewSource).not.toContain("title:");
  });
});
