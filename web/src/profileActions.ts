// "Forget profile" (log out on this browser, data kept) and "Delete profile" (permanent, server-side cascade):
// warning copy, the two confirmation panels, and the session reset that follows either action.
// The panels take the element factory (`ui.h`) as a parameter and the actions take their effects as
// dependencies, so both are unit-tested without a DOM. No internal ids are ever shown.
import { profileKey } from "./profiles";
import type { User } from "./types";

export const forgetCopy = (name: string) => ({
  title: `Forget ${name} on this browser?`,
  points: [
    "Logs you out of this profile in this browser.",
    "Cards, transactions, cycles and rewards stay saved.",
    "Pick it again from the profile list to log back in.",
  ],
});

export const deleteCopy = (name: string) => ({
  title: `Delete ${name} permanently?`,
  points: [
    "All cards, transactions, refunds, cycles, payments and rewards of this profile are deleted forever.",
    "This cannot be undone. There is no way to recover them.",
  ],
  guard: `Type ${name} to confirm`,
});

/** The typed confirmation matches the profile name (same trimmed, case-insensitive rule as profile uniqueness). */
export const deleteGuardOk = (typed: string, name: string): boolean =>
  typed.trim() !== "" && profileKey(typed) === profileKey(name);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Factory = (tag: "div" | "h3" | "ul" | "li" | "label" | "span" | "input" | "button", attrs: Record<string, unknown> | null, ...kids: any[]) => any;
type Btn = { disabled: boolean };
export interface PanelHandlers { onConfirm: (confirmButton: Btn) => void; onCancel: () => void }

function panel(mk: Factory, cls: string, copy: { title: string; points: string[] }, extra: unknown[], confirm: unknown, onCancel: () => void) {
  return mk("div", { class: `confirm-panel ${cls}`, role: "alertdialog", "aria-label": copy.title },
    mk("h3", { class: "confirm-title" }, copy.title),
    mk("ul", { class: "confirm-points" }, copy.points.map((p) => mk("li", null, p))),
    ...extra,
    mk("div", { class: "row end confirm-actions" },
      mk("button", { type: "button", class: "btn", onclick: onCancel }, "Cancel"),
      confirm));
}

/** Forget: plain warning, Cancel / Confirm. */
export function forgetPanel<T>(mk: Factory, user: User, h: PanelHandlers): T {
  const confirm: Btn = mk("button", { type: "button", class: "btn primary", onclick: () => h.onConfirm(confirm) }, "Confirm");
  return panel(mk, "", forgetCopy(user.display_name), [], confirm, h.onCancel) as T;
}

/** Delete: danger warning; Confirm stays disabled (and inert) until the profile name is typed. */
export function deletePanel<T>(mk: Factory, user: User, h: PanelHandlers): T {
  const copy = deleteCopy(user.display_name);
  let ok = false;
  const confirm: Btn = mk("button", { type: "button", class: "btn danger-solid", disabled: true,
    onclick: () => { if (ok) h.onConfirm(confirm); } }, "Confirm");
  const input = mk("input", { type: "text", name: "confirm_name", autocomplete: "off", spellcheck: false,
    "aria-label": copy.guard, placeholder: user.display_name,
    oninput: (e: { target: { value: string } }) => { ok = deleteGuardOk(e.target.value, user.display_name); confirm.disabled = !ok; } });
  const guard = mk("label", { class: "field confirm-guard" }, mk("span", { class: "lbl" }, copy.guard), input);
  return panel(mk, "danger", copy, [guard], confirm, h.onCancel) as T;
}

// --- actions ---------------------------------------------------------------------------------------
export interface SessionDeps {
  /** Clear the active profile of this browser session. */
  clearActive(): void;
  /** Drop per-session UI state tied to the old profile (DQ-banner dismissal, route listeners, pending renders). */
  resetSession(): void;
  /** Re-render from scratch (profile selector / entry screen). */
  restart(): void;
}

/** Forget: log out locally. The profile stays in the database and in this browser's profile list. */
export function forgetProfile(deps: SessionDeps): void {
  deps.clearActive();
  deps.resetSession();
  deps.restart();
}

export interface DeleteDeps extends SessionDeps {
  deleteRemote(userId: string): Promise<unknown>;
  removeLocal(userId: string): void;
}

/** Delete: permanent server-side cascade first; only when it succeeded is the session reset. A failure throws and
 *  leaves the session untouched (the server rolled the profile back). */
export async function deleteProfile(user: User, deps: DeleteDeps): Promise<void> {
  await deps.deleteRemote(user.user_id);
  deps.removeLocal(user.user_id);
  deps.clearActive();
  deps.resetSession();
  deps.restart();
}
