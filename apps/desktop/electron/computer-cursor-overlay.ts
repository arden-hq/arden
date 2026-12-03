import type { BrowserWindow, screen as ScreenNamespace } from "electron";
import { parseCursorTheme, type CursorTheme } from "./browser-cursor-overlay.ts";
import { CURSOR_MOTION_SOURCE } from "./vendor/shared.cjs";

export type ComputerCursorSignal =
  | {
      readonly kind: "move";
      readonly x: number;
      readonly y: number;
      readonly label: string;
      readonly click: boolean;
    }
  | { readonly kind: "hide" };

const IDLE_HIDE_MS = 4_000;
const FLOAT_OVER_FULLSCREEN = {
  visibleOnFullScreen: true,
  skipTransformProcessType: true
};

const OVERLAY_SCRIPT = `(() => {
  const node = document.getElementById("cursor");
  const glyph = document.getElementById("glyph");
  const tag = document.getElementById("tag");
  const ripple = document.getElementById("ripple");
  const { createCursorMotion, cursorTransforms } = window.ArdenCursorMotion;
  const motion = createCursorMotion(
    (state) => {
      const transforms = cursorTransforms(state);
      node.style.transform = transforms.node;
      glyph.style.transform = transforms.glyph;
    },
    () => matchMedia("(prefers-reduced-motion: reduce)").matches
  );
  let placed = false;
  window.ardenComputerCursor = {
    theme(theme) {
      const s = document.documentElement.style;
      s.setProperty("--accent", theme.accent);
      s.setProperty("--on-accent", theme.onAccent);
      s.setProperty("--foreground", theme.foreground);
      s.setProperty("--tag-font", theme.font);
      s.setProperty("--tag-padding", theme.padding);
    },
    move({ x, y, width, height, label, click }) {
      if (tag.textContent !== label) tag.textContent = label;
      tag.hidden = label === "";
      if (width < 1 || height < 1) return;
      if (!placed) {
        motion.place({ x, y });
        placed = true;
      } else {
        motion.moveTo({ x, y }, { width, height });
      }
      if (click) {
        ripple.classList.remove("pulse");
        void ripple.offsetWidth;
        ripple.classList.add("pulse");
      }
    },
    reset() {
      placed = false;
      tag.hidden = true;
      ripple.classList.remove("pulse");
    }
  };
})()`;

const OVERLAY_CSS = `:root{color-scheme:light dark;--accent:#5b55ee;--on-accent:#fff;--foreground:#fff;--tag-font:500 11px/1.1 -apple-system,BlinkMacSystemFont,sans-serif;--tag-padding:4px 8px}html,body{width:100%;height:100%;margin:0;overflow:hidden;background:transparent;pointer-events:none}#cursor{position:absolute;top:0;left:0;width:18px;height:18px;will-change:transform;transform:translate3d(-40px,-40px,0)}#glyph{position:absolute;top:0;left:0;width:18px;height:18px;transform-origin:2px 2px;will-change:transform;filter:drop-shadow(0 1px 2px rgb(0 0 0 / 38%))}#glyph path{fill:var(--accent);stroke:var(--foreground);stroke-width:.9;stroke-linejoin:round}#tag{position:absolute;top:10.6px;left:10.6px;border-radius:999px;padding:var(--tag-padding);color:var(--on-accent);background:var(--accent);font:var(--tag-font);white-space:nowrap;box-shadow:0 1px 2px rgb(0 0 0 / 24%);-webkit-font-smoothing:antialiased}#tag[hidden]{display:none}#ripple{position:absolute;top:-11px;left:-11px;width:24px;height:24px;border-radius:999px;border:2px solid var(--accent);opacity:0;transform:scale(.4);pointer-events:none}#ripple.pulse{animation:ripple-out 420ms cubic-bezier(.16,1,.3,1)}@keyframes ripple-out{0%{opacity:.9;transform:scale(.35)}100%{opacity:0;transform:scale(1.6)}}@media (prefers-reduced-motion:reduce){#ripple.pulse{animation:none}}`;

const OVERLAY_PAGE_URL = `data:text/html;charset=utf-8,${encodeURIComponent(
  `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'"><style>${OVERLAY_CSS}</style></head><body><span id="cursor" aria-hidden="true"><span id="ripple"></span><svg id="glyph" viewBox="0 0 18 18"><path d="M2.2 2.2 14.6 7.4A9.5 9.5 0 0 0 7.4 14.6Z"/></svg><span id="tag" hidden></span></span><script>${CURSOR_MOTION_SOURCE}</script><script>${OVERLAY_SCRIPT}</script></body></html>`
)}`;

export interface ComputerCursorOverlay {
  readonly setTheme: (next: unknown) => void;
  readonly handle: (signal: ComputerCursorSignal) => void;
  readonly hide: () => void;
  readonly dispose: () => void;
}

export function createComputerCursorOverlay({
  BrowserWindow: WindowClass,
  screen
}: {
  BrowserWindow: typeof BrowserWindow;
  screen: typeof ScreenNamespace;
}): ComputerCursorOverlay {
  let window: BrowserWindow | null = null;
  let ready = false;
  let disposed = false;
  let theme: CursorTheme | null = null;
  let pending: {
    x: number;
    y: number;
    width: number;
    height: number;
    label: string;
    click: boolean;
  } | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;

  function pushTheme(): void {
    if (!window || window.isDestroyed() || !ready || theme === null) return;
    void window.webContents
      .executeJavaScript(`window.ardenComputerCursor?.theme(${JSON.stringify(theme)})`)
      .catch(() => undefined);
  }

  function setTheme(next: unknown): void {
    const parsed = parseCursorTheme(next);
    if (parsed === null) return;
    theme = parsed;
    pushTheme();
  }

  function clearIdle(): void {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function push(payload: NonNullable<typeof pending>): void {
    if (!window || window.isDestroyed() || !ready) {
      pending = payload;
      return;
    }
    pending = null;
    void window.webContents
      .executeJavaScript(`window.ardenComputerCursor?.move(${JSON.stringify(payload)})`)
      .catch(() => undefined);
  }

  function ensureWindow(bounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  }): BrowserWindow {
    if (window && !window.isDestroyed()) return window;
    ready = false;
    const created = new WindowClass({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      type: "panel",
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      show: false,
      alwaysOnTop: true,
      fullscreenable: false,
      hasShadow: false,
      backgroundColor: "#00000000",
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false
      }
    });
    created.setIgnoreMouseEvents(true);
    created.setVisibleOnAllWorkspaces(true, FLOAT_OVER_FULLSCREEN);
    created.setAlwaysOnTop(true, "screen-saver");
    created.setContentProtection(true);
    created.webContents.once("did-finish-load", () => {
      ready = true;
      pushTheme();
      if (pending !== null) push(pending);
    });
    created.on("closed", () => {
      if (window === created) {
        window = null;
        ready = false;
      }
    });
    void created.loadURL(OVERLAY_PAGE_URL).catch(() => undefined);
    window = created;
    return created;
  }

  function hide(): void {
    clearIdle();
    pending = null;
    if (!window || window.isDestroyed()) return;
    if (ready) {
      void window.webContents
        .executeJavaScript("window.ardenComputerCursor?.reset()")
        .catch(() => undefined);
    }
    window.hide();
  }

  function handle(signal: ComputerCursorSignal): void {
    if (disposed) return;
    if (signal.kind === "hide") {
      hide();
      return;
    }
    const display = screen.getDisplayNearestPoint({
      x: Math.round(signal.x),
      y: Math.round(signal.y)
    });
    const { bounds } = display;
    const overlay = ensureWindow(bounds);
    const current = overlay.getBounds();
    if (
      current.x !== bounds.x ||
      current.y !== bounds.y ||
      current.width !== bounds.width ||
      current.height !== bounds.height
    ) {
      overlay.setBounds(bounds, false);
    }
    overlay.showInactive();
    push({
      x: Math.min(bounds.width, Math.max(0, signal.x - bounds.x)),
      y: Math.min(bounds.height, Math.max(0, signal.y - bounds.y)),
      width: bounds.width,
      height: bounds.height,
      label: signal.label.slice(0, 120),
      click: signal.click
    });
    clearIdle();
    idleTimer = setTimeout(hide, IDLE_HIDE_MS);
    idleTimer.unref?.();
  }

  function dispose(): void {
    disposed = true;
    clearIdle();
    pending = null;
    if (window && !window.isDestroyed()) window.destroy();
    window = null;
    ready = false;
  }

  return Object.freeze({ setTheme, handle, hide, dispose });
}
