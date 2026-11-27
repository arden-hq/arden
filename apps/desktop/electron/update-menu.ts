import type { Menu, MenuItem } from "electron";
import {
  UPDATE_ANNOUNCEMENT_KIND,
  UPDATE_STATE_KIND,
  type UpdateAnnouncement,
  type UpdateState
} from "./auto-updater.ts";
import { MENU_ROLE } from "./menu-values.cjs";
import { countOf } from "./vendor/std.cjs";

export const UPDATE_ACTION = {
  check: "check",
  follow: "follow",
  install: "install"
} as const;
type UpdateAction = (typeof UPDATE_ACTION)[keyof typeof UPDATE_ACTION];

interface UpdateRow {
  readonly label: string;
  readonly icon: "refresh" | "check" | "alert";
  readonly trailing: string | undefined;
  readonly trailingAction: boolean;
  readonly busy: boolean;
  readonly attention: boolean;
}

export interface UpdateMenuItem {
  readonly label: string;
  readonly enabled: boolean;
  readonly action: UpdateAction | "none";
  readonly toolTip: string | undefined;
  readonly row: UpdateRow;
}

export interface UpdateNoticeText {
  readonly title: string;
  readonly detail: string | undefined;
  readonly status: Readonly<{ word: string; tone: "info" | "danger" }> | undefined;
  readonly action: Readonly<{ label: string }> | undefined;
}

const APP_MENU_ITEM_ID = "app-check-for-updates";

const row = (label: string, rest: Partial<Omit<UpdateRow, "label">> = {}): UpdateRow =>
  Object.freeze({
    label,
    icon: "refresh",
    trailing: undefined,
    trailingAction: false,
    busy: false,
    attention: false,
    ...rest
  });

const CHECK: UpdateMenuItem = Object.freeze({
  label: "Check for Updates…",
  enabled: true,
  action: "check",
  toolTip: undefined,
  row: row("Check for updates")
});

export function updateMenuItem(state: UpdateState | undefined): UpdateMenuItem {
  if (state === undefined)
    return {
      ...CHECK,
      enabled: false,
      action: "none",
      toolTip: "Updates are off in development"
    };
  switch (state.kind) {
    case UPDATE_STATE_KIND.idle:
      return CHECK;
    case UPDATE_STATE_KIND.error:
      return state.manual
        ? {
            label: "Couldn’t Check for Updates. Try Again…",
            enabled: true,
            action: "check",
            toolTip: state.reason,
            row: row("Couldn’t check", { icon: "alert", trailing: "Retry", trailingAction: true })
          }
        : CHECK;
    case UPDATE_STATE_KIND.checking:
      return state.manual
        ? {
            label: "Checking for Updates…",
            enabled: false,
            action: "none",
            toolTip: undefined,
            row: row("Checking…", { busy: true })
          }
        : CHECK;
    case UPDATE_STATE_KIND.current:
      return {
        label: `Arden ${state.version} is Up to Date`,
        enabled: true,
        action: "check",
        toolTip: undefined,
        row: row("Up to date", { icon: "check" })
      };
    case UPDATE_STATE_KIND.available:
    case UPDATE_STATE_KIND.downloading: {
      const percent = state.kind === UPDATE_STATE_KIND.downloading ? state.percent : 0;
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
    case UPDATE_STATE_KIND.ready:
      return {
        label: `Restart to Update to ${state.version}`,
        enabled: true,
        action: "install",
        toolTip: `Arden ${state.version} is ready`,
        row: row("Update ready", { trailing: "Restart", trailingAction: true, attention: true })
      };
    case UPDATE_STATE_KIND.restarting:
      return {
        label: "Restarting to Update…",
        enabled: false,
        action: "none",
        toolTip: undefined,
        row: row(restartingLabel(state.runs), { busy: true, attention: true })
      };
  }
}

function restartingLabel(runs: number): string {
  if (runs === 0) return "Restarting…";
  return `Pausing ${countOf(runs, "run")}…`;
}

export function updateNoticeText(notice: UpdateAnnouncement): UpdateNoticeText {
  switch (notice.kind) {
    case UPDATE_ANNOUNCEMENT_KIND.current:
      return {
        title: "Arden is up to date",
        detail: undefined,
        status: { word: notice.version, tone: "info" },
        action: undefined
      };
    case UPDATE_ANNOUNCEMENT_KIND.failed:
      return {
        title: "Couldn’t check",
        detail: notice.reason,
        status: { word: "Failed", tone: "danger" },
        action: { label: "Try again" }
      };
    case UPDATE_ANNOUNCEMENT_KIND.ready:
      return {
        title: `Arden ${notice.version} is ready`,
        detail: "Restart to finish updating.",
        status: undefined,
        action: { label: "Restart" }
      };
  }
}

export function installAppMenuUpdateItem({
  Menu: MenuClass,
  MenuItem: MenuItemClass,
  getItem,
  act
}: {
  Menu: typeof Menu;
  MenuItem: typeof MenuItem;
  getItem: () => UpdateMenuItem;
  act: (action: UpdateMenuItem["action"]) => void;
}): { refresh: () => void } {
  const menu = MenuClass.getApplicationMenu();
  const appMenu = menu?.items.find(
    (item) => (item.role as string | undefined) === MENU_ROLE.appmenu
  )?.submenu;
  if (!menu || !appMenu) return { refresh: () => {} };
  const initial = getItem();
  const item = new MenuItemClass({
    id: APP_MENU_ITEM_ID,
    label: initial.label,
    enabled: initial.enabled,
    ...(initial.toolTip === undefined ? {} : { toolTip: initial.toolTip }),
    click: () => act(getItem().action)
  });
  const about = appMenu.items.findIndex(
    (entry) => (entry.role as string | undefined) === MENU_ROLE.about
  );
  appMenu.insert(about + 1, item);
  MenuClass.setApplicationMenu(menu);
  return {
    refresh: () => {
      const next = getItem();
      if (item.label === next.label && item.enabled === next.enabled) return;
      item.label = next.label;
      item.enabled = next.enabled;
      const current = MenuClass.getApplicationMenu();
      if (current) MenuClass.setApplicationMenu(current);
    }
  };
}
