const { ipcContract: ipc } = require("./ipc-contract.cjs");
const { onLeavingPage } = require("./leaving-page.cjs");

const CORRELATION_PHASE = Object.freeze({ start: "start", answered: "answered", failed: "failed" });
/** @typedef {(typeof CORRELATION_PHASE)[keyof typeof CORRELATION_PHASE]} CorrelationPhase */
/** @type {ReadonlySet<unknown>} */
const CORRELATION_PHASES = new Set(Object.values(CORRELATION_PHASE));

/** @param {unknown} value @returns {value is CorrelationPhase} */
function isCorrelationPhase(value) {
  return CORRELATION_PHASES.has(value);
}

/**
 * @param {unknown} value
 * @returns {{ phase: CorrelationPhase, attempt: string } | undefined}
 */
function correlationOf(value) {
  if (typeof value !== "object" || value === null) return undefined;
  const phase = Reflect.get(value, "phase");
  const attempt = Reflect.get(value, "attempt");
  if (!isCorrelationPhase(phase)) return undefined;
  if (typeof attempt !== "string" || attempt.length === 0) return undefined;
  return { phase, attempt };
}

/**
 * @param {{
 *   notchContents: () => import("electron").WebContents | undefined,
 *   getMainWindow: () => import("electron").BrowserWindow | null,
 * }} options
 */
function notchDecisionHandlers({ notchContents, getMainWindow }) {
  /** @type {import("electron").WebContents | null} */
  let listener = null;
  /** @typedef {{ correlation: NonNullable<ReturnType<typeof correlationOf>>, decision: unknown }} Heard */
  /** @type {Heard[]} */
  const unheard = [];
  /** @type {Map<string, Heard>} */
  const startsOnTheirWay = new Map();
  /** @type {WeakSet<import("electron").WebContents>} */
  const watched = new WeakSet();

  const deliver = () => {
    const main = getMainWindow();
    if (listener === null || !main || main.isDestroyed() || main.webContents !== listener) return;
    for (const heard of unheard.splice(0)) {
      listener.send(ipc.notch.onDecision.channel, heard.decision);
      if (heard.correlation.phase !== CORRELATION_PHASE.start)
        startsOnTheirWay.delete(heard.correlation.attempt);
    }
  };

  return {
    /** @param {import("electron").IpcMainInvokeEvent} event @param {unknown} decision */
    decide: (event, decision) => {
      if (event.sender !== notchContents()) return;
      const correlation = correlationOf(decision);
      if (correlation === undefined) return;
      const heard = { correlation, decision };
      if (correlation.phase === CORRELATION_PHASE.start)
        startsOnTheirWay.set(correlation.attempt, heard);
      unheard.push(heard);
      deliver();
    },
    /** @param {import("electron").IpcMainEvent} event */
    listening: (event) => {
      const page = event.sender;
      if (!watched.has(page)) {
        watched.add(page);
        const forget = () => {
          if (listener === page) listener = null;
        };
        onLeavingPage(page, forget);
        page.on("destroyed", forget);
      }
      if (listener !== page) {
        const queued = new Set(unheard);
        unheard.unshift(...[...startsOnTheirWay.values()].filter((start) => !queued.has(start)));
      }
      listener = page;
      deliver();
    }
  };
}

module.exports = { notchDecisionHandlers };
