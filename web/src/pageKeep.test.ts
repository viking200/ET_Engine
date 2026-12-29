import { describe, expect, it } from "vitest";
import { keepFolds, sameControl, sameOne } from "./pageKeep";

/** A control, or a fold when it has a summary, as far as pageKeep.ts looks at one. */
interface Thing { tag: string; words?: string; name?: string; label?: string; open?: boolean; keep?: string }
const element = (t: Thing) => ({
  tagName: t.tag.toUpperCase(), id: "", textContent: t.words ?? "", open: t.open,
  getAttribute: (a: string) => (a === "aria-label" ? t.label ?? null : a === "name" ? t.name ?? null : a === "data-keep" ? t.keep ?? null : null),
  matches: () => ["input", "select", "textarea"].includes(t.tag),
  querySelector: () => (t.tag === "details" ? { getAttribute: () => null, textContent: t.words ?? "" } : null),
});
type Fake = ReturnType<typeof element>;
const page = (...things: Thing[]) => { const all = things.map(element); return { all, querySelectorAll: (sel: string) => all.filter((e) => (sel === "details") === (e.tagName === "DETAILS")) } as unknown as ParentNode & { all: Fake[] }; };
const found = (old: ReturnType<typeof page>, i: number, now: ReturnType<typeof page>): number => { const e = sameControl(old, old.all[i] as unknown as Element, now); return e ? now.all.indexOf(e as unknown as Fake) : -1; };
const button = (words: string, label?: string): Thing => ({ tag: "button", words, label });

describe("finding the same one again", () => {
  it("is by name, and among several of a name by how many come before it", () => {
    expect(sameOne(["a", "b", "a"], 2, ["b", "a", "c", "a"])).toBe(3);
    expect(sameOne(["a", "b", "a"], 1, ["x", "b"])).toBe(1);
  });
  it("is the last of that name when there are fewer now, and none when there is none", () => {
    expect([sameOne(["a", "a", "a"], 2, ["a", "a"]), sameOne(["a"], 0, ["b"]), sameOne(["a"], -1, ["a"]), sameOne([], 0, [])]).toEqual([1, -1, -1, -1]);
  });
});

describe("the control someone was on, on a page that is drawn anew", () => {
  it("is the one that is called the same, by its label if it has one", () => {
    const old = page(button("⋮", "Actions for A"), button("⋮", "Actions for B"), button("Add"));
    expect(found(old, 1, page(button("New"), button("⋮", "Actions for A"), button("⋮", "Actions for B")))).toBe(2);
    expect(found(old, 0, page(button("⋮", "Actions for B")))).toBe(-1); // deleted: the page itself takes the focus then
  });
  it("is still the same when only a number in its words has changed", () => {
    expect(found(page(button("Show 3 older paid statements")), 0, page(button("Other"), button("Show 4 older paid statements")))).toBe(1);
  });
  it("a box goes by its name, not by what is in it; a link and a button of the same words are two things", () => {
    expect(found(page({ tag: "select", name: "history_sort", words: "Newest first" }), 0, page({ tag: "input", name: "history_sort" }, { tag: "select", name: "history_sort", words: "Oldest first" }))).toBe(1);
    expect(found(page({ tag: "a", words: "Setup" }), 0, page(button("Setup")))).toBe(-1);
  });
  it("nobody was on anything: nobody is put anywhere", () => {
    expect(sameControl(page(button("Add")), null, page(button("Add")))).toBeNull();
  });
});

describe("what was folded open", () => {
  it("is open again, and what was closed is closed, also what a page opens by itself", () => {
    const fold = (words: string, open: boolean): Thing => ({ tag: "details", words, open });
    const now = page(fold("More alerts", true), fold("Statement details", false), fold("Statement details", false), fold("New", true));
    keepFolds(page(fold("Statement details", false), fold("Statement details", true), fold("More alerts", false), fold("Gone", true)), now);
    expect(now.all.map((d) => d.open)).toEqual([false, false, true, true]);
  });

  it("goes by the name a fold has for this, where its words come and go with what is in it", () => {
    const older = (words: string, card: string, open: boolean): Thing => ({ tag: "details", words, open, keep: `Older statements of ${card}` });
    const now = page(older("Show 2 older paid statements", "Echo", false), older("Show 3 older statements, 1 of them unpaid", "Digi", false));
    keepFolds(page(older("Show 3 older statements, 2 of them unpaid, 1 overdue", "Digi", true), older("Show 2 older paid statements", "Echo", false)), now);
    expect(now.all.map((d) => d.open)).toEqual([false, true]); // Digi's, though it stands elsewhere and says something else
  });
});
