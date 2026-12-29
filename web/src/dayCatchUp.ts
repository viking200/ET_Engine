// A new day opens billing cycles, makes statements due and lets them become overdue. The server works that out as the app opens; a tab
// that stays open for days would go on showing the day it was opened on. So it is worked out again when the tab is come back to on
// another day. When to do that is decided here; main.ts says how. No DOM.

export interface DayDeps {
  /** The day it is here, as YYYY-MM-DD. */
  today(): string;
  /** The tab can be seen. */
  visible(): boolean;
  /** Has the server bring the figures up to today. */
  catchUp(): Promise<unknown>;
  /** Whether an update that failed is what it was refused with. Any other failure means that nothing was tried. */
  ranAndFailed(e: unknown): boolean;
  /** The page is to be drawn from the figures of today. */
  renew(): void;
}

export function createDayCatchUp(d: DayDeps) {
  let done = "", running = false; // `done`: the day that was caught up with last

  /** Whether the server had its go: where it could not be reached, the next return tries again. One that failed is not repeated all day. */
  async function run(): Promise<boolean> {
    const day = d.today(); // it may be midnight before the answer comes
    running = true;
    try { await d.catchUp(); } catch (e) { if (!d.ranAndFailed(e)) return false; } finally { running = false; }
    done = day;
    return true;
  }

  return {
    /** As the app opens, before the first page is drawn. */
    async open(): Promise<void> { await run(); },
    /** The tab was hidden or is seen again. The page is drawn anew also when the server had nothing to do: another tab may have been
     *  first, and this one still shows yesterday. */
    async seen(): Promise<void> {
      if (!d.visible() || running || d.today() === done) return;
      if (await run()) d.renew();
    },
  };
}
