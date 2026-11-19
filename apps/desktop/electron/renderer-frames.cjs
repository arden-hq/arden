"use strict";

const { surfaceArgument } = require("./ipc-contract.cjs");

/**
 * Chromium switches that keep a hidden window's timers and process priority
 * at full speed while still letting Chromium know the window is hidden.
 *
 * Why not `backgroundThrottling: false`: Electron implements it by never
 * hiding the page's compositor. Chromium resets its frame bookkeeping only
 * when the compositor is hidden. Once that bookkeeping stalls, a page that
 * never hides scans a growing backlog on every frame, for the life of the
 * renderer. That was the long-session FPS loss of November 2026.
 * With these switches the page hides normally, timers and network callbacks
 * keep running, and only animation frames pause until the window is seen.
 */
const HIDDEN_RENDERER_SWITCHES = Object.freeze([
  ["disable-background-timer-throttling"],
  ["disable-renderer-backgrounding"]
]);
const HIDDEN_RENDERER_DISABLED_FEATURES = Object.freeze(["IntensiveWakeUpThrottling"]);

/** @param {{ commandLine: Pick<import("electron").CommandLine, "appendSwitch" | "getSwitchValue"> }} app */
function keepHiddenRenderersLive(app) {
  for (const [name] of HIDDEN_RENDERER_SWITCHES) app.commandLine.appendSwitch(name);
  const existing = app.commandLine.getSwitchValue("disable-features");
  const features = [existing, ...HIDDEN_RENDERER_DISABLED_FEATURES].filter(Boolean).join(",");
  app.commandLine.appendSwitch("disable-features", features);
}

/**
 * Renderer arguments for every window that shows Arden's own UI.
 *
 * `--disable-threaded-animation` runs CSS animations on the page's main thread.
 * A compositor-thread animation (a spinner, a breathing dot) keeps producing
 * frames while the main thread is stuck in a long task. One frame that comes
 * back 300+ frames late (2.5 s at 120 Hz) wedges Chromium's frame sorter for
 * the life of the renderer (crbug 582381751). A main-thread animation pauses
 * with the task, so it cannot get that far behind. Orca measured the same
 * wedge in 9 of 12 runs without the switch and 0 of 8 with it
 * (stablyai/orca#43880). Browser-pane guests do not get it: their pages are
 * not ours to slow down.
 *
 * @param {Parameters<typeof surfaceArgument>[0]} surface
 * @returns {string[]}
 */
function ardenWindowArguments(surface) {
  return [surfaceArgument(surface), "--disable-threaded-animation"];
}

module.exports = {
  ardenWindowArguments,
  keepHiddenRenderersLive,
  HIDDEN_RENDERER_SWITCHES,
  HIDDEN_RENDERER_DISABLED_FEATURES
};
