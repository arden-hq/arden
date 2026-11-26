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

/**
 * @param {string | null} reason
 * @param {string | null} detail
 * @returns {TrayItem[]}
 */
function failedItems(reason, detail) {
  /** @param {string} label @param {TrayItem} action @returns {TrayItem[]} */
  const items = (label, action) => [{ label, enabled: false }, action, REPORT];
  switch (reason) {
    case "storage_failed":
      return items("Arden Couldn’t Open Its Data", TRY_AGAIN);
    case "crashed":
      return items("Arden Stopped While Starting", TRY_AGAIN);
    case "start_timeout":
      return items("Arden Is Taking Too Long to Start", TRY_AGAIN);
    case "data_newer": {
      const needed = newerVersionOf(detail);
      return needed === undefined
        ? items("Needs a Newer Arden", {
            label: "Download Arden…",
            enabled: true,
            action: "download"
          })
        : items(`Needs Arden ${needed} or Newer`, {
            label: `Download Arden ${needed}…`,
            enabled: true,
            action: "download"
          });
    }
    case "schema_convert_failed":
      return items("Arden Couldn’t Update Your Data", TRY_AGAIN);
    case "incompatible_daemon":
      return items("Arden Needs Reinstalling", {
        label: "Download Arden…",
        enabled: true,
        action: "download"
      });
    default:
      return items("Arden Couldn’t Start", TRY_AGAIN);
  }
}

/**
 * @param {Readonly<import("./server-supervisor-config.cjs").ServerState> | undefined} state
 * @returns {TrayItem[]}
 */
function serviceTrayItems(state) {
  switch (state?.status ?? "stopped") {
    case "ready":
      return [];
    case "starting":
      return [{ label: "Arden Is Starting…", enabled: false }];
    case "draining":
    case "restarting": {
      const attempt = state?.restartAttempt ?? 0;
      return attempt > 0
        ? [{ label: `Arden Is Restarting… (${Math.min(attempt, 3)} of 3)`, enabled: false }, REPORT]
        : [{ label: "Arden Is Restarting…", enabled: false }];
    }
    case "failed":
      return failedItems(state?.reason ?? null, state?.detail ?? null);
    default:
      return [
        { label: "Arden Stopped Working", enabled: false },
        { label: "Restart", enabled: true, action: "retry" },
        REPORT
      ];
  }
}

module.exports = { serviceTrayItems };
