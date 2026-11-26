/**
 * @param {{ fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> } | undefined} electronNet
 * @returns {(input: string | URL | Request, init?: RequestInit) => Promise<Response>}
 */
function createMainProcessFetch(electronNet) {
  if (!electronNet || typeof electronNet.fetch !== "function") {
    throw new TypeError("Electron net.fetch is unavailable");
  }

  return function mainProcessFetch(input, init) {
    return electronNet.fetch(input, init);
  };
}

module.exports = { createMainProcessFetch };
