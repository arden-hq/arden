const { isRecord } = require("./unknown.cjs");
const { BrowserToolHostError } = require("./browser-tool-errors.cjs");

const BROWSER_SCOPE_KIND = Object.freeze({ home: "home", space: "space" });

/** @param {import("@arden-hq/protocol/browser-scope").BrowserScope} scope */
function scopeKey(scope) {
  return scope.kind === BROWSER_SCOPE_KIND.home
    ? BROWSER_SCOPE_KIND.home
    : `space:${scope.spaceId}`;
}

/** @param {unknown} value @returns {import("@arden-hq/protocol/browser-scope").BrowserScopeSnapshot} */
function parseScopeSnapshot(value) {
  if (
    isRecord(value) &&
    isRecord(value.scope) &&
    Array.isArray(value.sessionIds) &&
    typeof value.revision === "number" &&
    Number.isSafeInteger(value.revision) &&
    value.revision >= 0
  ) {
    const sessionIds = value.sessionIds.filter(
      /** @returns {id is string} */ (id) => typeof id === "string" && id.length > 0
    );
    if (sessionIds.length === value.sessionIds.length) {
      if (value.scope.kind === BROWSER_SCOPE_KIND.home)
        return { revision: value.revision, scope: { kind: BROWSER_SCOPE_KIND.home }, sessionIds };
      if (
        value.scope.kind === BROWSER_SCOPE_KIND.space &&
        typeof value.scope.spaceId === "string" &&
        value.scope.spaceId.length > 0
      ) {
        return {
          revision: value.revision,
          scope: { kind: BROWSER_SCOPE_KIND.space, spaceId: value.scope.spaceId },
          sessionIds
        };
      }
    }
  }
  throw new BrowserToolHostError("invalid_browser_request", "Invalid browser scope");
}

/** @param {Map<string, import("./browser-tab.cjs").BrowserTab>} tabs */
function createBrowserScopes(tabs) {
  /** @type {Map<string, import("@arden-hq/protocol/browser-scope").BrowserScope>} */
  const sessions = new Map();
  let revision = 0;
  /** @param {import("./browser-tab.cjs").BrowserTab} tab */
  const tabScope = (tab) =>
    tab.sessionId === null ? tab.directScope : sessions.get(tab.sessionId);
  /** @param {import("@arden-hq/protocol/browser-scope").BrowserScope} scope */
  const forScope = (scope) =>
    [...tabs.values()].filter((tab) => {
      const target = tabScope(tab);
      return target !== undefined && scopeKey(target) === scopeKey(scope);
    });
  /** @param {string | null} sessionId */
  const forSession = (sessionId) => {
    const scope =
      sessionId === null ? { kind: /** @type {const} */ ("home") } : sessions.get(sessionId);
    return scope
      ? forScope(scope)
      : [...tabs.values()].filter((tab) => tab.sessionId === sessionId);
  };
  /** @param {import("./browser-tab.cjs").BrowserTab} tab */
  const peers = (tab) => {
    const scope = tabScope(tab);
    return scope ? forScope(scope) : forSession(tab.sessionId);
  };
  /** @param {import("@arden-hq/protocol/browser-scope").BrowserScopeSnapshot} snapshot */
  const apply = (snapshot) => {
    if (snapshot.revision < revision) {
      throw new BrowserToolHostError(
        "stale_browser_scope",
        "Browser membership changed; retry with a fresh scope",
        { retryable: true }
      );
    }
    revision = snapshot.revision;
    const key = scopeKey(snapshot.scope);
    const members = new Set(snapshot.sessionIds);
    for (const [sessionId, scope] of sessions) {
      if (scopeKey(scope) === key && !members.has(sessionId)) sessions.delete(sessionId);
    }
    for (const sessionId of members) sessions.set(sessionId, snapshot.scope);
    const scopes = new Map([...sessions.values()].map((scope) => [scopeKey(scope), scope]));
    for (const tab of tabs.values()) {
      if (tab.sessionId === null) scopes.set(scopeKey(tab.directScope), tab.directScope);
    }
    for (const scope of scopes.values()) {
      const group = forScope(scope);
      const selected = group
        .filter((tab) => tab.selected)
        .sort((a, b) => b.lastUsedAt - a.lastUsedAt);
      const next = selected[0] ?? group[0];
      for (const tab of group) tab.selected = tab === next;
    }
  };
  /** @param {string} sessionId @param {string} tabRef */
  const hasSessionTab = (sessionId, tabRef) => {
    const tab = tabs.get(tabRef);
    if (!tab) return false;
    if (tab.sessionId === sessionId) return true;
    const scope = sessions.get(sessionId);
    const target = tabScope(tab);
    return scope !== undefined && target !== undefined && scopeKey(scope) === scopeKey(target);
  };
  return {
    apply,
    forScope,
    forSession,
    peers,
    hasSessionTab,
    scopeOfSession: (/** @type {string} */ id) => sessions.get(id)
  };
}

module.exports = { parseScopeSnapshot, createBrowserScopes };
