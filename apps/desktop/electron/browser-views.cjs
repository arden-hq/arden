const { layoutFor } = require("./browser-placements.ts");

const PARKED_BOUNDS = Object.freeze({ x: 0, y: 0, width: 1280, height: 720 });
const EMULATE_SETTLE_MS = 80;
const NO_BLUR_FOR_CLIP_LAYER = 0;

/**
 * @typedef {{
 *   contents: import("electron").WebContents,
 *   place: (placement: import("./browser-placements.ts").ViewPlacement | null) => void,
 *   park: () => void,
 *   destroy: () => void,
 * }} BrowserSurface
 */

/**
 * @typedef {{
 *   addChildView: (child: any) => void,
 *   removeChildView: (child: any) => void,
 *   setBounds: (bounds: { x: number, y: number, width: number, height: number }) => void,
 *   setBackgroundBlur: (radius: number) => void,
 *   setBorderRadius: (radius: number) => void,
 *   setVisible: (visible: boolean) => void,
 * }} NativeViewLike
 */

/**
 * @typedef {NativeViewLike & {
 *   webContents: {
 *     isDestroyed: () => boolean,
 *     getURL?: () => string,
 *     enableDeviceEmulation: (parameters: any) => void,
 *     disableDeviceEmulation: () => void,
 *     close: () => void,
 *     on: (event: any, listener: (...args: any[]) => void) => unknown,
 *   }
 * }} WebContentsViewLike
 */

/**
 * @param {{
 *   View?: (new () => NativeViewLike) | undefined,
 *   WebContentsView: new (options: any) => WebContentsViewLike
 * }} electron
 */
function createBrowserViews({ View, WebContentsView }) {
  /** @type {import("electron").BrowserWindow | null} */
  let window = null;
  /** @type {Set<{ view: NativeViewLike }>} */
  const surfaces = new Set();
  /** @type {Set<import("electron").WebContentsView>} */
  const overlays = new Set();

  /** @param {import("electron").BrowserWindow | null} target */
  const usable = (target) => (target && !target.isDestroyed() ? target : null);

  /** @param {NativeViewLike} view */
  function attach(view) {
    try {
      usable(window)?.contentView.addChildView(/** @type {any} */ (view));
      for (const overlay of overlays) usable(window)?.contentView.addChildView(overlay);
    } catch {}
  }

  /** @param {NativeViewLike} view */
  function detach(view) {
    try {
      usable(window)?.contentView.removeChildView(/** @type {any} */ (view));
    } catch {}
  }

  return {
    /**
     * @param {import("electron").WebPreferences} webPreferences
     * @param {import("electron").WebContents} [adopted]
     * @returns {BrowserSurface}
     */
    create(webPreferences, adopted) {
      const view = new WebContentsView(
        adopted ? { webPreferences, webContents: adopted } : { webPreferences }
      );
      const clipView = View ? new View() : null;
      const roundView = View ? new View() : null;
      if (clipView && roundView) {
        roundView.setBackgroundBlur(NO_BLUR_FOR_CLIP_LAYER);
        clipView.addChildView(roundView);
        roundView.addChildView(view);
      }
      const host = clipView ?? view;
      const contents = view.webContents;
      const entry = { view: host };
      surfaces.add(entry);

      /** @type {{ x: number, y: number, width: number, height: number }} */
      let bounds = { ...PARKED_BOUNDS };
      let radius = 0;

      /** @param {{ x: number, y: number, width: number, height: number }} nextBounds @param {number} nextRadius */
      const applyGeometry = (nextBounds, nextRadius) => {
        const r = Math.max(
          0,
          Math.min(
            Math.round(nextRadius),
            Math.floor(nextBounds.width / 2),
            Math.floor(nextBounds.height / 2)
          )
        );
        if (clipView && roundView) {
          clipView.setBounds(nextBounds);
          roundView.setBounds({
            x: 0,
            y: -r,
            width: nextBounds.width,
            height: nextBounds.height + r
          });
          roundView.setBorderRadius(r);
          view.setBounds({ x: 0, y: r, width: nextBounds.width, height: nextBounds.height });
          return;
        }
        view.setBounds(nextBounds);
        view.setBorderRadius(r);
      };

      applyGeometry(bounds, 0);
      host.setVisible(false);
      attach(host);

      /** @type {ReturnType<typeof layoutFor>} */
      let layout = null;
      /** @type {ReturnType<typeof layoutFor>} */
      let appliedLayout = null;
      let emulated = false;
      const initialUrl = typeof contents.getURL === "function" ? contents.getURL() : "";
      let committed = Boolean(adopted && initialUrl && initialUrl !== "about:blank");
      /** @type {ReturnType<typeof setTimeout> | null} */
      let emulateTimer = null;

      const sameLayout = (
        /** @type {ReturnType<typeof layoutFor>} */ a,
        /** @type {ReturnType<typeof layoutFor>} */ b
      ) => a?.width === b?.width && a?.height === b?.height && a?.scale === b?.scale;

      const clearEmulateTimer = () => {
        if (emulateTimer === null) return;
        clearTimeout(emulateTimer);
        emulateTimer = null;
      };

      const emulate = () => {
        clearEmulateTimer();
        if (contents.isDestroyed() || !committed) return;
        if (layout === null) {
          appliedLayout = null;
          if (!emulated) return;
          contents.disableDeviceEmulation();
          emulated = false;
          return;
        }
        const size = { width: layout.width, height: layout.height };
        contents.enableDeviceEmulation({
          screenPosition: "desktop",
          screenSize: size,
          viewPosition: { x: 0, y: 0 },
          deviceScaleFactor: 0,
          viewSize: size,
          scale: layout.scale
        });
        appliedLayout = layout;
        emulated = true;
      };
      const markCommitted = () => {
        committed = true;
        if (layout !== null) emulate();
      };
      contents.on("did-navigate", markCommitted);
      contents.on("dom-ready", markCommitted);

      const hide = () => {
        if (emulateTimer !== null) emulate();
        host.setVisible(false);
      };

      const park = () => {
        clearEmulateTimer();
        if (
          bounds.width !== PARKED_BOUNDS.width ||
          bounds.height !== PARKED_BOUNDS.height ||
          radius !== 0
        ) {
          bounds = { ...PARKED_BOUNDS };
          radius = 0;
          applyGeometry(bounds, 0);
        }
        if (layout !== null || appliedLayout !== null) {
          layout = null;
          emulate();
        }
        host.setVisible(false);
      };

      return {
        contents: /** @type {import("electron").WebContents} */ (contents),
        place(placement) {
          if (contents.isDestroyed()) return;
          if (placement === null || !placement.visible) {
            hide();
            return;
          }
          host.setVisible(true);
          const next = placement.bounds;
          const boundsChanged =
            next.x !== bounds.x ||
            next.y !== bounds.y ||
            next.width !== bounds.width ||
            next.height !== bounds.height;
          const radiusChanged = placement.radius !== radius;
          if (boundsChanged || radiusChanged) {
            bounds = { ...next };
            radius = placement.radius;
            applyGeometry(bounds, radius);
          }
          const wanted = layoutFor(bounds, placement.scale);
          if (
            !sameLayout(wanted, layout) ||
            (!sameLayout(wanted, appliedLayout) && emulateTimer === null)
          ) {
            const toggling = (wanted === null) !== (appliedLayout === null);
            layout = wanted;
            if (toggling || !emulated) {
              emulate();
            } else {
              clearEmulateTimer();
              emulateTimer = setTimeout(emulate, EMULATE_SETTLE_MS);
            }
          }
        },
        park() {
          if (contents.isDestroyed()) return;
          park();
        },
        destroy() {
          clearEmulateTimer();
          surfaces.delete(entry);
          detach(host);
          if (!contents.isDestroyed()) contents.close();
        }
      };
    },

    /** @param {import("electron").BrowserWindow | null} next */
    setWindow(next) {
      if (next === window) return;
      for (const { view } of surfaces) detach(view);
      for (const overlay of overlays) detach(overlay);
      window = next;
      for (const { view } of surfaces) attach(view);
      for (const overlay of overlays) attach(overlay);
    },

    /** @param {import("electron").WebContentsView} view */
    showOverlay(view) {
      overlays.add(view);
      attach(view);
    },

    /** @param {import("electron").WebContentsView} view */
    hideOverlay(view) {
      overlays.delete(view);
      detach(view);
    }
  };
}

module.exports = { createBrowserViews };
