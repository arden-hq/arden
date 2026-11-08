const fs = require("node:fs/promises");
const path = require("node:path");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");
const { errorCode } = require("./unknown.cjs");
const { attachLocalFile, temporaryRoots } = require("./chat-attachments.cjs");
const { isZoomLevel } = require("./interface-zoom.cjs");

const { isWindowPresented } = require("./window-presentation.cjs");

const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024;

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
 *   trafficLights: { inset: { x: number, y: number }, size: number },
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
      // Page zoom (Cmd+= / Cmd+-) scales the renderer's CSS pixels but not the
      // native buttons, which keep their 14px. The same split Codex makes: the
      // cluster stays at its physical x and is centered vertically in the title
      // bar the zoomed chrome draws; the renderer, told the zoom factor, reserves
      // the cluster's width in physical pixels (design/shell-chrome.css --chrome-light-*), so
      // zooming out cannot slide the shell controls into the lights.
      syncZoom: (event) => {
        const zoom = event.sender.getZoomFactor();
        const titlebarHeight = (trafficLights.inset.y + trafficLights.size / 2) * 2;
        const win = BrowserWindow.fromWebContents(event.sender);
        if (win && process.platform === "darwin") {
          win.setWindowButtonPosition({
            x: trafficLights.inset.x,
            y: Math.round((titlebarHeight * zoom - trafficLights.size) / 2)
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
        // shell.openPath returns "" on success, an error string otherwise.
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
          const code = errorCode(error);
          const missing = code === "ENOENT";
          if (process.platform === "darwin" && (code === "EACCES" || code === "EPERM")) {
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
