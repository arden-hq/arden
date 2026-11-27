import type { AppUpdater } from "electron-updater";
import { URL_PROTOCOL } from "./http-values.cjs";
import { RELEASE_CHANNEL } from "./release-channel-values.cjs";
import { releaseChannel, releaseFeedUrl } from "./release-channel.cjs";
import { updateNotesFrom, type UpdateNotes } from "./release-notes.cjs";
import { errorText } from "./unknown.cjs";

export const UPDATE_STATE_KIND = {
  idle: "idle",
  checking: "checking",
  available: "available",
  downloading: "downloading",
  ready: "ready",
  restarting: "restarting",
  current: "current",
  error: "error"
} as const;
type UpdateStateKind = (typeof UPDATE_STATE_KIND)[keyof typeof UPDATE_STATE_KIND];

export const UPDATE_ANNOUNCEMENT_KIND = {
  current: "current",
  ready: "ready",
  failed: "failed"
} as const;
type UpdateAnnouncementKind =
  (typeof UPDATE_ANNOUNCEMENT_KIND)[keyof typeof UPDATE_ANNOUNCEMENT_KIND];

export type UpdateState = Readonly<
  | { kind: "idle" }
  | { kind: "checking"; manual: boolean }
  | { kind: "available" | "ready"; version: string; followed: boolean; notes?: UpdateNotes }
  | { kind: "restarting"; version: string; runs: number }
  | {
      kind: "downloading";
      version: string;
      percent: number;
      followed: boolean;
      notes?: UpdateNotes;
    }
  | { kind: "current"; version: string }
  | { kind: "error"; detail: string; reason: string; manual: boolean }
>;

export type UpdateAnnouncement = Readonly<
  { kind: "current" | "ready"; version: string } | { kind: "failed"; reason: string }
>;

export type Updater = Pick<
  AppUpdater,
  | "autoDownload"
  | "autoInstallOnAppQuit"
  | "autoRunAppAfterInstall"
  | "allowPrerelease"
  | "allowDowngrade"
  | "channel"
  | "setFeedURL"
  | "on"
  | "removeListener"
  | "checkForUpdates"
  | "quitAndInstall"
>;

interface UpdateInfo {
  version: string;
  releaseNotes?: unknown;
  releaseDate?: unknown;
}

const DEFAULT_CHECK_DELAY_MS = 15_000;
const DEFAULT_REPORT_TIMEOUT_MS = 2 * 60 * 1_000;
const DEFAULT_CHECK_INTERVAL_MS = 60 * 60 * 1_000;
const FRONT_CHECK_AFTER_MS = 30 * 60 * 1_000;
const DEFAULT_INSTALL_TIMEOUT_MS = 60_000;
const DEFAULT_CURRENT_MS = 4_000;
const CHECK_TRIGGER = { launch: "launch", interval: "interval", front: "front" } as const;
type CheckTrigger = (typeof CHECK_TRIGGER)[keyof typeof CHECK_TRIGGER];
const FEED_ALLOW = { on: "1" } as const;
type FeedAllow = (typeof FEED_ALLOW)[keyof typeof FEED_ALLOW];

function isFeedAllowed(value: string | undefined): value is FeedAllow {
  return value === FEED_ALLOW.on;
}

function shouldCheck({
  trigger,
  automatic,
  lastCheckAt,
  now,
  inFlight
}: {
  trigger: CheckTrigger;
  automatic: boolean | undefined;
  lastCheckAt: number | undefined;
  now: number;
  inFlight: boolean;
}): boolean {
  if (automatic !== true || inFlight) return false;
  if (trigger !== CHECK_TRIGGER.front) return true;
  return lastCheckAt !== undefined && now - lastCheckAt >= FRONT_CHECK_AFTER_MS;
}

function notesOf(info: UpdateInfo, fallback?: UpdateNotes): { notes?: UpdateNotes } {
  const notes = updateNotesFrom(info) ?? fallback;
  return notes === undefined ? {} : { notes };
}

export interface AutoUpdaterController {
  readonly getState: () => UpdateState;
  readonly check: (request?: { manual?: boolean }) => Promise<void>;
  readonly follow: () => void;
  readonly start: () => void;
  readonly cameToFront: () => void;
  readonly setAutomatic: (next: boolean) => void;
  readonly installReady: () => Promise<boolean>;
  readonly installOnQuit: () => boolean;
  readonly dispose: () => void;
}

export function createAutoUpdater({
  updater,
  version,
  feedUrl,
  activeRuns,
  install,
  quit,
  publish = () => {},
  announce = () => {}
}: {
  updater: Updater;
  version: string;
  feedUrl?: string;
  activeRuns: () => Promise<number | undefined>;
  install: (complete: () => void) => Promise<void>;
  quit: () => void;
  publish?: (state: UpdateState) => void;
  announce?: (announcement: UpdateAnnouncement) => void;
}): AutoUpdaterController {
  let state: UpdateState = Object.freeze({ kind: "idle" });
  let initialTimer: NodeJS.Timeout | null = null;
  let repeatingTimer: NodeJS.Timeout | null = null;
  let currentTimer: NodeJS.Timeout | null = null;
  let followed = false;
  let lastCheckAt: number | undefined;
  let pending = 0;
  let automatic: boolean | undefined;
  let reportTimer: NodeJS.Timeout | null = null;
  let launchDue = false;

  const emit = (next: UpdateState): void => {
    if (currentTimer !== null) clearTimeout(currentTimer);
    currentTimer = null;
    state = Object.freeze(next);
    publish(state);
  };
  const settle = (announcement: UpdateAnnouncement): void => {
    if (!followed) return;
    followed = false;
    announce(announcement);
  };
  const listeners = {
    checking: () => emit({ kind: "checking", manual: followed }),
    available: (info: UpdateInfo) =>
      emit({ kind: "available", version: info.version, followed, ...notesOf(info) }),
    progress: (progress: { percent: number }) => {
      if (
        state.kind !== UPDATE_STATE_KIND.available &&
        state.kind !== UPDATE_STATE_KIND.downloading
      )
        return;
      const percent = Math.max(0, Math.min(100, Math.floor(progress.percent)));
      if (state.kind === UPDATE_STATE_KIND.downloading && state.percent === percent) return;
      emit({
        kind: "downloading",
        version: state.version,
        percent,
        followed,
        ...(state.notes === undefined ? {} : { notes: state.notes })
      });
    },
    unavailable: () => {
      if (!followed) {
        emit({ kind: "idle" });
        return;
      }
      settle({ kind: "current", version });
      emit({ kind: "current", version });
      currentTimer = setTimeout(() => {
        currentTimer = null;
        if (state.kind === UPDATE_STATE_KIND.current) emit({ kind: "idle" });
      }, DEFAULT_CURRENT_MS);
      currentTimer.unref?.();
    },
    downloaded: (info: UpdateInfo) => {
      const previous =
        state.kind === UPDATE_STATE_KIND.available || state.kind === UPDATE_STATE_KIND.downloading
          ? state.notes
          : undefined;
      emit({ kind: "ready", version: info.version, followed, ...notesOf(info, previous) });
      settle({ kind: "ready", version: info.version });
    },
    error: (error: unknown) => {
      const detail = errorText(error);
      const reason = plainReason(detail);
      const manual = followed;
      settle({ kind: "failed", reason });
      emit({ kind: "error", detail, reason, manual });
    }
  };

  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = false;
  const channel = releaseChannel(version);
  if (channel === undefined) throw new Error(`Arden ${version} is not a release version`);
  updater.channel = channel;
  updater.allowDowngrade = false;
  updater.allowPrerelease = channel === RELEASE_CHANNEL.beta;
  updater.setFeedURL({ provider: "generic", url: feedUrl ?? releaseFeedUrl(channel), channel });
  updater.on("checking-for-update", listeners.checking);
  updater.on("update-available", listeners.available);
  updater.on("download-progress", listeners.progress);
  updater.on("update-not-available", listeners.unavailable);
  updater.on("update-downloaded", listeners.downloaded);
  updater.on("error", listeners.error);

  const follow = (): void => {
    if (state.kind !== UPDATE_STATE_KIND.available && state.kind !== UPDATE_STATE_KIND.downloading)
      return;
    followed = true;
    if (!state.followed) emit({ ...state, followed: true });
  };

  const check = async ({ manual = false }: { manual?: boolean } = {}): Promise<void> => {
    switch (state.kind) {
      case UPDATE_STATE_KIND.available:
      case UPDATE_STATE_KIND.downloading:
        if (manual) follow();
        return;
      case UPDATE_STATE_KIND.ready:
        if (manual) announce({ kind: "ready", version: state.version });
        return;
      case UPDATE_STATE_KIND.restarting:
        return;
      case UPDATE_STATE_KIND.checking:
        if (!manual) return;
        followed = true;
        emit({ kind: "checking", manual: true });
        break;
      case UPDATE_STATE_KIND.idle:
      case UPDATE_STATE_KIND.current:
      case UPDATE_STATE_KIND.error:
        if (manual) followed = true;
    }
    lastCheckAt = Date.now();
    pending += 1;
    try {
      await updater.checkForUpdates();
    } catch (error) {
      listeners.error(error);
    } finally {
      pending -= 1;
    }
  };

  const launchWhenKnown = (): void => {
    if (!launchDue || automatic === undefined) return;
    launchDue = false;
    checkInBackground(CHECK_TRIGGER.launch);
  };

  const checkInBackground = (trigger: CheckTrigger): void => {
    if (!shouldCheck({ trigger, automatic, lastCheckAt, now: Date.now(), inFlight: pending > 0 }))
      return;
    void check();
  };

  const start = (): void => {
    if (initialTimer !== null || repeatingTimer !== null) return;
    initialTimer = setTimeout(() => {
      initialTimer = null;
      launchDue = true;
      launchWhenKnown();
    }, DEFAULT_CHECK_DELAY_MS);
    initialTimer.unref?.();
    if (automatic === undefined) {
      reportTimer = setTimeout(() => {
        reportTimer = null;
        if (automatic === undefined) setAutomatic(true);
      }, DEFAULT_REPORT_TIMEOUT_MS);
      reportTimer.unref?.();
    }
    repeatingTimer = setInterval(
      () => checkInBackground(CHECK_TRIGGER.interval),
      DEFAULT_CHECK_INTERVAL_MS
    );
    repeatingTimer.unref?.();
  };

  const cameToFront = (): void => checkInBackground(CHECK_TRIGGER.front);

  const setAutomatic = (next: boolean): void => {
    automatic = next;
    if (reportTimer !== null) clearTimeout(reportTimer);
    reportTimer = null;
    launchWhenKnown();
  };

  const apply = ({ relaunch }: { relaunch: boolean }): void => {
    updater.autoRunAppAfterInstall = relaunch;
    const fallback = setTimeout(quit, DEFAULT_INSTALL_TIMEOUT_MS);
    updater.on("error", () => {
      clearTimeout(fallback);
      quit();
    });
    updater.quitAndInstall(false, relaunch);
  };

  const installReady = async (): Promise<boolean> => {
    if (state.kind !== UPDATE_STATE_KIND.ready) return false;
    const { version: targetVersion } = state;
    const runs = await activeRuns().catch(() => undefined);
    if (state.kind !== UPDATE_STATE_KIND.ready) return false;
    emit({ kind: "restarting", version: targetVersion, runs: runs ?? 0 });
    await install(() => apply({ relaunch: true }));
    return true;
  };

  const installOnQuit = (): boolean => {
    if (state.kind !== UPDATE_STATE_KIND.ready && state.kind !== UPDATE_STATE_KIND.restarting)
      return false;
    apply({ relaunch: state.kind === UPDATE_STATE_KIND.restarting });
    return true;
  };

  const dispose = (): void => {
    if (initialTimer !== null) clearTimeout(initialTimer);
    if (reportTimer !== null) clearTimeout(reportTimer);
    reportTimer = null;
    if (repeatingTimer !== null) clearInterval(repeatingTimer);
    if (currentTimer !== null) clearTimeout(currentTimer);
    initialTimer = null;
    repeatingTimer = null;
    currentTimer = null;
    updater.removeListener("checking-for-update", listeners.checking);
    updater.removeListener("update-available", listeners.available);
    updater.removeListener("download-progress", listeners.progress);
    updater.removeListener("update-not-available", listeners.unavailable);
    updater.removeListener("update-downloaded", listeners.downloaded);
    updater.removeListener("error", listeners.error);
  };

  return {
    getState: () => state,
    check,
    follow,
    start,
    cameToFront,
    setAutomatic,
    installReady,
    installOnQuit,
    dispose
  };
}

function plainReason(detail: string): string {
  if (/ENOTFOUND|ENETUNREACH|EAI_AGAIN|INTERNET_DISCONNECTED|NAME_NOT_RESOLVED/i.test(detail))
    return "Arden couldn’t reach the update server. Check your internet connection and try again.";
  if (/ETIMEDOUT|ESOCKETTIMEDOUT|TIMED_OUT/i.test(detail))
    return "The update server took too long to answer. Try again in a moment.";
  if (/signature|code sign/i.test(detail))
    return "The update couldn’t be verified, so it wasn’t installed.";
  return "The update server didn’t answer as expected. Try again later.";
}

export function localUpdateFeed({
  env,
  packaged
}: {
  env: Record<string, string | undefined>;
  packaged: boolean;
}): string | undefined {
  const value = env.ARDEN_UPDATE_FEED?.trim();
  if (!value) return undefined;
  if (packaged && !isFeedAllowed(env.ARDEN_UPDATE_FEED_ALLOW)) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === URL_PROTOCOL.http || url.protocol === URL_PROTOCOL.https
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}
