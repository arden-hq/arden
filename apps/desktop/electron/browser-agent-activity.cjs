const { noteBrowserUse } = require("./browser-downloads.cjs");
const { isOneOf } = require("./unknown.cjs");
const { cutText } = require("./vendor/std.cjs");
const { POINTER_TYPE, POINTER_TYPES, syncMenuShortcuts } = require("./browser-tab.cjs");
const { TAB_OWNER } = require("./browser-tab-values.cjs");

const DEFAULT_ACTION = "Working in browser";
const ACTION_LIMIT = 120;

/** @typedef {import("./browser-tab.cjs").BrowserTab} BrowserTab */

/**
 * @param {{
 *   tabs: Map<string, BrowserTab>,
 *   emit: () => void,
 *   view: InstanceType<typeof import("./browser-view-sync.cjs").BrowserViewSync>,
 *   onPointerChange: (update: { tab_ref: string, pointer: import("./browser-tab.cjs").AgentPointer }) => void,
 * }} options
 */
function createAgentActivity({ tabs, emit, view, onPointerChange }) {
  /** @type {Map<string, number>} */
  const holds = new Map();
  /** @type {Map<string, number>} */
  const useAt = new Map();

  /** @param {string | null} sessionId @param {string} [tabRef] */
  function noteUse(sessionId, tabRef) {
    noteBrowserUse(useAt, tabs, sessionId, tabRef);
  }

  /** @param {BrowserTab} tab @param {unknown} [action] */
  function acquire(tab, action = DEFAULT_ACTION) {
    const count = holds.get(tab.id) ?? 0;
    holds.set(tab.id, count + 1);
    tab.lastUsedAt = Date.now();
    tab.agentAction = cutText(String(action || DEFAULT_ACTION), ACTION_LIMIT);
    noteUse(tab.sessionId);
    if (count === 0) {
      tab.agentActive = true;
      syncMenuShortcuts(tab);
      tab.agentActivitySequence += 1;
      tab.agentActivityAt = Date.now();
      tab.guest?.setBackgroundThrottling?.(false);
      view.syncStream(tab);
    }
    emit();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      noteUse(tab.sessionId);
      tab.lastUsedAt = Date.now();
      const next = Math.max(0, (holds.get(tab.id) ?? 0) - 1);
      if (next === 0) {
        holds.delete(tab.id);
        tab.agentActive = false;
        syncMenuShortcuts(tab);
        tab.agentAction = null;
        tab.agentPointer = null;
        view.syncStream(tab);
        view.syncThrottling(tab);
        view.syncCursor();
      } else {
        holds.set(tab.id, next);
      }
      emit();
    };
  }

  /** @param {BrowserTab} tab @param {{ x?: unknown, y?: unknown, type?: unknown }} [event] */
  function reportPointer(tab, event = {}) {
    if (!tab.agentActive || tab.ownership === TAB_OWNER.user) return;
    const x = Number(event.x);
    const y = Number(event.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const type = isOneOf(POINTER_TYPES, event.type) ? event.type : POINTER_TYPE.move;
    tab.agentPointerSequence += 1;
    tab.agentPointer = { x, y, type, sequence: tab.agentPointerSequence };
    onPointerChange({ tab_ref: tab.id, pointer: { ...tab.agentPointer } });
    view.syncCursor();
  }

  return {
    useAt,
    noteUse,
    acquire,
    reportPointer,
    /** @param {string} tabRef */
    forget: (tabRef) => holds.delete(tabRef),
    clear: () => holds.clear()
  };
}

module.exports = { createAgentActivity };
