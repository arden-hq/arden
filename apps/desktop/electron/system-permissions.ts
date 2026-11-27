import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface, type Interface } from "node:readline";
import { pathToFileURL } from "node:url";
import type {
  App,
  BrowserWindow,
  IpcMain,
  NativeTheme,
  Screen,
  Shell,
  nativeImage as NativeImageNamespace
} from "electron";
import type { ScreenAccess } from "./hand-capture.cjs";
import { defineHandlers, ipcContract } from "./ipc-contract.cjs";
import { nativeHelper } from "./native-helpers.ts";
import type { NotificationAccess } from "./notification-access.cjs";
import { ardenWindowArguments } from "./renderer-frames.cjs";

type Rect = { x: number; y: number; width: number; height: number };
const isRect = (value: {
  x: unknown;
  y: unknown;
  width: unknown;
  height: unknown;
}): value is Rect => [value.x, value.y, value.width, value.height].every(Number.isFinite);
function helperBounds({ frame, area }: { frame?: Rect; area: Rect }): Rect {
  const height = Math.min(64, area.height);
  if (!frame) {
    const width = Math.min(560, area.width);
    return {
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + area.height - height - 24),
      width,
      height
    };
  }
  const width = Math.min(Math.max(frame.width, 480), area.width);
  const x = Math.max(
    area.x,
    Math.min(frame.x + (frame.width - width) / 2, area.x + area.width - width)
  );
  const below = frame.y + frame.height + 8;
  const y = below + height <= area.y + area.height ? below : frame.y + frame.height - height - 8;
  return {
    x: Math.round(x),
    y: Math.round(Math.max(area.y, Math.min(y, area.y + area.height - height))),
    width,
    height
  };
}
import {
  FOLDERS,
  FULL_DISK_PROBES,
  GUIDES,
  PANES,
  folderId,
  permissionId,
  probe,
  readAnswered,
  resolvePermissionOwner,
  type FolderAccess,
  type FolderId,
  type GuidedPermissionId,
  type PermissionId,
  type SenderEvent
} from "./system-permission-targets.cjs";
import { isOwnerAvailable } from "./system-permission-targets.cjs";
import { fieldOf, isRecord, parseJsonText } from "./unknown.cjs";

type TrackerEventKind = "closed" | "frame";

function isTrackerEventKind(value: unknown, expected: TrackerEventKind): boolean {
  return value === expected;
}

function isGuidedPermission(id: PermissionId): id is GuidedPermissionId {
  return Object.hasOwn(GUIDES, id);
}

export interface SystemPermissionsHost {
  readonly snapshot: () => Record<string, unknown>;
  readonly guide: (id: unknown) => Promise<Record<string, unknown>>;
  readonly dispose: () => void;
}

export function createSystemPermissions({
  app,
  BrowserWindow: WindowClass,
  ipcMain,
  shell,
  screen,
  nativeImage,
  nativeTheme,
  isTrustedAppSender,
  restart,
  screenAccess = () => "unavailable",
  requestScreenAccess = async () => "unavailable",
  microphoneAccess = () => "unavailable",
  requestMicrophoneAccess = async () => "unavailable",
  answeredFile,
  notificationAccess = () => "unknown",
  refreshNotificationAccess = async () => {},
  bundleId
}: {
  app: Pick<App, "isPackaged" | "on" | "off">;
  restart: () => void;
  BrowserWindow: typeof BrowserWindow;
  ipcMain: IpcMain;
  shell: Pick<Shell, "openExternal" | "showItemInFolder">;
  screen: Pick<Screen, "getDisplayMatching" | "getDisplayNearestPoint" | "getCursorScreenPoint">;
  nativeImage: Pick<typeof NativeImageNamespace, "createFromPath">;
  nativeTheme?: Pick<NativeTheme, "shouldUseDarkColors" | "on" | "off">;
  isTrustedAppSender: (event: SenderEvent) => boolean;
  screenAccess?: () => ScreenAccess;
  requestScreenAccess?: () => Promise<ScreenAccess>;
  microphoneAccess?: () => ScreenAccess;
  requestMicrophoneAccess?: () => Promise<unknown>;
  answeredFile?: string;
  notificationAccess?: () => NotificationAccess;
  refreshNotificationAccess?: () => Promise<void>;
  bundleId?: string | undefined;
}): SystemPermissionsHost {
  const helperUrl = pathToFileURL(path.join(__dirname, "permission-helper/index.html")).href;
  const owner = resolvePermissionOwner({ executable: process.execPath, packaged: app.isPackaged });
  let helper: BrowserWindow | undefined;
  let tracking: ChildProcess | undefined;
  let trackerLines: Interface | undefined;
  let polling: ReturnType<typeof setInterval> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let opening: Promise<Record<string, unknown>> | undefined;
  let following = false;
  let guiding: GuidedPermissionId = "fullDiskAccess";
  const answered = new Set(readAnswered(answeredFile));
  const folders: Record<FolderId, FolderAccess> = {
    desktop: "notDetermined",
    documents: "notDetermined",
    downloads: "notDetermined"
  };
  let asking: FolderId | undefined;
  let fullDisk: "granted" | "denied" | "unknown" = "unknown";
  const reopen = new Set<GuidedPermissionId>();

  const helperBackground = (): string => (nativeTheme?.shouldUseDarkColors ? "#1E1E1E" : "#FCFCFC");
  const helperState = (): "closed" | "following" | "positioned" => {
    if (!helper || helper.isDestroyed()) return "closed";
    return following ? "following" : "positioned";
  };

  const snapshot = (): Record<string, unknown> => {
    const screenStatus = screenAccess();
    const granted = {
      fullDiskAccess: fullDisk === "granted",
      screenRecording: screenStatus === "granted"
    };
    return {
      owner,
      permissions: [
        { id: "files", status: "unknown" },
        { id: "fullDiskAccess", status: fullDisk },
        { id: "screenRecording", status: screenStatus },
        { id: "notifications", status: notificationAccess() },
        { id: "location", status: "unknown" },
        { id: "microphone", status: microphoneAccess() }
      ],
      folders: Object.entries(FOLDERS).map(([key, name]) => {
        const id = folderId(key);
        return {
          id,
          path: path.join(os.homedir(), name),
          status: asking === id ? "asking" : folders[id]
        };
      }),
      reopen: [...reopen].filter((id) => !granted[id]),
      helper: helperState(),
      guide: { id: guiding, ...GUIDES[guiding] }
    };
  };

  const refresh = async (): Promise<void> => {
    const notification = refreshNotificationAccess();
    const checks = [...answered].map(async (id) => {
      const result = await probe(path.join(os.homedir(), FOLDERS[id]));
      if (result !== "unknown" && asking !== id) folders[id] = result;
    });
    let disk: typeof fullDisk = "unknown";
    for (const target of FULL_DISK_PROBES) {
      const result = await probe(path.join(os.homedir(), target));
      if (result === "granted") {
        disk = "granted";
        break;
      }
      if (result === "denied") disk = "denied";
    }
    fullDisk = disk;
    await Promise.all([...checks, notification]);
  };

  const isHelper = (event: SenderEvent): boolean =>
    Boolean(
      helper &&
      !helper.isDestroyed() &&
      event.sender === helper.webContents &&
      event.senderFrame === helper.webContents.mainFrame &&
      event.senderFrame.url === helperUrl
    );

  const assertSender = (event: SenderEvent): void => {
    if (
      !isHelper(event) &&
      !(event.senderFrame === event.sender.mainFrame && isTrustedAppSender(event))
    ) {
      throw new Error("Untrusted permission IPC sender");
    }
  };

  const broadcast = (): Record<string, unknown> => {
    const value = snapshot();
    for (const window of WindowClass.getAllWindows()) {
      if (window.isDestroyed()) continue;
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
      if (isHelper(event) || isTrustedAppSender(event))
        window.webContents.send(ipcContract.permissions.onChanged.channel, value);
    }
    return value;
  };

  const update = (): void => {
    void refresh()
      .catch(() => undefined)
      .then(broadcast);
  };

  const stopWatching = (): void => {
    clearInterval(polling);
    clearTimeout(timeout);
    polling = undefined;
    timeout = undefined;
    trackerLines?.close();
    trackerLines = undefined;
    tracking?.kill();
    tracking = undefined;
    following = false;
  };

  const close = (): void => {
    stopWatching();
    const previous = helper;
    helper = undefined;
    if (previous && !previous.isDestroyed()) previous.close();
    broadcast();
  };

  const watch = (): void => {
    polling = setInterval(update, 2000);
    timeout = setTimeout(close, 120_000);
    const binary = nativeHelper("settings-window-tracker", { packaged: app.isPackaged });
    const child = spawn(binary, [], { stdio: ["ignore", "pipe", "ignore"] });
    tracking = child;
    const fallback = (): void => {
      following = false;
      broadcast();
    };
    child.on("error", fallback);
    child.on("exit", fallback);
    trackerLines = createInterface({ input: child.stdout });
    trackerLines.on("line", (line) => {
      if (!helper || helper.isDestroyed() || line.length > 1024) return;
      let value: unknown;
      try {
        value = parseJsonText(line);
      } catch {
        return;
      }
      const kind = fieldOf(value, "kind");
      if (isTrackerEventKind(kind, "closed")) {
        close();
        return;
      }
      if (!isTrackerEventKind(kind, "frame") || !isRecord(value)) {
        fallback();
        return;
      }
      const frame = { x: value.x, y: value.y, width: value.width, height: value.height };
      if (!isRect(frame) || frame.width <= 0 || frame.height <= 0) return;
      const area = screen.getDisplayMatching({
        x: Math.round(frame.x),
        y: Math.round(frame.y),
        width: Math.round(frame.width),
        height: Math.round(frame.height)
      }).workArea;
      helper.setBounds(helperBounds({ frame, area }), false);
      following = true;
    });
  };

  const open = async (id: unknown): Promise<Record<string, unknown>> => {
    const permission = permissionId(id);
    if (disposed) throw new Error("macOS permissions are unavailable");
    if (permission === "screenRecording" && screenAccess() === "notDetermined") {
      await requestScreenAccess();
      return broadcast();
    }
    if (permission === "microphone" && microphoneAccess() === "notDetermined") {
      await requestMicrophoneAccess();
      return broadcast();
    }
    await shell.openExternal(
      permission === "notifications" && bundleId
        ? `${PANES.notifications}?id=${encodeURIComponent(bundleId)}`
        : PANES[permission]
    );
    if (disposed) return snapshot();
    if (!isGuidedPermission(permission)) {
      close();
      return snapshot();
    }
    guiding = permission;
    reopen.add(permission);
    if (helper && !helper.isDestroyed()) {
      helper.setTitle(`Arden — ${GUIDES[guiding].list}`);
      helper.showInactive();
      return broadcast();
    }
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    helper = new WindowClass({
      ...helperBounds({ area }),
      show: false,
      title: `Arden — ${GUIDES[guiding].list}`,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      frame: false,
      backgroundColor: helperBackground(),
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        additionalArguments: ardenWindowArguments("permissionHelper"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    });
    const window = helper;
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event: { preventDefault(): void }) =>
      event.preventDefault()
    );
    window.on("closed", () => {
      if (helper === window) {
        helper = undefined;
        stopWatching();
        broadcast();
      }
    });
    try {
      await window.loadURL(helperUrl);
      if (helper !== window || window.isDestroyed()) return snapshot();
      window.showInactive();
      watch();
    } catch (error) {
      close();
      throw error;
    }
    return broadcast();
  };

  const ask = async (value: unknown): Promise<Record<string, unknown>> => {
    const id = folderId(value);
    if (disposed) throw new Error("macOS permissions are unavailable");
    if (asking) throw new Error("macOS is already asking");
    asking = id;
    broadcast();
    try {
      const result = await probe(path.join(os.homedir(), FOLDERS[id]));
      if (result === "granted" || result === "denied") {
        answered.add(id);
        if (answeredFile) {
          try {
            fs.writeFileSync(answeredFile, JSON.stringify({ answered: [...answered] }));
          } catch {}
        }
      }
      if (result !== "unknown") folders[id] = result;
    } finally {
      asking = undefined;
    }
    return broadcast();
  };

  const guide = (id: unknown): Promise<Record<string, unknown>> => {
    permissionId(id);
    const request = (opening ?? Promise.resolve()).catch(() => undefined).then(() => open(id));
    opening = request;
    return request.finally(() => {
      if (opening === request) opening = undefined;
    });
  };

  const trust = {
    permissions: assertSender,
    "permission-helper": (event: SenderEvent) => {
      if (!isHelper(event)) throw new Error("Untrusted permission helper sender");
    }
  };
  const unregisterPermissions = defineHandlers(
    ipcMain,
    ipcContract.permissions,
    {
      status: async () => {
        await refresh();
        return snapshot();
      },
      recheck: async () => {
        await refresh();
        return broadcast();
      },
      guide: (_event, id) => guide(id),
      ask: (_event, id) => ask(id),
      reopen: () => restart(),
      dismiss: () => {
        close();
        return snapshot();
      }
    },
    trust
  );
  const unregisterHelper = defineHandlers(
    ipcMain,
    ipcContract.permissionHelper,
    {
      reveal: (event) => {
        if (!isHelper(event) || !isOwnerAvailable(owner))
          throw new Error("No permission bundle to reveal");
        shell.showItemInFolder(owner.bundlePath);
      },
      drag: (event) => {
        if (!isOwnerAvailable(owner)) return;
        try {
          const icon = nativeImage.createFromPath(
            path.join(__dirname, "icons/arden-icon-composer-1024.png")
          );
          event.sender.startDrag({
            file: owner.bundlePath,
            icon: icon.resize({ width: 64, height: 64 })
          });
        } catch {
          event.sender.send(ipcContract.permissionHelper.onDragFailed.channel);
        }
      }
    },
    trust
  );
  const repaint = (): void => {
    if (helper && !helper.isDestroyed()) helper.setBackgroundColor(helperBackground());
  };
  nativeTheme?.on("updated", repaint);
  app.on("activate", update);
  app.on("browser-window-focus", update);
  return {
    snapshot,
    guide,
    dispose() {
      disposed = true;
      close();
      nativeTheme?.off("updated", repaint);
      app.off("activate", update);
      app.off("browser-window-focus", update);
      unregisterPermissions();
      unregisterHelper();
    }
  };
}
