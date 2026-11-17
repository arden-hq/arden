// The key proxy: how a command uses a saved key without anyone but this process holding it.
//
// A command gets a fake value in its environment and this proxy in HTTPS_PROXY / HTTP_PROXY.
// A connection to an address listed on one of the run's keys is opened here (with the proxy's
// own certificate authority, `vault-key-certs.cjs`), and the fake value in a request header is
// swapped for the real key as the request leaves. Every other connection is passed through
// untouched, so it only ever carries the fake. Anything the proxy cannot do safely is refused,
// never sent another way.
//
// The boundary: THE REAL KEY IS ONLY EVER SENT TO THE ADDRESSES THE OWNER LISTED. Swapping the
// real key back to the fake in a listed address's answer (and refusing answers it cannot read:
// compressed, encoded in transfer, in parts) is a best-effort last guard, not a promise: a listed
// service that hands the key back in another form (base64, an escape) would reveal it.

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

const PROXY_USER = "arden";
const MAX_SESSIONS = 256;
/** A run's keys end with the run (`end`); these bound a run that never says it ended. */
const SESSION_IDLE_MS = 60 * 60 * 1_000;
const SESSION_LIFETIME_MS = 6 * 60 * 60 * 1_000;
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
 *   by the key's id: a key deleted and added again under its name has a new id, so a run allowed
 *   the old one never gets the new one
 * @typedef {"all" | "remote"} ProxyReach
 *   all: the command may reach this machine's own services anyway (host access).
 *   remote: a sandboxed command that may not; only a local address listed on its key is let through.
 * @typedef {{
 *   runId: string,
 *   tokens: Partial<Record<ProxyReach, string>>,
 *   fakes: Map<string, { name: string, fake: string }>,
 *   usedAt: number,
 *   createdAt: number,
 *   sockets: Set<import("node:stream").Duplex>,
 * }} RunKeys one run's fakes by key id, a proxy token for each reach its commands asked for, and the
 *   connections opened with them (closed when the run's session ends)
 * @typedef {{ run: RunKeys, reach: ProxyReach }} Session what a token stands for
 * @typedef {{
 *   keys: { id: string, name: string, fake: string }[],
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
 *   now?: () => number,
 *   openTunnel?: (port: number, host: string) => net.Socket,
 * }} options
 *   `directory` holds the certificate files commands read; `upstreamCa` adds roots for the
 *   real servers (tests); `lookup` resolves a host for the local-address check; `now` is the clock; `openTunnel` opens a passed-through connection (tests).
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
  const upstreamRoots =
    upstreamCa.length === 0 ? undefined : [...tls.rootCertificates, ...upstreamCa];

  const intercept = http.createServer((request, response) => {
    const socket = /** @type {tls.TLSSocket & { arden?: Target }} */ (request.socket);
    const target = socket.arden;
    if (target === undefined) return refuse(response, 500, "The key proxy lost the connection.");
    void forward(request, response, target);
  });

  /**
   * Where one request goes: the host and port it named, and the address the proxy checked and
   * connects to (undefined: connect by name, for a command that may reach this machine anyway).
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
        resolve({ port: address.port, caFile, caBundleFile });
      });
    });
    return started;
  }

  /**
   * The fake values and proxy details for a run's keys. The same run gets the same fakes, so a
   * command still running keeps working. Ids with no saved key come back in `missing`.
   * @param {{ runId: string, ids: readonly string[], reach: ProxyReach }} input
   * @returns {Promise<KeySession>}
   */
  async function session({ runId, ids, reach }) {
    const listening = await start();
    const found = await keys.resolve(ids);
    const at = now();
    prune(at);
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

  /** Every run's session ends: the engine that asked for them is gone. @returns {number} */
  function endAll() {
    const runIds = [...sessions.keys()];
    for (const runId of runIds) end(runId);
    return runIds.length;
  }

  /** @param {RunKeys} held @param {number} at */
  const expired = (held, at) =>
    at - held.usedAt >= SESSION_IDLE_MS || at - held.createdAt >= SESSION_LIFETIME_MS;

  /** @param {string} runId */
  function end(runId) {
    const held = sessions.get(runId);
    if (held === undefined) return false;
    sessions.delete(runId);
    for (const token of Object.values(held.tokens)) if (token !== undefined) byToken.delete(token);
    // A connection kept alive past the end must not carry the key again.
    for (const socket of held.sockets) socket.destroy();
    held.sockets.clear();
    return true;
  }

  /**
   * Whether a session a connection was opened with is still the run's, and in time. Checked on
   * every request, so a kept-alive connection stops with its run.
   * @param {Session} held
   */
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
    held.run.sockets.add(socket);
    socket.once("close", () => held.run.sockets.delete(socket));
  }

  /** @param {number} at */
  function prune(at) {
    for (const [runId, held] of sessions)
      if (expired(held, at) || sessions.size > MAX_SESSIONS) end(runId);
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
    const held = byToken.get(token);
    if (held === undefined) return undefined;
    const at = now();
    if (expired(held.run, at)) {
      prune(at);
      return undefined;
    }
    held.run.usedAt = at;
    return held;
  }

  /**
   * Whether a run's key covers this host and port, read fresh from the vault so a key deleted or
   * re-addressed in Settings stops at once.
   * @param {Session} held @param {{ host: string, port: number, secure: boolean }} at
   */
  async function coveredKeys(held, at) {
    const ids = [...held.run.fakes.keys()];
    if (ids.length === 0) return [];
    const found = await keys.resolve(ids);
    return found.filter((key) => key.addresses.some((address) => addressCovers(address, at)));
  }

  /**
   * A sandboxed command may not reach this machine's services through the proxy, except an
   * address its own key lists. The name is resolved once, and the proxy connects to the address
   * it checked, so a second lookup cannot point it elsewhere.
   * @param {Session} held @param {string} host @param {boolean} listed
   * @returns {Promise<{ reachable: false } | { reachable: true, address: string | undefined }>}
   */
  async function reach(held, host, listed) {
    if (held.reach === "all" || listed) return { reachable: true, address: undefined };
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

  /** A plain-http request through the proxy (absolute-form URL). @param {http.IncomingMessage} request @param {http.ServerResponse} response */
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
    return forward(request, response, { ...at, secure: false, session: held, address: undefined });
  }

  /**
   * Sends one request on, with the fake swapped for the real key where the key's addresses cover
   * this host, and the real key swapped back to the fake in the response.
   * @param {http.IncomingMessage} request @param {http.ServerResponse} response @param {Target} target
   */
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
    // Origin form only: the target is the one checked above, whatever the request line names.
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
        // Deleted since the command started: its fake must not reach a listed address unswapped.
        if (inHeaders && !found.some((candidate) => candidate.id === id)) {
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
    // Every key this host may get is swapped back to its fake in the answer, sent or not.
    const answered = covered.flatMap((key) => {
      const fake = held.run.fakes.get(key.id)?.fake;
      return fake === undefined || fake.length !== key.value.length
        ? []
        : [{ name: key.name, fake, value: key.value }];
    });
    /** @type {http.OutgoingHttpHeaders} */
    const headers = {};
    for (const [header, value] of Object.entries(request.headers)) {
      if (HOP_BY_HOP.has(header) || header === "host" || value === undefined) continue;
      headers[header] = swapped(value, swaps, "fake");
    }
    headers.host = hostHeader(target);
    if (answered.length > 0) {
      // Best effort only: the boundary is that the key goes only to its listed addresses. The answer
      // is still read for the key, so it must come whole and uncompressed.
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
      if (answered.length > 0 && encoding !== "identity" && encoding !== "") {
        incoming.destroy();
        return refuse(
          response,
          502,
          "The address answered compressed, so Arden could not check the answer for the key."
        );
      }
      if (answered.length > 0 && (transfer !== "chunked" || incoming.statusCode === 206)) {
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
        if (value === undefined || header === "connection" || header === "keep-alive") continue;
        // The proxy frames the answer itself: it may change as it is read.
        if (header === "transfer-encoding") continue;
        if (answered.length > 0 && header === "content-length") continue;
        back[header] = swapped(value, answered, "real");
      }
      response.writeHead(incoming.statusCode ?? 502, incoming.statusMessage, back);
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
  }

  return Object.freeze({ session, end, endAll, close, certificate: authority.certificate });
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

/**
 * A request target as a path on its host: "/a?b" as it is, an absolute "http://h/a?b" as
 * "/a?b". Anything else (an authority, "*") has no path to send.
 * @param {string} target
 * @returns {string | undefined}
 */
function originForm(target) {
  if (target.startsWith("/")) return target;
  if (!/^https?:\/\//i.test(target) || !URL.canParse(target)) return undefined;
  const parsed = new URL(target);
  return `${parsed.pathname}${parsed.search}`;
}

/** The Host header for a target: its host, and its port when not the scheme's default. @param {{ host: string, port: number, secure: boolean }} target */
function hostHeader(target) {
  const host =
    target.host.includes(":") && !target.host.startsWith("[") ? `[${target.host}]` : target.host;
  return target.port === (target.secure ? 443 : 80) ? host : `${host}:${target.port}`;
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

/**
 * An address on this machine or no machine: loopback, unspecified, link-local, and the IPv6 forms
 * that wrap them (an IPv4-mapped or IPv4-compatible address is checked as its IPv4 address).
 * @param {string} input an IP address
 */
function isLocalAddress(input) {
  const address = ipv4Inside(input) ?? input;
  const list = new net.BlockList();
  list.addSubnet("127.0.0.0", 8, "ipv4");
  list.addSubnet("0.0.0.0", 8, "ipv4");
  list.addSubnet("169.254.0.0", 16, "ipv4");
  list.addAddress("::1", "ipv6");
  list.addAddress("::", "ipv6");
  list.addSubnet("fe80::", 10, "ipv6");
  return list.check(address, net.isIPv6(address) ? "ipv6" : "ipv4");
}

/**
 * The IPv4 address inside an IPv4-mapped (::ffff:a.b.c.d) or IPv4-compatible (::a.b.c.d) IPv6
 * address, in either spelling (dotted or hex groups); undefined for any other address.
 * @param {string} address
 * @returns {string | undefined}
 */
function ipv4Inside(address) {
  if (!net.isIPv6(address)) return undefined;
  const lower = address.toLowerCase();
  const dotted = /^(?:0{0,4}:){0,5}(?:0{0,4}|ffff):((?:\d{1,3}\.){3}\d{1,3})$/.exec(
    lower.replace(/^::/, "0::")
  );
  const [head = "", tail] = lower.split("::");
  const left = head === "" ? [] : head.split(":");
  const right = tail === undefined || tail === "" ? [] : tail.split(":");
  if (right.some((group) => group.includes(".")) || left.some((group) => group.includes(".")))
    return dotted?.[1];
  const fill = tail === undefined ? [] : Array(8 - left.length - right.length).fill("0");
  const groups = [...left, ...fill, ...right].map((group) => Number.parseInt(group, 16));
  if (groups.length !== 8 || groups.slice(0, 5).some((group) => group !== 0)) return undefined;
  if (groups[5] !== 0xffff && groups[5] !== 0) return undefined;
  const high = groups[6] ?? 0;
  const low = groups[7] ?? 0;
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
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
