const { CURSOR_PAGE_URL } = require("./browser-cursor-page.cjs");

/**
 * @typedef {{ accent: string, onAccent: string, foreground: string, font: string, padding: string }} CursorTheme
 */

/**
 * @typedef {{
 *   tabRef: string,
 *   bounds: { x: number, y: number, width: number, height: number },
 *   scale: number,
 *   pointer: { x: number, y: number },
 *   label: string,
 * }} CursorTarget
 */

const THEME_VALUE = /^[\w\s#%.,()/"'-]{1,200}$/;
const MAX_LABEL = 120;
const MOUSE_INPUT_TYPE = Object.freeze({ mouseDown: "mouseDown" });

/**
 * @param {unknown} value @returns {CursorTheme | null}
 */
function parseCursorTheme(value) {
  if (typeof value !== "object" || value === null) return null;
  const record = /** @type {Record<string, unknown>} */ (value);
  const keys = /** @type {const} */ (["accent", "onAccent", "foreground", "font", "padding"]);
  /** @type {Record<string, string>} */
  const out = {};
  for (const key of keys) {
    const item = record[key];
    if (typeof item !== "string" || !THEME_VALUE.test(item)) return null;
    out[key] = item;
  }
  return /** @type {CursorTheme} */ (out);
}

/**
 * @param {CursorTarget} target
 * @returns {{ x: number, y: number, width: number, height: number, label: string } | null}
 */
function cursorUpdate({ bounds, scale, pointer, label }) {
  if (!(bounds.width >= 1) || !(bounds.height >= 1)) return null;
  const factor = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const x = Math.min(bounds.width, Math.max(0, pointer.x * factor));
  const y = Math.min(bounds.height, Math.max(0, pointer.y * factor));
  return {
    x: Number.isFinite(x) ? x : 0,
    y: Number.isFinite(y) ? y : 0,
    width: bounds.width,
    height: bounds.height,
    label: label.slice(0, MAX_LABEL)
  };
}

/**
 * @typedef {{
 *   showOverlay: (view: import("electron").WebContentsView) => void,
 *   hideOverlay: (view: import("electron").WebContentsView) => void,
 * }} OverlayHost
 */

/**
 * @param {{
 *   WebContentsView: typeof import("electron").WebContentsView,
 *   views: OverlayHost,
 *   onUserInput?: (tabRef: string) => void,
 *   driveCapture?: ReturnType<typeof import("./drive-cursor-capture.cjs").driveCursorCaptureFor> | undefined,
 * }} options
 */
function createCursorOverlay({ WebContentsView, views, onUserInput = () => {}, driveCapture }) {
  /** @type {import("electron").WebContentsView | null} */
  let view = null;
  let ready = false;
  let shown = false;
  /** @type {CursorTheme | null} */
  let theme = null;
  /** @type {CursorTarget | null} */
  let latest = null;
  let fresh = true;
  /** @type {{ x: number, y: number, width: number, height: number } | null} */
  let placed = null;
  let sent = "";
  /** @type {{ tabRef: string, label: string } | null} */
  let renderedTarget = null;

  /** @param {string} call */
  const run = (call) => {
    const contents = view?.webContents;
    if (!contents || contents.isDestroyed()) return;
    const result = contents.executeJavaScript(call);
    void result.catch(() => undefined);
    return result;
  };

  function ensure() {
    if (view) return view;
    const created = new WebContentsView({
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        backgroundThrottling: false,
        focusOnNavigation: false
      }
    });
    view = created;
    created.setBackgroundColor("#00000000");
    const handOver = () => {
      const tabRef = latest?.tabRef;
      if (!tabRef) return;
      try {
        onUserInput(tabRef);
      } catch {}
    };
    created.webContents.on("before-mouse-event", (event, mouse) => {
      if (mouse.type !== MOUSE_INPUT_TYPE.mouseDown) return;
      event.preventDefault();
      handOver();
    });
    created.webContents.on("page-title-updated", (_event, title) => {
      if (title.startsWith("wheel ")) handOver();
    });
    created.webContents
      .loadURL(CURSOR_PAGE_URL)
      .then(() => {
        if (view !== created || created.webContents.isDestroyed()) return;
        ready = true;
        pushTheme();
        if (driveCapture) void driveCapture.ready().catch(() => undefined);
        if (latest) push();
      })
      .catch(() => undefined);
    return created;
  }

  function pushTheme() {
    if (ready && theme) run(`window.arden.theme(${JSON.stringify(theme)})`);
  }

  function push() {
    if (!view || !latest) return;
    const update = cursorUpdate(latest);
    if (!update) return;
    const bounds = latest.bounds;
    if (
      !placed ||
      placed.x !== bounds.x ||
      placed.y !== bounds.y ||
      placed.width !== bounds.width ||
      placed.height !== bounds.height
    ) {
      placed = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
      view.setBounds(placed);
      fresh = true;
    }
    if (!shown) {
      shown = true;
      views.showOverlay(view);
    }
    if (ready) {
      const call = `window.arden.update(${JSON.stringify({ ...update, place: fresh })})`;
      const key = JSON.stringify(update);
      if (fresh || key !== sent) {
        const painted = run(call);
        if (driveCapture && painted) {
          const capturedView = view;
          const { tabRef } = latest;
          const { label } = update;
          renderedTarget = { tabRef, label };
          void driveCapture
            .record(
              capturedView.webContents,
              label,
              tabRef,
              painted,
              () =>
                view === capturedView &&
                renderedTarget?.tabRef === tabRef &&
                renderedTarget.label === label
            )
            .catch(() => undefined);
        }
      }
      sent = key;
      fresh = false;
    }
  }

  return {
    prepareForDrive() {
      if (driveCapture) ensure();
    },
    /** @param {unknown} next */
    setTheme(next) {
      const parsed = parseCursorTheme(next);
      if (!parsed) return;
      theme = parsed;
      pushTheme();
    },
    /** @param {CursorTarget} target */
    show(target) {
      if (cursorUpdate(target) === null) {
        this.hide();
        return;
      }
      latest = target;
      ensure();
      push();
    },
    hide() {
      latest = null;
      fresh = true;
      placed = null;
      sent = "";
      if (!shown || !view) return;
      shown = false;
      views.hideOverlay(view);
    },
    dispose() {
      this.hide();
      if (view && !view.webContents.isDestroyed()) view.webContents.close();
      view = null;
      ready = false;
    }
  };
}

module.exports = { createCursorOverlay };
