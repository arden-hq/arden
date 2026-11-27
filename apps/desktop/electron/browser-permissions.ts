import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { WebContents } from "electron";
import { parseJsonText } from "./api-response.cjs";
import { TAB_OWNER } from "./browser-tab-values.cjs";
import { BrowserToolHostError } from "./browser-tool-errors.cjs";
import { ELECTRON_PERMISSION, MEDIA_TYPE } from "./permission-values.cjs";
import { fieldOf, isOneOf, isRecord } from "./unknown.cjs";
import { isSecureServerUrl, listWords, writeAtomicSync } from "./vendor/std.cjs";

const SITE_PERMISSION = {
  camera: "camera",
  microphone: "microphone",
  location: "location"
} as const;
type SitePermission = (typeof SITE_PERMISSION)[keyof typeof SITE_PERMISSION];

const PERMISSION_ANSWER = { once: "once", always: "always", deny: "deny" } as const;
type PermissionAnswer = (typeof PERMISSION_ANSWER)[keyof typeof PERMISSION_ANSWER];

const PERMISSION_VERDICT = { allow: "allow", deny: "deny", ask: "ask" } as const;
type PermissionVerdict = (typeof PERMISSION_VERDICT)[keyof typeof PERMISSION_VERDICT];

export interface PermissionRequest {
  readonly id: string;
  readonly origin: string;
  readonly permissions: SitePermission[];
  respond: ((granted: boolean) => void) | null;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface PermissionTab {
  guest: WebContents | null;
  profileId: string;
  permissionRequest: PermissionRequest | null;
  onceGrant: { origin: string; permissions: Set<SitePermission> } | null;
}

export interface PermissionView {
  readonly request_ref: string;
  readonly origin: string;
  readonly permissions: SitePermission[];
  readonly waiting: boolean;
}

export interface PermissionOperation {
  readonly type: "permission";
  readonly tabRef: string;
  readonly requestRef: string;
  readonly origin: string;
  readonly permissions: SitePermission[];
  readonly answer: PermissionAnswer;
}

const SITE_PERMISSIONS: ReadonlySet<SitePermission> = new Set(Object.values(SITE_PERMISSION));
const ASKABLE: ReadonlySet<SitePermission> = new Set([SITE_PERMISSION.location]);
const PERMISSION_ANSWERS: ReadonlySet<PermissionAnswer> = new Set(Object.values(PERMISSION_ANSWER));
const PERMISSION_REF = /^permission-[a-f0-9]{1,64}$/;
const TAB_REF = /^[A-Za-z0-9_-]{1,128}$/;
const PERMISSION_REQUEST_TIMEOUT_MS = 5 * 60_000;
const MAX_RESULT_CHARS = 50_000;

function requestedSitePermissions(permission: string, details: unknown): SitePermission[] | null {
  if (permission === ELECTRON_PERMISSION.geolocation) return [SITE_PERMISSION.location];
  if (permission !== ELECTRON_PERMISSION.media) return null;
  const types = fieldOf(details, "mediaTypes");
  const media = Array.isArray(types) ? types : [];
  const asked: SitePermission[] = [];
  if (media.includes(MEDIA_TYPE.video)) asked.push(SITE_PERMISSION.camera);
  if (media.includes(MEDIA_TYPE.audio)) asked.push(SITE_PERMISSION.microphone);
  return asked.length > 0 ? asked : null;
}

function checkedSitePermission(permission: string, details: unknown): SitePermission | null {
  if (permission === ELECTRON_PERMISSION.geolocation) return SITE_PERMISSION.location;
  if (permission !== ELECTRON_PERMISSION.media) return null;
  const type = fieldOf(details, "mediaType");
  if (type === MEDIA_TYPE.video) return SITE_PERMISSION.camera;
  if (type === MEDIA_TYPE.audio) return SITE_PERMISSION.microphone;
  return null;
}

function isAgentOwned(ownership: string): boolean {
  return ownership === TAB_OWNER.agent;
}

function parseUrl(value: string | null | undefined): URL | null {
  if (!value) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function requestOrigin(
  pageUrl: string | null | undefined,
  requestingUrl: string | null | undefined
): string | null {
  const page = parseUrl(pageUrl);
  if (!page || !isSecureServerUrl(page.origin)) return null;
  const requesting = requestingUrl ? parseUrl(requestingUrl) : page;
  return requesting && requesting.origin === page.origin ? page.origin : null;
}

function sitePermissionVerdict({
  managed,
  origin,
  requested,
  granted
}: {
  managed: boolean;
  origin: string | null;
  requested: readonly SitePermission[] | null;
  granted: ReadonlySet<SitePermission>;
}): PermissionVerdict {
  if (!managed || origin === null || requested === null || requested.length === 0)
    return PERMISSION_VERDICT.deny;
  if (!requested.every((permission) => ASKABLE.has(permission))) return PERMISSION_VERDICT.deny;
  return requested.every((permission) => granted.has(permission))
    ? PERMISSION_VERDICT.allow
    : PERMISSION_VERDICT.ask;
}

function sitePermissionList(value: unknown): SitePermission[] {
  if (!Array.isArray(value)) return [];
  const list: SitePermission[] = [];
  for (const item of value) {
    if (isOneOf(SITE_PERMISSIONS, item) && !list.includes(item)) list.push(item);
  }
  return list;
}

function readGrants(file: string): Map<string, Map<string, SitePermission[]>> {
  const profiles = new Map<string, Map<string, SitePermission[]>>();
  let value: unknown;
  try {
    value = parseJsonText(fs.readFileSync(file, "utf8"));
  } catch {
    return profiles;
  }
  const stored = fieldOf(value, "profiles");
  if (!isRecord(stored)) return profiles;
  for (const [profileId, origins] of Object.entries(stored)) {
    if (!isRecord(origins)) continue;
    const byOrigin = new Map<string, SitePermission[]>();
    for (const [origin, permissions] of Object.entries(origins)) {
      const list = sitePermissionList(permissions);
      if (requestOrigin(origin, null) === origin && list.length > 0) byOrigin.set(origin, list);
    }
    if (byOrigin.size > 0) profiles.set(profileId, byOrigin);
  }
  return profiles;
}

export interface SiteGrants {
  granted(profileId: string, origin: string): Set<SitePermission>;
  remember(profileId: string, origin: string, permissions: readonly SitePermission[]): void;
  forgetProfile(profileId: string): void;
}

export function createSiteGrants({ file }: { file?: string } = {}): SiteGrants {
  const profiles = file ? readGrants(file) : new Map<string, Map<string, SitePermission[]>>();
  const save = (): void => {
    if (!file) return;
    const value: Record<string, Record<string, SitePermission[]>> = {};
    for (const [profileId, origins] of profiles) value[profileId] = Object.fromEntries(origins);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      writeAtomicSync(file, JSON.stringify({ profiles: value }));
    } catch {}
  };
  return {
    granted(profileId, origin) {
      return new Set(profiles.get(profileId)?.get(origin) ?? []);
    },
    remember(profileId, origin, permissions) {
      const origins = profiles.get(profileId) ?? new Map<string, SitePermission[]>();
      origins.set(origin, sitePermissionList([...(origins.get(origin) ?? []), ...permissions]));
      profiles.set(profileId, origins);
      save();
    },
    forgetProfile(profileId) {
      if (profiles.delete(profileId)) save();
    }
  };
}

export type PermissionAnswerResult = {
  readonly answer: PermissionAnswer;
  readonly origin: string;
  readonly permissions: SitePermission[];
  readonly delivered: boolean;
};

export interface PermissionSpace<T extends PermissionTab> {
  check(
    contents: WebContents | null,
    permission: string,
    requestingOrigin: string,
    details: unknown
  ): boolean | undefined;
  request(
    contents: WebContents | null,
    permission: string,
    details: unknown,
    callback: (granted: boolean) => void
  ): boolean;
  answer(
    tab: T,
    input: { requestRef: unknown; origin: unknown; permissions: unknown; answer: unknown }
  ): PermissionAnswerResult;
  pageChanged(tab: T, url: unknown): void;
  end(tab: T): void;
  forget(profileId: string): void;
}

export function createPermissionSpace<T extends PermissionTab>(
  tabs: ReadonlyMap<string, T>,
  emit: () => void,
  grants: SiteGrants = createSiteGrants()
): PermissionSpace<T> {
  const tabFor = (contents: WebContents | null | undefined): T | undefined =>
    contents ? [...tabs.values()].find((tab) => tab.guest === contents) : undefined;
  const grantedIn = (tab: T, origin: string): Set<SitePermission> => {
    const granted = grants.granted(tab.profileId, origin);
    if (tab.onceGrant?.origin === origin) {
      for (const permission of tab.onceGrant.permissions) granted.add(permission);
    }
    return granted;
  };
  const end = (tab: T): void => {
    const request = tab.permissionRequest;
    if (!request) return;
    if (request.timer) clearTimeout(request.timer);
    tab.permissionRequest = null;
    request.respond?.(false);
  };
  return {
    check(contents, permission, requestingOrigin, details) {
      const site = checkedSitePermission(permission, details);
      if (site === null) return undefined;
      if (!ASKABLE.has(site)) return false;
      const tab = tabFor(contents);
      const origin = tab ? requestOrigin(contents?.getURL(), requestingOrigin) : null;
      return tab !== undefined && origin !== null && grantedIn(tab, origin).has(site);
    },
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
      const request: PermissionRequest = {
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
          tab.onceGrant?.origin === request.origin
            ? tab.onceGrant.permissions
            : new Set<SitePermission>();
        for (const permission of request.permissions) kept.add(permission);
        tab.onceGrant = { origin: request.origin, permissions: kept };
      }
      const delivered = request.respond !== null;
      request.respond?.(answer !== PERMISSION_ANSWER.deny);
      emit();
      return { answer, origin: request.origin, permissions: [...request.permissions], delivered };
    },
    pageChanged(tab, url) {
      const origin = typeof url === "string" ? requestOrigin(url, null) : null;
      if (tab.onceGrant && tab.onceGrant.origin !== origin) tab.onceGrant = null;
      if (!tab.permissionRequest) return;
      end(tab);
      emit();
    },
    end,
    forget: (profileId) => grants.forgetProfile(profileId)
  };
}

export function permissionView(request: PermissionRequest | null): PermissionView | null {
  if (!request) return null;
  return {
    request_ref: request.id,
    origin: request.origin,
    permissions: [...request.permissions],
    waiting: request.respond !== null
  };
}

export function parsePermissionOperation(input: Record<string, unknown>): PermissionOperation {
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
    type: "permission",
    tabRef,
    requestRef,
    origin,
    permissions,
    answer
  };
}

export function answerForAgent<
  T extends PermissionTab & { sessionId: string | null; ownership: string }
>(
  manager: {
    requireTab(tabRef: string): T;
    hasSessionTab(sessionId: string, tabRef: string): boolean;
    permissions: Pick<PermissionSpace<T>, "answer">;
  },
  { sessionId, operation }: { sessionId: string; operation: PermissionOperation }
): {
  result: string;
  preview: string;
  data: { tab_ref: string } & PermissionAnswerResult;
} {
  let answered: PermissionAnswerResult;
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
  const suffix = answered.delivered
    ? ""
    : " The page had stopped waiting, so do the step that asks again (for example, press its join or locate button).";
  const scopeWord = answered.answer === PERMISSION_ANSWER.always ? " from now on" : " in this tab";
  const result =
    answered.answer === PERMISSION_ANSWER.deny
      ? `Denied ${words} for ${answered.origin}.`
      : `Allowed ${words} for ${answered.origin}${scopeWord}.${suffix}`;
  return {
    result: `${result}\nTab: ${operation.tabRef}`,
    preview: answered.answer === PERMISSION_ANSWER.deny ? `Denied ${words}` : `Allowed ${words}`,
    data: { tab_ref: operation.tabRef, ...answered }
  };
}

export function withPermissionRequests<
  T extends { result: string; data?: Record<string, unknown> }
>(
  output: T,
  tabs: ReadonlyArray<{
    tab_ref: string;
    ownership: string;
    permission_request: PermissionView | null;
  }>
): T {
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
