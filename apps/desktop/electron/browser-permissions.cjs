const { TAB_OWNER } = require("./browser-tab-values.cjs");
const { isSecureServerUrl, listWords, writeAtomicSync } = require("./vendor/std.cjs");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { BrowserToolHostError } = require("./browser-tool-errors.cjs");
const { fieldOf, isOneOf, isRecord } = require("./unknown.cjs");
const { parseJsonText } = require("./api-response.cjs");
const { ELECTRON_PERMISSION, MEDIA_TYPE } = require("./permission-values.cjs");

const SITE_PERMISSION = Object.freeze({
  camera: "camera",
  microphone: "microphone",
  location: "location"
});
const PERMISSION_ANSWER = Object.freeze({ once: "once", always: "always", deny: "deny" });
const PERMISSION_VERDICT = Object.freeze({ allow: "allow", deny: "deny", ask: "ask" });

/** @typedef {(typeof SITE_PERMISSION)[keyof typeof SITE_PERMISSION]} SitePermission */
/** @typedef {(typeof PERMISSION_ANSWER)[keyof typeof PERMISSION_ANSWER]} PermissionAnswer */
/**
 * @typedef {{
 *   id: string,
 *   origin: string,
 *   permissions: SitePermission[],
 *   respond: ((granted: boolean) => void) | null,
 *   timer: ReturnType<typeof setTimeout> | null,
 * }} PermissionRequest
 */
/**
 * @typedef {{
 *   guest: import("electron").WebContents | null,
 *   profileId: string,
 *   permissionRequest: PermissionRequest | null,
 *   onceGrant: { origin: string, permissions: Set<SitePermission> } | null,
 * }} PermissionTab
 */

const SITE_PERMISSIONS = new Set(Object.values(SITE_PERMISSION));
/**
 * @type {ReadonlySet<SitePermission>}
 */
const ASKABLE = new Set([SITE_PERMISSION.location]);
const PERMISSION_ANSWERS = new Set(Object.values(PERMISSION_ANSWER));
const PERMISSION_REF = /^permission-[a-f0-9]{1,64}$/;
const TAB_REF = /^[A-Za-z0-9_-]{1,128}$/;
const PERMISSION_REQUEST_TIMEOUT_MS = 5 * 60_000;
const MAX_RESULT_CHARS = 50_000;

/**
 * @param {string} permission
 * @param {unknown} details
 * @returns {SitePermission[] | null}
 */
function requestedSitePermissions(permission, details) {
  if (permission === ELECTRON_PERMISSION.geolocation) return [SITE_PERMISSION.location];
  if (permission !== ELECTRON_PERMISSION.media) return null;
  const types = fieldOf(details, "mediaTypes");
  const media = Array.isArray(types) ? types : [];
  /** @type {SitePermission[]} */
  const asked = [];
  if (media.includes(MEDIA_TYPE.video)) asked.push(SITE_PERMISSION.camera);
  if (media.includes(MEDIA_TYPE.audio)) asked.push(SITE_PERMISSION.microphone);
  return asked.length > 0 ? asked : null;
}

/**
 * @param {string} permission
 * @param {unknown} details
 * @returns {SitePermission | null}
 */
function checkedSitePermission(permission, details) {
  if (permission === ELECTRON_PERMISSION.geolocation) return SITE_PERMISSION.location;
  if (permission !== ELECTRON_PERMISSION.media) return null;
  const type = fieldOf(details, "mediaType");
  if (type === MEDIA_TYPE.video) return SITE_PERMISSION.camera;
  if (type === MEDIA_TYPE.audio) return SITE_PERMISSION.microphone;
  return null;
}

/** @param {string} ownership @returns {boolean} */
function isAgentOwned(ownership) {
  return ownership === TAB_OWNER.agent;
}

/** @param {string | null | undefined} value @returns {URL | null} */
function parseUrl(value) {
  if (!value) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/**
 * @param {string | null | undefined} pageUrl
 * @param {string | null | undefined} requestingUrl
 * @returns {string | null}
 */
function requestOrigin(pageUrl, requestingUrl) {
  const page = parseUrl(pageUrl);
  if (!page || !isSecureServerUrl(page.origin)) return null;
  const requesting = requestingUrl ? parseUrl(requestingUrl) : page;
  return requesting && requesting.origin === page.origin ? page.origin : null;
}

/**
 * @param {{
 *   managed: boolean,
 *   origin: string | null,
 *   requested: readonly SitePermission[] | null,
 *   granted: ReadonlySet<SitePermission>,
 * }} input
 * @returns {(typeof PERMISSION_VERDICT)[keyof typeof PERMISSION_VERDICT]}
 */
function sitePermissionVerdict({ managed, origin, requested, granted }) {
  if (!managed || origin === null || requested === null || requested.length === 0)
    return PERMISSION_VERDICT.deny;
  if (!requested.every((permission) => ASKABLE.has(permission))) return PERMISSION_VERDICT.deny;
  return requested.every((permission) => granted.has(permission))
    ? PERMISSION_VERDICT.allow
    : PERMISSION_VERDICT.ask;
}

/** @param {unknown} value @returns {SitePermission[]} */
function sitePermissionList(value) {
  if (!Array.isArray(value)) return [];
  /** @type {SitePermission[]} */
  const list = [];
  for (const item of value) {
    if (isOneOf(SITE_PERMISSIONS, item) && !list.includes(item)) list.push(item);
  }
  return list;
}

/** @param {string} file @returns {Map<string, Map<string, SitePermission[]>>} */
function readGrants(file) {
  /** @type {Map<string, Map<string, SitePermission[]>>} */
  const profiles = new Map();
  /** @type {unknown} */
  let value;
  try {
    value = parseJsonText(fs.readFileSync(file, "utf8"));
  } catch {
    return profiles;
  }
  const stored = fieldOf(value, "profiles");
  if (!isRecord(stored)) return profiles;
  for (const [profileId, origins] of Object.entries(stored)) {
    if (!isRecord(origins)) continue;
    /** @type {Map<string, SitePermission[]>} */
    const byOrigin = new Map();
    for (const [origin, permissions] of Object.entries(origins)) {
      const list = sitePermissionList(permissions);
      if (requestOrigin(origin, null) === origin && list.length > 0) byOrigin.set(origin, list);
    }
    if (byOrigin.size > 0) profiles.set(profileId, byOrigin);
  }
  return profiles;
}

/**
 * @param {{ file?: string }} [options] without a file (tests) nothing is saved
 */
function createSiteGrants({ file } = {}) {
  const profiles = file ? readGrants(file) : new Map();
  const save = () => {
    if (!file) return;
    /** @type {Record<string, Record<string, SitePermission[]>>} */
    const value = {};
    for (const [profileId, origins] of profiles) value[profileId] = Object.fromEntries(origins);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      writeAtomicSync(file, JSON.stringify({ profiles: value }));
    } catch {}
  };
  return {
    /** @param {string} profileId @param {string} origin @returns {Set<SitePermission>} */
    granted(profileId, origin) {
      return new Set(profiles.get(profileId)?.get(origin) ?? []);
    },
    /** @param {string} profileId @param {string} origin @param {readonly SitePermission[]} permissions */
    remember(profileId, origin, permissions) {
      const origins = profiles.get(profileId) ?? new Map();
      origins.set(origin, sitePermissionList([...(origins.get(origin) ?? []), ...permissions]));
      profiles.set(profileId, origins);
      save();
    },
    /** @param {string} profileId */
    forgetProfile(profileId) {
      if (profiles.delete(profileId)) save();
    }
  };
}

/**
 * @template {PermissionTab} T
 * @param {ReadonlyMap<string, T>} tabs the manager's live tabs
 * @param {() => void} emit tells the renderer the tabs changed
 * @param {ReturnType<typeof createSiteGrants>} [grants] without one (tests) nothing is saved
 */
function createPermissionSpace(tabs, emit, grants = createSiteGrants()) {
  /** @param {import("electron").WebContents | null | undefined} contents */
  const tabFor = (contents) =>
    contents ? [...tabs.values()].find((tab) => tab.guest === contents) : undefined;
  /** @param {T} tab @param {string} origin */
  const grantedIn = (tab, origin) => {
    const granted = grants.granted(tab.profileId, origin);
    if (tab.onceGrant?.origin === origin) {
      for (const permission of tab.onceGrant.permissions) granted.add(permission);
    }
    return granted;
  };
  /** @param {T} tab */
  const end = (tab) => {
    const request = tab.permissionRequest;
    if (!request) return;
    if (request.timer) clearTimeout(request.timer);
    tab.permissionRequest = null;
    request.respond?.(false);
  };
  return {
    /**
     * @param {import("electron").WebContents | null} contents
     * @param {string} permission @param {string} requestingOrigin @param {unknown} details
     * @returns {boolean | undefined}
     */
    check(contents, permission, requestingOrigin, details) {
      const site = checkedSitePermission(permission, details);
      if (site === null) return undefined;
      if (!ASKABLE.has(site)) return false;
      const tab = tabFor(contents);
      const origin = tab ? requestOrigin(contents?.getURL(), requestingOrigin) : null;
      return tab !== undefined && origin !== null && grantedIn(tab, origin).has(site);
    },
    /**
     * @param {import("electron").WebContents | null} contents
     * @param {string} permission @param {unknown} details
     * @param {(granted: boolean) => void} callback
     */
    request(contents, permission, details, callback) {
      const requested = requestedSitePermissions(permission, details);
      if (requested === null && permission !== ELECTRON_PERMISSION.media) return false;
      const tab = tabFor(contents);
      const requestingUrl = fieldOf(details, "requestingUrl");
      const origin = tab
        ? requestOrigin(
            contents?.getURL(),
            typeof requestingUrl === "string" ? requestingUrl : null
          )
        : null;
      const verdict = sitePermissionVerdict({
        managed: tab !== undefined,
        origin,
        requested,
        granted: tab && origin ? grantedIn(tab, origin) : new Set()
      });
      if (
        verdict !== PERMISSION_VERDICT.ask ||
        !tab ||
        !origin ||
        !requested ||
        tab.permissionRequest?.respond
      ) {
        callback(verdict === PERMISSION_VERDICT.allow);
        return true;
      }
      end(tab);
      /** @type {PermissionRequest} */
      const request = {
        id: `permission-${crypto.randomBytes(6).toString("hex")}`,
        origin,
        permissions: requested,
        respond: callback,
        timer: null
      };
      request.timer = setTimeout(() => {
        request.timer = null;
        request.respond?.(false);
        request.respond = null;
        emit();
      }, PERMISSION_REQUEST_TIMEOUT_MS);
      request.timer.unref?.();
      tab.permissionRequest = request;
      emit();
      return true;
    },
    /**
     * @param {T} tab
     * @param {{ requestRef: unknown, origin: unknown, permissions: unknown, answer: unknown }} input
     */
    answer(tab, { requestRef, origin, permissions, answer }) {
      const request = tab.permissionRequest;
      const asked = sitePermissionList(permissions);
      if (
        !isOneOf(PERMISSION_ANSWERS, answer) ||
        !request ||
        request.id !== requestRef ||
        request.origin !== origin ||
        asked.length !== request.permissions.length ||
        !request.permissions.every((permission) => asked.includes(permission))
      ) {
        throw new Error("This permission request is no longer open");
      }
      if (request.timer) clearTimeout(request.timer);
      tab.permissionRequest = null;
      if (answer === PERMISSION_ANSWER.always)
        grants.remember(tab.profileId, request.origin, request.permissions);
      if (answer === PERMISSION_ANSWER.once) {
        const kept =
          tab.onceGrant?.origin === request.origin ? tab.onceGrant.permissions : new Set();
        for (const permission of request.permissions) kept.add(permission);
        tab.onceGrant = { origin: request.origin, permissions: kept };
      }
      const delivered = request.respond !== null;
      request.respond?.(answer !== PERMISSION_ANSWER.deny);
      emit();
      return { answer, origin: request.origin, permissions: [...request.permissions], delivered };
    },
    /**
     * @param {T} tab @param {unknown} url
     */
    pageChanged(tab, url) {
      const origin = typeof url === "string" ? requestOrigin(url, null) : null;
      if (tab.onceGrant && tab.onceGrant.origin !== origin) tab.onceGrant = null;
      if (!tab.permissionRequest) return;
      end(tab);
      emit();
    },
    end,
    /** @param {string} profileId */
    forget: (profileId) => grants.forgetProfile(profileId)
  };
}

/**
 * @param {PermissionRequest | null} request
 */
function permissionView(request) {
  if (!request) return null;
  return {
    request_ref: request.id,
    origin: request.origin,
    permissions: [...request.permissions],
    waiting: request.respond !== null
  };
}

/**
 * @param {Record<string, unknown>} input
 */
function parsePermissionOperation(input) {
  const permissions = sitePermissionList(input.permissions);
  const { tabRef, requestRef, origin, answer } = input;
  if (
    typeof tabRef !== "string" ||
    !TAB_REF.test(tabRef) ||
    typeof requestRef !== "string" ||
    !PERMISSION_REF.test(requestRef) ||
    typeof origin !== "string" ||
    requestOrigin(origin, null) !== origin ||
    permissions.length === 0 ||
    !isOneOf(PERMISSION_ANSWERS, answer)
  ) {
    throw new BrowserToolHostError("invalid_browser_request", "Invalid permission answer");
  }
  return {
    type: /** @type {const} */ ("permission"),
    tabRef,
    requestRef,
    origin,
    permissions,
    answer
  };
}

/**
 * @template {PermissionTab & { sessionId: string | null, ownership: string }} T
 * @param {{ requireTab(tabRef: string): T, hasSessionTab(sessionId: string, tabRef: string): boolean, permissions: Pick<ReturnType<typeof createPermissionSpace<T>>, "answer"> }} manager
 * @param {{ sessionId: string, operation: ReturnType<typeof parsePermissionOperation> }} request
 */
function answerForAgent(manager, { sessionId, operation }) {
  /** @type {ReturnType<ReturnType<typeof createPermissionSpace>["answer"]>} */
  let answered;
  try {
    const tab = manager.requireTab(operation.tabRef);
    if (!manager.hasSessionTab(sessionId, operation.tabRef) || !isAgentOwned(tab.ownership))
      throw new Error("not this agent's");
    answered = manager.permissions.answer(tab, operation);
  } catch {
    throw new BrowserToolHostError(
      "browser_grant_mismatch",
      "This permission request is no longer open. The page asks again when it needs it."
    );
  }
  const words = listWords(answered.permissions);
  const result =
    answered.answer === PERMISSION_ANSWER.deny
      ? `Denied ${words} for ${answered.origin}.`
      : `Allowed ${words} for ${answered.origin}${answered.answer === PERMISSION_ANSWER.always ? " from now on" : " in this tab"}.${
          answered.delivered
            ? ""
            : " The page had stopped waiting, so do the step that asks again (for example, press its join or locate button)."
        }`;
  return {
    result: `${result}\nTab: ${operation.tabRef}`,
    preview: answered.answer === PERMISSION_ANSWER.deny ? `Denied ${words}` : `Allowed ${words}`,
    data: { tab_ref: operation.tabRef, ...answered }
  };
}

/**
 * @template {{ result: string, data?: Record<string, unknown> }} T
 * @param {T} output
 * @param {ReadonlyArray<{ tab_ref: string, ownership: string, permission_request: ReturnType<typeof permissionView> }>} tabs
 * @returns {T}
 */
function withPermissionRequests(output, tabs) {
  const asks = tabs.flatMap((tab) =>
    isAgentOwned(tab.ownership) && tab.permission_request
      ? [{ tab_ref: tab.tab_ref, ...tab.permission_request }]
      : []
  );
  if (asks.length === 0) return output;
  const minutes = Math.round(PERMISSION_REQUEST_TIMEOUT_MS / 60_000);
  const note = asks
    .map((ask) =>
      [
        `Permission request: ${ask.origin} asks to use the ${listWords(ask.permissions)}.`,
        `Tab: ${ask.tab_ref}. Request: ${ask.request_ref}.`,
        ask.waiting
          ? `The page waits for an answer. If the task needs it, call browser_permission with this tab, request, origin and permissions to ask the user; otherwise leave it and it is denied after ${minutes} minutes.`
          : "The page stopped waiting. browser_permission can still ask the user, and the page gets the answer when it asks again."
      ].join(" ")
    )
    .join("\n");
  const room = Math.max(0, MAX_RESULT_CHARS - note.length - 2);
  return {
    ...output,
    result: `${output.result.slice(0, room)}\n\n${note}`,
    data: { ...output.data, permission_requests: asks }
  };
}

module.exports = {
  answerForAgent,
  createPermissionSpace,
  createSiteGrants,
  parsePermissionOperation,
  permissionView,
  withPermissionRequests
};
