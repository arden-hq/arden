const crypto = require("node:crypto");
const { CDP_METHOD, CDP_MOUSE_BUTTON, CDP_MOUSE_EVENT } = require("./cdp-values.cjs");
const { TAB_OWNER } = require("./browser-tab-values.cjs");
const { isRecord } = require("./unknown.cjs");

const POINTER_ACTION = Object.freeze({ click: "click", drag: "drag" });

/** @typedef {{ x: number, y: number }} Point */
/**
 *  @typedef {{ type: "pointer", tabRef: string, profileRef: string, origin: string, screenshotRef: string } &
 * ({ action: "click", point: Point } | { action: "drag", from: Point, to: Point })} PointerOperation
 */
/** @typedef {import("./browser-tab.cjs").BrowserTab} BrowserTab */

/** @param {unknown} input @returns {Point} */
function point(input) {
  if (
    !isRecord(input) ||
    typeof input.x !== "number" ||
    typeof input.y !== "number" ||
    !Number.isFinite(input.x) ||
    !Number.isFinite(input.y) ||
    input.x < 0 ||
    input.x >= 1 ||
    input.y < 0 ||
    input.y >= 1
  ) {
    throw new Error("Pointer coordinates must be fractions from 0 (inclusive) to 1 (exclusive)");
  }
  return { x: input.x, y: input.y };
}

/** @param {Record<string, unknown>} input @returns {PointerOperation} */
function parsePointerOperation(input) {
  for (const key of ["tabRef", "profileRef", "origin", "screenshotRef"]) {
    if (typeof input[key] !== "string" || input[key].length === 0 || input[key].length > 2048)
      throw new Error(`Invalid pointer ${key}`);
  }
  if (
    typeof input.tabRef !== "string" ||
    typeof input.profileRef !== "string" ||
    typeof input.origin !== "string" ||
    typeof input.screenshotRef !== "string"
  )
    throw new Error("Invalid pointer request");
  const base = {
    type: /** @type {const} */ ("pointer"),
    tabRef: input.tabRef,
    profileRef: input.profileRef,
    origin: input.origin,
    screenshotRef: input.screenshotRef
  };
  if (input.action === POINTER_ACTION.click && input.from === undefined && input.to === undefined)
    return { ...base, action: POINTER_ACTION.click, point: point(input.point) };
  if (input.action === POINTER_ACTION.drag && input.point === undefined)
    return { ...base, action: POINTER_ACTION.drag, from: point(input.from), to: point(input.to) };
  throw new Error("Invalid pointer action");
}

/** @param {BrowserTab} tab */
async function viewport(tab) {
  const guest = tab.guest;
  if (!guest || guest.isDestroyed()) throw new Error("Browser tab is unavailable");
  const attachedHere = !guest.debugger.isAttached();
  if (attachedHere) guest.debugger.attach("1.3");
  const metrics = await guest.debugger.sendCommand(CDP_METHOD.getLayoutMetrics).finally(() => {
    if (attachedHere && guest.debugger.isAttached()) guest.debugger.detach();
  });
  const view = metrics.cssVisualViewport;
  if (
    !view ||
    !Number.isFinite(view.clientWidth) ||
    !Number.isFinite(view.clientHeight) ||
    view.clientWidth <= 0 ||
    view.clientHeight <= 0
  )
    throw new Error("Browser viewport is unavailable");
  return {
    width: view.clientWidth,
    height: view.clientHeight,
    x: view.pageX,
    y: view.pageY,
    offsetX: view.offsetX,
    offsetY: view.offsetY,
    scale: view.scale,
    zoom: guest.getZoomFactor(),
    drawn: tab.viewScale
  };
}

function createBrowserPointer() {
  /** @type {WeakMap<BrowserTab, { ref: string, revision: number, url: string, view: Awaited<ReturnType<typeof viewport>> }>} */
  const captures = new WeakMap();
  /** @param {BrowserTab} tab */
  const beforeCapture = async (tab) => ({
    revision: tab.revision,
    url: tab.guest?.getURL() ?? "",
    view: await viewport(tab)
  });
  /** @param {BrowserTab} tab @param {Awaited<ReturnType<typeof beforeCapture>>} before */
  const captured = async (tab, before) => {
    const after = await beforeCapture(tab);
    if (JSON.stringify(before) !== JSON.stringify(after))
      throw new Error("Page moved during capture; take another screenshot");
    const ref = crypto.randomUUID();
    captures.set(tab, { ref, ...after });
    return ref;
  };
  /** @param {BrowserTab} tab @param {PointerOperation} operation @param {AbortSignal | undefined} signal @param {(input: {x:number,y:number,type:string}) => void} [onInput] */
  const execute = async (tab, operation, signal, onInput) => {
    const capture = captures.get(tab);
    captures.delete(tab);
    if (!capture || capture.ref !== operation.screenshotRef)
      throw new Error("Take a fresh browser_screenshot before a pointer action");
    const current = await beforeCapture(tab);
    if (
      capture.revision !== current.revision ||
      capture.url !== current.url ||
      JSON.stringify(capture.view) !== JSON.stringify(current.view)
    )
      throw new Error("Page, scroll, zoom or viewport changed; take a fresh browser_screenshot");
    const guest = tab.guest;
    if (!guest || guest.isDestroyed() || tab.ownership !== TAB_OWNER.agent)
      throw new Error("Browser control is unavailable");
    signal?.throwIfAborted();
    tab.revision += 1;
    const start = operation.action === POINTER_ACTION.click ? operation.point : operation.from;
    const end = operation.action === POINTER_ACTION.click ? operation.point : operation.to;
    /** @param {Point} position */
    const coordinates = (position) => ({
      x: position.x * current.view.width,
      y: position.y * current.view.height
    });
    const attachedHere = !guest.debugger.isAttached();
    if (attachedHere) guest.debugger.attach("1.3");
    let pressed = false;
    let last = coordinates(start);
    /** @param {string} type @param {Point} position @param {boolean} down */
    const dispatch = async (type, position, down) => {
      last = position;
      onInput?.({
        ...position,
        type: { mousePressed: "press", mouseReleased: "release" }[type] ?? "move"
      });
      await guest.debugger.sendCommand(CDP_METHOD.dispatchMouseEvent, {
        type,
        x: position.x * tab.viewScale,
        y: position.y * tab.viewScale,
        button:
          down || type === CDP_MOUSE_EVENT.mouseReleased
            ? CDP_MOUSE_BUTTON.left
            : CDP_MOUSE_BUTTON.none,
        buttons: down ? 1 : 0,
        clickCount: type === CDP_MOUSE_EVENT.mouseMoved ? 0 : 1
      });
    };
    try {
      await dispatch(CDP_MOUSE_EVENT.mouseMoved, coordinates(start), false);
      signal?.throwIfAborted();
      if (tab.ownership !== TAB_OWNER.agent) throw new Error("Browser control belongs to the user");
      pressed = true;
      await dispatch(CDP_MOUSE_EVENT.mousePressed, coordinates(start), true);
      if (operation.action === POINTER_ACTION.drag) {
        for (let step = 1; step <= 12; step += 1) {
          signal?.throwIfAborted();
          if (tab.ownership !== TAB_OWNER.agent)
            throw new Error("Browser control belongs to the user");
          await dispatch(
            CDP_MOUSE_EVENT.mouseMoved,
            coordinates({
              x: start.x + ((end.x - start.x) * step) / 12,
              y: start.y + ((end.y - start.y) * step) / 12
            }),
            true
          );
        }
      }
      signal?.throwIfAborted();
      if (tab.ownership !== TAB_OWNER.agent) throw new Error("Browser control belongs to the user");
      await dispatch(CDP_MOUSE_EVENT.mouseReleased, coordinates(end), false);
      pressed = false;
    } catch (cause) {
      const error = new Error("Pointer action may have reached the page; inspect before retrying", {
        cause
      });
      Object.assign(error, { outcomeUnknown: true });
      throw error;
    } finally {
      if (pressed && !guest.isDestroyed()) {
        await guest.debugger
          .sendCommand(CDP_METHOD.dispatchMouseEvent, {
            type: "mouseReleased",
            button: "left",
            buttons: 0,
            x: last.x * tab.viewScale,
            y: last.y * tab.viewScale
          })
          .catch(() => undefined);
      }
      if (attachedHere && guest.debugger.isAttached()) guest.debugger.detach();
    }
  };
  return { beforeCapture, captured, execute };
}
module.exports = { createBrowserPointer, parsePointerOperation };
