// The key proxy: how a command uses a saved key without anyone but this process holding it.
//
// A command gets a fake value in its environment and this proxy in HTTPS_PROXY / HTTP_PROXY.
// A connection to an address listed on one of the run's keys is opened here (with the proxy's
// own certificate authority, `vault-key-certs.cjs`), and the fake value in a request header is
// swapped for the real key as the request leaves. Every other connection is passed through
// untouched, so it only ever carries the fake. Responses from a listed address have the real
// key swapped back to the fake, so the command never reads it. Anything the proxy cannot do
// safely is refused, never sent another way.

const crypto = require("node:crypto");
const dns = require("node:dns/promises");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const path = require("node:path");
const tls = require("node:tls");
const { Transform } = require("node:stream");
const { createCertificateAuthority } = require("./vault-key-certs.cjs");
const { addressCovers } = require("./vendor/shared.cjs");
const { isLoopbackHost } = require("./vendor/std.cjs");

const PROXY_USER = "arden";
const MAX_SESSIONS = 256;
const SESSION_IDLE_MS = 12 * 60 * 60 * 1_000;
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
 * @typedef {{ name: string, value: string, addresses: string[] }} ProxyKey
 * @typedef {{ resolve(names: readonly string[]): Promise<ProxyKey[]> }} ProxyKeySource
 * @typedef {"all" | "remote"} ProxyReach
 *   all: the command may reach this machine's own services anyway (host access).
 *   remote: a sandboxed command that may not; only a local address listed on its key is let through.
 * @typedef {{
 *   tokens: Partial<Record<ProxyReach, string>>,
 *   fakes: Map<string, string>,
 *   usedAt: number,
 * }} RunKeys one run's fakes, and a proxy token for each reach its commands asked for
 * @typedef {{ run: RunKeys, reach: ProxyReach }} Session what a token stands for
 * @typedef {{
 *   variables: Record<string, string>,
 *   missing: string[],
 *   proxyUrl: string,
 *   caFile: string,
 *   caBundleFile: string,
 * }} KeySession
 */

/**
 * A fake value shaped like the key: the same length, a random letter where it has a letter (of
 * the same case), a random digit where it has a digit, and its other characters (`-`, `_`, `.`)
 * in their places. Nothing else of the key is in it, and it is never the key.
 * @param {string} real
 * @param {(size: number) => Buffer} [random]
 */
function fakeShapedLike(real, random = crypto.randomBytes) {
  for (;;) {
    const bytes = random(real.length);
    const fake = [...real]
      .map((char, index) => {
        const byte = bytes[index] ?? 0;
        if (/[a-z]/.test(char)) return String.fromCharCode(97 + (byte % 26));
        if (/[A-Z]/.test(char)) return String.fromCharCode(65 + (byte % 26));
        if (/[0-9]/.test(char)) return String.fromCharCode(48 + (byte % 10));
        return /[-_.]/.test(char) ? char : String.fromCharCode(97 + (byte % 26));
      })
      .join("");
    if (fake !== real) return fake;
  }
}

/** @param {string} text @param {string} from @param {string} to */
const replaceAll = (text, from, to) => text.split(from).join(to);

/**
 * @param {{
 *   keys: ProxyKeySource,
 *   directory: string,
 *   upstreamCa?: string[],
 *   lookup?: (host: string) => Promise<string>,
 * }} options
 *   `directory` holds the certificate files commands read; `upstreamCa` adds roots for the
 *   real servers (tests); `lookup` resolves a host for the local-address check.
 */
function createKeyProxy({ keys, directory, upstreamCa = [], lookup = defaultLookup }) {
  const authority = createCertificateAuthority();
  /** @type {Map<string, RunKeys>} by run */
  const sessions = new Map();
  /** @type {Map<string, Session>} sessions by token */
  const byToken = new Map();
  /** @type {Promise<{ port: number, caFile: string, caBundleFile: string }> | undefined} */
  let started;
  /** @type {http.Server | undefined} */
  let server;
  const upstreamRoots =
    upstreamCa.length === 0 ? undefined : [...tls.rootCertificates, ...upstreamCa];

  const intercept = http.createServer((request, response) => {
    const socket = /** @type {tls.TLSSocket & { arden?: Target }} */ (request.socket);
    const target = socket.arden;
    if (target === undefined) return refuse(response, 500, "The key proxy lost the connection.");
    void forward(request, response, target);
  });

  /** @typedef {{ host: string, port: number, secure: boolean, session: Session }} Target */

  function start() {
    started ??= new Promise((resolve, reject) => {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      const caFile = path.join(directory, "arden-key-proxy-ca.pem");
      const caBundleFile = path.join(directory, "arden-key-proxy-roots.pem");
      fs.writeFileSync(caFile, authority.certificate, { mode: 0o644 });
      fs.writeFileSync(caBundleFile, [...tls.rootCertificates, authority.certificate].join("\n"), {
        mode: 0o644
      });
      const listener = http.createServer((request, response) => void plain(request, response));
      listener.on("connect", (request, socket, head) => void connect(request, socket, head));
      listener.on("clientError", (_error, socket) => socket.destroy());
      listener.once("error", reject);
      listener.listen(0, "127.0.0.1", () => {
        server = listener;
        const address = listener.address();
        if (address === null || typeof address === "string") return reject(new Error("No port"));
        resolve({ port: address.port, caFile, caBundleFile });
      });
    });
    return started;
  }

  /**
   * The fake values and proxy details for a run's keys. The same run gets the same fakes, so a
   * command still running keeps working. Names with no saved key come back in `missing`.
   * @param {{ runId: string, names: readonly string[], reach: ProxyReach }} input
   * @returns {Promise<KeySession>}
   */
  async function session({ runId, names, reach }) {
    const listening = await start();
    const found = await keys.resolve(names);
    const now = Date.now();
    prune(now);
    /** @type {RunKeys} */
    const current = sessions.get(runId) ?? { tokens: {}, fakes: new Map(), usedAt: now };
    current.usedAt = now;
    const token = current.tokens[reach] ?? crypto.randomBytes(24).toString("hex");
    current.tokens[reach] = token;
    for (const key of found) {
      const fake = current.fakes.get(key.name);
      if (fake === undefined || fake.length !== key.value.length)
        current.fakes.set(key.name, fakeShapedLike(key.value));
    }
    sessions.set(runId, current);
    byToken.set(token, { run: current, reach });
    const variables = Object.fromEntries(
      found.map((key) => [key.name, /** @type {string} */ (current.fakes.get(key.name))])
    );
    return {
      variables,
      missing: names.filter((name) => !found.some((key) => key.name === name)),
      proxyUrl: `http://${PROXY_USER}:${token}@127.0.0.1:${listening.port}`,
      caFile: listening.caFile,
      caBundleFile: listening.caBundleFile
    };
  }

  /** @param {number} now */
  function prune(now) {
    for (const [runId, held] of sessions) {
      if (now - held.usedAt < SESSION_IDLE_MS && sessions.size <= MAX_SESSIONS) continue;
      sessions.delete(runId);
      for (const token of Object.values(held.tokens))
        if (token !== undefined) byToken.delete(token);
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
    // A Map lookup by the token; the token is 48 random hex characters, so timing reveals nothing usable.
    return byToken.get(token);
  }

  /**
   * Whether a run's key covers this host and port, read fresh from the vault so a key deleted or
   * re-addressed in Settings stops at once.
   * @param {Session} held @param {{ host: string, port: number, secure: boolean }} at
   */
  async function coveredKeys(held, at) {
    const names = [...held.run.fakes.keys()];
    if (names.length === 0) return [];
    const found = await keys.resolve(names);
    return found.filter((key) => key.addresses.some((address) => addressCovers(address, at)));
  }

  /**
   * A sandboxed command may not reach this machine's services through the proxy, except an
   * address its own key lists.
   * @param {Session} held @param {string} host @param {boolean} listed
   */
  async function reachable(held, host, listed) {
    if (held.reach === "all" || listed) return true;
    const bare = host.replace(/^\[|\]$/g, "");
    if (isLoopbackHost(host.toLowerCase())) return false;
    const address = net.isIP(bare) ? bare : await lookup(bare).catch(() => undefined);
    return address !== undefined && !isLocalAddress(address);
  }

  /** @param {http.IncomingMessage} request @param {import("node:stream").Duplex} socket @param {Buffer} head */
  async function connect(request, socket, head) {
    socket.on("error", () => socket.destroy());
    const held = sessionOf(request);
    const at = targetOf(request.url ?? "", 443);
    if (held === undefined) return socket.end(statusLine(407, "The key proxy needs its token."));
    if (at === undefined) return socket.end(statusLine(400, "The key proxy needs host:port."));
    held.run.usedAt = Date.now();
    let covered;
    try {
      covered = await coveredKeys(held, { ...at, secure: true });
    } catch {
      return socket.end(statusLine(502, "Arden could not read its saved keys."));
    }
    if (!(await reachable(held, at.host, covered.length > 0)))
      return socket.end(
        statusLine(403, "A sandboxed command cannot reach this machine's services.")
      );
    if (covered.length === 0) return tunnel(socket, head, at);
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
    secured.arden = { ...at, secure: true, session: held };
    secured.on("error", () => secured.destroy());
    intercept.emit("connection", secured);
  }

  /** @param {import("node:stream").Duplex} socket @param {Buffer} head @param {{ host: string, port: number }} at */
  function tunnel(socket, head, at) {
    const upstream = net.connect(at.port, at.host.replace(/^\[|\]$/g, ""), () => {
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

  /** A plain-http request through the proxy (absolute-form URL). @param {http.IncomingMessage} request @param {http.ServerResponse} response */
  async function plain(request, response) {
    const held = sessionOf(request);
    if (held === undefined) {
      response.setHeader("Proxy-Authenticate", `Basic realm="${PROXY_USER}"`);
      return refuse(response, 407, "The key proxy needs its token.");
    }
    held.run.usedAt = Date.now();
    if (!URL.canParse(request.url ?? ""))
      return refuse(response, 400, "The key proxy needs a full http address.");
    const url = new URL(request.url ?? "");
    if (url.protocol !== "http:")
      return refuse(response, 400, "The key proxy needs a full http address.");
    const at = targetOf(url.host, 80);
    if (at === undefined) return refuse(response, 400, "The key proxy needs a full http address.");
    return forward(request, response, { ...at, secure: false, session: held });
  }

  /**
   * Sends one request on, with the fake swapped for the real key where the key's addresses cover
   * this host, and the real key swapped back to the fake in the response.
   * @param {http.IncomingMessage} request @param {http.ServerResponse} response @param {Target} target
   */
  async function forward(request, response, target) {
    const held = target.session;
    let found;
    try {
      found = await keys.resolve([...held.run.fakes.keys()]);
    } catch {
      return refuse(response, 502, "Arden could not read its saved keys, so nothing was sent.");
    }
    const covered = found.filter((key) =>
      key.addresses.some((address) => addressCovers(address, target))
    );
    if (!target.secure && !(await reachable(held, target.host, covered.length > 0)))
      return refuse(response, 403, "A sandboxed command cannot reach this machine's services.");
    const pathAndQuery = target.secure ? (request.url ?? "/") : pathOf(request.url ?? "/");
    /** @type {{ name: string, fake: string, value: string }[]} */
    const swaps = [];
    for (const [name, fake] of held.run.fakes) {
      const key = covered.find((candidate) => candidate.name === name);
      const inHeaders = Object.values(request.headers).some((value) =>
        [value ?? ""].flat().some((text) => text.includes(fake))
      );
      if (key === undefined) {
        // Deleted since the command started: its fake must not reach a listed address unswapped.
        if (inHeaders && !found.some((candidate) => candidate.name === name)) {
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
    /** @type {http.OutgoingHttpHeaders} */
    const headers = {};
    for (const [header, value] of Object.entries(request.headers)) {
      if (HOP_BY_HOP.has(header) || value === undefined) continue;
      headers[header] = swapped(value, swaps, "fake");
    }
    if (swaps.length > 0) headers["accept-encoding"] = "identity";
    const options = {
      host: target.host.replace(/^\[|\]$/g, ""),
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
      /** @type {http.OutgoingHttpHeaders} */
      const back = {};
      for (const [header, value] of Object.entries(incoming.headers)) {
        if (value === undefined || header === "connection" || header === "keep-alive") continue;
        back[header] = swapped(value, swaps, "real");
      }
      response.writeHead(incoming.statusCode ?? 502, incoming.statusMessage, back);
      if (swaps.length === 0) incoming.pipe(response);
      else incoming.pipe(realToFake(swaps)).pipe(response);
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
  }

  return Object.freeze({ session, close, certificate: authority.certificate });
}

/**
 * @param {string | string[]} value
 * @param {{ fake: string, value: string }[]} swaps
 * @param {"fake" | "real"} from which side is replaced
 * @returns {string | string[]}
 */
function swapped(value, swaps, from) {
  const one = (/** @type {string} */ text) =>
    swaps.reduce(
      (out, swap) =>
        from === "fake"
          ? replaceAll(out, swap.fake, swap.value)
          : replaceAll(out, swap.value, swap.fake),
      text
    );
  return Array.isArray(value) ? value.map(one) : one(value);
}

/**
 * Replaces each real key in a response body with its fake, across chunk edges. The two have
 * the same length, so Content-Length stays right.
 * @param {{ fake: string, value: string }[]} swaps
 */
function realToFake(swaps) {
  const keep = Math.max(...swaps.map((swap) => Buffer.byteLength(swap.value))) - 1;
  let carry = Buffer.alloc(0);
  const scrub = (/** @type {Buffer} */ bytes) => {
    let text = bytes.toString("latin1");
    for (const swap of swaps)
      text = replaceAll(
        text,
        Buffer.from(swap.value).toString("latin1"),
        Buffer.from(swap.fake).toString("latin1")
      );
    return Buffer.from(text, "latin1");
  };
  return new Transform({
    transform(chunk, _encoding, done) {
      const joined = scrub(Buffer.concat([carry, chunk]));
      const cut = Math.max(0, joined.length - keep);
      carry = joined.subarray(cut);
      done(null, joined.subarray(0, cut));
    },
    flush(done) {
      done(null, scrub(carry));
    }
  });
}

/** @param {string} text */
function decodeSafe(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** @param {string} url */
function pathOf(url) {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
}

/**
 * @param {string} authority "host:port" or "[v6]:port"
 * @param {number} fallback
 * @returns {{ host: string, port: number } | undefined}
 */
function targetOf(authority, fallback) {
  if (!URL.canParse(`http://${authority}`)) return undefined;
  const url = new URL(`http://${authority}`);
  if (url.username !== "" || url.pathname !== "/" || url.hostname === "") return undefined;
  const portText = /:(\d+)$/.exec(authority)?.[1];
  return {
    host: url.hostname.toLowerCase(),
    port: portText === undefined ? fallback : Number(portText)
  };
}

/** @param {string} address an IP address */
function isLocalAddress(address) {
  const list = new net.BlockList();
  list.addSubnet("127.0.0.0", 8, "ipv4");
  list.addSubnet("0.0.0.0", 8, "ipv4");
  list.addSubnet("169.254.0.0", 16, "ipv4");
  list.addAddress("::1", "ipv6");
  list.addAddress("::", "ipv6");
  list.addSubnet("fe80::", 10, "ipv6");
  const family = net.isIPv6(address) ? "ipv6" : "ipv4";
  return list.check(address, family) || /^::ffff:127\./i.test(address);
}

/** @param {string} host */
async function defaultLookup(host) {
  return (await dns.lookup(host)).address;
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

module.exports = { createKeyProxy, fakeShapedLike };
