// Error states that are not a whole-file refusal: a part of a page that could not load, and the refund rows an upload
// was refused for. Pure: elements are made through the `h` passed in, so they render in tests without a DOM.
import { ApiError, describeError, safeText } from "./api";
import { cappedList, type MakeEl } from "./mccFix";

/** In place of a part of a page that could not load: what, why, and Retry (nothing is left saying "Loading…"). */
export function loadError<N>(h: MakeEl<N>, what: string, e: unknown, retry: (button: HTMLButtonElement) => void): N {
  const d = describeError(e);
  return h("div", { class: "load-error", role: "alert" },
    h("p", { class: "warn-text" }, h("strong", null, `${what} could not be loaded.`), ` ${d.title}.`),
    d.lines.map((l) => h("p", { class: "muted" }, l)),
    h("button", { type: "button", class: "btn sm", onclick: (e2: Event) => retry(e2.currentTarget as HTMLButtonElement) }, "Retry"));
}

/** Shows "Loading…", then what `load` gave, or why it failed with a Retry that starts over. Whatever happens, the
 *  loading line never stays. */
export async function loadInto<N, T>(h: MakeEl<N>, show: (n: N) => void, what: string, load: () => Promise<T>,
  render: (value: T) => N): Promise<void> {
  show(h("p", { class: "muted" }, "Loading…"));
  let value: T;
  try { value = await load(); } catch (e) {
    show(loadError(h, what, e, () => void loadInto(h, show, what, load, render)));
    return;
  }
  show(render(value));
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
