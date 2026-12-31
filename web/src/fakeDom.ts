// Test helper: as much of a document as ui.ts and the pages need to make their elements, find them again, and hear events and the
// focus. There is no layout and no style here: those are checked on style.css (cssTestUtil.ts) and in a browser.
import { vi } from "vitest";

export interface FakeEvent { type: string; target: FakeElement; defaultPrevented: boolean; preventDefault(): void; [more: string]: unknown }
type Hear = (e: FakeEvent) => void;

class Listeners {
  private heard = new Map<string, { fn: Hear; once: boolean; capture: boolean }[]>();
  addEventListener(type: string, fn: Hear, o?: { once?: boolean; capture?: boolean } | boolean): void { this.heard.set(type, [...(this.heard.get(type) ?? []), { fn, once: typeof o === "object" && !!o.once, capture: typeof o === "object" ? !!o.capture : !!o }]); }
  removeEventListener(type: string, fn: Hear): void { this.heard.set(type, (this.heard.get(type) ?? []).filter((l) => l.fn !== fn)); }
  /** `capture`: only those who listen on the way down, or only the others; everyone when it is left out. */
  tell(e: FakeEvent, capture?: boolean): void { for (const l of [...(this.heard.get(e.type) ?? [])]) { if (capture !== undefined && l.capture !== capture) continue; if (l.once) this.removeEventListener(e.type, l.fn); l.fn(e); } }
}

export class FakeNode extends Listeners {
  parentNode: FakeElement | null = null;
  constructor(protected words = "") { super(); }
  get parentElement(): FakeElement | null { return this.parentNode; }
  get isConnected(): boolean { return this.parentNode?.isConnected ?? false; }
  get textContent(): string { return this.words; }
  set textContent(s: string) { this.words = s; }
  remove(): void {
    if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter((n) => n !== this);
    this.parentNode = null;
  }
}

/** Splits at `by`, but not inside brackets. */
function split(selector: string, by: "," | " "): string[] {
  const parts = [""];
  let depth = 0;
  for (const c of selector.trim()) {
    if (c === "(" || c === "[") depth++;
    if (c === ")" || c === "]") depth--;
    if (c === by && !depth) parts.push(""); else parts[parts.length - 1] += c;
  }
  return parts.map((p) => p.trim()).filter(Boolean);
}
/** One element against a selector without spaces: a tag, classes, an id, attributes, :not(), :is(), :nth-of-type() and :checked. */
function fits(el: FakeElement, one: string): boolean {
  const pieces = one.match(/^[\w-]+|[.#][\w-]+|\[[^\]]+\]|:[\w-]+(?:\((?:[^()]|\([^()]*\))*\))?/g) ?? [];
  if (pieces.join("") !== one) throw new Error(`fakeDom does not know “${one}”`);
  return pieces.every((p) => {
    if (p[0] === ".") return el.classList.contains(p.slice(1));
    if (p[0] === "#") return el.id === p.slice(1);
    if (p[0] === "[") { const [, name, value] = /^\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]$/.exec(p)!, has = el.getAttribute(name!); return has !== null && (value === undefined || has === value); }
    if (p === ":checked") return el.checked;
    const inside = /^:(not|is)\((.*)\)$/.exec(p);
    if (inside) return el.matches(inside[2]!) === (inside[1] === "is");
    const nth = /^:nth-of-type\((\d+)\)$/.exec(p);
    if (nth) return el.parentNode?.children.filter((x) => x.tagName === el.tagName)[Number(nth[1]) - 1] === el;
    if (p[0] === ":") throw new Error(`fakeDom does not know “${p}”`);
    return el.tagName === p.toUpperCase();
  });
}

export class FakeElement extends FakeNode {
  childNodes: FakeNode[] = [];
  className = ""; id = ""; name = ""; type = ""; value = ""; placeholder = ""; title = ""; href = ""; tabIndex = -1;
  hidden = false; disabled = false; checked = false; open = false; inert = false; required = false;
  dataset: Record<string, string> = {};
  style = { setProperty(name: string, value: string): void { (this as Record<string, unknown>)[name] = value; } } as Record<string, unknown>;
  box = { left: 0, top: 0, right: 100, bottom: 40, width: 100, height: 40 };
  offsetWidth = 100; offsetHeight = 40;
  private attrs = new Map<string, string>();
  readonly tagName: string;
  constructor(tag: string, private page: FakePage) { super(); this.tagName = tag.toUpperCase(); }

  get isConnected(): boolean { return this === this.page.body || super.isConnected; }
  get textContent(): string { return this.childNodes.map((n) => n.textContent).join(""); }
  set textContent(s: string) { this.replaceChildren(...(s ? [new FakeNode(s)] : [])); }
  set innerHTML(markup: string) { this.textContent = markup; }
  get children(): FakeElement[] { return this.childNodes.filter((n): n is FakeElement => n instanceof FakeElement); }
  get firstChild(): FakeNode | null { return this.childNodes[0] ?? null; }
  get firstElementChild(): FakeElement | null { return this.children[0] ?? null; }
  append(...nodes: (FakeNode | string)[]): void { for (const n of nodes) { const node = typeof n === "string" ? new FakeNode(n) : n; node.remove(); node.parentNode = this; this.childNodes.push(node); } }
  replaceChildren(...nodes: (FakeNode | string)[]): void { for (const n of [...this.childNodes]) n.remove(); this.append(...nodes); }
  insertBefore(node: FakeNode, next: FakeNode | null): void { node.remove(); node.parentNode = this; this.childNodes.splice(next ? this.childNodes.indexOf(next) : this.childNodes.length, 0, node); }
  before(...nodes: FakeNode[]): void { for (const n of nodes) this.parentNode?.insertBefore(n, this); }
  after(...nodes: FakeNode[]): void { const to = this.parentNode, next = to?.childNodes[to.childNodes.indexOf(this) + 1] ?? null; for (const n of nodes) to?.insertBefore(n, next); }
  contains(n: FakeNode | null): boolean { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }

  readonly classList = {
    contains: (c: string): boolean => this.className.split(/\s+/).includes(c),
    add: (c: string): void => { if (!this.classList.contains(c)) this.className = `${this.className} ${c}`.trim(); },
    remove: (c: string): void => { this.className = this.className.split(/\s+/).filter((x) => x !== c).join(" "); },
    toggle: (c: string, on = !this.classList.contains(c)): void => { if (on) this.classList.add(c); else this.classList.remove(c); },
  };
  setAttribute(name: string, value: string): void { this.attrs.set(name, String(value)); }
  removeAttribute(name: string): void { this.attrs.delete(name); }
  getAttribute(name: string): string | null {
    if (this.attrs.has(name)) return this.attrs.get(name)!;
    const own = name === "class" ? this.className : name.startsWith("data-") ? this.dataset[name.slice(5)] : (this as unknown as Record<string, unknown>)[name];
    return own === true ? "" : typeof own === "string" && own ? own : null;
  }

  matches(selector: string): boolean {
    return split(selector, ",").some((one) => {
      const steps = split(one, " ");
      if (!fits(this, steps.pop()!)) return false;
      let at: FakeElement | null = this.parentNode;
      while (steps.length && at) {
        const parent = steps.at(-1) === ">" && !!steps.pop(); // the very next one up, or any
        if (fits(at, steps.at(-1)!)) steps.pop(); else if (parent) return false;
        at = at.parentNode;
      }
      return !steps.length;
    });
  }
  closest(selector: string): FakeElement | null { return this.matches(selector) ? this : this.parentNode?.closest(selector) ?? null; }
  querySelectorAll(selector: string): FakeElement[] { return this.children.flatMap((c) => [...(c.matches(selector) ? [c] : []), ...c.querySelectorAll(selector)]); }
  querySelector(selector: string): FakeElement | null { return this.querySelectorAll(selector)[0] ?? null; }

  getBoundingClientRect(): FakeElement["box"] { return this.box; }
  /** None for what is hidden, or in a fold that is closed. */
  getClientRects(): FakeElement["box"][] {
    for (let x: FakeElement | null = this; x; x = x.parentNode) if (x.hidden || (x.parentNode?.tagName === "DETAILS" && !x.parentNode.open && x.tagName !== "SUMMARY")) return [];
    return [this.box];
  }
  getAnimations(): never[] { return []; } // nothing moves here
  /** Of a form: its boxes by name. */
  get elements(): { namedItem(name: string): FakeElement | null } { return { namedItem: (name) => this.querySelectorAll("input, select").find((x) => x.name === name) ?? null }; }
  /** Of a select: the choice it is at. */
  get selectedOptions(): { text: string }[] { return this.querySelectorAll("option").filter((o) => o.value === this.value).slice(0, 1).map((o) => ({ text: o.textContent })); }
  scrollIntoView(): void { /* nothing scrolls here */ }
  select(): void { /* no text is marked here */ }
  focus(): void { this.page.focusOn(this); }
  showModal(): void { this.open = true; }
  close(): void { if (this.open) { this.open = false; this.fire("close"); } }
  /** An event on this element: down from the window to those who capture it, then up again. Returns it. */
  fire(type: string, more: Record<string, unknown> = {}): FakeEvent {
    const e: FakeEvent = { type, target: this, defaultPrevented: false, preventDefault() { e.defaultPrevented = true; }, ...more };
    const way: Listeners[] = [];
    for (let at: FakeElement | null = this; at; at = at.parentNode) way.push(at);
    way.push(this.page.document, this.page.window);
    for (const at of [...way].reverse()) at.tell(e, true);
    for (const at of way) at.tell(e, false);
    return e;
  }
  dispatchEvent(e: { type: string }): void { this.fire(e.type); }
  /** A press with the mouse; `detail: 0` for one with a key. */
  click(detail = 1): void { if (!this.disabled) this.fire("click", { detail, clientX: 1, clientY: 1 }); }
}

export class FakePage {
  readonly body: FakeElement = new FakeElement("body", this);
  private focused: FakeElement | null = null;
  readonly document = Object.assign(new Listeners(), {
    body: this.body, createElement: (tag: string) => new FakeElement(tag, this), createTextNode: (s: string) => new FakeNode(s),
    querySelector: (s: string) => this.body.querySelector(s), querySelectorAll: (s: string) => this.body.querySelectorAll(s),
  });
  readonly window = Object.assign(new Listeners(), { location: { hostname: "localhost" }, innerWidth: 1280, innerHeight: 800, scrollY: 0, scrollTo: (): void => undefined, scrollBy: (_x: number, _y: number): void => undefined, matchMedia: () => ({ matches: false, addEventListener: (): void => undefined }) });
  /** As a browser has it: an element that goes, is hidden or is switched off loses the focus for good, and nobody has it then. */
  get active(): FakeElement {
    const f = this.focused;
    if (f?.isConnected && !f.disabled && !f.closest("[hidden]")) return f;
    this.focused = null;
    return this.body;
  }
  focusOn(el: FakeElement): void {
    const before = this.active;
    if (el === before || el.disabled || !el.isConnected || el.closest("[hidden], [inert]")) return;
    this.focused = el;
    if (before !== this.body) { before.fire("focusout", { relatedTarget: el }); before.tell({ type: "blur", target: before, defaultPrevented: false, preventDefault: () => undefined }); }
    el.fire("focusin", { relatedTarget: before });
    el.tell({ type: "focus", target: el, defaultPrevented: false, preventDefault: () => undefined });
  }
}

/** Puts a page in the place of the browser's, until `vi.unstubAllGlobals()`. */
export function fakePage(): FakePage {
  const page = new FakePage();
  Object.defineProperty(page.document, "activeElement", { get: () => page.active });
  for (const [name, value] of Object.entries({ document: page.document, window: page.window, Node: FakeNode, HTMLElement: FakeElement, HTMLInputElement: FakeElement, HTMLSelectElement: FakeElement, CSS: { supports: () => false } })) vi.stubGlobal(name, value);
  vi.stubGlobal("requestAnimationFrame", (then: () => void) => setTimeout(then, 0));
  return page;
}
