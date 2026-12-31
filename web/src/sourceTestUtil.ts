/// <reference types="vite/client" />
// Test-only: the app as its source has it, for holding words to it that speak of the app (help.ts, tour.ts, the notes under a control): which pages
// there are, what each is made of, and whether a name in “quotes” or a place in **bold** is one of theirs. Not imported by the app.
import { OTHER } from "./merchantMap";
import { displayCase } from "./combo";
import mainSrc from "./main.ts?raw";

export { mainSrc };

/** Every part of the app but the words themselves, without the remarks: those may name a control that is long gone. */
export const SOURCES: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(import.meta.glob<string>(["./**/*.ts", "!./**/*.test.ts", "!./help.ts", "!./helpView.ts", "!./tour.ts", "!./tourView.ts", "!./fake*.ts", "!./*TestUtil.ts"], { query: "?raw", import: "default", eager: true }))
  .map(([file, src]) => [file, src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1")]));

/** The pages: route, name, and the file that draws it. */
export const PAGES = [...mainSrc.matchAll(/^ {2}\[(\w+|"\w+"), "([^"]+)", (\w+)\]/gm)].map((m) => ({ route: m[1]!.replace(/"/g, "").toLowerCase(), name: m[2]!, render: m[3]! }))
  .concat({ route: /QUARANTINE_ROUTE = "(\w+)"/.exec(SOURCES["./quarantineView.ts"]!)![1]!, name: "Quarantine", render: "renderQuarantine" })
  .map((p) => ({ ...p, file: `./${new RegExp(`\\b${p.render}\\b[^}]*\\} from "\\./(pages/\\w+)"`).exec(mainSrc)![1]}.ts` }));
/** The page that another one is reached from. */
const UNDER: Readonly<Record<string, string>> = { Quarantine: "System Health" };

/** A file and all it is made of. A type alone brings nothing to a page. */
export function madeOf(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file) || !SOURCES[file]) return seen;
  seen.add(file);
  for (const m of SOURCES[file]!.matchAll(/^(?!import type ).*from "(\.{1,2}\/[^"]+)"/gm)) madeOf(`.${new URL(m[1]!, `http://x/${file.slice(2)}`).pathname}.ts`, seen);
  return seen;
}

/** Whether these files have the name as a whole string: `"Edit"`, not the middle of "Edited". A colon or a number in brackets may come after it. */
export const uses = (files: Iterable<string>, name: string): boolean => {
  const whole = new RegExp(`(["\`])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?::? ?\\1| \\(\\$\\{)`);
  return [...files].some((f) => whole.test(SOURCES[f]!)) || name === displayCase(OTHER); // the category a purchase has without one
};

/** Whether this page has the name. One file can hold the words of two pages, as budgetText.ts does for what the reminders of both say: so a constant counts
 *  only where some part of the page uses it. */
export function onPage(page: (typeof PAGES)[number], name: string): boolean {
  const files = [...madeOf(page.file)], asConstant = new RegExp(`\\b(\\w+)(?:: [\\w<>|. ]+)? = (["\`])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\2`);
  const times = (file: string, word: string): number => SOURCES[file]!.match(new RegExp(`\\b${word}\\b`, "g"))?.length ?? 0;
  return files.some((f) => {
    if (!uses([f], name)) return false;
    const constant = asConstant.exec(SOURCES[f]!)?.[1];
    return !constant || files.some((g) => times(g, constant) > (g === f ? 1 : 0)); // more than where it is defined
  });
}

/** The names in “quotes”. */
export const quoted = (words: string): string[] => [...words.matchAll(/“([^”]+)”/g)].map((m) => m[1]!);
/** What stands in **bold**. */
export const inBold = (words: string): string[] => [...words.matchAll(/\*\*([^*]+)\*\*/g)].map((m) => m[1]!);

/** The page that a place in bold is on, once the place is found there: “Page”, “Page → Section”, or either after words on what happens in it (“adds
 *  something in Page → Section”). Null when there is no such page, or nothing of that name on it. */
export function placeOf(bold: string): (typeof PAGES)[number] | null {
  const [left, section, ...more] = bold.split(" → "), page = PAGES.find((p) => left === p.name || left!.endsWith(` in ${p.name}`));
  if (!page || more.length) return null;
  return section === undefined || UNDER[section] === page.name || uses(madeOf(page.file), section) ? page : null;
}
