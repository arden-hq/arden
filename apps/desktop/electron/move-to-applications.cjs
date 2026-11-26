const fs = require("node:fs");
const path = require("node:path");
const { releaseChannel } = require("./release-channel.cjs");
const { fieldOf } = require("./unknown.cjs");
const { parseJsonText } = require("./api-response.cjs");
const { isMissingFile } = require("./errno-values.cjs");

const MOVE_OFFER_KIND = Object.freeze({ offer: "offer", skip: "skip" });
const INSTALLED_VERSION = Object.freeze({ unreadable: "unreadable" });

/**
 * @typedef {{ kind: "offer" }
 *   | { kind: "skip", reason: "development" | "not-release" | "in-applications" | "declined" | "installed-copy" }} MoveOffer
 */

/**
 * @param {string} version
 * @returns {number[] | undefined}
 */
function releaseKey(version) {
  if (releaseChannel(version) === undefined) return undefined;
  const [core = "", beta] = version.split("-beta.");
  return [...core.split(".").map(Number), beta === undefined ? Infinity : Number(beta)];
}

/**
 * @param {{
 *   packaged: boolean,
 *   version: string,
 *   inApplications: boolean,
 *   declined: boolean,
 *   installed: string | "unreadable" | undefined,
 * }} options
 * @returns {MoveOffer}
 */
function moveOffer({ packaged, version, inApplications, declined, installed }) {
  if (!packaged) return { kind: "skip", reason: "development" };
  const current = releaseKey(version);
  if (current === undefined) return { kind: "skip", reason: "not-release" };
  if (inApplications) return { kind: "skip", reason: "in-applications" };
  if (declined) return { kind: "skip", reason: "declined" };
  if (installed !== undefined) {
    const existing = installed === INSTALLED_VERSION.unreadable ? undefined : releaseKey(installed);
    if (existing === undefined || compareKeys(existing, current) >= 0)
      return { kind: "skip", reason: "installed-copy" };
  }
  return { kind: "offer" };
}

/** @param {number[]} left @param {number[]} right */
function compareKeys(left, right) {
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    if (a !== b) return a > b ? 1 : -1;
  }
  return 0;
}

/**
 * @param {string} bundlePath
 * @returns {string | "unreadable" | undefined}
 */
function installedVersion(bundlePath) {
  let plist;
  try {
    plist = fs.readFileSync(path.join(bundlePath, "Contents", "Info.plist"), "utf8");
  } catch (error) {
    return isMissingFile(error) ? undefined : INSTALLED_VERSION.unreadable;
  }
  const match = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist);
  return match?.[1] ?? INSTALLED_VERSION.unreadable;
}

/**
 * @param {{
 *   app: Pick<import("electron").App, "isPackaged" | "getVersion" | "isInApplicationsFolder" | "moveToApplicationsFolder">,
 *   dialog: Pick<import("electron").Dialog, "showMessageBox">,
 *   bundleName: string | undefined,
 *   choiceFile: string,
 * }} options
 * @returns {Promise<boolean>} true when Arden moved, and is quitting to relaunch from there
 */
async function offerMoveToApplications({ app, dialog, bundleName, choiceFile }) {
  if (bundleName === undefined) return false;
  let declined = false;
  try {
    declined = fieldOf(parseJsonText(fs.readFileSync(choiceFile, "utf8")), "declined") === true;
  } catch {}
  const offer = moveOffer({
    packaged: app.isPackaged,
    version: app.getVersion(),
    inApplications: app.isInApplicationsFolder(),
    declined,
    installed: installedVersion(path.join("/Applications", bundleName))
  });
  if (offer.kind === MOVE_OFFER_KIND.skip) return false;
  const { response } = await dialog.showMessageBox({
    type: "question",
    message: "Move Arden to your Applications folder?",
    detail: "From there, Arden keeps itself up to date.",
    buttons: ["Move to Applications", "Not Now"],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  });
  if (response !== 0) {
    try {
      fs.writeFileSync(choiceFile, JSON.stringify({ declined: true }));
    } catch {}
    return false;
  }
  try {
    return app.moveToApplicationsFolder();
  } catch (error) {
    console.warn(`[arden] moving to Applications failed: ${String(error)}`);
    return false;
  }
}

module.exports = { offerMoveToApplications };
