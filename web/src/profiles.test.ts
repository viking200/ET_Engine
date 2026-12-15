import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  dedupeProfiles, duplicateMessage, duplicateWarning, findProfileByName, profileKey, renameConflict, renameTakenMessage,
  takenProfile,
} from "./profiles";
import type { User } from "./types";

const P = (user_id: string, display_name: string): User => ({ user_id, display_name });

describe("profileKey (mirror of server strip().casefold())", () => {
  it("ignores case and surrounding whitespace", () => {
    expect(profileKey("Kabira")).toBe("kabira");
    expect(profileKey("  kabira ")).toBe("kabira");
    expect(profileKey("\tKABIRA\n")).toBe("kabira");
    expect(profileKey("Straße")).toBe(profileKey("STRASSE"));
  });
  it("keeps inner spaces significant", () => {
    expect(profileKey("Ka bira")).not.toBe(profileKey("Kabira"));
  });
});

describe("renameConflict (excludes the profile being renamed)", () => {
  const list = [P("u1", "Kabira"), P("u2", "Asha")];
  it("allows keeping or re-casing your own name", () => {
    expect(renameConflict(list, "u1", "Kabira")).toBeUndefined();
    expect(renameConflict(list, "u1", "  KABIRA ")).toBeUndefined();
  });
  it.each(["Asha", "asha", "  ASHA "])("flags another profile's name %j", (typed) => {
    expect(renameConflict(list, "u1", typed)?.user_id).toBe("u2");
  });
  it("allows a new name", () => {
    expect(renameConflict(list, "u1", "Kabir")).toBeUndefined();
  });
  it("the inline message names the other profile but offers no switch action and shows no id", () => {
    const msg = renameTakenMessage(P("u2", "Asha"));
    expect(msg).toContain("“Asha”");
    expect(msg).not.toMatch(/u2|Use /);
  });
});

describe("findProfileByName", () => {
  const list = [P("u1", "Kabira"), P("u2", "Asha")];
  it.each(["Kabira", "kabira", " Kabira ", "KABIRA"])("finds the existing profile for %j", (typed) => {
    expect(findProfileByName(list, typed)?.user_id).toBe("u1");
  });
  it("returns undefined for a new name", () => {
    expect(findProfileByName(list, "Kabir")).toBeUndefined();
  });
});

describe("dedupeProfiles", () => {
  it("keeps one entry per name, first wins, names trimmed, order kept", () => {
    const out = dedupeProfiles([P("a", " Asha "), P("k1", "Kabira"), P("k2", "kabira"), P("k3", " KABIRA "), P("a", "Asha")]);
    expect(out).toEqual([P("a", "Asha"), P("k1", "Kabira")]);
  });
  it("prefers the active profile inside a colliding group", () => {
    expect(dedupeProfiles([P("k1", "Kabira"), P("k2", "kabira")], "k2")).toEqual([P("k2", "kabira")]);
  });
  it("leaves distinct names alone", () => {
    const list = [P("a", "Asha"), P("b", "Ravi")];
    expect(dedupeProfiles(list, "b")).toEqual(list);
  });
});

describe("takenProfile (409 PROFILE_NAME_TAKEN)", () => {
  const detail = { code: "PROFILE_NAME_TAKEN", message: "…", existing: { user_id: "u1", display_name: "Kabira" } };
  it("extracts the existing profile", () => {
    expect(takenProfile(409, detail)).toEqual(P("u1", "Kabira"));
  });
  it("ignores other errors", () => {
    expect(takenProfile(422, detail)).toBeNull();
    expect(takenProfile(409, "user 'x' is already registered")).toBeNull();
    expect(takenProfile(409, { code: "OTHER" })).toBeNull();
  });
});

describe("inline duplicate warning", () => {
  type Node = { tag: string; attrs: Record<string, unknown> | null; kids: unknown[] };
  const mk = (tag: string, attrs: Record<string, unknown> | null, ...kids: unknown[]): Node => ({ tag, attrs, kids });

  it("renders an alert with the message and a switch button, without internal ids", () => {
    const onUse = vi.fn();
    const w = duplicateWarning<Node>(mk, P("u_9f8e7d", "Kabira"), onUse);
    expect(w.tag).toBe("div");
    expect(w.attrs).toMatchObject({ class: "inline-warn", role: "alert" });
    const [msg, btn] = w.kids as Node[];
    expect(msg!.kids).toEqual([duplicateMessage(P("u_9f8e7d", "Kabira"))]);
    expect(String(msg!.kids[0])).toContain("“Kabira” already exists");
    expect(btn!.tag).toBe("button");
    expect(btn!.kids).toEqual(["Use Kabira"]);
    expect(JSON.stringify(w.kids)).not.toContain("u_9f8e7d");
    (btn!.attrs!.onclick as () => void)();
    expect(onUse).toHaveBeenCalledWith(P("u_9f8e7d", "Kabira"));
  });
});

describe("local profile list + switching (state.users)", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });

  it("add() replaces a same-name entry and stores the trimmed name", async () => {
    const { users } = await import("./state");
    users.add(P("k1", "Kabira"));
    users.add(P("a", "Asha"));
    users.add(P("k2", "  kabira "));
    expect(users.all()).toEqual([P("a", "Asha"), P("k2", "kabira")]);
  });

  it("switching sets the active profile without touching the list", async () => {
    const { users } = await import("./state");
    users.add(P("a", "Asha"));
    users.add(P("b", "Ravi"));
    users.setActive("a");
    users.setActive("b");
    expect(users.activeId()).toBe("b");
    expect(users.all().map((u) => u.display_name)).toEqual(["Asha", "Ravi"]);
  });
});
