// Overview's "Notify me" switches and the status under them, from overviewAlerts.ts's state. Elements are made through
// the `h` passed in, so all of this renders in tests without a DOM.
import {
  NOTIFY_FALLBACK, NOTIFY_IN_APP_LABEL, NOTIFY_LABEL, NOTIFY_NOT_SAVED, NOTIFY_ON, NOTIFY_PAUSED, NOTIFY_STATE, STORAGE_BLOCKED_NOTE,
} from "./budgetText";
import type { MakeEl } from "./mccFix";
import { CARRY_LABEL, DUE_OFF, OVERVIEW_WHEN, UTILIZATION_LABEL } from "./overviewAlertText";
import type { AlertKind, OverviewNotifyState } from "./overviewAlerts";

const STATE_ID = "overview-notify-state";
type Toggle = (kind: AlertKind, on: boolean) => void;

function switchRow<N>(h: MakeEl<N>, kind: AlertKind, label: string, checked: boolean, toggle: Toggle, state?: string): N {
  return h("div", { class: "row notify-row" },
    h("label", { class: "check" },
      h("input", { type: "checkbox", role: "switch", checked, "data-kind": kind, "aria-describedby": state ? STATE_ID : undefined,
        onchange: (e: Event) => toggle(kind, (e.currentTarget as HTMLInputElement).checked) }),
      h("span", null, label)),
    state ? h("span", { class: "muted notify-state", id: STATE_ID }, state) : null);
}

/** The main switch: payment due dates, with a few words on where it stands. */
export function dueSwitch<N>(h: MakeEl<N>, s: OverviewNotifyState, toggle: Toggle): N {
  const state = !s.on.due ? DUE_OFF : s.fallback ? NOTIFY_STATE[s.fallback] : NOTIFY_ON;
  return switchRow(h, "due", s.on.due && s.fallback ? NOTIFY_IN_APP_LABEL : NOTIFY_LABEL, s.on.due, toggle, state);
}

export function extraSwitches<N>(h: MakeEl<N>, s: OverviewNotifyState, toggle: Toggle): N[] {
  return [
    switchRow(h, "utilization", UTILIZATION_LABEL, s.on.utilization, toggle),
    switchRow(h, "carry", CARRY_LABEL, s.on.carry, toggle),
  ];
}

/** Where the cards stand, and why that shows here when the browser would not. Null while everything is off. */
export function overviewNote<N>(h: MakeEl<N>, s: OverviewNotifyState): N | null {
  if (!Object.values(s.on).some(Boolean)) return null;
  const tone = s.pause || s.fallback ? "due" : s.lines.some((line) => line.alert) ? "late" : "now";
  return h("div", { class: `note alert-note tone-${tone}` },
    s.pause ? h("p", null, NOTIFY_PAUSED[s.pause]) : null,
    s.fallback ? h("p", null, NOTIFY_FALLBACK[s.fallback]) : null,
    s.lines.map((line) => h("p", { class: line.alert ? "budget-over" : "" }, line.text)),
    h("p", { class: "muted" }, OVERVIEW_WHEN));
}

/** Under the switches when the browser would not keep a choice. */
export function notSavedNote<N>(h: MakeEl<N>): N {
  return h("div", { class: "inline-warn", role: "alert" }, h("span", null, `${NOTIFY_NOT_SAVED}. ${STORAGE_BLOCKED_NOTE}`));
}
