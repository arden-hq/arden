/**
 * @param {{
 *   stop: (reason: "quit" | "restart") => Promise<void>,
 *   quit: () => void,
 *   relaunch: () => void,
 *   onError?: (error: unknown) => void,
 * }} options
 */
function createAppLifecycle({ stop, quit, relaunch, onError = () => {} }) {
  /** @type {"open" | "stopping" | "allowed"} */
  let phase = "open";
  /** @type {Promise<void> | null} */
  let pending = null;
  /**
   * @param {{ complete?: () => void, reason?: "quit" | "restart" }} [request]
   */
  const requestQuit = ({ complete = quit, reason = "quit" } = {}) => {
    if (phase === "allowed") return Promise.resolve();
    if (pending) return pending;
    phase = "stopping";
    pending = (async () => {
      try {
        await stop(reason);
      } catch (error) {
        onError(error);
      }
      phase = "allowed";
      complete();
    })().finally(() => {
      pending = null;
    });
    return pending;
  };
  return {
    requestQuit,
    isOpen: () => phase === "open",
    requestRestart: () => requestQuit({ complete: relaunch, reason: "restart" }),
    /**
     *  @param {{ graceMs: number, exit: () => void }} options
     */
    terminate: ({ graceMs, exit }) => {
      setTimeout(exit, graceMs).unref();
      return requestQuit();
    },
    /** @param {{ preventDefault(): void }} event */
    beforeQuit: (event) => {
      if (phase === "allowed") return;
      event.preventDefault();
      void requestQuit();
    },
    /** @param {{ event: { preventDefault(): void }, window: { hide(): void }, platform: string }} close */
    closeWindow: ({ event, window, platform }) => {
      if (platform !== "darwin" || phase !== "open") return;
      event.preventDefault();
      window.hide();
    }
  };
}

module.exports = { createAppLifecycle };
