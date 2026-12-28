// A themed calendar for a date box. The box stays the browser's own <input type="date">: what it shows (dd-mm-yyyy here),
// typing into it, its ISO value and its `input` / `change` events are as they were. Only the popup it opens is replaced,
// and only where the browser's own can be switched off (Chromium, Safari); elsewhere the box is left alone.
// The panel is a popover, so it lies above everything, is never clipped, and closes on Escape or a click elsewhere.
import { dayName, keyMove, monthTitle, monthWeeks, panelSpot, parseIso, weekdayNames, addMonths } from "./calendar";
import { h, todayIso } from "./ui";

const replaceable = (): boolean => typeof HTMLElement.prototype.showPopover === "function"
  && CSS.supports("selector(::-webkit-calendar-picker-indicator)");

/** The first day of the week where the browser is set to (Sunday is 0). Monday when it does not say. */
function firstDayOfWeek(): number {
  try {
    const locale = new Intl.Locale(navigator.language) as Intl.Locale & { getWeekInfo?(): { firstDay: number }; weekInfo?: { firstDay: number } };
    return ((locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 1) % 7;
  } catch { return 1; }
}

/** `input` with its calendar button and panel. `label` names the box for a screen reader ("Payment date"). */
export function dateBox(input: HTMLInputElement, label: string): HTMLElement {
  if (!replaceable()) return input;
  const firstDay = firstDayOfWeek();
  const title = h("strong", { class: "cal-title", "aria-live": "polite" });
  const grid = h("div", { class: "cal-grid", role: "grid", "aria-label": label });
  const step = (name: string, sign: string, months: number) =>
    h("button", { type: "button", class: "btn ghost cal-step", "aria-label": name, onclick: () => show(addMonths(cursor, months)) }, sign);
  const panel = h("div", { class: "cal", popover: "auto", role: "dialog", "aria-label": `Choose: ${label}` },
    h("div", { class: "cal-head" }, step("Previous year", "«", -12), step("Previous month", "‹", -1), title, step("Next month", "›", 1), step("Next year", "»", 12)),
    grid,
    h("div", { class: "cal-foot" },
      h("button", { type: "button", class: "btn ghost sm", onclick: () => pick("") }, "Clear"),
      h("button", { type: "button", class: "btn sm cal-today", onclick: () => pick(todayIso()) }, "Today")));
  const button = h("button", { type: "button", class: "date-btn", "aria-label": `Open calendar: ${label}`, "aria-haspopup": "dialog", "aria-expanded": "false" });
  const box = h("div", { class: "date-box" }, input, button, panel);

  /** The day the arrow keys are on; its month is the one shown. */
  let cursor = todayIso();
  const isOpen = (): boolean => panel.matches(":popover-open");
  const place = (): void => {
    const at = panelSpot(input.getBoundingClientRect(), { width: panel.offsetWidth, height: panel.offsetHeight }, { width: document.documentElement.clientWidth, height: window.innerHeight });
    panel.style.left = `${at.left}px`; panel.style.top = `${at.top}px`;
  };

  function show(date: string, focus = false): void {
    cursor = date;
    const today = todayIso();
    title.textContent = monthTitle(date);
    grid.replaceChildren(
      h("div", { class: "cal-row", role: "row" }, weekdayNames(firstDay).map((name) => h("span", { class: "cal-weekday", role: "columnheader", "aria-label": name }, name.slice(0, 2)))),
      ...monthWeeks(date, firstDay).map((week) => h("div", { class: "cal-row", role: "row" }, week.map((d) => h("button", {
        type: "button", role: "gridcell", class: `cal-day${d.outside ? " outside" : ""}`, disabled: !d.iso, dataset: { date: d.iso },
        "aria-label": d.iso ? dayName(d.iso) : undefined, "aria-selected": String(d.iso === input.value), "aria-current": d.iso === today ? "date" : undefined,
        tabIndex: d.iso === date ? 0 : -1, onclick: () => pick(d.iso),
      }, d.day)))));
    if (focus) grid.querySelector<HTMLElement>(`[data-date="${date}"]`)?.focus();
  }

  function open(): void {
    if (input.disabled || isOpen()) return;
    show(parseIso(input.value) ? input.value : todayIso());
    panel.showPopover();
    place();
    grid.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  }

  /** As the browser's own popup does it: the value first, then `input` and `change`, and nothing when it is the same. */
  function pick(date: string): void {
    panel.hidePopover(); // gives the focus back to what opened it
    if (input.value === date) return;
    input.value = date;
    for (const type of ["input", "change"]) input.dispatchEvent(new Event(type, { bubbles: true }));
  }

  panel.addEventListener("toggle", () => {
    const now = isOpen();
    button.setAttribute("aria-expanded", String(now));
    for (const type of ["resize", "scroll"]) window[now ? "addEventListener" : "removeEventListener"](type, place, true);
    if (!now && document.activeElement === document.body) button.focus({ preventScroll: true }); // closed by a click on nothing in particular
  });
  grid.addEventListener("keydown", (e) => {
    const to = e.ctrlKey || e.metaKey || e.altKey ? null : keyMove(e.key, e.shiftKey, cursor, firstDay);
    if (to === null) return;
    e.preventDefault();
    show(to, true);
  });
  panel.addEventListener("focusout", (e) => { // tabbed on to the next field
    if (e.relatedTarget && !box.contains(e.relatedTarget as Node)) panel.hidePopover();
  });

  // a press on the button already closes an open panel (a click elsewhere), so the click after it must not open it again
  let openAtPress = false;
  button.addEventListener("pointerdown", () => { openAtPress = isOpen(); });
  button.addEventListener("click", () => { const was = openAtPress || isOpen(); openAtPress = false; if (was) panel.hidePopover(); else open(); });
  // the keys that open the browser's own popup open this one, and on a touch screen so does a tap on the box
  input.addEventListener("keydown", (e) => {
    if (!(e.key === " " || e.key === "F4" || (e.altKey && e.key === "ArrowDown"))) return;
    e.preventDefault();
    open();
  });
  input.addEventListener("click", (e) => { if (matchMedia("(pointer: coarse)").matches) { e.preventDefault(); open(); } });
  // the refund form switches its date box off when there is nothing to refund
  const follow = (): void => { button.disabled = input.disabled; };
  new MutationObserver(follow).observe(input, { attributes: true, attributeFilter: ["disabled"] });
  follow();
  return box;
}
