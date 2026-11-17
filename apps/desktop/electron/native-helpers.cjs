const path = require("node:path");

/**
 * The folder of the app's own compiled helpers: inside the installed app, or the development
 * build's cache. `scripts/build-native-helpers.cjs` fills both.
 * @param {{ packaged: boolean }} options
 */
function nativeDirectory({ packaged }) {
  return packaged
    ? path.join(process.resourcesPath, "native")
    : path.join(__dirname, "../.cache/native");
}

/** @param {string} name @param {{ packaged: boolean }} options */
function nativeHelper(name, options) {
  return path.join(nativeDirectory(options), name);
}

module.exports = { nativeHelper };
