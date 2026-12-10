import { describeError } from "./api";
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

// --- toasts -----------------------------------------------------------------------------------
type ToastKind = "ok" | "warn" | "error" | "info";
let toastHost: HTMLElement | null = null;

export function toast(kind: ToastKind, title: string, lines: string[] = [], ms = kind === "error" ? 9000 : 4500): void {
  if (!toastHost) {
    toastHost = h("div", { class: "toasts", role: "status", "aria-live": "polite" });
    document.body.append(toastHost);
  }
  const el = h("div", { class: `toast ${kind}` },
    h("button", { class: "x", "aria-label": "Dismiss", onclick: () => el.remove() }, "×"),
    h("strong", null, title),
    ...lines.map((l) => h("div", null, l)));
  toastHost.append(el);
  if (ms > 0) setTimeout(() => el.remove(), ms);
}

export function toastError(e: unknown): void {
  const d = describeError(e);
  toast("error", d.title, d.lines);
}

/** Report the outcome of a pipeline run that a write triggered. */
export function toastRun(run: RunPayload | null | undefined, what: string): void {
  if (!run || !run.status) { toast("ok", what); return; }
  switch (run.status) {
    case "SUCCESS": toast("ok", `${what} — pipeline SUCCESS`); break;
    case "WARN": toast("warn", `${what} — pipeline finished with warnings`, run.dq_results.filter((d) => !d.passed).map((d) => `${d.check_name}: ${d.detail}`)); break;
    case "DQ_FAILED": toast("error", `${what} — data-quality gate FAILED`, run.dq_results.filter((d) => !d.passed && d.severity === "ERROR").map((d) => `${d.check_name}: ${d.detail}`), 12000); break;
    case "FAILED": toast("error", `${what} — pipeline FAILED`, [run.error ?? "unknown error"], 12000); break;
    default: toast("info", `${what} — pipeline ${run.status}`);
  }
}

// --- async button wrapper -----------------------------------------------------------------------
/** Runs `fn` with the button disabled (prevents double submits); errors become toasts. */
export async function busy(btn: HTMLButtonElement | null, fn: () => Promise<void>): Promise<void> {
  if (btn) { if (btn.disabled) return; btn.disabled = true; btn.classList.add("loading"); }
  try { await fn(); } catch (e) { toastError(e); }
  finally { if (btn) { btn.disabled = false; btn.classList.remove("loading"); } }
}

// --- confirm dialog -----------------------------------------------------------------------------
export function confirmDialog(title: string, body: string, okLabel = "Confirm", danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    const dlg = h("dialog", { class: "dlg" });
    const done = (v: boolean) => { dlg.close(); dlg.remove(); resolve(v); };
    dlg.append(h("h3", null, title), h("p", null, body),
      h("div", { class: "row end" },
        h("button", { class: "btn", onclick: () => done(false) }, "Cancel"),
        h("button", { class: `btn ${danger ? "danger" : "primary"}`, onclick: () => done(true) }, okLabel)));
    dlg.addEventListener("cancel", () => done(false));
    document.body.append(dlg);
    dlg.showModal();
  });
}

/** Modal that hosts a form element; resolves when closed via the returned close(). */
export function openModal(title: string, build: (close: () => void) => HTMLElement): void {
  const dlg = h("dialog", { class: "dlg wide" });
  const close = () => { dlg.close(); dlg.remove(); };
  dlg.append(h("div", { class: "row between" }, h("h3", null, title), h("button", { class: "btn ghost", "aria-label": "Close", onclick: close }, "×")), build(close));
  dlg.addEventListener("cancel", () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}

// --- form helpers -------------------------------------------------------------------------------
export interface FieldOpts { hint?: string; placeholder?: string; required?: boolean; disabled?: boolean; inputmode?: string; type?: string; maxLength?: number }

export function field(label: string, input: HTMLElement, hint?: string): HTMLElement {
  return h("label", { class: "field" }, h("span", { class: "lbl" }, label), input, hint ? h("small", { class: "hint" }, hint) : null);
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

export function empty(msg: string, action?: HTMLElement): HTMLElement {
  return h("div", { class: "empty" }, h("p", null, msg), action ?? null);
}

export function table<T>(cols: { head: string; cell: (r: T) => Child | Child[]; cls?: string }[], rows: T[]): HTMLElement {
  return h("div", { class: "tablewrap" },
    h("table", null,
      h("thead", null, h("tr", null, cols.map((c) => h("th", { class: c.cls }, c.head)))),
      h("tbody", null, rows.map((r) => h("tr", null, cols.map((c) => h("td", { class: c.cls, "data-label": c.head }, c.cell(r))))))));
}

export function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
