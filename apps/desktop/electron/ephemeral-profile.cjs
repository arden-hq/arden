const fs = require("node:fs");
const path = require("node:path");

/** The folder name `scripts/dev.mjs --ephemeral` gives a throwaway profile under the temp folder. */
const EPHEMERAL_FLAG = "1";
const EPHEMERAL_PREFIX = "arden-ephemeral-dev-";

/** @param {Record<string, string | undefined>} env */
function ephemeralRequested(env) {
  return env.ARDEN_EPHEMERAL === EPHEMERAL_FLAG;
}

/**
 * `bun run dev --ephemeral` (scripts/dev.mjs) hands a throwaway userData so a run inherits no
 * sign-in, vault, cookies or localStorage. Dev only: a packaged app never moves its profile. Must
 * run before the single-instance lock, which is scoped to userData.
 * @param {Pick<import("electron").App, "isPackaged" | "setPath">} app
 * @param {Record<string, string | undefined>} env
 * @returns {string | undefined} the userData folder actually applied, or undefined when none was
 */
function applyEphemeralProfile(app, env) {
  const userData =
    !app.isPackaged && ephemeralRequested(env) ? env.ARDEN_DESKTOP_USER_DATA : undefined;
  if (!userData) return undefined;
  app.setPath("userData", userData);
  return userData;
}

/**
 * Whether the profile in use is a throwaway one `--ephemeral` made: the folder main applied sits
 * in a folder named `arden-ephemeral-dev-…` directly in the temp folder. A kept `--profile=` or any
 * other folder is not, so nothing test-only may act on it.
 * @param {string | undefined} applied what `applyEphemeralProfile` returned
 * @param {string} tempDirectory
 */
function isThrowawayProfile(applied, tempDirectory) {
  if (applied === undefined) return false;
  const real = (/** @type {string} */ folder) => {
    try {
      return fs.realpathSync(folder);
    } catch {
      return undefined;
    }
  };
  const profile = real(applied);
  const temp = real(tempDirectory);
  if (profile === undefined || temp === undefined) return false;
  const root = path.dirname(profile);
  return path.dirname(root) === temp && path.basename(root).startsWith(EPHEMERAL_PREFIX);
}

/**
 * Whether this run is a development run on a throwaway profile main really applied: what decides
 * if anything test-only (the Touch ID stand-in) may exist.
 * @param {Pick<import("electron").App, "isPackaged" | "getPath">} app
 * @param {string | undefined} applied what `applyEphemeralProfile` returned
 */
function onThrowawayProfile(app, applied) {
  return !app.isPackaged && isThrowawayProfile(applied, app.getPath("temp"));
}

module.exports = { applyEphemeralProfile, ephemeralRequested, onThrowawayProfile };
