// What is on screen while someone goes from page to page: the page itself where it can be drawn at once, else its frame until it can.
// Nothing goes up in between, so no page starts blank. This file decides what goes up when; main.ts draws it. No DOM.

/** "visit": a page is come to. It is drawn from what is known of it, or its frame is, until the server has answered.
 *  "save": something was saved, so everything is asked for anew. The page stays until the new one is whole.
 *  "again": the server says something else than what the page was drawn from. */
export type How = "visit" | "save" | "again";

/** A page that is being made. None of its promises rejects: a page that could not be made says so itself. */
export interface Making<P, R> {
  page: Promise<P>;
  /** What of the page comes after it; asked for once the page is there. */
  parts(): Promise<unknown>;
  /** How the checks stand: for the warnings above the page and the card under it. */
  reading: Promise<R>;
  /** Something the page needs is still on its way from the server. */
  waiting(): boolean;
}

export interface StageDeps<P, R> {
  route(): string;
  /** `differs`: what the page is being made from is not what the server says now, or the server did not say. */
  make(route: string, how: How, differs: (found: "changed" | "unknown") => void): Making<P, R>;
  /** Someone is in the middle of something on the page: a change made elsewhere waits until they are done with it. */
  inUse(): boolean;
  /** An earlier reading of the checks stands in for the one that is on its way. */
  known(): boolean;
  enter(route: string): void;
  frame(route: string): void;
  put(route: string, page: P, how: How, reading: R | null): void;
  /** The page has all its parts, so what stands under it can go up. */
  whole(route: string, page: P, reading: R): void;
  nextPaint(then: () => void): void;
  now(): number;
  wait(ms: number): Promise<void>;
}

/** A page that has all it needs is a tick away, or a turn at the alerts: its frame shows only when that takes longer than this. It is
 *  also how long a page waits for the warnings above it, which would move it if they came after. */
export const SOON_MS = 250;
/** How often it is looked whether someone is done. */
export const DONE_MS = 500;

export function createStage<P, R>(d: StageDeps<P, R>) {
  let turn = 0, started = false;

  async function draw(how: How = "visit"): Promise<void> {
    const mine = ++turn, route = d.route(), stale = (): boolean => mine !== turn;
    if (how === "visit") d.enter(route);
    if (!started) { d.frame(route); return; }
    const differs = async (found: "changed" | "unknown"): Promise<void> => {
      while (!stale() && d.inUse()) await d.wait(DONE_MS);
      if (!stale()) await draw(found === "changed" ? "again" : "save");
    };
    const began = d.now(), making = d.make(route, how, (found) => void differs(found));
    let up = how !== "visit";
    const orFrame = (): void => {
      if (up || stale()) return;
      if (making.waiting() || d.now() - began > SOON_MS) d.frame(route); else d.nextPaint(orFrame);
    };
    if (!up) d.nextPaint(orFrame); // until then the page before is what is seen

    const page = await making.page;
    if (up && !stale()) await making.parts(); // it takes the place of a whole page
    const reading = up ? await making.reading : await Promise.race([making.reading, d.known() ? null : d.wait(SOON_MS).then(() => null)]);
    if (stale()) return;
    up = true;
    d.put(route, page, how, reading);
    await making.parts();
    const checked = reading ?? await making.reading;
    if (!stale()) d.whole(route, page, checked);
  }

  return {
    draw,
    /** The profile is confirmed: from here on pages are made. Before, only frames are shown and nothing is asked for. */
    start(): Promise<void> { started = true; return draw("visit"); },
    /** The workspace goes away: nothing that is still being made goes up. */
    end(): void { turn++; started = false; },
  };
}
