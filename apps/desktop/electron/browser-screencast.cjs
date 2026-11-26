const { CDP_METHOD } = require("./cdp-values.cjs");

const EVERY_NTH_FRAME = 3;
const MAX_WIDTH = 640;
const MAX_HEIGHT = 360;
const QUALITY = 50;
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
  if (presented && isPreviewTab) return CAST_MODE.card;
  if (agentActive && (!presented || !visibleInPane)) return CAST_MODE.keepalive;
  return CAST_MODE.none;
}

/**
 * @typedef {{ tab_ref: string, data: string, width: number, height: number }} PreviewFrame
 */

/** @param {{ onFrame: (frame: PreviewFrame) => void }} options */
function createScreencast({ onFrame }) {
  /** @type {Map<string, { contents: import("electron").WebContents, mode: "card" | "keepalive", stop: () => void }>} */
  const running = new Map();

  /** @param {string} tabRef */
  function stop(tabRef) {
    const entry = running.get(tabRef);
    if (!entry) return;
    running.delete(tabRef);
    entry.stop();
  }

  /**
   * @param {string} tabRef @param {import("electron").WebContents} contents
   * @param {"card" | "keepalive"} [mode] keepalive: frames are acked and dropped
   */
  function start(tabRef, contents, mode = "card") {
    const current = running.get(tabRef);
    if (current?.contents === contents && current.mode === mode) return;
    stop(tabRef);
    if (contents.isDestroyed()) return;
    const cdp = contents.debugger;
    let live = true;

    const begin = async () => {
      if (!live || contents.isDestroyed()) return;
      try {
        if (!cdp.isAttached()) cdp.attach("1.3");
        await cdp.sendCommand(
          CDP_METHOD.startScreencast,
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
      if (method !== CDP_METHOD.screencastFrame || sessionId) return;
      if (typeof params.sessionId === "number") {
        void cdp
          .sendCommand(CDP_METHOD.screencastFrameAck, { sessionId: params.sessionId })
          .catch(() => {});
      }
      if (mode === CAST_MODE.keepalive || typeof params.data !== "string") return;
      onFrame({
        tab_ref: tabRef,
        data: params.data,
        width: params.metadata?.deviceWidth ?? 1280,
        height: params.metadata?.deviceHeight ?? 720
      });
    };
    const seed = async () => {
      if (mode === CAST_MODE.keepalive || !live || contents.isDestroyed() || !cdp.isAttached())
        return;
      try {
        const { cssLayoutViewport: viewport } = await cdp.sendCommand(CDP_METHOD.getLayoutMetrics);
        const shot = await cdp.sendCommand(CDP_METHOD.captureScreenshot, {
          format: "jpeg",
          quality: QUALITY
        });
        if (!live) return;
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
    const onLoaded = () => void seed();
    const onDetach = () => {
      if (live && !contents.isDestroyed()) queueMicrotask(() => void begin());
    };
    cdp.on("message", onMessage);
    cdp.on("detach", onDetach);
    if (mode === CAST_MODE.card) contents.on("did-stop-loading", onLoaded);
    running.set(tabRef, {
      contents,
      mode,
      stop: () => {
        live = false;
        cdp.off("message", onMessage);
        cdp.off("detach", onDetach);
        contents.off("did-stop-loading", onLoaded);
        if (!contents.isDestroyed() && cdp.isAttached()) {
          void cdp.sendCommand(CDP_METHOD.stopScreencast).catch(() => {});
        }
      }
    });
    void begin().then(seed);
  }

  /** @param {string} tabRef @returns {CastMode} */
  function mode(tabRef) {
    return running.get(tabRef)?.mode ?? "none";
  }

  return { start, stop, mode };
}

module.exports = { CAST_MODE, createScreencast, castMode };
