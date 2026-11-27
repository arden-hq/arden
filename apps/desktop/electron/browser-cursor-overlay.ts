import type { WebContentsView } from "electron";
import { CURSOR_PAGE_URL } from "./browser-cursor-page.cjs";
import type { driveCursorCaptureFor } from "./drive-cursor-capture.cjs";
import { isRecord } from "./unknown.cjs";

export interface CursorTheme {
  readonly accent: string;
  readonly onAccent: string;
  readonly foreground: string;
  readonly font: string;
  readonly padding: string;
}

interface CursorTarget {
  readonly tabRef: string;
  readonly bounds: { x: number; y: number; width: number; height: number };
  readonly scale: number;
  readonly pointer: { x: number; y: number };
  readonly label: string;
}

export interface OverlayHost {
  readonly showOverlay: (view: WebContentsView) => void;
  readonly hideOverlay: (view: WebContentsView) => void;
}

export interface CursorOverlay {
  readonly prepareForDrive: () => void;
  readonly setTheme: (next: unknown) => void;
  readonly show: (target: CursorTarget) => void;
  readonly hide: () => void;
  readonly dispose: () => void;
}

const THEME_VALUE = /^[\w\s#%.,()/"'-]{1,200}$/;
const MAX_LABEL = 120;
const MOUSE_INPUT_TYPE = { mouseDown: "mouseDown" } as const;
type MouseInputType = (typeof MOUSE_INPUT_TYPE)[keyof typeof MOUSE_INPUT_TYPE];

function isMouseInputType(value: string, expected: MouseInputType): boolean {
  return value === expected;
}

function parseCursorTheme(value: unknown): CursorTheme | null {
  if (!isRecord(value)) return null;
  const accent = value.accent;
  const onAccent = value.onAccent;
  const foreground = value.foreground;
  const font = value.font;
  const padding = value.padding;
  if (
    typeof accent !== "string" ||
    typeof onAccent !== "string" ||
    typeof foreground !== "string" ||
    typeof font !== "string" ||
    typeof padding !== "string" ||
    !THEME_VALUE.test(accent) ||
    !THEME_VALUE.test(onAccent) ||
    !THEME_VALUE.test(foreground) ||
    !THEME_VALUE.test(font) ||
    !THEME_VALUE.test(padding)
  ) {
    return null;
  }
  return { accent, onAccent, foreground, font, padding };
}

function cursorUpdate({
  bounds,
  scale,
  pointer,
  label
}: CursorTarget): { x: number; y: number; width: number; height: number; label: string } | null {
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

export function createCursorOverlay({
  WebContentsView: ViewClass,
  views,
  onUserInput = () => {},
  driveCapture
}: {
  WebContentsView: typeof WebContentsView;
  views: OverlayHost;
  onUserInput?: (tabRef: string) => void;
  driveCapture?: ReturnType<typeof driveCursorCaptureFor> | undefined;
}): CursorOverlay {
  let view: WebContentsView | null = null;
  let ready = false;
  let shown = false;
  let theme: CursorTheme | null = null;
  let latest: CursorTarget | null = null;
  let fresh = true;
  let placed: { x: number; y: number; width: number; height: number } | null = null;
  let sent = "";
  let renderedTarget: { tabRef: string; label: string } | null = null;

  const run = (call: string): Promise<unknown> | undefined => {
    const contents = view?.webContents;
    if (!contents || contents.isDestroyed()) return undefined;
    const result = contents.executeJavaScript(call);
    void result.catch(() => undefined);
    return result;
  };

  function ensure(): WebContentsView {
    if (view) return view;
    const created = new ViewClass({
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
    const handOver = (): void => {
      const tabRef = latest?.tabRef;
      if (!tabRef) return;
      try {
        onUserInput(tabRef);
      } catch {}
    };
    created.webContents.on("before-mouse-event", (event, mouse) => {
      if (!isMouseInputType(mouse.type, MOUSE_INPUT_TYPE.mouseDown)) return;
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

  function pushTheme(): void {
    if (ready && theme) run(`window.arden.theme(${JSON.stringify(theme)})`);
  }

  function push(): void {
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
    setTheme(next) {
      const parsed = parseCursorTheme(next);
      if (!parsed) return;
      theme = parsed;
      pushTheme();
    },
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
