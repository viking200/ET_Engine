// The "Notify me" switch and the note under it, from budgetAlerts.ts's state. Elements are made through the `h` passed
// in, so both render in tests without a DOM.
import type { NotifyState } from "./budgetAlerts";
import {
  NOTIFY_FALLBACK, NOTIFY_IN_APP_LABEL, NOTIFY_LABEL, NOTIFY_OFF, NOTIFY_ON, NOTIFY_PAUSED, NOTIFY_STATE, NOTIFY_WHEN,
} from "./budgetText";
import type { MakeEl } from "./mccFix";

const STATE_ID = "budget-notify-state";

/** One line: the switch and a few words on where it stands. */
export function notifyToggle<N>(h: MakeEl<N>, s: NotifyState, toggle: (on: boolean) => void): N {
  const state = s.blocked ?? (s.fallback ? NOTIFY_STATE[s.fallback] : s.on ? NOTIFY_ON : NOTIFY_OFF);
  return h("div", { class: "row budget-notify-row" },
    h("label", { class: "check" },
      h("input", { type: "checkbox", role: "switch", checked: s.on, disabled: s.blocked !== null, "aria-describedby": STATE_ID,
        onchange: (e: Event) => toggle((e.currentTarget as HTMLInputElement).checked) }),
      h("span", null, s.fallback ? NOTIFY_IN_APP_LABEL : NOTIFY_LABEL)),
    h("span", { class: "muted budget-notify-state", id: STATE_ID }, state));
}

/** Where the months stand, and why that shows here when the browser would not. Null while it is off. */
export function notifyNote<N>(h: MakeEl<N>, s: NotifyState): N | null {
  if (!s.on) return null;
  const tone = s.pause || s.fallback ? "due" : s.lines.some((line) => line.over) ? "late" : "now";
  return h("div", { class: `note tone-${tone}` },
    s.pause ? h("p", null, NOTIFY_PAUSED[s.pause]) : null,
    s.fallback ? h("p", null, NOTIFY_FALLBACK[s.fallback]) : null,
    s.lines.map((line) => h("p", { class: line.over ? "budget-over" : "" }, line.text)),
    h("p", { class: "muted" }, NOTIFY_WHEN));
}
