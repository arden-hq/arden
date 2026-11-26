const { errorText } = require("./unknown.cjs");
const { UPDATE_STATE_KIND } = require("./update-values.cjs");
const { releaseChannel, releaseFeedUrl } = require("./release-channel.cjs");
const { RELEASE_CHANNEL } = require("./release-channel-values.cjs");
const { URL_PROTOCOL } = require("./http-values.cjs");
const { updateNotesFrom } = require("./release-notes.cjs");

const DEFAULT_CHECK_DELAY_MS = 15_000;
const DEFAULT_REPORT_TIMEOUT_MS = 2 * 60 * 1_000;
const DEFAULT_CHECK_INTERVAL_MS = 60 * 60 * 1_000;
const FRONT_CHECK_AFTER_MS = 30 * 60 * 1_000;
const DEFAULT_INSTALL_TIMEOUT_MS = 60_000;
const DEFAULT_CURRENT_MS = 4_000;
const CHECK_TRIGGER = Object.freeze({ launch: "launch", interval: "interval", front: "front" });
const FEED_ALLOW = Object.freeze({ on: "1" });

/**
 * @typedef {Readonly<
 *   | { kind: "idle" }
 *   | { kind: "checking", manual: boolean }
 *   | { kind: "available" | "ready", version: string, followed: boolean, notes?: UpdateNotes }
 *   | { kind: "restarting", version: string, runs: number }
 *   | { kind: "downloading", version: string, percent: number, followed: boolean, notes?: UpdateNotes }
 *   | { kind: "current", version: string }
 *   | { kind: "error", detail: string, reason: string, manual: boolean }
 * >} UpdateState
 */
/** @typedef {import("./release-notes.cjs").UpdateNotes} UpdateNotes */
/**
 * @typedef {Readonly<
 *   | { kind: "current" | "ready", version: string }
 *   | { kind: "failed", reason: string }
 * >} UpdateAnnouncement
 */
/**
 * @typedef {Pick<import("electron-updater").AppUpdater,
 *   "autoDownload" | "autoInstallOnAppQuit" | "autoRunAppAfterInstall" | "allowPrerelease" | "allowDowngrade" | "channel" | "setFeedURL" | "on" | "removeListener"
 *   | "checkForUpdates" | "quitAndInstall">} Updater
 */
/**
 * @typedef {(typeof CHECK_TRIGGER)[keyof typeof CHECK_TRIGGER]} CheckTrigger
 */

/**
 * @param {{ trigger: CheckTrigger, automatic: boolean | undefined, lastCheckAt: number | undefined, now: number, inFlight: boolean }} input
 */
function shouldCheck({ trigger, automatic, lastCheckAt, now, inFlight }) {
  if (automatic !== true || inFlight) return false;
  if (trigger !== CHECK_TRIGGER.front) return true;
  return lastCheckAt !== undefined && now - lastCheckAt >= FRONT_CHECK_AFTER_MS;
}

/**
 * @typedef {{ version: string, releaseNotes?: unknown, releaseDate?: unknown }} UpdateInfo
 */

/**
 * @param {UpdateInfo} info
 * @param {UpdateNotes | undefined} [fallback]
 * @returns {{ notes?: UpdateNotes }}
 */
function notesOf(info, fallback) {
  const notes = updateNotesFrom(info) ?? fallback;
  return notes === undefined ? {} : { notes };
}

/**
 * @param {{
 *   updater: Updater,
 *   version: string,
 *   feedUrl?: string,
 *   activeRuns: () => Promise<number | undefined>,
 *   install: (complete: () => void) => Promise<void>,
 *   quit: () => void,
 *   publish?: (state: UpdateState) => void,
 *   announce?: (announcement: UpdateAnnouncement) => void,
 * }} options
 */
function createAutoUpdater({
  updater,
  version,
  feedUrl,
  activeRuns,
  install,
  quit,
  publish = () => {},
  announce = () => {}
}) {
  /** @type {UpdateState} */
  let state = Object.freeze({ kind: "idle" });
  /** @type {NodeJS.Timeout | null} */
  let initialTimer = null;
  /** @type {NodeJS.Timeout | null} */
  let repeatingTimer = null;
  /** @type {NodeJS.Timeout | null} */
  let currentTimer = null;
  let followed = false;
  /** @type {number | undefined} */
  let lastCheckAt;
  let pending = 0;
  /**
   * @type {boolean | undefined}
   */
  let automatic;
  /** @type {NodeJS.Timeout | null} */
  let reportTimer = null;
  let launchDue = false;

  /** @param {UpdateState} next */
  const emit = (next) => {
    if (currentTimer !== null) clearTimeout(currentTimer);
    currentTimer = null;
    state = Object.freeze(next);
    publish(state);
  };
  /** @param {UpdateAnnouncement} announcement */
  const settle = (announcement) => {
    if (!followed) return;
    followed = false;
    announce(announcement);
  };
  const listeners = {
    checking: () => emit({ kind: "checking", manual: followed }),
    /** @param {UpdateInfo} info */
    available: (info) =>
      emit({ kind: "available", version: info.version, followed, ...notesOf(info) }),
    /** @param {{ percent: number }} progress */
    progress: (progress) => {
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
    /** @param {UpdateInfo} info */
    downloaded: (info) => {
      const previous =
        state.kind === UPDATE_STATE_KIND.available || state.kind === UPDATE_STATE_KIND.downloading
          ? state.notes
          : undefined;
      emit({
        kind: "ready",
        version: info.version,
        followed,
        ...notesOf(info, previous)
      });
      settle({ kind: "ready", version: info.version });
    },
    /** @param {unknown} error */
    error: (error) => {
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

  const follow = () => {
    if (state.kind !== UPDATE_STATE_KIND.available && state.kind !== UPDATE_STATE_KIND.downloading)
      return;
    followed = true;
    if (!state.followed) emit({ ...state, followed: true });
  };

  /**
   * @param {{ manual?: boolean }} [request]
   */
  const check = async ({ manual = false } = {}) => {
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

  const launchWhenKnown = () => {
    if (!launchDue || automatic === undefined) return;
    launchDue = false;
    checkInBackground(CHECK_TRIGGER.launch);
  };

  /** @param {CheckTrigger} trigger */
  const checkInBackground = (trigger) => {
    if (!shouldCheck({ trigger, automatic, lastCheckAt, now: Date.now(), inFlight: pending > 0 }))
      return;
    void check();
  };

  const start = () => {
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

  const cameToFront = () => checkInBackground(CHECK_TRIGGER.front);

  /**
   * @param {boolean} next
   */
  const setAutomatic = (next) => {
    automatic = next;
    if (reportTimer !== null) clearTimeout(reportTimer);
    reportTimer = null;
    launchWhenKnown();
  };

  /** @param {{ relaunch: boolean }} request */
  const apply = ({ relaunch }) => {
    updater.autoRunAppAfterInstall = relaunch;
    const fallback = setTimeout(quit, DEFAULT_INSTALL_TIMEOUT_MS);
    updater.on("error", () => {
      clearTimeout(fallback);
      quit();
    });
    updater.quitAndInstall(false, relaunch);
  };

  /**
   * @returns {Promise<boolean>} whether a restart began
   */
  const installReady = async () => {
    if (state.kind !== UPDATE_STATE_KIND.ready) return false;
    const { version } = state;
    const runs = await activeRuns().catch(() => undefined);
    if (state.kind !== UPDATE_STATE_KIND.ready) return false;
    emit({ kind: "restarting", version, runs: runs ?? 0 });
    await install(() => apply({ relaunch: true }));
    return true;
  };

  /**
   * @returns {boolean} whether the update took over the quit
   */
  const installOnQuit = () => {
    if (state.kind !== UPDATE_STATE_KIND.ready && state.kind !== UPDATE_STATE_KIND.restarting)
      return false;
    apply({ relaunch: state.kind === UPDATE_STATE_KIND.restarting });
    return true;
  };

  const dispose = () => {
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

/**
 * @param {string} detail
 */
function plainReason(detail) {
  if (/ENOTFOUND|ENETUNREACH|EAI_AGAIN|INTERNET_DISCONNECTED|NAME_NOT_RESOLVED/i.test(detail))
    return "Arden couldn’t reach the update server. Check your internet connection and try again.";
  if (/ETIMEDOUT|ESOCKETTIMEDOUT|TIMED_OUT/i.test(detail))
    return "The update server took too long to answer. Try again in a moment.";
  if (/signature|code sign/i.test(detail))
    return "The update couldn’t be verified, so it wasn’t installed.";
  return "The update server didn’t answer as expected. Try again later.";
}

/**
 * @param {{ env: Record<string, string | undefined>, packaged: boolean }} options
 * @returns {string | undefined}
 */
function localUpdateFeed({ env, packaged }) {
  const value = env.ARDEN_UPDATE_FEED?.trim();
  if (!value) return undefined;
  if (packaged && env.ARDEN_UPDATE_FEED_ALLOW !== FEED_ALLOW.on) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === URL_PROTOCOL.http || url.protocol === URL_PROTOCOL.https
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

module.exports = { createAutoUpdater, localUpdateFeed };
