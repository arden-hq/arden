/**
 * @param {{
 *   running: { generation: number, child: { kill(): unknown }, exitPromise: Promise<void> },
 *   graceMs: number,
 *   log: (event: Record<string, unknown>) => void
 * }} options
 * @returns {Promise<void>}
 */
function awaitDaemonExit({ running, graceMs, log }) {
  return new Promise((resolve, reject) => {
    const killTimer = setTimeout(() => {
      log({ source: "supervisor", event: "stop_forced", generation: running.generation });
      running.child.kill();
    }, graceMs);
    running.exitPromise.then(
      () => {
        clearTimeout(killTimer);
        resolve();
      },
      (cause) => {
        clearTimeout(killTimer);
        reject(cause);
      }
    );
  });
}

module.exports = { awaitDaemonExit };
