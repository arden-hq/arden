const fs = require("node:fs");
const path = require("node:path");

const EPHEMERAL_FLAG = "1";
const EPHEMERAL_PREFIX = "arden-ephemeral-dev-";

/** @param {Record<string, string | undefined>} env */
function ephemeralRequested(env) {
  return env.ARDEN_EPHEMERAL === EPHEMERAL_FLAG;
}

/**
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
 * @param {Pick<import("electron").App, "isPackaged" | "getPath">} app
 * @param {string | undefined} applied what `applyEphemeralProfile` returned
 */
function onThrowawayProfile(app, applied) {
  return !app.isPackaged && isThrowawayProfile(applied, app.getPath("temp"));
}

module.exports = { applyEphemeralProfile, ephemeralRequested, onThrowawayProfile };
