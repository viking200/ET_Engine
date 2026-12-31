// Words kept as plain data that have something in **bold** in them: where a control changes something on another page, the place it does so, written
// “**Page → Section**”. So the words can be read by a test, which looks every such place up (help.test.ts, tour.test.ts), and shown by any view.
import type { MakeEl } from "./mccFix";

/** The arrow stays on the line of what it comes after. */
export const bold = <N>(h: MakeEl<N>, words: string): (N | string)[] =>
  words.split("**").map((part, i) => (i % 2 ? h("strong", null, part.replaceAll(" →", "\u00a0→")) : part)).filter((part) => part !== "");
