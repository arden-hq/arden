const { countOf } = require("./vendor/std.cjs");

/**
 * @typedef {Readonly<{
 *   label: string,
 *   icon: "refresh" | "check" | "alert",
 *   trailing: string | undefined,
 *   trailingAction: boolean,
 *   busy: boolean,
 *   attention: boolean,
 * }>} UpdateRow
 * @typedef {Readonly<{
 *   label: string,
 *   enabled: boolean,
 *   action: "check" | "follow" | "install" | "none",
 *   toolTip: string | undefined,
 *   row: UpdateRow,
 * }>} UpdateMenuItem
 */

const APP_MENU_ITEM_ID = "app-check-for-updates";

/**
 * @param {string} label
 * @param {Partial<Omit<UpdateRow, "label">>} [rest]
 * @returns {UpdateRow}
 */
const row = (label, rest = {}) =>
  Object.freeze({
    label,
    icon: "refresh",
    trailing: undefined,
    trailingAction: false,
    busy: false,
    attention: false,
    ...rest
  });

/** @type {UpdateMenuItem} The item at rest: nothing found, nothing asked. */
const CHECK = Object.freeze({
  label: "Check for Updates…",
  enabled: true,
  action: "check",
  toolTip: undefined,
  row: row("Check for updates")
});

/**
 * @param {import("./auto-updater.cjs").UpdateState | undefined} state
 *   undefined: this build does not update (development, or not a release)
 * @returns {UpdateMenuItem}
 */
function updateMenuItem(state) {
  if (state === undefined)
    return {
      ...CHECK,
      enabled: false,
      action: "none",
      toolTip: "Updates are off in development"
    };
  switch (state.kind) {
    case "idle":
      return CHECK;
    case "error":
      return state.manual
        ? {
            label: "Couldn’t Check for Updates. Try Again…",
            enabled: true,
            action: "check",
            toolTip: state.reason,
            row: row("Couldn’t check", { icon: "alert", trailing: "Retry", trailingAction: true })
          }
        : CHECK;
    case "checking":
      return state.manual
        ? {
            label: "Checking for Updates…",
            enabled: false,
            action: "none",
            toolTip: undefined,
            row: row("Checking…", { busy: true })
          }
        : CHECK;
    case "current":
      return {
        label: `Arden ${state.version} is Up to Date`,
        enabled: true,
        action: "check",
        toolTip: undefined,
        row: row("Up to date", { icon: "check" })
      };
    case "available":
    case "downloading": {
      const percent = state.kind === "downloading" ? state.percent : 0;
      if (!state.followed)
        return {
          label: `Update to ${state.version}…`,
          enabled: true,
          action: "follow",
          toolTip: `Arden ${state.version} is available`,
          row: row("Update available", { attention: true })
        };
      return {
        label: `Updating to ${state.version}… ${percent}%`,
        enabled: false,
        action: "none",
        toolTip: undefined,
        row: row("Updating…", { trailing: `${percent}%`, busy: true, attention: true })
      };
    }
    case "ready":
      return {
        label: `Restart to Update to ${state.version}`,
        enabled: true,
        action: "install",
        toolTip: `Arden ${state.version} is ready`,
        row: row("Update ready", { trailing: "Restart", trailingAction: true, attention: true })
      };
    case "restarting":
      return {
        label: "Restarting to Update…",
        enabled: false,
        action: "none",
        toolTip: undefined,
        row: row(restartingLabel(state.runs), { busy: true, attention: true })
      };
  }
}

/** @param {number} runs the runs the restart pauses */
function restartingLabel(runs) {
  if (runs === 0) return "Restarting…";
  return `Pausing ${countOf(runs, "run")}…`;
}

/**
 * @typedef {Readonly<{
 *   title: string,
 *   detail: string | undefined,
 *   status: Readonly<{ word: string, tone: "info" | "danger" }> | undefined,
 *   action: Readonly<{ label: string }> | undefined,
 * }>} UpdateNoticeText
 */

/**
 * @param {import("./auto-updater.cjs").UpdateAnnouncement} notice
 * @returns {UpdateNoticeText}
 */
function updateNoticeText(notice) {
  switch (notice.kind) {
    case "current":
      return {
        title: "Arden is up to date",
        detail: undefined,
        status: { word: notice.version, tone: "info" },
        action: undefined
      };
    case "failed":
      return {
        title: "Couldn’t check",
        detail: notice.reason,
        status: { word: "Failed", tone: "danger" },
        action: { label: "Try again" }
      };
    case "ready":
      return {
        title: `Arden ${notice.version} is ready`,
        detail: "Restart to finish updating.",
        status: undefined,
        action: { label: "Restart" }
      };
  }
}

/**
 * Puts the update item under About in the macOS app menu, as Mac apps do.
 * The item keeps one identity; `refresh` rewrites its label and re-sets the
 * application menu, which is how a built macOS menu picks up a new label.
 * @param {{
 *   Menu: typeof import("electron").Menu,
 *   MenuItem: typeof import("electron").MenuItem,
 *   getItem: () => UpdateMenuItem,
 *   act: (action: UpdateMenuItem["action"]) => void,
 * }} options
 * @returns {{ refresh: () => void }}
 */
function installAppMenuUpdateItem({ Menu, MenuItem, getItem, act }) {
  const menu = Menu.getApplicationMenu();
  const appMenu = menu?.items.find(
    // The built menu reports the role lower-cased, not as the template spells it.
    (item) => /** @type {string | undefined} */ (item.role) === "appmenu"
  )?.submenu;
  if (!menu || !appMenu) return { refresh: () => {} };
  const initial = getItem();
  const item = new MenuItem({
    id: APP_MENU_ITEM_ID,
    label: initial.label,
    enabled: initial.enabled,
    ...(initial.toolTip === undefined ? {} : { toolTip: initial.toolTip }),
    click: () => act(getItem().action)
  });
  const about = appMenu.items.findIndex(
    (entry) => /** @type {string | undefined} */ (entry.role) === "about"
  );
  appMenu.insert(about + 1, item);
  Menu.setApplicationMenu(menu);
  return {
    refresh: () => {
      const next = getItem();
      if (item.label === next.label && item.enabled === next.enabled) return;
      item.label = next.label;
      item.enabled = next.enabled;
      const current = Menu.getApplicationMenu();
      if (current) Menu.setApplicationMenu(current);
    }
  };
}

module.exports = { installAppMenuUpdateItem, updateMenuItem, updateNoticeText };
