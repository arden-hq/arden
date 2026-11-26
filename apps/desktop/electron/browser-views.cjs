const { layoutFor } = require("./browser-placements.cjs");

const PARKED_BOUNDS = Object.freeze({ x: 0, y: 0, width: 1280, height: 720 });

/**
 * @typedef {{
 *   contents: import("electron").WebContents,
 *   place: (placement: import("./browser-placements.cjs").ViewPlacement | null) => void,
 *   park: () => void,
 *   destroy: () => void,
 * }} BrowserSurface
 */

/** @param {{ WebContentsView: typeof import("electron").WebContentsView }} electron */
function createBrowserViews({ WebContentsView }) {
  /** @type {import("electron").BrowserWindow | null} */
  let window = null;
  /** @type {Set<{ view: import("electron").WebContentsView }>} */
  const surfaces = new Set();
  /** @type {Set<import("electron").WebContentsView>} */
  const overlays = new Set();

  /** @param {import("electron").BrowserWindow | null} target */
  const usable = (target) => (target && !target.isDestroyed() ? target : null);

  /** @param {import("electron").WebContentsView} view */
  function attach(view) {
    try {
      usable(window)?.contentView.addChildView(view);
      for (const overlay of overlays) usable(window)?.contentView.addChildView(overlay);
    } catch {}
  }

  /** @param {import("electron").WebContentsView} view */
  function detach(view) {
    try {
      usable(window)?.contentView.removeChildView(view);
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
      const contents = view.webContents;
      const entry = { view };
      surfaces.add(entry);
      view.setBounds({ ...PARKED_BOUNDS });
      view.setVisible(false);
      attach(view);

      /** @type {{ x: number, y: number, width: number, height: number }} */
      let bounds = { ...PARKED_BOUNDS };
      let radius = 0;
      /** @type {ReturnType<typeof layoutFor>} */
      let layout = null;
      let emulated = false;
      let committed = false;

      const emulate = () => {
        if (contents.isDestroyed() || !committed) return;
        if (layout === null) {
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
        emulated = true;
      };
      contents.on("did-navigate", () => {
        committed = true;
        if (layout !== null) emulate();
      });

      const hide = () => {
        if (bounds.width !== PARKED_BOUNDS.width || bounds.height !== PARKED_BOUNDS.height) {
          bounds = { ...PARKED_BOUNDS };
          view.setBounds(bounds);
        }
        if (layout !== null) {
          layout = null;
          emulate();
        }
        view.setVisible(false);
      };

      return {
        contents,
        place(placement) {
          if (contents.isDestroyed()) return;
          if (placement === null || !placement.visible) {
            hide();
            return;
          }
          view.setVisible(true);
          const next = placement.bounds;
          if (
            next.x !== bounds.x ||
            next.y !== bounds.y ||
            next.width !== bounds.width ||
            next.height !== bounds.height
          ) {
            bounds = { ...next };
            view.setBounds(bounds);
          }
          if (placement.radius !== radius) {
            radius = placement.radius;
            view.setBorderRadius(radius);
          }
          const wanted = layoutFor(bounds, placement.scale);
          if (
            wanted?.width !== layout?.width ||
            wanted?.height !== layout?.height ||
            wanted?.scale !== layout?.scale
          ) {
            layout = wanted;
            emulate();
          }
        },
        park() {
          if (contents.isDestroyed()) return;
          hide();
        },
        destroy() {
          surfaces.delete(entry);
          detach(view);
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
