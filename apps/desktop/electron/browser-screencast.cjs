const EVERY_NTH_FRAME = 1;
const MAX_WIDTH = 560;
const MAX_HEIGHT = 420;
const QUALITY = 60;
const MIN_FRAME_INTERVAL_MS = 33;
const LOAD_SEED_DELAY_MS = 150;
const KEEPALIVE = { format: "jpeg", quality: 10, maxWidth: 64, maxHeight: 36, everyNthFrame: 60 };

const CAST_MODE = Object.freeze({ card: "card", keepalive: "keepalive", none: "none" });

/**
 * @typedef {"card" | "keepalive" | "none"} CastMode
 */

/**
 * @param {{ hasPage: boolean, presented: boolean, isPreviewTab: boolean, agentActive: boolean, visibleInPane: boolean }} state
 * @returns {CastMode}
 */
function castMode({ hasPage, presented, isPreviewTab, agentActive, visibleInPane }) {
  if (!hasPage) return CAST_MODE.none;
  if (presented && isPreviewTab && !visibleInPane) return CAST_MODE.card;
  if (agentActive && (!presented || !visibleInPane)) return CAST_MODE.keepalive;
  return CAST_MODE.none;
}

/**
 * @typedef {{
 *   isAttached: () => boolean,
 *   attach: (version: string) => void,
 *   sendCommand: (method: string, params?: Record<string, unknown>) => Promise<any>,
 *   on: (event: string, listener: (...args: any[]) => void) => unknown,
 *   off: (event: string, listener: (...args: any[]) => void) => unknown,
 * }} ScreencastDebugger
 * @typedef {import("electron").WebContents | {
 *   isDestroyed: () => boolean,
 *   debugger: ScreencastDebugger,
 *   on: (event: string, listener: (...args: any[]) => void) => unknown,
 *   off: (event: string, listener: (...args: any[]) => void) => unknown,
 * }} ScreencastContents
 * @typedef {{ tab_ref: string, data: string, width: number, height: number }} PreviewFrame
 */

/** @param {{ onFrame: (frame: PreviewFrame) => void }} options */
function createScreencast({ onFrame }) {
  /** @type {Map<string, { contents: ScreencastContents, mode: "card" | "keepalive", stop: () => void }>} */
  const running = new Map();

  /** @param {string} tabRef */
  function stop(tabRef) {
    const entry = running.get(tabRef);
    if (!entry) return;
    running.delete(tabRef);
    entry.stop();
  }

  /**
   * @param {string} tabRef @param {ScreencastContents} contents
   * @param {"card" | "keepalive"} [mode] keepalive: frames are acked and dropped
   */
  function start(tabRef, contents, mode = "card") {
    const current = running.get(tabRef);
    if (current?.contents === contents && current.mode === mode) return;
    stop(tabRef);
    if (contents.isDestroyed()) return;
    const cdp = contents.debugger;
    let live = true;
    let liveFrames = 0;
    let lastDeliveredAt = 0;
    /** @type {PreviewFrame | null} */
    let pendingFrame = null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let deliverTimer = null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let loadSeedTimer = null;

    const ackNow = (/** @type {number} */ sessionId) => {
      if (!live || contents.isDestroyed() || !cdp.isAttached()) return;
      void cdp.sendCommand("Page.screencastFrameAck", { sessionId }).catch(() => {});
    };

    const flushPending = () => {
      deliverTimer = null;
      if (!live || pendingFrame === null) return;
      const frame = pendingFrame;
      pendingFrame = null;
      lastDeliveredAt = Date.now();
      onFrame(frame);
    };

    const begin = async () => {
      if (!live || contents.isDestroyed()) return;
      try {
        if (!cdp.isAttached()) cdp.attach("1.3");
        await cdp.sendCommand(
          "Page.startScreencast",
          mode === CAST_MODE.keepalive
            ? KEEPALIVE
            : {
                format: "jpeg",
                quality: QUALITY,
                maxWidth: MAX_WIDTH,
                maxHeight: MAX_HEIGHT,
                everyNthFrame: EVERY_NTH_FRAME
              }
        );
      } catch {}
    };
    /** @param {unknown} _event @param {string} method @param {{ sessionId?: number, data?: string, metadata?: { deviceWidth?: number, deviceHeight?: number } }} params @param {string} [sessionId] */
    const onMessage = (_event, method, params, sessionId) => {
      if (method !== "Page.screencastFrame" || sessionId) return;
      if (typeof params.sessionId === "number") ackNow(params.sessionId);
      if (mode === CAST_MODE.keepalive || typeof params.data !== "string") return;
      liveFrames += 1;
      if (loadSeedTimer !== null) {
        clearTimeout(loadSeedTimer);
        loadSeedTimer = null;
      }
      const frame = {
        tab_ref: tabRef,
        data: params.data,
        width: params.metadata?.deviceWidth ?? 1280,
        height: params.metadata?.deviceHeight ?? 720
      };
      const wait = Math.max(0, MIN_FRAME_INTERVAL_MS - (Date.now() - lastDeliveredAt));
      if (wait === 0 && deliverTimer === null) {
        lastDeliveredAt = Date.now();
        onFrame(frame);
        return;
      }
      pendingFrame = frame;
      if (deliverTimer === null) deliverTimer = setTimeout(flushPending, wait);
    };
    const seed = async (initial = false) => {
      if (mode === CAST_MODE.keepalive || !live || contents.isDestroyed() || !cdp.isAttached())
        return;
      if (initial && liveFrames > 0) return;
      const beforeSeed = liveFrames;
      try {
        const { cssLayoutViewport: viewport } = await cdp.sendCommand("Page.getLayoutMetrics");
        const scale = viewport.clientWidth > 0 ? Math.min(1, MAX_WIDTH / viewport.clientWidth) : 1;
        const shot = await cdp.sendCommand("Page.captureScreenshot", {
          format: "jpeg",
          quality: QUALITY,
          clip: {
            x: 0,
            y: 0,
            width: Math.max(1, viewport.clientWidth),
            height: Math.max(1, viewport.clientHeight),
            scale
          }
        });
        if (!live || liveFrames > beforeSeed) return;
        onFrame({
          tab_ref: tabRef,
          data: shot.data,
          width: viewport.clientWidth,
          height: viewport.clientHeight
        });
      } catch (error) {
        if (process.env["ARDEN_SCREENCAST_DEBUG"]) console.warn("[screencast seed]", error);
      }
    };
    const onLoaded = () => {
      if (loadSeedTimer !== null) clearTimeout(loadSeedTimer);
      const framesAtLoad = liveFrames;
      loadSeedTimer = setTimeout(() => {
        loadSeedTimer = null;
        if (!live || liveFrames > framesAtLoad) return;
        void seed(false);
      }, LOAD_SEED_DELAY_MS);
      loadSeedTimer.unref?.();
    };
    const onDetach = () => {
      if (live && !contents.isDestroyed()) queueMicrotask(() => void begin());
    };
    /** @param {string} event @param {(...args: any[]) => void} listener */
    const onContents = (event, listener) =>
      /** @type {(event: string, listener: (...args: any[]) => void) => unknown} */ (
        contents.on
      ).call(contents, event, listener);
    /** @param {string} event @param {(...args: any[]) => void} listener */
    const offContents = (event, listener) =>
      /** @type {(event: string, listener: (...args: any[]) => void) => unknown} */ (
        contents.off
      ).call(contents, event, listener);
    cdp.on("message", onMessage);
    cdp.on("detach", onDetach);
    if (mode === CAST_MODE.card) {
      onContents("did-stop-loading", onLoaded);
      onContents("did-navigate-in-page", onLoaded);
      onContents("dom-ready", onLoaded);
    }
    running.set(tabRef, {
      contents,
      mode,
      stop: () => {
        live = false;
        pendingFrame = null;
        if (deliverTimer !== null) {
          clearTimeout(deliverTimer);
          deliverTimer = null;
        }
        if (loadSeedTimer !== null) {
          clearTimeout(loadSeedTimer);
          loadSeedTimer = null;
        }
        cdp.off("message", onMessage);
        cdp.off("detach", onDetach);
        offContents("did-stop-loading", onLoaded);
        offContents("did-navigate-in-page", onLoaded);
        offContents("dom-ready", onLoaded);
        if (!contents.isDestroyed() && cdp.isAttached()) {
          void cdp.sendCommand("Page.stopScreencast").catch(() => {});
        }
      }
    });
    void begin().then(() => seed(true));
  }

  /** @param {string} tabRef @returns {CastMode} */
  function mode(tabRef) {
    return running.get(tabRef)?.mode ?? "none";
  }

  return { start, stop, mode };
}

module.exports = { CAST_MODE, createScreencast, castMode };
