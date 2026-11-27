import type { BrowserWindow, IpcMain } from "electron";
import { UPDATE_STATE_KIND, type AutoUpdaterController, type UpdateState } from "./auto-updater.ts";
import { defineHandlers, ipcContract as ipc } from "./ipc-contract.cjs";
import type { TrustPolicies } from "./ipc-contract-types.cjs";
import type { ReleaseNotes, UpdateNotes } from "./release-notes.cjs";
import { updateMenuItem, type UpdateMenuItem, type UpdateNoticeText } from "./update-menu.ts";

export const UPDATE_ASKED_FROM = { row: "row", notice: "notice" } as const;
export type UpdateAskedFrom = (typeof UPDATE_ASKED_FROM)[keyof typeof UPDATE_ASKED_FROM];

type UpdateView = Readonly<
  | { kind: "disabled" | "idle" }
  | { kind: "error"; manual: boolean }
  | { kind: "checking"; manual: boolean }
  | { kind: "available" | "ready"; version: string; followed: boolean; notes?: UpdateNotes }
  | { kind: "restarting"; version: string; runs: number }
  | {
      kind: "downloading";
      version: string;
      percent: number;
      followed: boolean;
      notes?: UpdateNotes;
    }
  | { kind: "current"; version: string }
>;

interface UpdateStatus {
  readonly state: UpdateView;
  readonly row: UpdateMenuItem["row"] &
    Readonly<{
      enabled: boolean;
      action: UpdateMenuItem["action"];
      title: string | undefined;
    }>;
}

function updateView(state: UpdateState | undefined): UpdateView {
  if (state === undefined) return { kind: "disabled" };
  if (state.kind === UPDATE_STATE_KIND.error) return { kind: "error", manual: state.manual };
  return state;
}

function updateStatus(state: UpdateState | undefined): UpdateStatus {
  const item = updateMenuItem(state);
  return {
    state: updateView(state),
    row: { ...item.row, enabled: item.enabled, action: item.action, title: item.toolTip }
  };
}

export function publishUpdateStatus(
  getWindow: () => BrowserWindow | null
): (state: UpdateState) => void {
  return (state) => {
    const window = getWindow();
    if (!window || window.isDestroyed()) return;
    window.webContents.send(ipc.update.onStatus.channel, updateStatus(state));
  };
}

function askedFrom(value: unknown): UpdateAskedFrom {
  return value === UPDATE_ASKED_FROM.notice ? UPDATE_ASKED_FROM.notice : UPDATE_ASKED_FROM.row;
}

export function registerUpdateIpc({
  ipcMain,
  trust,
  controller,
  act,
  releaseHistory
}: {
  ipcMain: IpcMain;
  trust: TrustPolicies<typeof ipc.update>;
  controller: () => AutoUpdaterController | null;
  act: (action: UpdateMenuItem["action"], from: UpdateAskedFrom) => Promise<void>;
  releaseHistory: () => ReleaseNotes[];
}): void {
  defineHandlers(
    ipcMain,
    ipc.update,
    {
      status: () => updateStatus(controller()?.getState()),
      act: (_event, from) => act(updateMenuItem(controller()?.getState()).action, askedFrom(from)),
      setAutomatic: (_event, automatic) => {
        if (typeof automatic === "boolean") controller()?.setAutomatic(automatic);
      },
      releaseHistory: () => releaseHistory()
    },
    trust
  );
}

export function sendUpdateNotice(
  getWindow: () => BrowserWindow | null
): (notice: UpdateNoticeText) => boolean {
  return (notice) => {
    const window = getWindow();
    if (!window || window.isDestroyed() || !window.isVisible()) return false;
    window.webContents.send(ipc.update.onNotice.channel, notice);
    return true;
  };
}
