const DEFAULT_WINDOW_MS = 16;

/**
 * @template E
 * @typedef {{ push(event: E): void, flush(): void, readonly size: number }} EventBatch
 */

/**
 * @template E
 * @param {{ send: (events: E[]) => void }} options
 * @returns {EventBatch<E>}
 */
function coalesceOncePerFrame({ send }) {
  /** @type {E[]} */
  let pending = [];
  /** @type {NodeJS.Immediate | null} */
  let immediateHandle = null;
  /** @type {NodeJS.Timeout | null} */
  let timeoutHandle = null;
  let lastSentAt = 0;

  function flush() {
    if (immediateHandle !== null) clearImmediate(immediateHandle);
    if (timeoutHandle !== null) clearTimeout(timeoutHandle);
    immediateHandle = null;
    timeoutHandle = null;
    if (pending.length === 0) return;
    const events = pending;
    pending = [];
    lastSentAt = Date.now();
    send(events);
  }

  /** @param {E} event */
  function push(event) {
    pending.push(event);
    if (immediateHandle !== null || timeoutHandle !== null) return;
    const sinceLastSend = Date.now() - lastSentAt;
    if (sinceLastSend >= DEFAULT_WINDOW_MS) {
      immediateHandle = setImmediate(flush);
      return;
    }
    timeoutHandle = setTimeout(flush, DEFAULT_WINDOW_MS - sinceLastSend);
  }

  return {
    push,
    flush,
    get size() {
      return pending.length;
    }
  };
}

module.exports = { coalesceOncePerFrame };
