// Parity: every alert test once more in a browser without Web Locks, where tabs take no turns. The same alerts, records and
// words have to come out. (Each test file gets its own copy of `browser`, so this one switches nothing off for the rest.)
import { expect, it } from "vitest";
import "./budgetAlerts.test";
import { browser, fakeEnv, memoryStore } from "./fakeNotify";
import "./notify.test";
import "./overviewAlerts.test";

browser.webLocks = false; // read by each test as it runs

it("runs without them", () => {
  expect(fakeEnv(null, memoryStore()).locks).toBeNull();
});
