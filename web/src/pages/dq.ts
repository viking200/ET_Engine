import { done } from "../actionToast";
import { api, safeText } from "../api";
import { badgeTone, updatedAt } from "../healthCard";
import { type Dismissals, dismissAllConfirmed, visibleItems } from "../dismissals";
import { FAILED_LEAD, FAILED_TITLE, TRY_AGAIN, tryAgain } from "../failedUpdate";
import { plainCheck, plainConfigCheck } from "../healthText";
import { type DqWarning, LATEST_UPDATE_LABEL, MCC_CHECK, SETUP_CHECKS_LABEL, canDismiss, dqWarnings, latestUpdate, runBadge, setupChecks, setupHeading } from "../healthWarnings";
import { dismissalControls, findingRow, QUARANTINE_CHECK, quarantineOffer } from "../healthView";
import { applyFix, dismissReceipt, fixOffers, receiptsFor, receiptView, undoMccFix, withoutExamples } from "../mccFix";
import { QUARANTINE_ROUTE } from "../quarantineView";
import { pageFrame, skeleton } from "../skeleton";
import type { Ctx } from "../state";
import type { ConfigCheck, MccMismatch } from "../types";
import { busy, confirmDialog, disclosure, empty, h, toast } from "../ui";

/** The heading, and the way to the rows that imports left out: they belong here, so this is where Quarantine is reached. */
const head = (): HTMLElement => h("div", { class: "row between wrap" },
  h("div", null, h("h1", null, "System Health"),
    h("p", { class: "muted" }, "Checks on your data from the last time your figures were updated.")),
  h("a", { class: "btn sm outlined", href: `#/${QUARANTINE_ROUTE}` }, "Open Quarantine"));
/** What stands there until the checks have been read. */
export const healthFrame = (): HTMLElement => pageFrame<HTMLElement>(h, "health-page", head(), h("section", { class: "panel" }, h("h2", null, LATEST_UPDATE_LABEL), skeleton<HTMLElement>(h, 2)));

export async function renderDq(ctx: Ctx): Promise<HTMLElement> {
  const uid = ctx.user.user_id;
  const [{ env, error, checks }, mismatches] = await Promise.all([ctx.health(),
    ctx.read("mcc").catch(() => [] as MccMismatch[])]);  // offers only: the page works without them
  if (!env) throw error;

  // --- rule fixes: applied and taken back on a click only; loading this page changes nothing. The receipts below are
  // what was applied; they are never mixed with the warnings dismissed (a separate store, healthWarnings.ts).
  const fix = (m: MccMismatch, button: HTMLButtonElement) => void busy(button, async () => {
    await applyFix(api, uid, m, { toast: (t) => toast(t.kind, t.title, t.lines, t.ms), refresh: ctx.refresh });
    document.querySelector(".mcc-receipt")?.scrollIntoView({ block: "nearest" });
  });
  const receipts = receiptsFor(uid).map((r) => receiptView<HTMLElement>(h, r, {
    undo: (receipt, button) => void busy(button, async () => {
      const { run } = await undoMccFix(api, uid, receipt);
      await ctx.afterWrite(done(`MCC ${receipt.added.join(", ")}`, "removed from the rule"), run);
    }),
    dismiss: (receipt, button) => { dismissReceipt(uid, receipt); button.closest(".mcc-receipt")?.remove(); },
  }));

  // --- dismissals: the same two helpers for every section, each with its own state. Kept in this browser per profile
  // (healthWarnings.ts), never sent to the server; they change no rule or transaction.
  const dismissOne = <T,>(d: Dismissals<T>, item: T) => () => { d.dismiss(uid, item); void ctx.refresh(); };
  const dismissAll = <T,>(d: Dismissals<T>, label: string, items: T[]) => (button: HTMLButtonElement) => void busy(button, async () => {
    if (await dismissAllConfirmed(d, uid, items, label, (c) => confirmDialog(c.title, c.body, c.confirm))) await ctx.refresh();
  });

  /** Settings that look inconsistent: shown when there is something to look at, or something was dismissed. */
  const setupPanel = (): HTMLElement | null => {
    const log = setupChecks.log(uid);
    if (!checks.length && !log.length) return null;
    const { shown, warnings } = visibleItems(setupChecks, uid, checks, (c) => canDismiss(c.severity));
    const controls = dismissalControls<HTMLElement, ConfigCheck>(h, {
      activeCount: warnings.length, log,
      describe: (c) => ({ heading: `${c.subject}: ${plainConfigCheck(c).title}`, text: plainConfigCheck(c).problems.join(" ") }),
      onDismissAll: dismissAll(setupChecks, SETUP_CHECKS_LABEL, warnings), title: "setup-checks-title",
    });
    return h("section", { class: "panel" },
      h("div", { class: "row between wrap" }, h("h2", { id: "setup-checks-title" }, setupHeading(shown.length)), controls.dismissAll),
      h("p", { class: "muted" }, "Cards and rules whose names or settings look inconsistent. Saving still works; review when convenient."),
      shown.length
        ? h("ul", { class: "check-list" }, shown.map((c) => findingRow<HTMLElement>(h, plainConfigCheck(c), c.severity,
          { subject: c.subject, onDismiss: canDismiss(c.severity) ? dismissOne(setupChecks, c) : undefined })))
        : h("p", null, "✓ All good."),
      controls.log);
  };

  const page = "stack health-page layered";
  if (!env.run) return h("div", { class: page }, head(), receipts, h("section", { class: "panel" }, empty("Nothing to check yet. Add a transaction and the checks run by themselves.")), setupPanel());

  const failed = env.data.filter((d) => !d.passed);
  const passed = env.data.filter((d) => d.passed);
  const run = env.run;
  const { shown, warnings } = visibleItems(latestUpdate, uid, dqWarnings(failed, mismatches), (w) => canDismiss(w.check.severity));
  const row = (w: DqWarning): HTMLElement => {
    const d = w.check, offered = d.check_name === MCC_CHECK && mismatches.length > 0;  // the offers say what the examples say
    return findingRow<HTMLElement>(h, plainCheck(offered ? { ...d, detail: withoutExamples(d.detail) } : d), d.severity, {
      offers: offered ? fixOffers<HTMLElement>(h, mismatches, fix)
        : d.check_name === QUARANTINE_CHECK ? quarantineOffer<HTMLElement>(h, `#/${QUARANTINE_ROUTE}`) : null,
      onDismiss: canDismiss(d.severity) ? dismissOne(latestUpdate, w) : undefined,
    });
  };
  const controls = dismissalControls<HTMLElement, DqWarning>(h, {
    activeCount: warnings.length, log: latestUpdate.log(uid),
    describe: (w) => ({ heading: plainCheck(w.check).title, text: plainCheck(w.check).problems.join(" ") }),
    onDismissAll: dismissAll(latestUpdate, LATEST_UPDATE_LABEL, warnings), title: "latest-update-title",
  });
  const status = runBadge(run.status, warnings.length), tone = badgeTone(status.kind);
  return h("div", { class: page }, head(), receipts,
    h("section", { class: "panel" },
      h("div", { class: "row between wrap" }, h("h2", { id: "latest-update-title" }, LATEST_UPDATE_LABEL), h("span", { class: `badge tone-badge${tone ? ` tone-${tone}` : ""}` }, status.label)),
      h("p", { class: "muted" }, updatedAt(run)),
      run.status === "FAILED" ? h("div", null,
        h("p", { class: "warn-text" }, `${FAILED_TITLE} ${FAILED_LEAD}`),
        h("p", { class: "how-to-fix" }, h("strong", null, "How to fix: "), `${TRY_AGAIN}.${run.error_message ? " If it keeps failing, share the error details below when reporting it." : ""}`),
        // no callout stands above this page, so its button is here
        h("p", null, h("button", { type: "button", class: "btn sm primary", onclick: (e: Event) => void busy(e.currentTarget as HTMLButtonElement, () => tryAgain(api, uid, { toast, refresh: ctx.refresh })) }, TRY_AGAIN)),
        run.error_message ? disclosure("Error details", h("p", { class: "muted" }, safeText(run.error_message))) : null) : null,
      controls.dismissAll ? h("div", { class: "row end" }, controls.dismissAll) : null,
      shown.length ? h("ul", { class: "check-list" }, shown.map(row))
        : run.status === "FAILED" ? null : h("p", null, failed.length ? "✓ No active warnings." : "✓ Every check passed."),
      controls.log,
      disclosure(`Passed checks (${passed.length})`, passed.length
        ? h("ul", { class: "plain-list" }, passed.map((d) => h("li", null, plainCheck(d).title)))
        : h("p", { class: "muted" }, "None.")),
      disclosure("About these checks", h("p", { class: "muted" },
        "An error means some figures may be wrong: they are still shown, so check them before relying on them. A warning is worth a look: something may have been left out, or entered in two different ways."))),
    setupPanel());
}
