// The statement-quarter cap option and the profile-name placeholder. vitest runs in node (no DOM), so the two page
// sources are read as text. Quarter dates are computed by the server; the web only labels the window it is given.
import { describe, expect, it } from "vitest";
import main from "./main.ts?raw";
import setup from "./pages/setup.ts?raw";
import { filterCaps, windowPeriod, windowType, windowValue } from "./rewardsView";
import { WINDOWS } from "./setupForm";
import type { CapUsage } from "./types";

const cap = (merchant: string, key: string, type: CapUsage["cap_window_type"] = "BILLING_QUARTER"): CapUsage => ({
  card_id: "C1", cap_group: merchant, cap_window_type: type, cap_window_key: key, cap_amount_paise: 10_000,
  accrued_paise: 8_000, clawed_back_paise: 0, used_paise: 8_000, remaining_paise: 2_000,
  rule_names: [merchant], merchants: [merchant], categories: [],
});

describe("billing quarter caps", () => {
  it("is offered in the rule modal", () => {
    expect(WINDOWS).toContainEqual(["BILLING_QUARTER", "Per billing quarter"]);
    expect(setup).toContain('select("cap_window", WINDOWS, was.cap_window)');
  });

  it("shows the statement quarter's own dates, including across a year end", () => {
    expect(windowType("BILLING_QUARTER")).toBe("billing quarter");
    expect(windowPeriod("2026-03-06..2026-06-05")).toBe("6 Mar 2026 – 5 Jun 2026");
    expect(windowPeriod("2026-12-06..2027-03-05")).toBe("6 Dec 2026 – 5 Mar 2027");
  });

  it("keeps each merchant rule's cap and each quarter separate", () => {
    const rows = [cap("FLIPKART", "2026-03-06..2026-06-05"), cap("CLEARTRIP", "2026-03-06..2026-06-05"),
      cap("MYNTRA", "2026-03-06..2026-06-05"), cap("MYNTRA", "2026-06-06..2026-09-05")];
    const all = { card_id: "", merchant: "", category: "", window: "" };
    expect(filterCaps(rows, { ...all, merchant: "MYNTRA" })).toEqual(rows.slice(2));
    expect(filterCaps(rows, { ...all, window: windowValue(rows[3]!) })).toEqual([rows[3]]);
  });
});

describe("profile name placeholder", () => {
  it("is neutral, not a person's name", () => {
    expect(main).toContain('placeholder: "e.g. Personal or Demo Ledger"');
    expect(main).not.toContain("Asha");
  });
});
