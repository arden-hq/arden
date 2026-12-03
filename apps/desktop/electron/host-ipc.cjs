const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");
const { isAccessDenied, isMissingFile } = require("./errno-values.cjs");
const { isZoomLevel } = require("./interface-zoom.cjs");
const { isWindowPresented } = require("./window-presentation.cjs");
const { isWithin } = require("./vendor/std.cjs");

const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024;
const MAX_COPY_BYTES = 1024 * 1024 * 1024;

/** @param {{ home: string, downloads: string, temp: ReadonlyArray<string> }} places */
const temporaryRoots = ({ home, downloads, temp }) => [
  downloads,
  path.join(home, ".Trash"),
  ...temp,
  "/tmp",
  "/private/tmp",
  "/var/folders",
  "/private/var/folders"
];

/**
 * @param {string} name
 * @param {string} uploads
 * @param {(target: string) => Promise<void>} write
 */
async function saveAttachment(name, uploads, write) {
  const directory = path.join(uploads, randomUUID());
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const target = path.join(directory, name);
  try {
    await write(target);
    return /** @type {const} */ ({ kind: "attached", path: target, name, entry: "file" });
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

/** @param {unknown} sourcePath @param {{ temporary: ReadonlyArray<string>, uploads: string }} roots */
async function attachLocalFile(sourcePath, roots) {
  const pastedText =
    sourcePath &&
    typeof sourcePath === "object" &&
    "text" in sourcePath &&
    typeof sourcePath.text === "string"
      ? sourcePath.text
      : undefined;
  const localPath =
    typeof sourcePath === "string" && path.isAbsolute(sourcePath) ? sourcePath : undefined;
  const name = localPath === undefined ? "Pasted text.txt" : path.basename(localPath);
  try {
    if (pastedText !== undefined) {
      return await saveAttachment(name, roots.uploads, (target) =>
        fs.writeFile(target, pastedText, { mode: 0o600 })
      );
    }
    if (localPath === undefined) return { kind: "error", name: "", reason: "unsupported" };
    const resolved = await fs.realpath(localPath);
    const info = await fs.stat(resolved);
    if (!info.isFile() && !info.isDirectory())
      return { kind: "error", name, reason: "unsupported" };
    const kind = info.isFile() ? "file" : "directory";
    const shouldCopy =
      kind === "file" &&
      info.size <= MAX_COPY_BYTES &&
      !isWithin(roots.uploads, resolved) &&
      roots.temporary.some((root) => isWithin(root, resolved));
    if (!shouldCopy) return { kind: "attached", path: localPath, name, entry: kind };
    return await saveAttachment(name, roots.uploads, (target) => fs.copyFile(resolved, target));
  } catch (error) {
    if (isMissingFile(error) && localPath !== undefined)
      return { kind: "error", name, reason: "missing" };
    if (isAccessDenied(error)) return { kind: "error", name, reason: "permission" };
    return { kind: "error", name, reason: "failed" };
  }
}

/** @typedef {typeof ipc.app & typeof ipc.window & typeof ipc.dialog & typeof ipc.shell & typeof ipc.files & typeof ipc.clipboard} HostDomains */

/**
 * @param {{
 *   ipcMain: import("electron").IpcMain,
 *   trust: import("./ipc-contract-types.cjs").TrustPolicies<HostDomains>,
 *   app: import("electron").App,
 *   BrowserWindow: typeof import("electron").BrowserWindow,
 *   dialog: import("electron").Dialog,
 *   shell: import("electron").Shell,
 *   clipboard: import("electron").Clipboard,
 *   trafficLights: () => { inset: { x: number, y: number }, size: number },
 *   setOnboardingMode: (active: boolean) => boolean,
 *   interfaceZoom: { remember: (level: number) => void },
 *   dataRoot: string,
 * }} options
 */
function registerHostIpc({
  ipcMain,
  trust,
  app,
  BrowserWindow,
  dialog,
  shell,
  clipboard,
  trafficLights,
  setOnboardingMode,
  interfaceZoom,
  dataRoot
}) {
  defineHandlers(
    ipcMain,
    ipc.app,
    {
      reload: (event) => {
        const win = BrowserWindow.fromWebContents(event.sender);
        if (win) win.reload();
      },
      quit: () => {
        app.quit();
      },
      openAtLogin: () => app.getLoginItemSettings().openAtLogin,
      setOpenAtLogin: (_event, open) => {
        if (typeof open !== "boolean") return app.getLoginItemSettings().openAtLogin;
        app.setLoginItemSettings({ openAtLogin: open });
        return app.getLoginItemSettings().openAtLogin;
      }
    },
    trust
  );
  defineHandlers(
    ipcMain,
    ipc.window,
    {
      isPresented: (event) => isWindowPresented(BrowserWindow.fromWebContents(event.sender)),
      isFullScreen: (event) => {
        const win = BrowserWindow.fromWebContents(event.sender);
        return win?.isFullScreen() ?? false;
      },
      syncZoom: (event) => {
        const zoom = event.sender.getZoomFactor();
        const lights = trafficLights();
        const titlebarHeight = (lights.inset.y + lights.size / 2) * 2;
        const win = BrowserWindow.fromWebContents(event.sender);
        if (win) {
          win.setWindowButtonPosition({
            x: lights.inset.x,
            y: Math.round((titlebarHeight * zoom - lights.size) / 2)
          });
        }
        interfaceZoom.remember(event.sender.getZoomLevel());
        return zoom;
      },
      setZoomLevel: (event, level) => {
        if (isZoomLevel(level)) {
          event.sender.setZoomLevel(level);
          interfaceZoom.remember(level);
        }
        return event.sender.getZoomFactor();
      },
      setOnboardingMode: (_event, active) => {
        if (typeof active !== "boolean") return false;
        return setOnboardingMode(active);
      }
    },
    trust
  );
  defineHandlers(
    ipcMain,
    ipc.dialog,
    {
      pickDirectory: async (event) => {
        const owner = BrowserWindow.fromWebContents(event.sender);
        /** @type {import("electron").OpenDialogOptions} */
        const options = {
          title: "Choose local folder",
          buttonLabel: "Choose",
          properties: ["openDirectory", "createDirectory"]
        };
        const result = owner
          ? await dialog.showOpenDialog(owner, options)
          : await dialog.showOpenDialog(options);
        return result.canceled ? null : (result.filePaths[0] ?? null);
      }
    },
    trust
  );
  defineHandlers(
    ipcMain,
    ipc.shell,
    {
      openPath: async (_event, targetPath) => {
        if (typeof targetPath !== "string" || targetPath.length === 0) return "Invalid path";
        if (!path.isAbsolute(targetPath)) return "Path must be absolute";
        return shell.openPath(targetPath);
      },
      showItemInFolder: (_event, targetPath) => {
        if (typeof targetPath !== "string" || !path.isAbsolute(targetPath)) return false;
        shell.showItemInFolder(targetPath);
        return true;
      }
    },
    trust
  );
  defineHandlers(
    ipcMain,
    ipc.files,
    {
      readText: async (_event, targetPath) => {
        if (typeof targetPath !== "string" || !path.isAbsolute(targetPath)) {
          return { kind: "error", reason: "invalid", message: "Path must be absolute" };
        }
        try {
          const info = await fs.stat(targetPath);
          if (info.isDirectory()) return { kind: "directory" };
          if (!info.isFile()) {
            return { kind: "error", reason: "invalid", message: "Path is not a file" };
          }
          if (info.size > MAX_TEXT_PREVIEW_BYTES) {
            return { kind: "error", reason: "too_large", message: "File is too large to preview" };
          }
          const bytes = await fs.readFile(targetPath);
          let content;
          try {
            content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          } catch {
            return { kind: "error", reason: "binary", message: "File is not UTF-8 text" };
          }
          return { kind: "text", content };
        } catch (error) {
          const missing = isMissingFile(error);
          if (isAccessDenied(error)) {
            return {
              kind: "error",
              reason: "permission",
              message: "macOS or file permissions blocked this file."
            };
          }
          return {
            kind: "error",
            reason: missing ? "missing" : "invalid",
            message: missing ? "File does not exist" : "File could not be opened"
          };
        }
      },
      attach: (_event, sourcePath) =>
        attachLocalFile(sourcePath, {
          temporary: temporaryRoots({
            home: app.getPath("home"),
            downloads: app.getPath("downloads"),
            temp: [app.getPath("temp")]
          }),
          uploads: path.join(dataRoot, "uploads")
        })
    },
    trust
  );
  defineHandlers(
    ipcMain,
    ipc.clipboard,
    {
      writeText: (_event, text) => {
        if (typeof text !== "string") return false;
        clipboard.writeText(text);
        return true;
      }
    },
    trust
  );
}

module.exports = { registerHostIpc };
