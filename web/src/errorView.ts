// Error states that are not a whole-file refusal: a part of a page that could not load, and the refund rows an upload
// was refused for. Pure: elements are made through the `h` passed in, so they render in tests without a DOM.
import { ApiError, describeError, safeText } from "./api";
import { cappedList, type MakeEl } from "./mccFix";
import { skeleton } from "./skeleton";

/** In place of a part of a page that could not load: what, why, and Retry (nothing is left waiting). */
export function loadError<N>(h: MakeEl<N>, what: string, e: unknown, retry: (button: HTMLButtonElement) => void): N {
  const d = describeError(e);
  return h("div", { class: "load-error", role: "alert" },
    h("p", { class: "warn-text" }, h("strong", null, `${what} could not be loaded.`), ` ${d.title}.`),
    d.lines.map((l) => h("p", { class: "muted" }, l)),
    h("button", { type: "button", class: "btn sm", onclick: (e2: Event) => retry(e2.currentTarget as HTMLButtonElement) }, "Retry"));
}

/** Where such a part stands. */
export interface Place<N> { wait(): void; show(n: N): void }

/** `host` as the place of a part. While it is loaded, what stands there stays, marked as out of date (faded once it takes a moment,
 *  style.css), so that a quick answer leaves no gap; where nothing stands yet, as many `rows` of bars do. */
export const placeIn = <N>(h: MakeEl<N>, host: { firstChild: unknown; replaceChildren(...n: N[]): void; setAttribute(name: string, value: string): void; removeAttribute(name: string): void }, rows = 3): Place<N> => ({
  wait() { if (host.firstChild) host.setAttribute("aria-busy", "true"); else host.replaceChildren(skeleton(h, rows)); },
  show(n) { host.removeAttribute("aria-busy"); host.replaceChildren(n); },
});

/** Puts up what `load` gives, or why it failed with a Retry that starts over. Whatever happens, it never stays waiting. */
export async function loadInto<N, T>(h: MakeEl<N>, place: Place<N>, what: string, load: () => Promise<T>,
  render: (value: T) => N): Promise<void> {
  place.wait();
  let value: T;
  try { value = await load(); } catch (e) {
    place.show(loadError(h, what, e, () => void loadInto(h, place, what, load, render)));
    return;
  }
  place.show(render(value));
}

/** Refund problems shown before "Show more". */
export const PROBLEMS_SHOWN = 3;

/** The upload's refund rows the server refused (a 422 whose detail is a list of "row N: why"), each pointing at the
 *  line of the user's file; null for any other failure. `lineOf`: the file's line for the server's row N. */
export function uploadProblems(e: unknown, lineOf: (row: number) => number | undefined): string[] | null {
  if (!(e instanceof ApiError) || e.status !== 422 || !Array.isArray(e.detail) || !e.detail.length
    || !e.detail.every((d) => typeof d === "string")) return null;
  return (e.detail as string[]).map((d) => {
    const m = /^row (\d+): (.*)$/is.exec(d);
    const line = m ? lineOf(Number(m[1])) : undefined;
    const why = safeText(m ? m[2]! : d);
    const text = why.charAt(0).toUpperCase() + why.slice(1);
    return m ? `${line !== undefined ? `Line ${line}` : `Row ${m[1]}`}: ${text}` : text;
  });
}

/** Inline, like the whole-file refusal: nothing was saved, every problem is listed, the first few at once. */
export function uploadProblemsView<N>(h: MakeEl<N>, fileName: string, problems: string[]): N {
  return h("div", { class: "banner error", role: "alert" },
    h("strong", null, `“${fileName}” was not imported`),
    h("p", null, `Nothing from this file was saved. Fix the ${problems.length === 1 ? "refund" : `${problems.length} refunds`} below (or pick another original purchase), then import again.`),
    cappedList(h, "plain-list", problems.map((p) => h("li", null, p)), problems.length - PROBLEMS_SHOWN === 1 ? "problem" : "problems", PROBLEMS_SHOWN));
}
