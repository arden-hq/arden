const crypto = require("node:crypto");
const http = require("node:http");
const { WebSocketServer } = require("ws");
const { errorText, isRecord, parseJsonText } = require("./unknown.cjs");

/** @typedef {{ x: number, y: number, type: "move" | "press" | "release" | "scroll", button: unknown }} AgentInput */
/**
 * @typedef {{
 *   onInput?: (input: AgentInput) => void,
 *   onClose?: () => void,
 *   inputScale?: () => number,
 * }} CdpBridgeHooks
 */
/** @typedef {{ url: string, targetId: string, close: () => void, refreshFrames?: () => Promise<void> }} CdpConnection */

/** @type {ReadonlyMap<unknown, AgentInput["type"]>} */
const POINTER_TYPES = new Map([
  ["mouseMoved", "move"],
  ["mousePressed", "press"],
  ["mouseReleased", "release"],
  ["mouseWheel", "scroll"]
]);

const MAX_MESSAGE_BYTES = 1_048_576;
// Pointer input addressed in page CSS pixels. A view drawn smaller than its
// layout (the corner card) takes pointer input in view pixels, so these are
// scaled on the way in; wheel deltas are page pixels either way.
const POINTER_POSITION_METHODS = new Set([
  "Input.dispatchMouseEvent",
  "Input.dispatchDragEvent",
  "Input.synthesizeTapGesture",
  "Input.synthesizeScrollGesture",
  "Input.synthesizePinchGesture"
]);

/**
 * @param {string} method @param {Record<string, unknown>} params @param {number} scale
 * @returns {Record<string, unknown>}
 */
function scaleInputParams(method, params, scale) {
  if (scale === 1 || !Number.isFinite(scale) || scale <= 0) return params;
  /** @param {unknown} value */
  const moved = (value) => (typeof value === "number" ? value * scale : value);
  if (POINTER_POSITION_METHODS.has(method))
    return { ...params, x: moved(params.x), y: moved(params.y) };
  if (method === "Input.dispatchTouchEvent" && Array.isArray(params.touchPoints)) {
    return {
      ...params,
      touchPoints: params.touchPoints.map((/** @type {unknown} */ point) =>
        point !== null && typeof point === "object"
          ? { ...point, x: moved(Reflect.get(point, "x")), y: moved(Reflect.get(point, "y")) }
          : point
      )
    };
  }
  return params;
}

const DENIED_METHODS = new Set([
  "Browser.close",
  "Browser.setDownloadBehavior",
  "Target.closeTarget",
  "Target.createBrowserContext",
  "Target.createTarget",
  "Target.disposeBrowserContext"
]);

/** @param {unknown} id @param {string} message */
function protocolError(id, message) {
  return JSON.stringify({ id, error: { code: -32000, message } });
}

/**
 * The web contents handed over to the owner (a card is about to be typed in them), and the
 * connections open to each web contents. This module is the only place a connection is made, so
 * the check lives here: no connection is issued for a handed-over web contents, by any bridge or
 * caller, and handing one over closes every connection it has.
 * @type {WeakSet<object>}
 */
const handedOver = new WeakSet();
/** @type {WeakMap<object, Set<() => void>>} */
const live = new WeakMap();

const HANDED_OVER = "This browser tab belongs to the user";

/**
 * Hands a web contents over to the owner: every connection to it closes now, and none is issued
 * again. Idempotent.
 * @param {object} webContents
 */
function handOver(webContents) {
  handedOver.add(webContents);
  for (const close of live.get(webContents) ?? []) close();
}

/** @param {{ ttlMs?: number, port?: number }} [options] */
function createCdpBridge({ ttlMs = 30_000, port = 0 } = {}) {
  /**
   * @param {import("electron").WebContents | null | undefined} webContents
   * @param {CdpBridgeHooks} [hooks]
   * @returns {Promise<CdpConnection>}
   */
  async function issue(webContents, { onInput, onClose, inputScale = () => 1 } = {}) {
    if (!webContents || webContents.isDestroyed()) throw new Error("browser tab is unavailable");
    if (handedOver.has(webContents)) throw new Error(HANDED_OVER);
    const debuggerApi = webContents.debugger;
    let attachedHere = false;
    if (!debuggerApi.isAttached()) {
      debuggerApi.attach("1.3");
      attachedHere = true;
    }
    // A hidden or unfocused page reports document.hasFocus() === false, which
    // real forms read: fields skip autofocus, dropdowns close, validation fires
    // on a blur the page never had. Codex sets this before every Input command;
    // once per attachment is enough, and it costs nothing when the tab is shown.
    await debuggerApi.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
    const { targetInfo } = await debuggerApi.sendCommand("Target.getTargetInfo");
    const token = crypto.randomBytes(32).toString("base64url");
    /** @type {Map<string, string>} */
    const sessions = new Map();
    /** @type {Map<string, string>} */
    const parents = new Map();
    /** @param {string} sessionId */
    const forgetSession = (sessionId) => {
      for (const [child, parent] of parents) if (parent === sessionId) forgetSession(child);
      const target = sessions.get(sessionId);
      sessions.delete(sessionId);
      parents.delete(sessionId);
      if (
        target !== undefined &&
        target !== targetInfo.targetId &&
        ![...sessions.values()].includes(target)
      )
        targets.delete(target);
    };
    const targets = new Set([targetInfo.targetId]);
    let consumed = false;
    /** @type {import("ws").WebSocket | null} */
    let socket = null;
    let closed = false;

    const server = http.createServer((_request, response) => {
      response.writeHead(404, { "content-type": "text/plain", "cache-control": "no-store" });
      response.end("Not found");
    });
    const wsServer = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });

    const close = () => {
      if (closed) return;
      closed = true;
      live.get(webContents)?.delete(close);
      clearTimeout(expiry);
      // Cut at once: a closing handshake would leave the peer able to send until it answers.
      socket?.terminate();
      wsServer.close();
      server.close();
      debuggerApi.off("message", onDebuggerMessage);
      debuggerApi.off("detach", onDebuggerDetach);
      if (attachedHere && debuggerApi.isAttached()) debuggerApi.detach();
      onClose?.();
    };

    /**
     * @param {unknown} _event
     * @param {string} method
     * @param {{ sessionId?: string, targetInfo?: { targetId?: string, type?: string, parentId?: string } } | undefined} params
     * @param {string} sessionId
     */
    const onDebuggerMessage = (_event, method, params, sessionId) => {
      if (!socket || socket.readyState !== 1) return;
      if (method.startsWith("Page.screencast")) return;
      if (sessionId && !sessions.has(sessionId)) return;
      if (method === "Target.attachedToTarget") {
        const child = params?.targetInfo;
        if (
          child?.targetId !== targetInfo.targetId &&
          (child?.type !== "iframe" || (!sessionId && !targets.has(child.parentId)))
        )
          return;
        if (typeof params?.sessionId !== "string" || typeof child?.targetId !== "string") return;
        sessions.set(params.sessionId, child.targetId);
        if (sessionId) parents.set(params.sessionId, sessionId);
        targets.add(child.targetId);
      } else if (method === "Target.detachedFromTarget") {
        const child = sessions.get(params?.sessionId ?? "");
        if (!child) return;
        forgetSession(params?.sessionId ?? "");
      } else if (method.startsWith("Target.") && !targets.has(params?.targetInfo?.targetId)) {
        return;
      }
      socket.send(JSON.stringify({ method, params, ...(sessionId ? { sessionId } : {}) }));
    };
    const onDebuggerDetach = () => close();
    debuggerApi.on("message", onDebuggerMessage);
    debuggerApi.on("detach", onDebuggerDetach);

    wsServer.on("connection", (connection) => {
      socket = connection;
      connection.on("message", async (raw) => {
        if (closed) return;
        let message;
        try {
          const parsed = parseJsonText(String(raw));
          if (!isRecord(parsed)) throw new TypeError("CDP message is not an object");
          message =
            /** @type {{ id?: unknown, method?: unknown, params?: any, sessionId?: any }} */ (
              parsed
            );
        } catch {
          connection.close(1003, "invalid JSON");
          return;
        }
        const { id, method, params = {}, sessionId } = message;
        if (!Number.isInteger(id) || typeof method !== "string") {
          connection.send(protocolError(id ?? null, "invalid CDP command"));
          return;
        }
        if (
          (sessionId && !sessions.has(sessionId)) ||
          (params.targetId && !targets.has(params.targetId)) ||
          (method === "Target.detachFromTarget" && !sessions.has(params.sessionId))
        ) {
          connection.send(protocolError(id, "target is outside this Arden browser tab"));
          return;
        }
        if (DENIED_METHODS.has(method)) {
          connection.send(protocolError(id, `CDP method ${method} is owned by Arden`));
          return;
        }
        try {
          const pointerType = POINTER_TYPES.get(params.type);
          if (
            method === "Input.dispatchMouseEvent" &&
            pointerType !== undefined &&
            Number.isFinite(params.x) &&
            Number.isFinite(params.y)
          ) {
            try {
              onInput?.({
                x: params.x,
                y: params.y,
                type: pointerType,
                button: params.button ?? "none"
              });
            } catch {}
          }
          let result;
          if (method === "Target.getTargets") {
            result = { targetInfos: [targetInfo] };
          } else {
            result = await debuggerApi.sendCommand(
              method,
              scaleInputParams(method, params, inputScale()),
              sessionId
            );
          }
          if (connection.readyState === 1)
            connection.send(JSON.stringify({ id, result: result ?? {} }));
        } catch (error) {
          if (connection.readyState === 1) {
            connection.send(protocolError(id, errorText(error, "CDP command failed")));
          }
        }
      });
      connection.once("close", () => {
        socket = null;
        close();
      });
    });

    server.on("upgrade", (request, rawSocket, head) => {
      let pathname = "";
      try {
        pathname = new URL(request.url ?? "", "http://127.0.0.1").pathname;
      } catch {
        rawSocket.destroy();
        return;
      }
      if (closed || consumed || pathname !== `/cdp/${token}`) {
        rawSocket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        rawSocket.destroy();
        return;
      }
      consumed = true;
      wsServer.handleUpgrade(request, rawSocket, head, (connection) => {
        wsServer.emit("connection", connection, request);
      });
    });

    await /** @type {Promise<void>} */ (
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => resolve());
      })
    );
    const address = /** @type {import("node:net").AddressInfo} */ (server.address());
    const expiry = setTimeout(() => {
      if (!consumed) close();
    }, ttlMs);
    expiry.unref?.();
    const connections = live.get(webContents) ?? new Set();
    live.set(webContents, connections);
    connections.add(close);
    // Handed over while this connection was being made: it never leaves this function.
    if (handedOver.has(webContents)) {
      close();
      throw new Error(HANDED_OVER);
    }

    return {
      url: `ws://127.0.0.1:${address.port}/cdp/${token}`,
      targetId: targetInfo.targetId,
      // The pinned daemon subscribes to target events after connecting. Re-arm
      // child discovery after its read-only handshake so pre-existing OOPIFs
      // are delivered to that subscriber too.
      refreshFrames: async () => {
        const roots = [...sessions].filter(([, id]) => id === targetInfo.targetId);
        for (const [sessionId] of roots) {
          await debuggerApi.sendCommand(
            "Target.setAutoAttach",
            { autoAttach: false, waitForDebuggerOnStart: false, flatten: true },
            sessionId
          );
          await debuggerApi.sendCommand(
            "Target.setAutoAttach",
            { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
            sessionId
          );
        }
      },
      close
    };
  }

  return { issue };
}

module.exports = { createCdpBridge, handOver };
