import { api } from "../api";
import { createPager, quarantineDetail, quarantineList, reasonTitle } from "../quarantineView";
import type { Ctx } from "../state";
import { busy, h, openModal } from "../ui";

/** Rows imports left out, read only. Opened from System Health and from a refused upload. */
export async function renderQuarantine(ctx: Ctx): Promise<HTMLElement> {
  const pager = createPager(async (offset, limit) => (await api.quarantine(ctx.user.user_id, { offset, limit })).data);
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
    onInspect: (row) => openModal(reasonTitle(row.reason_code), () => quarantineDetail<HTMLElement>(h, row)),
  }));
  render();
  return h("div", { class: "stack" },
    h("div", null, h("h1", null, "Quarantine"),
      h("p", { class: "muted" }, "Rows left out when a file was imported; they are not in your figures. To add one, correct it in your file and import the file again.")),
    host);
}
