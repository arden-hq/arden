/** @typedef {import("@arden-hq/protocol/processes").ProcessSnapshot} ProcessSnapshot */
/** @typedef {{ pid: number, name: string, group: string }} ProcessRole */
/** @typedef {{ pid: number, sessionId: string | null, title: string }} BrowserProcess */

/**
 * @param {{
 *   snapshot: ProcessSnapshot,
 *   metrics: ReadonlyArray<Pick<import("electron").ProcessMetric, "pid" | "creationTime" | "type" | "name">>,
 *   roles: ReadonlyArray<ProcessRole>,
 *   tabs: ReadonlyArray<BrowserProcess>,
 *   names: ReadonlyMap<string, string>,
 * }} input
 * @returns {ProcessSnapshot}
 */
function describeProcesses({ snapshot, metrics, roles, tabs, names }) {
  const native = new Map(metrics.map((metric) => [metric.pid, metric]));
  const known = new Map(roles.map((role) => [role.pid, role]));
  return {
    ...snapshot,
    processes: snapshot.processes.map((row) => {
      if (row.owner.kind !== "shared") return row;
      const metric = native.get(row.pid);
      const birth = Date.parse(row.key.slice(String(row.pid).length + 1));
      if (metric && (!Number.isFinite(birth) || Math.abs(birth - metric.creationTime) >= 1000))
        return row;
      const pages = metric ? tabs.filter((tab) => tab.pid === row.pid) : [];
      if (pages.length > 0) {
        const sessions = new Set(pages.map((page) => page.sessionId));
        const sessionId = pages[0]?.sessionId;
        const owner =
          sessionId && sessions.size === 1
            ? {
                kind: /** @type {const} */ ("browser"),
                session_id: sessionId,
                name: names.get(sessionId) ?? "Unnamed chat"
              }
            : { kind: /** @type {const} */ ("shared"), name: "Browser" };
        return {
          ...row,
          name: pages.map((page) => page.title).join(" · "),
          owner,
          can_stop: false
        };
      }
      const role = known.get(row.pid);
      if (role) return { ...row, name: role.name, owner: { kind: "shared", name: role.group } };
      if (!metric) return row;
      return { ...row, name: nativeName(metric), owner: { kind: "shared", name: "Arden" } };
    })
  };
}

/** @param {Pick<import("electron").ProcessMetric, "type" | "name">} metric */
function nativeName(metric) {
  switch (metric.type) {
    case "Browser":
      return "Main process";
    case "GPU":
      return "Graphics (GPU)";
    case "Tab":
      return "App renderer";
    case "Utility":
      return metric.name || "Utility service";
    default:
      return metric.name || metric.type;
  }
}

/**
 * @param {{
 *   app: import("electron").App,
 *   windows: () => ReadonlyArray<import("electron").BrowserWindow>,
 *   quickWindow: () => import("electron").BrowserWindow | null,
 *   capture: () => number | undefined,
 *   tabs: () => ReadonlyArray<BrowserProcess>,
 *   request: ReturnType<typeof import("./local-service.cjs").createLocalService>["request"],
 * }} host
 */
function createProcessMonitor(host) {
  /** @type {Map<string, { at: number, name: string }>} */
  const names = new Map();
  /** @param {ProcessSnapshot} snapshot */
  return async (snapshot) => {
    const tabs = host.tabs();
    const ids = [...new Set(tabs.flatMap((tab) => (tab.sessionId ? [tab.sessionId] : [])))];
    const at = Date.now();
    const missing = ids.filter((id) => at - (names.get(id)?.at ?? 0) > 30_000);
    if (missing.length > 0) {
      const { sessionRoutes, sessionDecoders } = await import("@arden-hq/protocol/sessions");
      const result = await host.request({
        path: sessionRoutes.list({ sessionIds: missing, scope: "all", limit: 500 }),
        timeout: 2000
      });
      if (result.ok) {
        for (const session of sessionDecoders.listResponse(result.data).sessions)
          names.set(session.session_id, { at, name: session.name || "Unnamed chat" });
      }
    }
    for (const id of names.keys()) if (!ids.includes(id)) names.delete(id);
    const capture = host.capture();
    const roles = host
      .windows()
      .filter((window) => !window.isDestroyed())
      .map((window) => ({
        pid: window.webContents.getOSProcessId(),
        name: window === host.quickWindow() ? "Quick capture" : "Arden window",
        group: "Arden"
      }));
    if (capture) roles.push({ pid: capture, name: "Screen capture", group: "Arden" });
    return describeProcesses({
      snapshot,
      metrics: host.app.getAppMetrics(),
      roles,
      tabs: host.tabs(),
      names: new Map([...names].map(([id, entry]) => [id, entry.name]))
    });
  };
}

module.exports = { createProcessMonitor };
