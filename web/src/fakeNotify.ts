// Test helper: a stand-in for the browser's `Notification` and for `localStorage`.
import { vi } from "vitest";
import type { KeyValueStore } from "./dismissals";
import type { Notifier } from "./notify";

type Permission = Notifier["permission"];

/** `answer` is what the user picks in the prompt. `broken` refuses construction, as Chrome on Android does. */
export function fakeNotifier(permission: Permission = "granted", answer: Permission = "granted", broken = false) {
  const shown: { title: string; body?: string; tag?: string }[] = [];
  class Fake {
    static permission = permission;
    static requestPermission = vi.fn(async () => (Fake.permission = answer));
    constructor(title: string, options?: { body?: string; tag?: string }) {
      if (broken) throw new TypeError("Illegal constructor");
      shown.push({ title, ...options });
    }
  }
  return { api: Fake as Notifier, shown, ask: Fake.requestPermission };
}

export function memoryStore(broken: Partial<KeyValueStore> = {}) {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    ...broken,
  };
}
