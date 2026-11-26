const LIFECYCLE_PHASE = Object.freeze({ open: "open", stopping: "stopping", allowed: "allowed" });

/**
 * @param {{
 *   stop: (reason: "quit" | "restart") => Promise<void>,
 *   quit: () => void,
 *   relaunch: () => void,
 *   onError?: (error: unknown) => void,
 * }} options
 */
function createAppLifecycle({ stop, quit, relaunch, onError = () => {} }) {
  /** @type {(typeof LIFECYCLE_PHASE)[keyof typeof LIFECYCLE_PHASE]} */
  let phase = LIFECYCLE_PHASE.open;
  /** @type {Promise<void> | null} */
  let pending = null;
  /**
   * @param {{ complete?: () => void, reason?: "quit" | "restart" }} [request]
   */
  const requestQuit = ({ complete = quit, reason = "quit" } = {}) => {
    if (phase === LIFECYCLE_PHASE.allowed) return Promise.resolve();
    if (pending) return pending;
    phase = LIFECYCLE_PHASE.stopping;
    pending = (async () => {
      try {
        await stop(reason);
      } catch (error) {
        onError(error);
      }
      phase = LIFECYCLE_PHASE.allowed;
      complete();
    })().finally(() => {
      pending = null;
    });
    return pending;
  };
  return {
    requestQuit,
    isOpen: () => phase === LIFECYCLE_PHASE.open,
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
      if (phase === LIFECYCLE_PHASE.allowed) return;
      event.preventDefault();
      void requestQuit();
    },
    /** @param {{ event: { preventDefault(): void }, window: { hide(): void } }} close */
    closeWindow: ({ event, window }) => {
      if (phase !== LIFECYCLE_PHASE.open) return;
      event.preventDefault();
      window.hide();
    }
  };
}

module.exports = { createAppLifecycle };
