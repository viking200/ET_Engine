// Profile-name rules on the client. The server is authoritative (it enforces `name.strip().casefold()` and answers
// 409 PROFILE_NAME_TAKEN); this mirrors it so a duplicate is caught before any request and the profile menu never
// lists two entries that are the same name. Pure, so it is unit-tested.
import type { User } from "./types";

/** Client mirror of the server's `name.strip().casefold()`. Upper- then lower-casing folds most characters the
 *  same way (e.g. "Straße" -> "strasse"); for anything it misses, the server's 409 still applies. */
export function profileKey(name: string): string {
  return name.trim().toUpperCase().toLowerCase();
}

/** The profile in `list` whose name collides with `name`, if any. */
export function findProfileByName(list: readonly User[], name: string): User | undefined {
  const key = profileKey(name);
  return list.find((u) => profileKey(u.display_name) === key);
}

/** Another profile (never `selfId`) that already uses `name`, for the Rename form. Renaming to a different
 *  spelling of your own name (case / spacing) is allowed. */
export function renameConflict(list: readonly User[], selfId: string, name: string): User | undefined {
  return findProfileByName(list.filter((u) => u.user_id !== selfId), name);
}

/** Text of the inline Rename warning: no "use that profile" action, just pick another name. */
export function renameTakenMessage(existing: User): string {
  return `“${existing.display_name}” is already used by another profile. Choose a different name.`;
}

/** One entry per name (and per id), names trimmed. Within a colliding group the active profile wins, otherwise
 *  the first listed. Order of the kept entries is preserved. */
export function dedupeProfiles(list: readonly User[], activeId: string | null = null): User[] {
  const winner = new Map<string, string>();
  for (const u of list) {
    const key = profileKey(u.display_name);
    if (!winner.has(key) || u.user_id === activeId) winner.set(key, u.user_id);
  }
  const seen = new Set<string>();
  const out: User[] = [];
  for (const u of list) {
    if (seen.has(u.user_id) || winner.get(profileKey(u.display_name)) !== u.user_id) continue;
    seen.add(u.user_id);
    out.push({ ...u, display_name: u.display_name.trim() });
  }
  return out;
}

/** The existing profile named in a 409 PROFILE_NAME_TAKEN answer (from `ApiError.status` / `.detail`), else null. */
export function takenProfile(status: number, detail: unknown): User | null {
  if (status !== 409 || !detail || typeof detail !== "object") return null;
  const d = detail as { code?: unknown; existing?: { user_id?: unknown; display_name?: unknown } };
  if (d.code !== "PROFILE_NAME_TAKEN" || typeof d.existing?.user_id !== "string" || typeof d.existing.display_name !== "string") return null;
  return { user_id: d.existing.user_id, display_name: d.existing.display_name };
}

/** Text of the inline duplicate warning (no internal ids). */
export function duplicateMessage(existing: User): string {
  return `“${existing.display_name}” already exists. Use that profile instead of creating a duplicate.`;
}

// eslint-style `any` on purpose: accepts ui.h (whose child type is DOM-specific) and a plain test double alike.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Factory = (tag: "div" | "span" | "button", attrs: Record<string, unknown> | null, ...kids: any[]) => unknown;

/** The inline warning shown under the name field: message + a button that switches to the existing profile.
 *  `mk` is the hyperscript helper (`ui.h`); injected so the structure is testable without a DOM. */
export function duplicateWarning<T>(mk: Factory, existing: User, onUse: (u: User) => void): T {
  return mk("div", { class: "inline-warn", role: "alert" },
    mk("span", null, duplicateMessage(existing)),
    mk("button", { type: "button", class: "btn sm", onclick: () => onUse(existing) }, `Use ${existing.display_name}`)) as T;
}
