const http = require("node:http");
const fs = require("node:fs/promises");
const { rmSync, readFileSync } = require("node:fs");
const path = require("node:path");
const { randomBytes, timingSafeEqual } = require("node:crypto");
const { errorText, fieldOf } = require("./unknown.cjs");
const { parseJsonText } = require("./api-response.cjs");
const { CONTENT_TYPE, HTTP_METHOD } = require("./http-values.cjs");

const DIAGNOSTIC_PATH = Object.freeze({
  status: "/status",
  start: "/start",
  stop: "/stop",
  export: "/export"
});

/**
 * @param {{ dataRoot: string, buildLabel: string, recorder: ReturnType<typeof import("./developer-menu.cjs").installDeveloperMenu> }} options
 */
async function startPerformanceAccess({ dataRoot, buildLabel, recorder }) {
  const identity = { pid: process.pid, build: buildLabel, dataRoot };
  const capability = randomBytes(32).toString("hex");
  const expectedAuthorization = Buffer.from(`Bearer ${capability}`);
  const discoveryPath = path.join(dataRoot, "desktop-diagnostics.json");
  const server = http.createServer(async (request, response) => {
    response.setHeader("Content-Type", CONTENT_TYPE.json);
    response.setHeader("Cache-Control", "no-store");
    /** @param {number} status @param {object} value */
    const send = (status, value) => {
      response.writeHead(status);
      response.end(JSON.stringify({ ...value, identity }));
    };
    const authorization = Buffer.from(request.headers.authorization ?? "");
    if (
      request.headers.origin !== undefined ||
      authorization.length !== expectedAuthorization.length ||
      !timingSafeEqual(authorization, expectedAuthorization)
    ) {
      send(403, { error: "Desktop diagnostics capability required." });
      request.resume();
      return;
    }
    if (
      request.headers["transfer-encoding"] ||
      Number(request.headers["content-length"] ?? 0) !== 0
    ) {
      send(400, { error: "Desktop diagnostic commands do not accept a body." });
      request.resume();
      return;
    }
    try {
      if (request.method === HTTP_METHOD.get && request.url === DIAGNOSTIC_PATH.status) {
        send(200, recorder.state());
      } else if (request.method === HTTP_METHOD.post && request.url === DIAGNOSTIC_PATH.start) {
        send(200, await recorder.record("start"));
      } else if (request.method === HTTP_METHOD.post && request.url === DIAGNOSTIC_PATH.stop) {
        send(200, await recorder.record("stop"));
      } else if (request.method === HTTP_METHOD.post && request.url === DIAGNOSTIC_PATH.export) {
        send(200, await recorder.export(path.join(dataRoot, "diagnostics")));
      } else {
        send(404, { error: "Unknown desktop diagnostic command." });
      }
    } catch (error) {
      send(409, { error: errorText(error) });
    }
  });
  server.maxHeadersCount = 16;
  server.headersTimeout = 5_000;
  server.requestTimeout = 5_000;
  server.keepAliveTimeout = 1_000;
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve(undefined);
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No diagnostics address.");
  try {
    await fs.mkdir(dataRoot, { recursive: true, mode: 0o700 });
    await fs.rm(discoveryPath, { force: true });
    await fs.writeFile(discoveryPath, JSON.stringify({ port: address.port, capability }), {
      flag: "wx",
      mode: 0o600
    });
  } catch (error) {
    server.close();
    throw error;
  }
  return () => {
    server.close();
    server.closeAllConnections();
    try {
      if (fieldOf(parseJsonText(readFileSync(discoveryPath, "utf8")), "capability") === capability)
        rmSync(discoveryPath, { force: true });
    } catch {}
  };
}

/** @param {{ app: Pick<typeof import("electron").app, "once">, dataRoot: string, buildLabel: string, recorder: ReturnType<typeof import("./developer-menu.cjs").installDeveloperMenu> }} options */
function installPerformanceAccess({ app, ...options }) {
  let quitting = false;
  /** @type {(() => void) | undefined} */
  let close;
  app.once("will-quit", () => {
    quitting = true;
    close?.();
  });
  void startPerformanceAccess(options)
    .then((stop) => {
      close = stop;
      if (quitting) close();
    })
    .catch((error) => console.error("[arden diagnostics] local access unavailable", error));
}

module.exports = { installPerformanceAccess };
