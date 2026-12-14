import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deleteCopy, deleteGuardOk, deletePanel, deleteProfile, forgetCopy, forgetPanel, forgetProfile,
} from "./profileActions";
import type { User } from "./types";

// A DOM-free stand-in for ui.h: plain nodes that keep their attrs and children (properties can still be set).
type N = { tag: string; attrs: Record<string, unknown>; kids: unknown[]; disabled?: boolean };
const mk = (tag: string, attrs: Record<string, unknown> | null, ...kids: unknown[]): N => {
  const n: N = { tag, attrs: attrs ?? {}, kids: kids.flat() };
  if ("disabled" in n.attrs) n.disabled = Boolean(n.attrs.disabled);
  return n;
};
const all = (n: unknown): N[] => (n && typeof n === "object" && "tag" in n ? [n as N, ...(n as N).kids.flatMap(all)] : []);
const text = (n: unknown): string => (typeof n === "string" ? n : all(n).flatMap((x) => x.kids.filter((k) => typeof k === "string")).join(" "));
const button = (root: N, label: string) => all(root).find((x) => x.tag === "button" && x.kids.includes(label))!;
const click = (b: N) => (b.attrs.onclick as () => void)();

const KABIRA: User = { user_id: "u_4f2a9c81d0e7", display_name: "Kabira" };

function storage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

describe("Forget profile panel", () => {
  it("shows the log-out warning with Cancel and Confirm, and no internal id", () => {
    const onConfirm = vi.fn(), onCancel = vi.fn();
    const p = forgetPanel<N>(mk, KABIRA, { onConfirm, onCancel });
    expect(p.attrs).toMatchObject({ role: "alertdialog" });
    expect(p.attrs.class).not.toContain("danger");
    const t = text(p);
    expect(t).toContain(forgetCopy("Kabira").title);
    expect(t).toMatch(/Logs you out of this profile in this browser/);
    expect(t).toMatch(/Cards, transactions, cycles and rewards stay saved/);
    expect(t).not.toContain(KABIRA.user_id);
    click(button(p, "Cancel"));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
    click(button(p, "Confirm"));
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});

describe("forgetProfile (Confirm)", () => {
  beforeEach(() => { vi.stubGlobal("localStorage", storage()); });

  it("logs out locally, keeps the profile (backend untouched) and returns to the selector", async () => {
    const { users } = await import("./state");
    users.add(KABIRA);
    users.setActive(KABIRA.user_id);
    const calls: string[] = [];
    const deleteRemote = vi.fn();
    forgetProfile({ clearActive: () => { calls.push("clearActive"); users.clearActive(); },
      resetSession: () => calls.push("resetSession"), restart: () => calls.push("restart"),
      // a delete hook present on the deps must never be used by Forget
      ...({ deleteRemote } as object) });
    expect(users.activeId()).toBeNull();
    expect(users.all()).toEqual([{ user_id: KABIRA.user_id, display_name: "Kabira" }]); // still listed: log back in
    expect(deleteRemote).not.toHaveBeenCalled();
    expect(calls).toEqual(["clearActive", "resetSession", "restart"]);
  });
});

describe("Delete profile panel", () => {
  it("shows the danger warning; Confirm stays disabled and inert until the name is typed", () => {
    const onConfirm = vi.fn(), onCancel = vi.fn();
    const p = deletePanel<N>(mk, KABIRA, { onConfirm, onCancel });
    expect(p.attrs.class).toContain("danger");
    const t = text(p);
    expect(t).toContain(deleteCopy("Kabira").title);
    expect(t).toMatch(/cards, transactions, refunds, cycles, payments and rewards .* deleted forever/);
    expect(t).toMatch(/cannot be undone/);
    expect(t).toContain("Type Kabira to confirm");
    expect(t).not.toContain(KABIRA.user_id);

    const confirm = button(p, "Confirm");
    expect(confirm.attrs.class).toContain("danger-solid");
    expect(confirm.disabled).toBe(true);
    click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();

    const input = all(p).find((x) => x.tag === "input")!;
    const type = (v: string) => (input.attrs.oninput as (e: { target: { value: string } }) => void)({ target: { value: v } });
    type("Kabir");
    expect(confirm.disabled).toBe(true);
    click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();
    type("  kabira ");
    expect(confirm.disabled).toBe(false);
    click(confirm);
    expect(onConfirm).toHaveBeenCalledOnce();
    type("");
    expect(confirm.disabled).toBe(true);

    click(button(p, "Cancel"));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("guard rule", () => {
    expect(deleteGuardOk("Kabira", "Kabira")).toBe(true);
    expect(deleteGuardOk(" KABIRA ", "Kabira")).toBe(true);
    expect(deleteGuardOk("", "Kabira")).toBe(false);
    expect(deleteGuardOk("Kabir", "Kabira")).toBe(false);
  });
});

describe("deleteProfile (Confirm)", () => {
  beforeEach(() => { vi.stubGlobal("localStorage", storage()); });

  it("deletes on the server, then removes the profile, clears the session and stale banners, restarts", async () => {
    const { users } = await import("./state");
    users.add(KABIRA);
    users.add({ user_id: "u_other", display_name: "Asha" });
    users.setActive(KABIRA.user_id);
    const calls: string[] = [];
    await deleteProfile(KABIRA, {
      deleteRemote: async (id) => { calls.push(`deleteRemote:${id === KABIRA.user_id}`); },
      removeLocal: (id) => { calls.push("removeLocal"); users.remove(id); },
      clearActive: () => { calls.push("clearActive"); users.clearActive(); },
      resetSession: () => calls.push("resetSession"),
      restart: () => calls.push("restart"),
    });
    expect(calls).toEqual(["deleteRemote:true", "removeLocal", "clearActive", "resetSession", "restart"]);
    expect(users.activeId()).toBeNull();
    expect(users.all().map((u) => u.display_name)).toEqual(["Asha"]);
  });

  it("a server failure changes nothing locally", async () => {
    const { users } = await import("./state");
    users.add(KABIRA);
    users.setActive(KABIRA.user_id);
    const local = vi.fn();
    await expect(deleteProfile(KABIRA, {
      deleteRemote: async () => { throw new Error("HTTP 500"); },
      removeLocal: local, clearActive: local, resetSession: local, restart: local,
    })).rejects.toThrow("HTTP 500");
    expect(local).not.toHaveBeenCalled();
    expect(users.activeId()).toBe(KABIRA.user_id);
  });
});
