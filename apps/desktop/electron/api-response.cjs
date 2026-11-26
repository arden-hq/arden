const { CONTENT_TYPE } = require("./http-values.cjs");

/** @param {string} contentType @param {string} text */
function parseApiResponseBody(contentType, text) {
  let data = null;
  if (contentType.includes(CONTENT_TYPE.json) && text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  return { data, text };
}

/** @param {string} text @returns {unknown} */
function parseJsonText(text) {
  return JSON.parse(text);
}

/** @param {{ json: () => Promise<unknown> }} response @returns {Promise<unknown>} */
function readJsonBody(response) {
  return response.json();
}

module.exports = { parseApiResponseBody, parseJsonText, readJsonBody };
