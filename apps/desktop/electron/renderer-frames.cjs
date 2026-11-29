"use strict";

const { surfaceArgument } = require("./ipc-contract.cjs");

const HIDDEN_RENDERER_SWITCHES = Object.freeze([
  ["disable-background-timer-throttling"],
  ["disable-renderer-backgrounding"]
]);
const HIDDEN_RENDERER_DISABLED_FEATURES = Object.freeze(["IntensiveWakeUpThrottling"]);
// A compositor-thread animation that returns one frame 300+ frames late wedges the frame sorter for the renderer's life (crbug 582381751, stablyai/orca#43880).
const MAIN_THREAD_CSS_ANIMATIONS = "--disable-threaded-animation";

/** @param {{ commandLine: Pick<import("electron").CommandLine, "appendSwitch" | "getSwitchValue"> }} app */
function keepHiddenRenderersLive(app) {
  for (const [name] of HIDDEN_RENDERER_SWITCHES) app.commandLine.appendSwitch(name);
  const existing = app.commandLine.getSwitchValue("disable-features");
  const features = [existing, ...HIDDEN_RENDERER_DISABLED_FEATURES].filter(Boolean).join(",");
  app.commandLine.appendSwitch("disable-features", features);
}

/**
 * @param {Parameters<typeof surfaceArgument>[0]} surface
 * @returns {string[]}
 */
function ardenWindowArguments(surface) {
  return [surfaceArgument(surface), MAIN_THREAD_CSS_ANIMATIONS];
}

module.exports = {
  ardenWindowArguments,
  keepHiddenRenderersLive
};
