const { RELEASE_CHANNEL } = require("./release-channel-values.cjs");

const RELEASE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-beta\.(0|[1-9]\d*))?$/;

/**
 * @param {string} version
 * @returns {"latest" | "beta" | undefined} undefined for anything that is not a release version
 */
function releaseChannel(version) {
  const match = RELEASE_VERSION.exec(version);
  if (match === null) return undefined;
  return match[4] === undefined ? RELEASE_CHANNEL.latest : RELEASE_CHANNEL.beta;
}

const DOWNLOADS_ORIGIN = "https://downloads.fromarden.com";

/** @param {"latest" | "beta"} channel */
function releaseFeedUrl(channel) {
  return `${DOWNLOADS_ORIGIN}/mac/${channel}/`;
}

/**
 * @param {string} version
 */
function stagingFeedUrl(version) {
  return `${DOWNLOADS_ORIGIN}/staging/${version}/`;
}

/**
 * @param {string} version
 */
function downloadUrl(version) {
  const channel = releaseChannel(version);
  return channel === undefined
    ? "https://fromarden.com"
    : `${releaseFeedUrl(channel)}Arden-latest-arm64.dmg`;
}

module.exports = { releaseChannel, releaseFeedUrl, stagingFeedUrl, downloadUrl };
