const crypto = require("node:crypto");
const dns = require("node:dns/promises");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const tls = require("node:tls");
const { Transform } = require("node:stream");
const {
  createCertificateAuthority,
  prepareCertificateFolder,
  writeCertificateFile
} = require("./vault-key-certs.cjs");
const { addressCovers, isLoopbackHost } = require("./vendor/std.cjs");
const {
  SWAP_SIDE,
  decodeSafe,
  fakeShapedLike,
  realToFake,
  swapped
} = require("./key-proxy-swaps.cjs");
const {
  defaultLookup,
  hostHeader,
  isLocalAddress,
  originForm,
  targetOf
} = require("./key-proxy-targets.cjs");
const { KEY_REACH } = require("./credential-vault-values.cjs");

const PROXY_USER = "arden";
const MAX_SESSIONS = 256;
const SESSION_IDLE_MS = 60 * 60 * 1_000;
const SESSION_LIFETIME_MS = 6 * 60 * 60 * 1_000;
const HTTP_HEADER = Object.freeze({
  host: "host",
  connection: "connection",
  keepAlive: "keep-alive",
  transferEncoding: "transfer-encoding",
  contentLength: "content-length"
});
const CONTENT_ENCODING = Object.freeze({ identity: "identity" });
const TRANSFER_ENCODING = Object.freeze({ chunked: "chunked" });
const HOP_BY_HOP = new Set([
  "proxy-authorization",
  "proxy-connection",
  "connection",
  "keep-alive",
  "te",
  "trailer",
  "upgrade"
]);

/**
 * @typedef {{ id: string, name: string, value: string, addresses: string[] }} ProxyKey
 * @typedef {{ resolve(ids: readonly string[]): Promise<ProxyKey[]> }} ProxyKeySource
 * @typedef {(typeof KEY_REACH)[keyof typeof KEY_REACH]} ProxyReach
 * @typedef {{
 *   runId: string,
 *   tokens: Partial<Record<ProxyReach, string>>,
 *   fakes: Map<string, { name: string, fake: string }>,
 *   usedAt: number,
 *   createdAt: number,
 *   sockets: Set<import("node:stream").Duplex>,
 * }} RunKeys
 * @typedef {{ run: RunKeys, reach: ProxyReach }} Session
 * @typedef {{
 *   keys: { id: string, name: string, fake: string }[],
 *   missing: string[],
 *   proxyUrl: string,
 *   caFile: string,
 *   caBundleFile: string,
 * }} KeySession
 */
/**
 * @param {{
 *   keys: ProxyKeySource,
 *   directory: string,
 *   upstreamCa?: string[],
 *   lookup?: (host: string) => Promise<string>,
 *   now?: () => number,
 *   openTunnel?: (port: number, host: string) => net.Socket,
 * }} options
 */
function createKeyProxy({
  keys,
  directory,
  upstreamCa = [],
  lookup = defaultLookup,
  now = Date.now,
  openTunnel = (port, host) => net.connect(port, host)
}) {
  const authority = createCertificateAuthority();
  /** @type {Map<string, RunKeys>} by run */
  const sessions = new Map();
  /** @type {Map<string, Session>} sessions by token */
  const byToken = new Map();
  /** @type {Promise<{ port: number, caFile: string, caBundleFile: string }> | undefined} */
  let started;
  /** @type {http.Server | undefined} */
  let server;
  /** @type {number | null} */
  let listeningPort = null;
  const upstreamRoots =
    upstreamCa.length === 0 ? undefined : [...tls.rootCertificates, ...upstreamCa];

  const intercept = http.createServer((request, response) => {
    const socket = /** @type {tls.TLSSocket & { arden?: Target }} */ (request.socket);
    const target = socket.arden;
    if (target === undefined) return refuse(response, 500, "The key proxy lost the connection.");
    void forward(request, response, target);
  });

  /**
   * @typedef {{ host: string, port: number, secure: boolean, session: Session, address: string | undefined }} Target
   */

  function start() {
    started ??= new Promise((resolve, reject) => {
      prepareCertificateFolder(directory);
      const caFile = writeCertificateFile(
        directory,
        "arden-key-proxy-ca.pem",
        authority.certificate
      );
      const caBundleFile = writeCertificateFile(
        directory,
        "arden-key-proxy-roots.pem",
        [...tls.rootCertificates, authority.certificate].join("\n")
      );
      const listener = http.createServer((request, response) => void plain(request, response));
      listener.on("connect", (request, socket, head) => void connect(request, socket, head));
      listener.on("clientError", (_error, socket) => socket.destroy());
      listener.once("error", reject);
      listener.listen(0, "127.0.0.1", () => {
        server = listener;
        const address = listener.address();
        if (address === null || typeof address === "string") return reject(new Error("No port"));
        listeningPort = address.port;
        resolve({ port: address.port, caFile, caBundleFile });
      });
    });
    return started;
  }

  /**
   * @param {{ runId: string, ids: readonly string[], reach: ProxyReach }} input
   * @returns {Promise<KeySession>}
   */
  async function session({ runId, ids, reach }) {
    const listening = await start();
    const found = await keys.resolve(ids);
    const at = now();
    prune(at, sessions.has(runId) ? 0 : 1);
    /** @type {RunKeys} */
    const current = sessions.get(runId) ?? {
      runId,
      tokens: {},
      fakes: new Map(),
      usedAt: at,
      createdAt: at,
      sockets: new Set()
    };
    current.usedAt = at;
    const token = current.tokens[reach] ?? crypto.randomBytes(24).toString("hex");
    current.tokens[reach] = token;
    for (const key of found) {
      const held = current.fakes.get(key.id);
      if (held === undefined || held.fake.length !== key.value.length)
        current.fakes.set(key.id, { name: key.name, fake: fakeShapedLike(key.value) });
    }
    sessions.set(runId, current);
    byToken.set(token, { run: current, reach });
    return {
      keys: found.map((key) => ({
        id: key.id,
        name: key.name,
        fake: /** @type {{ fake: string }} */ (current.fakes.get(key.id)).fake
      })),
      missing: ids.filter((id) => !found.some((key) => key.id === id)),
      proxyUrl: `http://${PROXY_USER}:${token}@127.0.0.1:${listening.port}`,
      caFile: listening.caFile,
      caBundleFile: listening.caBundleFile
    };
  }

  /** @returns {number} */
  function endAll() {
    const runIds = [...sessions.keys()];
    for (const runId of runIds) end(runId);
    return runIds.length;
  }

  /** @param {RunKeys} held @param {number} at */
  const expired = (held, at) =>
    at - held.usedAt >= SESSION_IDLE_MS || at - held.createdAt >= SESSION_LIFETIME_MS;

  /** @param {string} runId @param {import("node:stream").Duplex} [exceptSocket] */
  function end(runId, exceptSocket) {
    const held = sessions.get(runId);
    if (held === undefined) return false;
    sessions.delete(runId);
    for (const token of Object.values(held.tokens)) if (token !== undefined) byToken.delete(token);
    for (const socket of held.sockets) if (socket !== exceptSocket) socket.destroy();
    held.sockets.clear();
    return true;
  }

  /** @param {Session} held */
  function live(held) {
    const at = now();
    if (sessions.get(held.run.runId) !== held.run) return false;
    if (expired(held.run, at)) {
      prune(at);
      return false;
    }
    held.run.usedAt = at;
    return true;
  }

  /** @param {Session} held @param {import("node:stream").Duplex} socket */
  function hold(held, socket) {
    if (held.run.sockets.has(socket)) return;
    held.run.sockets.add(socket);
    socket.once("close", () => held.run.sockets.delete(socket));
  }

  /** @param {number} at @param {number} [reserve] @param {import("node:stream").Duplex} [exceptSocket] */
  function prune(at, reserve = 0, exceptSocket) {
    const cap = Math.max(0, MAX_SESSIONS - reserve);
    for (const [runId, held] of sessions) if (expired(held, at)) end(runId, exceptSocket);
    for (const [runId] of sessions) {
      if (sessions.size <= cap) break;
      end(runId, exceptSocket);
    }
  }

  /** @param {http.IncomingMessage} request @returns {Session | undefined} */
  function sessionOf(request) {
    const header = request.headers["proxy-authorization"];
    if (typeof header !== "string" || !/^basic /i.test(header)) return undefined;
    const decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
    const colon = decoded.indexOf(":");
    if (colon < 0 || decoded.slice(0, colon) !== PROXY_USER) return undefined;
    const token = decoded.slice(colon + 1);
    const held = byToken.get(token);
    if (held === undefined) return undefined;
    const at = now();
    if (expired(held.run, at)) {
      prune(at, 0, request.socket);
      return undefined;
    }
    held.run.usedAt = at;
    return held;
  }

  /** @param {Session} held @param {{ host: string, port: number, secure: boolean }} at */
  async function coveredKeys(held, at) {
    const ids = [...held.run.fakes.keys()];
    if (ids.length === 0) return [];
    const found = await keys.resolve(ids);
    return found.filter((key) => key.addresses.some((address) => addressCovers(address, at)));
  }

  /**
   * @param {Session} held @param {string} host @param {boolean} listed
   * @returns {Promise<{ reachable: false } | { reachable: true, address: string | undefined }>}
   */
  async function reach(held, host, listed) {
    if (held.reach === KEY_REACH.all || listed) return { reachable: true, address: undefined };
    const bare = host.replace(/^\[|\]$/g, "");
    if (isLoopbackHost(host.toLowerCase())) return { reachable: false };
    const address = net.isIP(bare) ? bare : await lookup(bare).catch(() => undefined);
    return address === undefined || isLocalAddress(address)
      ? { reachable: false }
      : { reachable: true, address };
  }

  /** @param {http.IncomingMessage} request @param {import("node:stream").Duplex} socket @param {Buffer} head */
  async function connect(request, socket, head) {
    socket.on("error", () => socket.destroy());
    const held = sessionOf(request);
    const at = targetOf(request.url ?? "", 443);
    if (held === undefined) return socket.end(statusLine(407, "The key proxy needs its token."));
    if (at === undefined) return socket.end(statusLine(400, "The key proxy needs host:port."));
    let covered;
    try {
      covered = await coveredKeys(held, { ...at, secure: true });
    } catch {
      return socket.end(statusLine(502, "Arden could not read its saved keys."));
    }
    const checked = await reach(held, at.host, covered.length > 0);
    if (!checked.reachable)
      return socket.end(
        statusLine(403, "A sandboxed command cannot reach this machine's services.")
      );
    if (!live(held)) return socket.end(statusLine(407, "This run's keys have ended."));
    hold(held, socket);
    if (covered.length === 0) return tunnel(socket, head, { ...at, address: checked.address });
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length > 0) socket.unshift(head);
    const issued = authority.hostCertificate(at.host);
    const secured = /** @type {tls.TLSSocket & { arden?: Target }} */ (
      new tls.TLSSocket(/** @type {net.Socket} */ (socket), {
        isServer: true,
        secureContext: tls.createSecureContext({ key: issued.key, cert: issued.cert }),
        ALPNProtocols: ["http/1.1"]
      })
    );
    secured.arden = { ...at, secure: true, session: held, address: checked.address };
    secured.on("error", () => secured.destroy());
    intercept.emit("connection", secured);
  }

  /** @param {import("node:stream").Duplex} socket @param {Buffer} head @param {{ host: string, port: number, address: string | undefined }} at */
  function tunnel(socket, head, at) {
    const upstream = openTunnel(at.port, at.address ?? at.host.replace(/^\[|\]$/g, ""));
    upstream.once("connect", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => {
      if (socket.writable) socket.end(statusLine(502, "The address did not answer."));
      else socket.destroy();
    });
    socket.on("close", () => upstream.destroy());
  }

  /** @param {http.IncomingMessage} request @param {http.ServerResponse} response */
  async function plain(request, response) {
    const held = sessionOf(request);
    if (held === undefined) {
      response.setHeader("Proxy-Authenticate", `Basic realm="${PROXY_USER}"`);
      return refuse(response, 407, "The key proxy needs its token.");
    }
    if (!URL.canParse(request.url ?? ""))
      return refuse(response, 400, "The key proxy needs a full http address.");
    const url = new URL(request.url ?? "");
    if (url.protocol !== "http:")
      return refuse(response, 400, "The key proxy needs a full http address.");
    const at = targetOf(url.host, 80);
    if (at === undefined) return refuse(response, 400, "The key proxy needs a full http address.");
    hold(held, request.socket);
    return forward(request, response, { ...at, secure: false, session: held, address: undefined });
  }

  /** @param {http.IncomingMessage} request @param {http.ServerResponse} response @param {Target} target */
  async function forward(request, response, target) {
    const held = target.session;
    if (!live(held)) {
      refuse(response, 407, "This run's keys have ended.");
      request.socket.destroy();
      return;
    }
    let found;
    try {
      found = await keys.resolve([...held.run.fakes.keys()]);
    } catch {
      return refuse(response, 502, "Arden could not read its saved keys, so nothing was sent.");
    }
    const covered = found.filter((key) =>
      key.addresses.some((address) => addressCovers(address, target))
    );
    const checked = target.secure
      ? { reachable: true, address: target.address }
      : await reach(held, target.host, covered.length > 0);
    if (!checked.reachable)
      return refuse(response, 403, "A sandboxed command cannot reach this machine's services.");
    const pathAndQuery = originForm(request.url ?? "");
    if (pathAndQuery === undefined)
      return refuse(response, 400, "The key proxy sends a request to a path on its host only.");
    /** @type {{ name: string, fake: string, value: string }[]} */
    const swaps = [];
    for (const [id, { name, fake }] of held.run.fakes) {
      const key = covered.find((candidate) => candidate.id === id);
      const inHeaders = Object.values(request.headers).some((value) =>
        [value ?? ""].flat().some((text) => text.includes(fake))
      );
      if (key === undefined) {
        const deletedSinceStart = !found.some((candidate) => candidate.id === id);
        if (inHeaders && deletedSinceStart) {
          return refuse(response, 403, `The ${name} key is no longer saved.`);
        }
        continue;
      }
      if (key.value.length !== fake.length)
        return refuse(response, 409, `The ${name} key changed. Run the command again.`);
      if (pathAndQuery.includes(fake) || decodeSafe(pathAndQuery).includes(fake))
        return refuse(
          response,
          400,
          `Arden adds the ${name} key only in a request header, not in the address. Send it in a header.`
        );
      if (inHeaders) swaps.push({ name, fake, value: key.value });
    }
    const answered = covered.flatMap((key) => {
      const fake = held.run.fakes.get(key.id)?.fake;
      return fake === undefined || fake.length !== key.value.length
        ? []
        : [{ name: key.name, fake, value: key.value }];
    });
    /** @type {http.OutgoingHttpHeaders} */
    const headers = {};
    for (const [header, value] of Object.entries(request.headers)) {
      if (HOP_BY_HOP.has(header) || header === HTTP_HEADER.host || value === undefined) continue;
      headers[header] = swapped(value, swaps, SWAP_SIDE.fake);
    }
    headers.host = hostHeader(target);
    if (answered.length > 0) {
      headers["accept-encoding"] = "identity";
      delete headers.range;
      delete headers["if-range"];
    }
    const options = {
      host: checked.address ?? target.host.replace(/^\[|\]$/g, ""),
      port: target.port,
      method: request.method,
      path: pathAndQuery,
      headers,
      agent: false,
      ...(target.secure
        ? { servername: net.isIP(target.host) ? undefined : target.host, ca: upstreamRoots }
        : {})
    };
    const outgoing = (target.secure ? https : http).request(options, (incoming) => {
      const encoding = String(incoming.headers["content-encoding"] ?? "identity")
        .trim()
        .toLowerCase();
      const transfer = String(incoming.headers["transfer-encoding"] ?? "chunked")
        .trim()
        .toLowerCase();
      if (answered.length > 0 && encoding !== CONTENT_ENCODING.identity && encoding !== "") {
        incoming.destroy();
        return refuse(
          response,
          502,
          "The address answered compressed, so Arden could not check the answer for the key."
        );
      }
      if (
        answered.length > 0 &&
        (transfer !== TRANSFER_ENCODING.chunked || incoming.statusCode === 206)
      ) {
        incoming.destroy();
        return refuse(
          response,
          502,
          "The address answered in a form Arden cannot check for the key (encoded or in parts)."
        );
      }
      /** @type {http.OutgoingHttpHeaders} */
      const back = {};
      for (const [header, value] of Object.entries(incoming.headers)) {
        if (
          value === undefined ||
          header === HTTP_HEADER.connection ||
          header === HTTP_HEADER.keepAlive
        )
          continue;
        if (header === HTTP_HEADER.transferEncoding) continue;
        if (answered.length > 0 && header === HTTP_HEADER.contentLength) continue;
        const safeHeader =
          answered.length > 0 ? String(swapped(header, answered, SWAP_SIDE.real)) : header;
        back[safeHeader] = swapped(value, answered, SWAP_SIDE.real);
      }
      const statusCode = incoming.statusCode ?? 502;
      const statusMessage =
        answered.length > 0 ? (http.STATUS_CODES[statusCode] ?? "OK") : incoming.statusMessage;
      response.writeHead(statusCode, statusMessage, back);
      if (answered.length === 0) incoming.pipe(response);
      else incoming.pipe(realToFake(answered)).pipe(response);
    });
    outgoing.on("error", () => {
      if (!response.headersSent) refuse(response, 502, "The address did not answer.");
      else response.destroy();
    });
    request.pipe(outgoing);
  }

  function close() {
    server?.close();
    server?.closeAllConnections();
    started = undefined;
    server = undefined;
    listeningPort = null;
  }

  return Object.freeze({
    session,
    end,
    endAll,
    close,
    port: () => listeningPort,
    certificate: authority.certificate
  });
}
/** @param {number} status @param {string} message */
function statusLine(status, message) {
  const body = `${message}\n`;
  return `HTTP/1.1 ${status} ${http.STATUS_CODES[status] ?? "Error"}\r\ncontent-type: text/plain\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`;
}

/** @param {http.ServerResponse} response @param {number} status @param {string} message */
function refuse(response, status, message) {
  if (response.headersSent) return response.destroy();
  response.writeHead(status, { "content-type": "text/plain", connection: "close" });
  response.end(`${message}\n`);
}

module.exports = { createKeyProxy };
