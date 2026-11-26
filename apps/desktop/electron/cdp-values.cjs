const CDP_METHOD = Object.freeze({
  dispatchMouseEvent: "Input.dispatchMouseEvent",
  dispatchTouchEvent: "Input.dispatchTouchEvent",
  attachedToTarget: "Target.attachedToTarget",
  detachedFromTarget: "Target.detachedFromTarget",
  detachFromTarget: "Target.detachFromTarget",
  getTargets: "Target.getTargets",
  screencastFrame: "Page.screencastFrame",
  attachToTarget: "Target.attachToTarget",
  callFunctionOn: "Runtime.callFunctionOn",
  captureScreenshot: "Page.captureScreenshot",
  close: "Browser.close",
  closeTarget: "Target.closeTarget",
  createBrowserContext: "Target.createBrowserContext",
  createIsolatedWorld: "Page.createIsolatedWorld",
  createTarget: "Target.createTarget",
  describeNode: "DOM.describeNode",
  dispatchDragEvent: "Input.dispatchDragEvent",
  disposeBrowserContext: "Target.disposeBrowserContext",
  evaluate: "Runtime.evaluate",
  getFrameOwner: "DOM.getFrameOwner",
  getFrameTree: "Page.getFrameTree",
  getLayoutMetrics: "Page.getLayoutMetrics",
  getTargetInfo: "Target.getTargetInfo",
  insertText: "Input.insertText",
  resolveNode: "DOM.resolveNode",
  screencastFrameAck: "Page.screencastFrameAck",
  setAutoAttach: "Target.setAutoAttach",
  setDownloadBehavior: "Browser.setDownloadBehavior",
  setFocusEmulationEnabled: "Emulation.setFocusEmulationEnabled",
  setShowFPSCounter: "Overlay.setShowFPSCounter",
  startScreencast: "Page.startScreencast",
  stopScreencast: "Page.stopScreencast",
  synthesizePinchGesture: "Input.synthesizePinchGesture",
  synthesizeScrollGesture: "Input.synthesizeScrollGesture",
  synthesizeTapGesture: "Input.synthesizeTapGesture"
});
const CDP_METHOD_PREFIX = Object.freeze({ target: "Target.", screencast: "Page.screencast" });
const CDP_MOUSE_EVENT = Object.freeze({
  mouseMoved: "mouseMoved",
  mousePressed: "mousePressed",
  mouseReleased: "mouseReleased",
  mouseWheel: "mouseWheel"
});
const CDP_MOUSE_BUTTON = Object.freeze({ none: "none", left: "left" });
const CDP_TARGET_TYPE = Object.freeze({ page: "page", iframe: "iframe" });

module.exports = {
  CDP_METHOD,
  CDP_METHOD_PREFIX,
  CDP_MOUSE_BUTTON,
  CDP_MOUSE_EVENT,
  CDP_TARGET_TYPE
};
