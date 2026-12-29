import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeEnv, fakeNotifier, memoryStore, skipWaits } from "./fakeNotify";
import {
  askPermission, browserNotifyEnv, type Check, deliver as deliverLook, forgetSent, joinKey, MAX_AGAIN, MAX_SENT, type NotifyEnv,
  notifyOnce, permissionState, type Sent, sentKey, v1SentKey,
} from "./notify";

const refuse = () => { throw new Error("blocked"); };
const message = (key = "a") => ({ key, title: "Title", body: "Body" });
const check = (o: Partial<Check> = {}): Check => ({ messages: [], cleared: [], run: "", day: "d1", fromV1: (key) => ({ key }), ...o });
const record = (store: ReturnType<typeof memoryStore>) => JSON.parse(store.data.get(sentKey("u1"))!) as { alerts: Sent[] };

/** One check, sent as a page does. */
const deliver = async (scope: string, c: Check, env: NotifyEnv) =>
  (await deliverLook(scope, () => ({ state: { fallback: null }, check: c }), env)).fallback;

beforeEach(skipWaits);
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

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
    expect(sentKey("u1")).toBe("cc.notified.v2.u1");
  });

  it("one scope's alerts say nothing about another's", () => {
    const fake = fakeNotifier(), store = memoryStore();
    for (const scope of ["u1", "u2"]) notifyOnce(scope, message(), { api: fake.api, store });
    expect(fake.shown).toHaveLength(2);
    store.data.set(v1SentKey("u1"), "[]");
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

  it.each(["{", "{}", "null", "[1,null]", '{"alerts":[1,null]}'])("a damaged record (%s) is started over", (raw) => {
    const fake = fakeNotifier(), store = memoryStore();
    store.data.set(sentKey("u1"), raw);
    expect(notifyOnce("u1", message(), { api: fake.api, store })).toEqual({ status: "sent" });
    expect(record(store).alerts).toEqual([{ key: "a", live: true }]);
  });
});

describe("keys", () => {
  it("an ordinary ID reads as it is", () => {
    expect(joinKey("due", "soon", "my-card_1.2", "2026-11")).toBe("due:soon:my-card_1.2:2026-11");
  });

  it("no two lists of parts make the same key, whatever is in them", () => {
    const parts = ["", "a", "b", ":", "%", "%3A", "%25", "a:b", "a%3Ab", "a:", ":b"];
    const lists = [...parts.map((a) => [a]), ...parts.flatMap((a) => parts.map((b) => [a, b])),
      ...parts.flatMap((a) => parts.flatMap((b) => parts.map((c) => [a, b, c])))];
    expect(new Set(lists.map((l) => joinKey(...l))).size).toBe(lists.length);
  });
});

describe("the record", () => {
  const setup = () => {
    const fake = fakeNotifier(), store = memoryStore();
    return { fake, store, env: fakeEnv(fake.api, store) };
  };

  it("goes over its limit rather than drop what is live, and drops what has cleared, oldest first", async () => {
    const { store, env } = setup();
    const keys = Array.from({ length: MAX_SENT + 1 }, (_, i) => String(i));
    const kept = () => record(store).alerts.map((a) => a.key);
    await deliver("u1", check({ messages: keys.map((k) => message(k)) }), env);
    expect(kept()).toEqual(keys); // all live: none dropped
    await deliver("u1", check({ cleared: [{ key: "1" }, { key: "2" }] }), env);
    expect(kept()).toEqual(keys.filter((k) => k !== "1")); // one over, so one goes
    await deliver("u1", check({ messages: [message("new")] }), env);
    expect(kept()).toEqual([...keys.filter((k) => k !== "1" && k !== "2"), "new"]);
  });

  it("over its limit, history goes first, live or not; what is watched stays, also when it has cleared", async () => {
    const { store, env } = setup();
    const old = Array.from({ length: MAX_SENT }, (_, i) => `old${i}`), watched = ["switched off", "cleared"];
    const kept = () => record(store).alerts.map((a) => a.key);
    await deliver("u1", check({ messages: ["now", ...watched, ...old].map((k) => message(k)) }), env);
    expect(kept()).toHaveLength(MAX_SENT + 3); // all live, and nothing said to be history
    await deliver("u1", check({ messages: [message("now")], cleared: [{ key: "cleared" }], watched }), env);
    expect(kept()).toEqual(["now", ...watched, ...old.slice(3)]); // three over: the three oldest of history
  });

  it("a repeat held for the day is not forgotten, however full the record", async () => {
    const { fake, env } = setup();
    const on = (...others: string[]) => deliver("u1", check({ messages: ["a", ...others].map((k) => message(k)) }), env);
    const off = () => deliver("u1", check({ cleared: [{ key: "a" }] }), env);
    await on(); await off(); await on(); await off();
    await on(...Array.from({ length: MAX_SENT }, (_, i) => String(i))); // over the limit, with "a" true again but held
    await on();
    expect(fake.shown.filter((n) => n.tag!.startsWith("u1:a"))).toHaveLength(1 + 1);
  });

  it.each([
    ["on figures older than the last used", { run: "10:01", watched: ["now"] }],
    ["that looked at nothing", { run: "10:03", watched: [] }],
  ])("a check %s makes nothing history", async (_, late) => {
    const { store, env } = setup();
    const keys = Array.from({ length: MAX_SENT + 1 }, (_, i) => String(i));
    await deliver("u1", check({ messages: keys.map((k) => message(k)), run: "10:02" }), env);
    await deliver("u1", check(late), env);
    expect(record(store).alerts.map((a) => a.key)).toEqual(keys);
  });

  /** Three on record, "cleared" being that, in a storage with no room for a character more. */
  async function full() {
    const { fake, store, env } = setup();
    await deliver("u1", check({ messages: ["old", "active", "cleared"].map((k) => message(k)) }), env);
    await deliver("u1", check({ cleared: [{ key: "cleared" }] }), env);
    fake.shown.length = 0;
    const size = store.data.get(sentKey("u1"))!.length;
    const setItem = (key: string, text: string) => { if (text.length > size) refuse(); store.setItem(key, text); };
    return { fake, store, watched: ["active", "cleared"], send: (o: Partial<Check>) => deliver("u1", check(o), fakeEnv(fake.api, { ...store, setItem })) };
  }
  const state = (store: ReturnType<typeof memoryStore>) => record(store).alerts.map((a) => [a.key, a.live]);

  it("no room to send or to arm again: tried once more without history, and nothing else is given up", async () => {
    const sending = await full();
    expect(await sending.send({ messages: [message("new")], watched: sending.watched })).toBeNull();
    expect(sending.fake.shown.map((n) => n.tag)).toEqual(["u1:new"]);
    expect(state(sending.store)).toEqual([["active", true], ["cleared", false], ["new", true]]);
    const arming = await full();
    await arming.send({ cleared: [{ key: "active" }], watched: arming.watched });
    expect(state(arming.store)).toEqual([["active", false], ["cleared", false]]);
  });

  it("no room and no history: not shown, and the record stays as it was", async () => {
    const { fake, store, watched, send } = await full(), before = store.data.get(sentKey("u1"));
    expect(await send({ messages: [message("new")], watched: ["old", ...watched] })).toBe("unrecorded");
    expect([fake.shown.length, store.data.get(sentKey("u1"))]).toEqual([0, before]);
  });

  it("repeats only what was seen to clear, with its own tag, within the cap, on no older run", async () => {
    const { fake, env } = setup();
    const on = (minute: number, day: string) => deliver("u1", check({ messages: [message()], run: `10:0${minute}`, day }), env);
    const off = (minute: number) => deliver("u1", check({ cleared: [{ key: "a" }], run: `10:0${minute}` }), env);
    const tags = () => fake.shown.map((n) => n.tag);
    await on(1, "d1"); await off(2); await on(3, "d1"); await off(4); await on(5, "d1"); // the last is held: one repeat a day
    expect(tags()).toEqual(["u1:a", "u1:a:1"]);
    await on(1, "d2"); // older than the last run used
    expect(tags()).toHaveLength(2);
    await on(6, "d2"); await off(7); await on(8, "d3"); // the second repeat, then no more
    expect(tags()).toEqual(["u1:a", "u1:a:1", "u1:a:2"]);
  });

  it("the cap: 1 first send + MAX_AGAIN (2) repeats, one repeat a day, however often it clears", async () => {
    const { fake, env } = setup();
    const sent: number[] = [];
    for (const day of ["d1", "d2", "d3", "d4"]) {
      const before = fake.shown.length;
      for (let i = 0; i < 3; i++) {
        await deliver("u1", check({ messages: [message()], day }), env);
        await deliver("u1", check({ cleared: [{ key: "a" }], day }), env);
      }
      sent.push(fake.shown.length - before);
    }
    expect(sent).toEqual([1 + 1, 1, 0, 0]);
    expect([MAX_AGAIN, fake.shown.length]).toEqual([2, 1 + MAX_AGAIN]);
  });

  it("a repeat the storage will not keep is not shown, and is still owed", async () => {
    const { fake, store, env } = setup();
    await deliver("u1", check({ messages: [message()] }), env);
    await deliver("u1", check({ cleared: [{ key: "a" }] }), env);
    const full = fakeEnv(fake.api, { ...store, setItem: refuse });
    expect(await deliver("u1", check({ messages: [message()] }), full)).toBe("unrecorded");
    expect(fake.shown).toHaveLength(1);
    await deliver("u1", check({ messages: [message()] }), env);
    expect(fake.shown).toHaveLength(2);
  });

  it("sends nothing over a version 1 record it could not take over", async () => {
    const { fake, store } = setup();
    store.data.set(v1SentKey("u1"), '["a","b"]');
    // room for one record, not for the two taken over
    const tight = { ...store, setItem: (key: string, text: string) => { if (text.length > 60) refuse(); store.setItem(key, text); } };
    expect(await deliver("u1", check({ messages: [message("c")] }), fakeEnv(fake.api, tight))).toBe("unrecorded");
    expect([fake.shown.length, store.data.has(sentKey("u1"))]).toEqual([0, false]);
  });

  it("takes version 1 over once, in silence, and leaves it in place", async () => {
    const { fake, store, env } = setup();
    store.data.set(v1SentKey("u1"), '["a","b"]');
    expect(await deliver("u1", check({ messages: [message("a"), message("c")] }), env)).toBeNull();
    expect(fake.shown.map((n) => n.tag)).toEqual(["u1:c"]);
    expect(record(store).alerts).toEqual(["a", "b", "c"].map((key) => ({ key, live: true })));
    expect(store.data.get(v1SentKey("u1"))).toBe('["a","b"]');
    store.data.set(v1SentKey("u1"), '["d"]'); // from a tab still on version 1: not read again
    await deliver("u1", check({ messages: [message("d")] }), env);
    expect(fake.shown).toHaveLength(2);
  });
});
