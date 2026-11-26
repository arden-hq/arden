const { errorCode } = require("./unknown.cjs");

const ERRNO = Object.freeze({
  eexist: "EEXIST",
  enoent: "ENOENT",
  enotdir: "ENOTDIR",
  eacces: "EACCES",
  eperm: "EPERM",
  eaddrinuse: "EADDRINUSE"
});

/** @param {unknown} error @returns {boolean} */
function isExistingFileError(error) {
  return errorCode(error) === ERRNO.eexist;
}

/** @param {unknown} error @returns {boolean} */
function isMissingFile(error) {
  return errorCode(error) === ERRNO.enoent;
}

/** @param {unknown} error @returns {boolean} */
function isAccessDenied(error) {
  const code = errorCode(error);
  return code === ERRNO.eacces || code === ERRNO.eperm;
}

module.exports = { ERRNO, isAccessDenied, isExistingFileError, isMissingFile };
