import { api, safeText } from "../api";
import { formatBps } from "../money";
import type { Ctx } from "../state";
import type { ConfigCheck, DqResult } from "../types";
import { badge, disclosure, empty, h, table } from "../ui";

/** Config lint (moved here from action toasts): shown only when there is something to look at. */
function configPanel(checks: ConfigCheck[]): HTMLElement | null {
  if (!checks.length) return null;
  return h("section", { class: "panel" },
    h("h2", null, `Setup checks (${checks.length})`),
    h("p", { class: "muted" }, "Cards and rules whose names or settings look inconsistent. Saving still works; review when convenient."),
    table([
      { head: "Item", cell: (c: ConfigCheck) => h("div", null, h("strong", null, c.subject), h("div", { class: "muted" }, c.code)) },
      { head: "Detail", cell: (c: ConfigCheck) => safeText(c.detail) },
    ], checks));
}

export async function renderDq(ctx: Ctx): Promise<HTMLElement> {
  const [env, checks] = await Promise.all([api.dqResults(ctx.user.user_id), api.configChecks(ctx.user.user_id).catch(() => [] as ConfigCheck[])]);
  const title = h("div", null, h("h1", null, "System Health"),
    h("p", { class: "muted" }, "Data-quality and pipeline checks from the latest run, for troubleshooting."));
  if (!env.run) return h("div", { class: "stack" }, title, h("section", { class: "panel" }, empty("No pipeline run yet. Add a transaction or run the pipeline to see data-quality checks.")), configPanel(checks));
  const failed = env.data.filter((d) => !d.passed);
  const passed = env.data.filter((d) => d.passed);
  const cols = [
    { head: "Check", cell: (d: DqResult) => h("div", null, h("strong", null, d.check_name), h("div", { class: "muted" }, d.layer.toLowerCase())) },
    { head: "Severity", cell: (d: DqResult) => badge(d.severity, d.severity === "ERROR" ? "error" : "warn") },
    { head: "Failed / checked", cls: "num", cell: (d: DqResult) => `${d.failed_rows} / ${d.checked_rows}` },
    { head: "Rate vs limit", cls: "num", cell: (d: DqResult) => d.metric_bps === null ? "—" : `${formatBps(d.metric_bps)} / ${formatBps(d.threshold_bps)}` },
    { head: "Detail", cell: (d: DqResult) => safeText(d.detail) },
  ];
  return h("div", { class: "stack" }, title,
    h("section", { class: "panel" },
      h("div", { class: "row between wrap" }, h("h2", null, "Latest run"), badge(env.run.status)),
      h("p", { class: "muted" }, `Run ${env.run.run_id} · started ${env.run.started_at}${env.run.finished_at ? " · finished " + env.run.finished_at : ""}`),
      env.run.error_message ? h("p", { class: "warn-text" }, safeText(env.run.error_message)) : null,
      failed.length ? table(cols, failed) : h("p", null, "✓ Every check passed."),
      disclosure(`Passed checks (${passed.length})`, passed.length ? table(cols, passed) : h("p", { class: "muted" }, "None.")),
      disclosure("Methodology", h("p", { class: "muted" },
        "ERROR checks guard ledger integrity: if one fails the run is marked DQ_FAILED, but the data stays visible and flagged. WARN checks flag things worth reviewing but do not block the run."))),
    configPanel(checks));
}

