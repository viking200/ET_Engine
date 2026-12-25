import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeNotifier, memoryStore } from "./fakeNotify";
import { askPermission, browserNotifyEnv, forgetSent, MAX_SENT, notifyOnce, permissionState, sentKey } from "./notify";

const refuse = () => { throw new Error("blocked"); };
const message = (key = "a") => ({ key, title: "Title", body: "Body" });

afterEach(() => vi.unstubAllGlobals());

describe("support and permission", () => {
  it.each(["default", "granted", "denied"] as const)("reads %s without asking", (permission) => {
    const fake = fakeNotifier(permission);
    expect(permissionState(fake.api)).toBe(permission);
    expect(fake.ask).not.toHaveBeenCalled();
  });

  it("a browser without notifications is unsupported", async () => {
    vi.stubGlobal("Notification", undefined);
    expect(browserNotifyEnv().api).toBeNull();
    expect(permissionState(null)).toBe("unsupported");
    expect(await askPermission(null)).toBe("unsupported");
  });

  it("asks only while unanswered, and gives the answer", async () => {
    const fake = fakeNotifier("default", "denied");
    expect(await askPermission(fake.api)).toBe("denied");
    expect(await askPermission(fake.api)).toBe("denied");
    expect(fake.ask).toHaveBeenCalledTimes(1);
    const granted = fakeNotifier("granted");
    expect(await askPermission(granted.api)).toBe("granted");
    expect(granted.ask).not.toHaveBeenCalled();
  });

  it("a prompt that fails leaves it unanswered", async () => {
    const fake = fakeNotifier("default");
    fake.ask.mockRejectedValueOnce(new Error("not from a click"));
    expect(await askPermission(fake.api)).toBe("default");
  });
});

describe("notifying once", () => {
  it("shows an alert once, also after a reload, and a different one again", () => {
    const fake = fakeNotifier(), store = memoryStore();
    expect(notifyOnce("u1", message(), { api: fake.api, store })).toEqual({ status: "sent" });
    expect(notifyOnce("u1", message(), { api: fake.api, store })).toEqual({ status: "duplicate" });
    expect(notifyOnce("u1", message("b"), { api: fake.api, store })).toEqual({ status: "sent" });
    expect(fake.shown).toEqual([{ title: "Title", body: "Body", tag: "u1:a" }, { title: "Title", body: "Body", tag: "u1:b" }]);
    expect(sentKey("u1")).toBe("cc.notified.v1.u1");
  });

  it("one scope's alerts say nothing about another's", () => {
    const fake = fakeNotifier(), store = memoryStore();
    for (const scope of ["u1", "u2"]) notifyOnce(scope, message(), { api: fake.api, store });
    expect(fake.shown).toHaveLength(2);
    forgetSent("u1", store);
    expect([...store.data.keys()]).toEqual([sentKey("u2")]);
  });

  it.each(["default", "denied"] as const)("permission %s: says so, shows nothing, records nothing", (permission) => {
    const fake = fakeNotifier(permission), store = memoryStore();
    expect(notifyOnce("u1", message(), { api: fake.api, store })).toEqual({ status: permission });
    expect([fake.shown.length, store.data.size, fake.ask.mock.calls.length]).toEqual([0, 0, 0]);
    // granted later: it still goes out
    const later = fakeNotifier();
    expect(notifyOnce("u1", message(), { api: later.api, store })).toEqual({ status: "sent" });
  });

  it("no notifications, or a browser that refuses to construct one: unsupported, never a throw", () => {
    const store = memoryStore();
    expect(notifyOnce("u1", message(), { api: null, store })).toEqual({ status: "unsupported" });
    expect(notifyOnce("u1", message(), { api: fakeNotifier("granted", "granted", true).api, store })).toEqual({ status: "unsupported" });
    expect(store.data.get(sentKey("u1")) ?? "[]").toBe("[]"); // not counted as sent
  });

  it.each([
    ["a full or blocked storage", { setItem: refuse }],
    ["a storage that keeps nothing", { setItem: () => {} }],
  ])("%s: nothing is shown, as it would be shown on every load", (_, broken) => {
    const fake = fakeNotifier();
    expect(notifyOnce("u1", message(), { api: fake.api, store: memoryStore(broken) })).toEqual({ status: "unrecorded" });
    expect(fake.shown).toEqual([]);
  });

  it.each(["{", "{}", "null", "[1,null]"])("a damaged record (%s) is started over", (raw) => {
    const fake = fakeNotifier(), store = memoryStore();
    store.data.set(sentKey("u1"), raw);
    expect(notifyOnce("u1", message(), { api: fake.api, store })).toEqual({ status: "sent" });
    expect(JSON.parse(store.data.get(sentKey("u1"))!)).toEqual(["a"]);
  });

  it("remembers only so many, dropping the oldest", () => {
    const fake = fakeNotifier(), store = memoryStore();
    for (let i = 0; i <= MAX_SENT; i++) notifyOnce("u1", message(String(i)), { api: fake.api, store });
    const kept = JSON.parse(store.data.get(sentKey("u1"))!) as string[];
    expect([kept.length, kept[0], kept.at(-1)]).toEqual([MAX_SENT, "1", String(MAX_SENT)]);
  });
});
