import { api } from "../api";
import { QUARANTINE_NOTE } from "../help";
import { createPager, DETAIL_TITLE, quarantineDetail, quarantineList, reasonTone } from "../quarantineView";
import { pageFrame, skeleton } from "../skeleton";
import type { Ctx, FrameCtx } from "../state";
import { busy, h, openSlip } from "../ui";

const head = (): HTMLElement => h("div", null,
  h("a", { class: "back-link", href: "#/health" }, "System Health"),
  h("h1", null, "Quarantine"),
  h("p", { class: "muted" }, "Rows left out when a file was imported; they are not in your figures. To add one, correct it in your file and import the file again."),
  h("p", { class: "muted" }, QUARANTINE_NOTE));
/** What stands there until the rows have come. */
export const quarantineFrame = ({ shape }: FrameCtx): HTMLElement => pageFrame<HTMLElement>(h, "quarantine-page", head(), h("section", { class: "panel" }, skeleton<HTMLElement>(h, shape.count("quarantine", 4, 8))));

/** Rows imports left out, read only. A part of System Health, which leads here, as does a refused upload. */
export async function renderQuarantine(ctx: Ctx): Promise<HTMLElement> {
  const pager = createPager(async (offset, limit) => (await (offset ? api.quarantine(ctx.user.user_id, { offset, limit }) : ctx.read("quarantine"))).data);
  await pager.start();
  const host = h("section", { class: "panel" });
  const render = () => host.replaceChildren(quarantineList<HTMLElement>(h, {
    ...pager.view(),
    onMore: (button) => void busy(button, async () => {
      const before = pager.view().rows.length;
      await pager.showMore();
      render();
      host.querySelectorAll<HTMLElement>("li button")[before]?.focus({ preventScroll: true });  // go on from the first new row
    }),
    onLess: () => { pager.showLess(); render(); host.querySelector<HTMLElement>(".q-foot button")?.focus(); },
    onInspect: (row) => {
      const tone = reasonTone(row.reason_code);
      openSlip({ class: `slip quarantine-page layered${tone ? ` tone-${tone}` : ""}`, "aria-labelledby": DETAIL_TITLE }, (close) => quarantineDetail<HTMLElement>(h, row, close), () => undefined);
    },
  }));
  render();
  return h("div", { class: "stack quarantine-page layered" }, head(), host);
}
