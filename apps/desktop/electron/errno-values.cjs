const { errorCode } = require("./unknown.cjs");

/** @param {unknown} error @returns {boolean} */
function isExistingFileError(error) {
  return errorCode(error) === "EEXIST";
}

/** @param {unknown} error @returns {boolean} */
function isMissingFile(error) {
  return errorCode(error) === "ENOENT";
}

/** @param {unknown} error @returns {boolean} */
function isAccessDenied(error) {
  const code = errorCode(error);
  return code === "EACCES" || code === "EPERM";
}

module.exports = { isAccessDenied, isExistingFileError, isMissingFile };
