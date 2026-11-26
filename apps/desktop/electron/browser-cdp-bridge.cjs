const crypto = require("node:crypto");
const http = require("node:http");
const { WebSocketServer } = require("ws");
const {
  CDP_METHOD,
  CDP_METHOD_PREFIX,
  CDP_MOUSE_BUTTON,
  CDP_MOUSE_EVENT,
  CDP_TARGET_TYPE
} = require("./cdp-values.cjs");
const { errorText, fieldOf, isOneOf, isRecord, parseJsonText } = require("./unknown.cjs");
const { CONTENT_TYPE, HTTP_STATUS } = require("./http-values.cjs");

/**
 * @typedef {(event: unknown, method: string, params: unknown, sessionId: string) => void} CdpMessageListener
 * @typedef {import("./browser-field-check.cjs").Debugger &
 *   Pick<import("electron").Debugger, "attach" | "detach" | "isAttached"> & {
 *     on(event: "message", listener: CdpMessageListener): void,
 *     on(event: "detach", listener: () => void): void,
 *     off(event: "message", listener: CdpMessageListener): void,
 *     off(event: "detach", listener: () => void): void,
 *   }} CdpBridgeDebugger
 * @typedef {Pick<import("electron").WebContents, "isDestroyed"> & { debugger: CdpBridgeDebugger }} CdpBridgePage
 */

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
  [CDP_MOUSE_EVENT.mouseMoved, "move"],
  [CDP_MOUSE_EVENT.mousePressed, "press"],
  [CDP_MOUSE_EVENT.mouseReleased, "release"],
  [CDP_MOUSE_EVENT.mouseWheel, "scroll"]
]);

const MAX_MESSAGE_BYTES = 1_048_576;
const POINTER_POSITION_METHODS = new Set([
  CDP_METHOD.dispatchMouseEvent,
  CDP_METHOD.dispatchDragEvent,
  CDP_METHOD.synthesizeTapGesture,
  CDP_METHOD.synthesizeScrollGesture,
  CDP_METHOD.synthesizePinchGesture
]);

/**
 * @param {string} method @param {Record<string, unknown>} params @param {number} scale
 * @returns {Record<string, unknown>}
 */
function scaleInputParams(method, params, scale) {
  if (scale === 1 || !Number.isFinite(scale) || scale <= 0) return params;
  /** @param {unknown} value */
  const moved = (value) => (typeof value === "number" ? value * scale : value);
  if (isOneOf(POINTER_POSITION_METHODS, method))
    return { ...params, x: moved(params.x), y: moved(params.y) };
  if (method === CDP_METHOD.dispatchTouchEvent && Array.isArray(params.touchPoints)) {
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
  CDP_METHOD.close,
  CDP_METHOD.setDownloadBehavior,
  CDP_METHOD.closeTarget,
  CDP_METHOD.createBrowserContext,
  CDP_METHOD.createTarget,
  CDP_METHOD.disposeBrowserContext
]);

/** @param {unknown} id @param {string} message */
function protocolError(id, message) {
  return JSON.stringify({ id, error: { code: -32000, message } });
}

/** @type {WeakSet<object>} */
const handedOver = new WeakSet();
/** @type {WeakMap<object, Set<() => void>>} */
const live = new WeakMap();

const HANDED_OVER = "This browser tab belongs to the user";

/** @param {object} webContents */
function handOver(webContents) {
  handedOver.add(webContents);
  for (const close of live.get(webContents) ?? []) close();
}

/** @param {{ ttlMs?: number, port?: number }} [options] */
function createCdpBridge({ ttlMs = 30_000, port = 0 } = {}) {
  /**
   * @param {CdpBridgePage | null | undefined} webContents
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
    await debuggerApi.sendCommand(CDP_METHOD.setFocusEmulationEnabled, { enabled: true });
    const targetInfo = fieldOf(
      await debuggerApi.sendCommand(CDP_METHOD.getTargetInfo),
      "targetInfo"
    );
    const rootTargetId = fieldOf(targetInfo, "targetId");
    if (typeof rootTargetId !== "string") {
      if (attachedHere && debuggerApi.isAttached()) debuggerApi.detach();
      throw new Error("browser tab target is unavailable");
    }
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
        target !== rootTargetId &&
        ![...sessions.values()].includes(target)
      )
        targets.delete(target);
    };
    const targets = new Set([rootTargetId]);
    let consumed = false;
    /** @type {import("ws").WebSocket | null} */
    let socket = null;
    let closed = false;

    const server = http.createServer((_request, response) => {
      response.writeHead(HTTP_STATUS.notFound, {
        "content-type": CONTENT_TYPE.textPlain,
        "cache-control": "no-store"
      });
      response.end("Not found");
    });
    const wsServer = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });

    const close = () => {
      if (closed) return;
      closed = true;
      live.get(webContents)?.delete(close);
      clearTimeout(expiry);
      socket?.terminate();
      wsServer.close();
      server.close();
      debuggerApi.off("message", onDebuggerMessage);
      debuggerApi.off("detach", onDebuggerDetach);
      if (attachedHere && debuggerApi.isAttached()) debuggerApi.detach();
      onClose?.();
    };

    /** @type {CdpMessageListener} */
    const onDebuggerMessage = (_event, method, params, sessionId) => {
      if (!socket || socket.readyState !== 1) return;
      if (method.startsWith(CDP_METHOD_PREFIX.screencast)) return;
      if (sessionId && !sessions.has(sessionId)) return;
      const child = fieldOf(params, "targetInfo");
      const childTargetId = fieldOf(child, "targetId");
      if (method === CDP_METHOD.attachedToTarget) {
        const childSessionId = fieldOf(params, "sessionId");
        const parentId = fieldOf(child, "parentId");
        if (typeof childSessionId !== "string" || typeof childTargetId !== "string") return;
        if (
          childTargetId !== rootTargetId &&
          (fieldOf(child, "type") !== CDP_TARGET_TYPE.iframe ||
            (!sessionId && (typeof parentId !== "string" || !targets.has(parentId))))
        )
          return;
        sessions.set(childSessionId, childTargetId);
        if (sessionId) parents.set(childSessionId, sessionId);
        targets.add(childTargetId);
      } else if (method === CDP_METHOD.detachedFromTarget) {
        const childSessionId = fieldOf(params, "sessionId");
        if (typeof childSessionId !== "string" || !sessions.has(childSessionId)) return;
        forgetSession(childSessionId);
      } else if (
        method.startsWith(CDP_METHOD_PREFIX.target) &&
        (typeof childTargetId !== "string" || !targets.has(childTargetId))
      ) {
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
          message = parsed;
        } catch {
          connection.close(1003, "invalid JSON");
          return;
        }
        const { id, method, params = {}, sessionId } = message;
        if (
          !Number.isInteger(id) ||
          typeof method !== "string" ||
          !isRecord(params) ||
          Array.isArray(params) ||
          (sessionId !== undefined && typeof sessionId !== "string")
        ) {
          connection.send(protocolError(id ?? null, "invalid CDP command"));
          return;
        }
        if (
          (sessionId && !sessions.has(sessionId)) ||
          (params.targetId &&
            (typeof params.targetId !== "string" || !targets.has(params.targetId))) ||
          (method === CDP_METHOD.detachFromTarget &&
            (typeof params.sessionId !== "string" || !sessions.has(params.sessionId)))
        ) {
          connection.send(protocolError(id, "target is outside this Arden browser tab"));
          return;
        }
        if (isOneOf(DENIED_METHODS, method)) {
          connection.send(protocolError(id, `CDP method ${method} is owned by Arden`));
          return;
        }
        try {
          const pointerType = POINTER_TYPES.get(params.type);
          if (
            method === CDP_METHOD.dispatchMouseEvent &&
            pointerType !== undefined &&
            typeof params.x === "number" &&
            typeof params.y === "number" &&
            Number.isFinite(params.x) &&
            Number.isFinite(params.y)
          ) {
            try {
              onInput?.({
                x: params.x,
                y: params.y,
                type: pointerType,
                button: params.button ?? CDP_MOUSE_BUTTON.none
              });
            } catch {}
          }
          let result;
          if (method === CDP_METHOD.getTargets) {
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
    if (handedOver.has(webContents)) {
      close();
      throw new Error(HANDED_OVER);
    }

    return {
      url: `ws://127.0.0.1:${address.port}/cdp/${token}`,
      targetId: rootTargetId,
      refreshFrames: async () => {
        const roots = [...sessions].filter(([, id]) => id === rootTargetId);
        for (const [sessionId] of roots) {
          await debuggerApi.sendCommand(
            CDP_METHOD.setAutoAttach,
            { autoAttach: false, waitForDebuggerOnStart: false, flatten: true },
            sessionId
          );
          await debuggerApi.sendCommand(
            CDP_METHOD.setAutoAttach,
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
