/**
 * The native views that show browser tabs. Each live tab is its own
 * top-level WebContentsView in the main window's contentView, so Chromium
 * routes keystrokes to the page it belongs to (a <webview> tag shared its
 * embedder's focus, which is why a typing agent used to land in the composer).
 *
 * A tab nobody is looking at is `setVisible(false)`, never detached and never
 * moved to a hidden window: both stop Chromium painting, and a screenshot of
 * such a page then stalls or throws.
 *
 * A pane narrower than the page's comfortable width draws the page smaller
 * (auto-fit) with `webContents.enableDeviceEmulation`: it is per view, unlike
 * `setZoomFactor`, which is per origin and would shrink every other tab on that
 * site.
 */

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
    // Adding a child that is already there moves it to the top, which is the
    // z-order a freshly placed view should have.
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
     * @param {import("electron").WebContents} [adopted] a page Chromium made
     *   for `window.open`, kept so it stays linked to its opener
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
      // A view that has not committed a page has no render widget yet, and
      // Electron crashes enabling emulation on it. The first commit applies it.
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
      // A navigation that swaps the render process drops the emulation; the
      // commit is early enough that the page's first layout already sees it.
      contents.on("did-navigate", () => {
        committed = true;
        if (layout !== null) emulate();
      });

      // Chromium does not lay a hidden view out again: bounds set after
      // `setVisible(false)` never reach the page. So a hidden tab is resized to the
      // full-size viewport an agent tab gets BEFORE it is hidden, in the same tick,
      // and its pane auto-fit emulation is dropped first too (emulation changed
      // while hidden reaches innerWidth but not the frames).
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
          // Shown BEFORE it is sized: Chromium applies bounds and emulation to
          // a hidden view without laying it out (see `hide`), so a view
          // resized first would reappear with the old frames, painting
          // nothing until something hid and showed it again.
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
