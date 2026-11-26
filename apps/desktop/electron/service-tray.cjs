/** @typedef {"retry" | "download" | "report"} TrayAction */
/** @typedef {{ label: string, enabled: false } | { label: string, enabled: true, action: TrayAction }} TrayItem */

/** @param {string | null} detail @returns {string | undefined} */
function newerVersionOf(detail) {
  return detail === null
    ? undefined
    : /last opened by Arden (\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/.exec(detail)?.[1];
}

/** @type {TrayItem} */
const REPORT = { label: "Report a Problem…", enabled: true, action: "report" };
/** @type {TrayItem} */
const TRY_AGAIN = { label: "Try Again", enabled: true, action: "retry" };

/** @type {TrayItem} */
const DOWNLOAD = { label: "Download Arden…", enabled: true, action: "download" };

/** @param {string} label @param {TrayItem} action @returns {TrayItem[]} */
const failedLine = (label, action) => [{ label, enabled: false }, action, REPORT];

/** @param {string | null} detail @returns {TrayItem[]} */
function dataNewerItems(detail) {
  const needed = newerVersionOf(detail);
  return needed === undefined
    ? failedLine("Needs a Newer Arden", { ...DOWNLOAD })
    : failedLine(`Needs Arden ${needed} or Newer`, {
        label: `Download Arden ${needed}…`,
        enabled: true,
        action: "download"
      });
}

/** @type {Readonly<Record<string, (detail: string | null) => TrayItem[]>>} */
const FAILED_ITEMS = {
  storage_failed: () => failedLine("Arden Couldn’t Open Its Data", TRY_AGAIN),
  crashed: () => failedLine("Arden Stopped While Starting", TRY_AGAIN),
  start_timeout: () => failedLine("Arden Is Taking Too Long to Start", TRY_AGAIN),
  data_newer: dataNewerItems,
  schema_convert_failed: () => failedLine("Arden Couldn’t Update Your Data", TRY_AGAIN),
  incompatible_daemon: () => failedLine("Arden Needs Reinstalling", { ...DOWNLOAD })
};

/**
 * @param {string | null} reason
 * @param {string | null} detail
 * @returns {TrayItem[]}
 */
function failedItems(reason, detail) {
  return reason !== null && Object.hasOwn(FAILED_ITEMS, reason)
    ? FAILED_ITEMS[reason](detail)
    : failedLine("Arden Couldn’t Start", TRY_AGAIN);
}

/** @typedef {Readonly<import("./server-supervisor-config.cjs").ServerState> | undefined} TrayState */

/** @param {TrayState} state @returns {TrayItem[]} */
function restartingItems(state) {
  const attempt = state?.restartAttempt ?? 0;
  return attempt > 0
    ? [{ label: `Arden Is Restarting… (${Math.min(attempt, 3)} of 3)`, enabled: false }, REPORT]
    : [{ label: "Arden Is Restarting…", enabled: false }];
}

/** @type {Readonly<Record<import("./server-supervisor-config.cjs").ServerStatus, (state: TrayState) => TrayItem[]>>} */
const STATUS_ITEMS = {
  ready: () => [],
  starting: () => [{ label: "Arden Is Starting…", enabled: false }],
  draining: restartingItems,
  restarting: restartingItems,
  failed: (state) => failedItems(state?.reason ?? null, state?.detail ?? null),
  stopped: () => [
    { label: "Arden Stopped Working", enabled: false },
    { label: "Restart", enabled: true, action: "retry" },
    REPORT
  ]
};

/**
 * @param {TrayState} state
 * @returns {TrayItem[]}
 */
function serviceTrayItems(state) {
  return STATUS_ITEMS[state?.status ?? "stopped"](state);
}

module.exports = { serviceTrayItems };
