import { runToast, type ToastKind, type ToastNote, withNote } from "./actionToast";
import { describeError } from "./api";
import { BANNER_LEAVE_MS, createBannerSlot } from "./banner";
import { bold } from "./bold";
import { type ComboOption, comboMatches } from "./combo";
import { menuStep } from "./profileMenu";
import { createSlide } from "./slide";
import { TRANSITION_HINT, createTransitions, isSkipKey, type TransitionKind, type TransitionView } from "./transition";
import type { RunPayload } from "./types";

type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, unknown>;

/** Tiny hyperscript helper. `on*` attrs become listeners; `class`, `dataset`, boolean props are handled. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs | null = null, ...kids: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (k === "dataset") Object.assign(el.dataset, v as Record<string, string>);
    else if (k in el && k !== "list" && k !== "form") (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

export const clear = (el: Element) => { while (el.firstChild) el.removeChild(el.firstChild); };

let ids = 0;
/** An id that nothing else on the page has: a page has many boxes, and two dialogs can be open at once. */
export const freshId = (what: string): string => `${what}-${++ids}`;

/** A line that stays on the page while its words change, so that they are read out: what came of a filter, say. Whoever draws that part anew
 *  leaves the line alone, and the same words are not said again. It is there for the ear alone, or `shown` where nothing else says it. */
export function spokenLine(): { el: HTMLElement; say(words: string, shown?: boolean): void } {
  const el = h("p", { class: "sr-only", role: "status" });
  return {
    el,
    say(words, shown = false) {
      el.className = shown ? "muted" : "sr-only";
      if (el.textContent !== words) el.textContent = words;
    },
  };
}

// --- the one foreground banner (validation, warnings, acknowledgements) ---------------------------
// Only one shows at a time (banner.ts): a new one takes the old one's place. A modal dialog makes everything
// outside it inert and covers it, so while one is open the banner lives inside it, and is a popover (top layer) so
// it is positioned against the viewport and painted above the dialog and its backdrop.
let toastHost: HTMLElement | null = null;

const bannerParent = (): HTMLElement => [...document.querySelectorAll<HTMLElement>("dialog[open]")].pop() ?? document.body;

function raiseBanner(): void {
  const host = toastHost!;
  const parent = bannerParent(), moves = host.parentElement !== parent;
  if (moves) parent.append(host);
  if (typeof host.showPopover !== "function") return;  // no popover support: a plain fixed element
  const up = host.matches(":popover-open");
  if (up && !moves && !document.querySelector(":popover-open:not(.toasts)")) return; // nothing is in front of it, and what is said in a place that stays is read out
  if (up) host.hidePopover();  // re-show: the latest top-layer entry is in front
  host.showPopover();
}

function bannerHost(): HTMLElement {
  if (!toastHost) {
    toastHost = h("div", { class: "toasts", role: "status", "aria-live": "polite", popover: "manual" });
    // dialogs are direct children of <body>: follow one that opens, and move out of one that is removed (also while there is nothing to show)
    new MutationObserver(() => {
      if ((toastHost!.firstChild || !toastHost!.isConnected) && toastHost!.parentElement !== bannerParent()) raiseBanner();
    }).observe(document.body, { childList: true });
  }
  return toastHost;
}

/** The place of the banner, on the page from the start: words that come together with their place may not be read out. */
export function readyBanner(): void { bannerHost(); raiseBanner(); }

const stillPage = (): boolean => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const banner = createBannerSlot<HTMLElement>({
  mount(spec, dismiss, inTurn) {
    const failed = spec.kind === "error"; // it speaks up by itself, at once; the place around it is quiet then, or it would be said twice
    const el: HTMLElement = h("div", { class: `toast ${spec.kind}${inTurn ? " in-turn" : ""}`, role: failed ? "alert" : undefined },
      h("button", { class: "x", "aria-label": "Dismiss", onclick: () => dismiss(el) }, "×"),
      h("strong", null, spec.title),
      ...spec.lines.map((l) => h("div", null, l)));
    bannerHost().setAttribute("aria-live", failed ? "off" : "polite");
    bannerHost().append(el);
    raiseBanner();
    return el;
  },
  retire(el) {
    // one that is still on its way in leaves from there: a running entrance would take the place of the exit
    const inTurn = el.classList.contains("in-turn");
    if (inTurn) { for (const a of el.getAnimations()) a.finish(); void el.offsetWidth; }
    el.classList.add("leaving");
    el.setAttribute("aria-hidden", "true");
    setTimeout(() => el.remove(), inTurn && stillPage() ? 0 : BANNER_LEAVE_MS);
  },
  exitMs: () => (stillPage() ? 0 : BANNER_LEAVE_MS),
}, {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
});

export function toast(kind: ToastKind, title: string, lines: string[] = [], ms = kind === "error" ? 9000 : 4500): void {
  banner.show({ kind, title, lines, ms });
}

/** As `toast`, but one that is up leaves before this one comes (Budget Plotter: a draft saved right after one was deleted). */
export function toastInTurn(kind: ToastKind, title: string, lines: string[] = [], ms = kind === "error" ? 9000 : 4500): void {
  banner.show({ kind, title, lines, ms }, true);
}

export function toastError(e: unknown): void {
  const d = describeError(e);
  toast("error", d.title, d.lines);
}

/** Report the outcome of a pipeline run that a write triggered. `note` is an extra remark about the same write. */
export function toastRun(run: RunPayload | null | undefined, what: string, note?: ToastNote | null): void {
  const t = withNote(runToast(run, what), note);  // plain acknowledgement; check detail stays in System Health
  toast(t.kind, t.title, t.lines, t.ms);
}

// --- transition overlay (Welcome / Closed / removed forever) --------------------------------------
// One host on document.body (never inside #app, which is re-rendered). While it is up the app is `inert`, so a
// second click cannot start a second profile switch; a click anywhere or Escape dismisses it. Text is set with
// textContent. The look (opaque canvas, floating text, per-kind colour) is entirely in style.css.
let tHost: HTMLElement | null = null;
let tRemove: ReturnType<typeof setTimeout> | null = null;
const T_LEAVE_MS = 200;
const appRoot = (): HTMLElement | null => document.getElementById("app");
const onTransitionKey = (e: KeyboardEvent): void => {
  if (!isSkipKey(e.key)) return;
  e.preventDefault(); e.stopPropagation();
  transitions.dismiss();
};

const transitionView: TransitionView = {
  show(kind, message) {
    if (tRemove) { clearTimeout(tRemove); tRemove = null; }
    if (!tHost) {
      tHost = h("div", { class: "transition-host", onclick: () => transitions.dismiss() },
        h("p", { class: "transition-msg", role: "status", "aria-live": "polite" }, h("span", { class: "transition-text" })),
        h("p", { class: "transition-hint", "aria-hidden": "true" }, TRANSITION_HINT));
      document.body.append(tHost);
    }
    tHost.className = `transition-host ${kind}`;
    tHost.querySelector(".transition-text")!.textContent = message;
    const app = appRoot();
    if (app) app.inert = true;
    document.documentElement.classList.add("greeting-open");
    document.addEventListener("keydown", onTransitionKey, true);
  },
  hide() {
    document.removeEventListener("keydown", onTransitionKey, true);
    const app = appRoot();
    if (app) app.inert = false;
    document.documentElement.classList.remove("greeting-open");
    const host = tHost;
    if (!host) return;
    host.classList.add("leaving");
    tRemove = setTimeout(() => { host.remove(); if (tHost === host) tHost = null; tRemove = null; }, T_LEAVE_MS);
  },
};

export const transitions = createTransitions(transitionView, {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
});
export const showTransition = (kind: TransitionKind, name: string): void => transitions.show(kind, name);

// --- async button wrapper -----------------------------------------------------------------------
/** The button at work that had the focus: the browser takes the focus off a button that is switched off. */
let pressed: HTMLButtonElement | null = null;
const focusLost = (): boolean => !document.activeElement || document.activeElement === document.body;
/** The control someone is on, also while it is switched off for what it does. */
export const lastFocused = (): Element | null => (focusLost() ? pressed : document.activeElement);

/** Runs `fn` with the button disabled (prevents double submits); errors become toasts. */
export async function busy(btn: HTMLButtonElement | null, fn: () => Promise<void>): Promise<void> {
  if (btn) {
    if (btn.disabled) return;
    if (document.activeElement === btn) pressed = btn;
    btn.disabled = true;
    btn.classList.add("loading");
  }
  try { await fn(); } catch (e) { toastError(e); }
  finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove("loading");
      if (pressed === btn) { pressed = null; if (btn.isConnected && focusLost()) btn.focus({ preventScroll: true }); }
    }
  }
}

// --- dialogs --------------------------------------------------------------------------------------
/** Closes a dialog on a click beside it. A press that began in it (a text being selected) and ends beside it is none, nor is one on its
 *  own edge. */
export function closeBeside(dlg: HTMLDialogElement, close: () => void): void {
  const beside = (e: MouseEvent): boolean => {
    const r = dlg.getBoundingClientRect();
    return e.target === dlg && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
  };
  let began = false;
  dlg.addEventListener("pointerdown", (e) => { began = beside(e); });
  dlg.addEventListener("click", (e) => { if (began && beside(e)) close(); });
}

/** Names a dialog by its heading. The ids are numbered: a question can be asked on top of another dialog. */
export function nameDialog(dlg: HTMLDialogElement): void {
  const heading = dlg.querySelector("h3")!;
  if (!heading.id) heading.id = freshId("dialog-title");
  dlg.setAttribute("aria-labelledby", heading.id);
}

/** A question. Cancel, Escape and a click beside it all mean no. `note`: what a yes changes on another page, the place in **bold**. */
export function confirmDialog(title: string, body: string, okLabel = "Confirm", danger = false, note = ""): Promise<boolean> {
  return new Promise((resolve) => {
    const says = h("div", { id: freshId("dialog-text") }, h("p", null, body), note ? h("p", { class: "muted" }, bold<HTMLElement>(h, note)) : null);
    const dlg = h("dialog", { class: "dlg", "aria-describedby": says.id }); // the focus goes to Cancel, past the words
    const done = (v: boolean) => { dlg.close(); dlg.remove(); resolve(v); };
    dlg.append(h("h3", null, title), says,
      h("div", { class: "row end" },
        h("button", { class: "btn", onclick: () => done(false) }, "Cancel"),
        h("button", { class: `btn ${danger ? "danger" : "primary"}`, onclick: () => done(true) }, okLabel)));
    nameDialog(dlg);
    dlg.addEventListener("cancel", () => done(false));
    closeBeside(dlg, () => done(false));
    document.body.append(dlg);
    dlg.showModal();
  });
}

/** Modal that hosts a form element; resolves when closed via the returned close(). A click beside it closes it as long as nothing was
 *  typed that would be lost. */
export function openModal(title: string, build: (close: () => void) => HTMLElement): void {
  const dlg = h("dialog", { class: "dlg wide" });
  const close = () => { dlg.close(); dlg.remove(); };
  let typed = false;
  dlg.addEventListener("input", () => { typed = true; });
  closeBeside(dlg, () => { if (!typed) close(); });
  dlg.append(h("div", { class: "row between" }, h("h3", null, title), h("button", { class: "btn ghost", "aria-label": "Close", onclick: close }, "×")), build(close));
  nameDialog(dlg);
  dlg.addEventListener("cancel", close);  // Esc: closing it first gives the focus back to what opened it
  document.body.append(dlg);
  dlg.showModal();
}

const SLIP_MS = 180;  // keep in step with --slip-ms in style.css
/** A small dialog about one thing (`dialog.slip`): it fades and settles in, and plays that back before it is removed. Escape, a
 *  click on the backdrop and the buttons inside all go through one close(); `closed` is called once, however it was closed.
 *  A form passes `beside: false`: a click next to it would throw away what was typed. */
export function openSlip(attrs: Attrs, build: (close: () => void) => HTMLElement, closed: () => void, beside = true): void {
  const dlg = h("dialog", attrs);
  let closing = false;
  const close = (): void => {
    if (closing) return;
    closing = true;
    dlg.classList.remove("open");
    setTimeout(() => dlg.close(), stillPage() ? 0 : SLIP_MS);
  };
  dlg.append(build(close));
  dlg.addEventListener("close", () => { dlg.remove(); closed(); }, { once: true });
  dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
  if (beside) closeBeside(dlg, close);
  if (beside) closeOnLeave(dlg);
  document.body.append(dlg);
  dlg.showModal();
  requestAnimationFrame(() => requestAnimationFrame(() => { if (!closing) dlg.classList.add("open"); }));
}

/** Closes a dialog in which nothing can be lost as soon as the address changes (Back, say), at once and before anyone acts on that. It would
 *  stay over another page otherwise; and over a dialog nobody is asked whether what is typed on the page may go (createLeaveGuard). */
function closeOnLeave(dlg: HTMLDialogElement): void {
  const gone = (): void => dlg.close();
  window.addEventListener("hashchange", gone, true);
  dlg.addEventListener("close", () => window.removeEventListener("hashchange", gone, true), { once: true });
}

// --- form helpers -------------------------------------------------------------------------------
export interface FieldOpts { hint?: string; placeholder?: string; required?: boolean; disabled?: boolean; inputmode?: string; type?: string; maxLength?: number }

/** A box inside its label. It is called by the words over it alone: the hint, and whatever else is put into the label, would be read out as a
 *  part of its name. The hint describes it instead, beside what describes it already. */
export function field(label: string, input: HTMLElement, hint?: string): HTMLElement {
  const words = h("span", { class: "lbl", id: freshId("lbl") }, label), more = hint ? h("small", { class: "hint", id: freshId("hint") }, hint) : null;
  input.setAttribute("aria-labelledby", words.id);
  if (more) input.setAttribute("aria-describedby", [input.getAttribute("aria-describedby"), more.id].filter(Boolean).join(" "));
  return h("label", { class: "field" }, words, input, more);
}

export function textInput(name: string, value = "", o: FieldOpts = {}): HTMLInputElement {
  return h("input", { name, value, type: o.type ?? "text", placeholder: o.placeholder, required: o.required, disabled: o.disabled, inputMode: o.inputmode, autocomplete: "off", maxLength: o.maxLength });
}

export function select(name: string, options: [string, string][], value: string, disabled = false): HTMLSelectElement {
  const s = h("select", { name, disabled }, options.map(([v, l]) => h("option", { value: v, selected: v === value }, l)));
  s.value = value;
  return s;
}

export function check(name: string, checked: boolean, label: string, disabled = false): HTMLElement {
  return h("label", { class: "check" }, h("input", { type: "checkbox", name, checked, disabled }), h("span", null, label));
}

export const val = (f: HTMLFormElement, name: string): string => (f.elements.namedItem(name) as HTMLInputElement).value;
export const checked = (f: HTMLFormElement, name: string): boolean => (f.elements.namedItem(name) as HTMLInputElement).checked;

export function badge(text: string, kind = ""): HTMLElement {
  return h("span", { class: `badge ${kind || text.toLowerCase().replace(/_/g, "-")}` }, text);
}

export function disclosure(summary: string, ...body: Child[]): HTMLElement {
  return h("details", { class: "disclosure" }, h("summary", null, summary), h("div", { class: "disclosure-body" }, ...body));
}

/** A place whose content opens, closes and resizes smoothly (slide.ts; styled under `.layered`). `attrs` go on the element that
 *  holds the content, which stays: a live region or an id that something points at belongs there. */
export function slideRoom(attrs: Attrs | null = null): { el: HTMLElement; replaceChildren(...nodes: Node[]): void } {
  const inner = h("div", attrs), el = h("div", { class: "slide" }, inner);
  return { el, ...createSlide<Node>(el, inner) };
}

// --- row action menu (⋮) --------------------------------------------------------------------------
export interface MenuAction { label: string; run: () => void | Promise<void>; danger?: boolean }

let openKebab: { list: HTMLElement; btn: HTMLElement } | null = null;
/** `back`: the focus goes back to its button. */
function closeKebab(back = false): void {
  if (!openKebab) return;
  const { list, btn } = openKebab;
  openKebab = null; // first: an item that goes loses the focus, which is heard below
  list.hidden = true;
  btn.setAttribute("aria-expanded", "false");
  if (back) btn.focus({ preventScroll: true });
}
let kebabWired = false;
function wireKebab(): void {
  if (kebabWired) return;
  kebabWired = true;
  document.addEventListener("click", (e) => { if (openKebab && !openKebab.list.contains(e.target as Node) && e.target !== openKebab.btn) closeKebab(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && openKebab) { e.preventDefault(); closeKebab(true); } });
  window.addEventListener("resize", () => closeKebab());
  window.addEventListener("scroll", () => closeKebab(), true);
}

/** Compact ⋮ menu. Opens on click (no hover behaviour, no tooltips); the list is fixed-positioned so it is never clipped. With the
 *  keyboard it opens on its first item, the arrow keys, Home and End go through it, and tabbing on closes it. */
export function kebab(label: string, actions: MenuAction[]): HTMLElement {
  wireKebab();
  const list = h("div", { class: "kebab-list", role: "menu", "aria-label": label, hidden: true },
    actions.map((a) => h("button", {
      type: "button", role: "menuitem", class: `menu-item${a.danger ? " danger" : ""}`,
      // the ⋮ button takes the focus back first, so a dialog the action opens returns it there, not to a hidden item
      onclick: () => { closeKebab(); btn.focus(); void Promise.resolve(a.run()).catch(toastError); },
    }, a.label)));
  const btn = h("button", { type: "button", class: "btn ghost kebab-btn", "aria-label": label, "aria-haspopup": "menu", "aria-expanded": "false" }, "⋮");
  const items = [...list.children] as HTMLElement[];
  const open = (): void => {
    closeKebab();
    list.hidden = false;
    const r = btn.getBoundingClientRect();
    const w = list.offsetWidth, ht = list.offsetHeight;
    const left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8));
    const top = r.bottom + 4 + ht > window.innerHeight ? Math.max(8, r.top - ht - 4) : r.bottom + 4;
    list.style.left = `${left}px`; list.style.top = `${top}px`;
    btn.setAttribute("aria-expanded", "true");
    openKebab = { list, btn };
  };
  btn.addEventListener("click", (e) => {
    if (openKebab?.btn === btn) { closeKebab(); return; }
    open();
    if (e.detail === 0) items[0]?.focus({ preventScroll: true }); // pressed with a key
  });
  const el = h("div", { class: "kebab" }, btn, list);
  el.addEventListener("keydown", (e) => {
    const to = e.ctrlKey || e.metaKey || e.altKey ? null : menuStep(e.key, items.indexOf(document.activeElement as HTMLElement), items.length);
    if (to === null || (openKebab?.btn !== btn && !/^Arrow(Up|Down)$/.test(e.key))) return;
    e.preventDefault(); // the page stays where it is
    if (openKebab?.btn !== btn) open();
    items[to]!.focus({ preventScroll: true });
  });
  el.addEventListener("focusout", (e) => { if (openKebab?.btn === btn && e.relatedTarget && !el.contains(e.relatedTarget as Node)) closeKebab(); }); // tabbed on
  return el;
}

// --- searchable combobox ----------------------------------------------------------------------------
export type { ComboOption };
let comboSeq = 0;
let quietly = false;
/** Gives `el` the focus back after the page was drawn anew: the page does not move for it, and a box with suggestions does not list them. */
export function focusQuietly(el: HTMLElement): void {
  quietly = true;
  try { el.focus({ preventScroll: true }); } finally { quietly = false; }
}

/** Free-text input with a suggestion list (ARIA combobox). Focus, click and ArrowDown list every option; typing
 *  narrows it; picks on click or Enter. The typed text is kept as the value when nothing is picked. No hover
 *  behaviour. A box with its own idea of what to list passes `suggest` (`typing` is false for focus / click), and
 *  one whose pick does not replace the whole value passes `merge`.
 *  `careful` is for one of several boxes in a form. Nothing opens merely because the focus came by: that takes a click, a key or a
 *  letter. The list is scrolled into view, and while the mouse is down elsewhere it stays, so that what is pressed does not move away.
 *  After a click into the box or a pick its text is selected: what is typed next takes its place and is not added to its end. */
export function combobox(name: string, options: ComboOption[], o: { placeholder?: string; maxLength?: number; inputMode?: string; onChange?: (v: string, picked: ComboOption | null) => void; suggest?: (text: string, typing: boolean) => ComboOption[]; merge?: (text: string, value: string) => string; careful?: boolean } = {}): { el: HTMLElement; input: HTMLInputElement; setOptions(opts: ComboOption[]): void } {
  const id = `combo-${++comboSeq}`;
  const input = h("input", { name, type: "text", placeholder: o.placeholder, maxLength: o.maxLength, inputMode: o.inputMode, autocomplete: "off",
    role: "combobox", "aria-autocomplete": "list", "aria-expanded": "false", "aria-controls": id });
  const list = h("ul", { class: "combo-list", role: "listbox", id, hidden: true });
  let opts = options, shown: ComboOption[] = [], active = -1;
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const exact = (text: string) => opts.find((x) => norm(x.value) === norm(text) || norm(x.label) === norm(text)) ?? null;
  let pressed = false, whole = false; // `whole`: a click selects all of the text
  const press = () => {
    pressed = true;
    document.addEventListener("mouseup", () => setTimeout(() => { pressed = false; if (document.activeElement !== input) close(); }), { once: true, capture: true }); // after the click
  };
  const close = () => {
    list.hidden = true; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); active = -1;
    if (o.careful) document.removeEventListener("mousedown", press, true);
  };
  const setActive = (i: number) => {
    active = i;
    [...list.children].forEach((li, n) => { li.classList.toggle("active", n === i); li.setAttribute("aria-selected", String(n === i)); });
    if (i >= 0) { input.setAttribute("aria-activedescendant", `${id}-${i}`); (list.children[i] as HTMLElement).scrollIntoView({ block: "nearest" }); }
  };
  const pick = (opt: ComboOption) => { input.value = o.merge ? o.merge(input.value, opt.value) : opt.value; close(); o.onChange?.(input.value, opt); if (o.careful) { input.select(); whole = true; } };
  const open = (typing = false) => {
    shown = o.suggest ? o.suggest(input.value, typing) : comboMatches(opts, typing ? input.value : "");
    list.replaceChildren(...shown.map((x, i) => h("li", { id: `${id}-${i}`, role: "option", class: "combo-opt", "aria-selected": "false",
      onmousedown: (e: Event) => { e.preventDefault(); pick(x); } },
      h("span", { class: "combo-label" }, x.label), x.meta ? h("span", { class: "combo-meta" }, x.meta) : null)));
    const was = list.hidden, called = input.getAttribute("aria-label") ?? input.labels?.[0]?.textContent; // as its box is, which can be renamed (a rule for a category)
    if (called) list.setAttribute("aria-label", called);
    if (!shown.length) close(); else list.hidden = false;
    input.setAttribute("aria-expanded", String(!list.hidden));
    active = -1;
    if (!o.careful || !was || list.hidden) return;
    document.addEventListener("mousedown", press, true);
    setTimeout(() => { if (!list.hidden) list.scrollIntoView({ block: "nearest" }); }); // once another list that was open has gone
  };
  input.addEventListener("input", () => { whole = false; open(true); o.onChange?.(input.value, exact(input.value)); });
  input.addEventListener("focus", () => { whole = true; if (!quietly && !o.careful) open(); });
  input.addEventListener("click", () => {
    if (o.careful && whole && input.selectionStart === input.selectionEnd) input.select(); // the next click sets the cursor, as ever
    whole = false;
    if (list.hidden) open();  // already focused: after a pick or Escape
  });
  input.addEventListener("blur", () => { if (!pressed) close(); });
  list.addEventListener("mousedown", (e) => e.preventDefault());        // scrolling the list must not blur the box
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); if (list.hidden) open(); setActive(Math.min(active + 1, shown.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive(Math.max(active - 1, 0)); }
    else if (e.key === "Enter" && !list.hidden && active >= 0) { e.preventDefault(); pick(shown[active]!); }
    else if (e.key === "Escape" && !list.hidden) { e.preventDefault(); close(); }
  });
  return {
    el: h("div", { class: "combo" }, input, list), input,
    setOptions(next: ComboOption[]) { opts = next; },
  };
}

export function empty(msg: string, action?: HTMLElement): HTMLElement {
  return h("div", { class: "empty" }, h("p", null, msg), action ?? null);
}

/** `label` names it: a page can have several. */
export function table<T>(label: string, cols: { head: string; cell: (r: T) => Child | Child[]; cls?: string }[], rows: T[]): HTMLElement {
  return h("div", { class: "tablewrap" },
    h("table", { "aria-label": label },
      h("thead", null, h("tr", null, cols.map((c) => h("th", { class: c.cls }, c.head)))),
      h("tbody", null, rows.map((r) => h("tr", null, cols.map((c) => h("td", { class: c.cls, "data-label": c.head }, c.cell(r))))))));
}

export function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
