// Run: bun test (from apps/desktop). The key proxy (electron/vault-key-proxy.cjs): a listed address
// gets the real key, every other address only the fake, and what it cannot swap it refuses.
import { useVendorSource } from "./electronVendor";
import { afterAll, describe, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import http from "node:http";
import tls from "node:tls";
import net from "node:net";
import https from "node:https";
import { tmpdir } from "node:os";
import zlib from "node:zlib";
import path from "node:path";

useVendorSource();
const { createKeyProxy, fakeShapedLike } = await import("../electron/vault-key-proxy.cjs");
const { createCertificateAuthority } = await import("../electron/vault-key-certs.cjs");

const REAL = "tdk_Real1234567890abcdefXYZ";
const KEY_ID = "a".repeat(24);
/** The fake a session gave its (only) key. */
const fakeOf = (session: { keys: ReadonlyArray<{ fake: string }> }): string => session.keys[0]?.fake ?? "";

interface Seen {
  readonly authorization: string | undefined;
}

/** A stand-in for a service: records the Authorization it got and echoes it in the body. */
function echoServer(seen: Seen[], tlsOptions?: { key: string; cert: string }) {
  const handler = (request: http.IncomingMessage, response: http.ServerResponse) => {
    seen.push({ authorization: request.headers.authorization });
    response.setHeader("x-echo", request.headers.authorization ?? "");
    response.end(`you sent ${request.headers.authorization ?? "nothing"}`);
  };
  const server = tlsOptions === undefined ? http.createServer(handler) : https.createServer(tlsOptions, handler);
  return new Promise<{ port: number; close: () => void }>((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({ port: portOf(server.address()), close: () => server.close() })
    )
  );
}

/** curl through the proxy, as a command would: the fake from the environment in a header. */
function curl(proxyUrl: string, caFile: string, fake: string, url: string): Promise<string> {
  return new Promise((resolve) =>
    execFile(
      "curl",
      ["-sS", "-D", "-", "--cacert", caFile, "-H", `Authorization: Bearer ${fake}`, url],
      { env: { ...process.env, http_proxy: proxyUrl, https_proxy: proxyUrl, HTTPS_PROXY: proxyUrl, NO_PROXY: "", no_proxy: "" } },
      (_error, stdout, stderr) => resolve(`${stdout}${stderr}`)
    )
  );
}

function portOf(address: ReturnType<http.Server["address"]>): number {
  if (address === null || typeof address === "string") throw new Error("not listening");
  return address.port;
}

const closers: Array<() => void> = [];
afterAll(() => {
  for (const close of closers) close();
});

const directory = () => mkdtempSync(path.join(tmpdir(), "arden-key-proxy-test-"));

describe("fake values", () => {
  test("have the key's length and shape, and never its letters", () => {
    const fake = fakeShapedLike(REAL);
    expect(fake).toHaveLength(REAL.length);
    expect(fake).not.toBe(REAL);
    expect(fake.replace(/[a-z]/g, "a").replace(/[A-Z]/g, "A").replace(/[0-9]/g, "0")).toBe(
      REAL.replace(/[a-z]/g, "a").replace(/[A-Z]/g, "A").replace(/[0-9]/g, "0")
    );
    // Drawn from randomness only: the same key gives a different fake each time.
    expect(fakeShapedLike(REAL)).not.toBe(fake);
  });
});

describe("the key proxy", () => {
  test("a listed address gets the real key; another address and the command get only the fake", async () => {
    const listedSeen: Seen[] = [];
    const otherSeen: Seen[] = [];
    const listed = await echoServer(listedSeen);
    const other = await echoServer(otherSeen);
    closers.push(listed.close, other.close);
    const keys = {
      resolve: async (ids: readonly string[]) =>
        ids.includes(KEY_ID) ? [{ id: KEY_ID, name: "Todoist", value: REAL, addresses: [`localhost:${listed.port}`] }] : []
    };
    const proxy = createKeyProxy({ keys, directory: directory() });
    closers.push(proxy.close);
    const session = await proxy.session({ runId: "run-1", ids: [KEY_ID], reach: "all" });
    const fake = fakeOf(session);
    expect(fake).not.toBe(REAL);

    const listedOut = await curl(session.proxyUrl, session.caFile, fake, `http://localhost:${listed.port}/tasks`);
    expect(listedSeen).toEqual([{ authorization: `Bearer ${REAL}` }]);
    // The service echoed the key; the command reads the fake back, in the body and the header.
    expect(listedOut).not.toContain(REAL);
    expect(listedOut).toContain(`you sent Bearer ${fake}`);
    expect(listedOut.toLowerCase()).toContain(`x-echo: bearer ${fake.toLowerCase()}`);

    const otherOut = await curl(session.proxyUrl, session.caFile, fake, `http://127.0.0.1:${other.port}/`);
    expect(otherSeen).toEqual([{ authorization: `Bearer ${fake}` }]);
    expect(otherOut).not.toContain(REAL);
  });

  test("opens https to a listed host with its own authority and swaps the key there", async () => {
    const upstreamAuthority = createCertificateAuthority();
    const seen: Seen[] = [];
    const service = await echoServer(seen, upstreamAuthority.hostCertificate("localhost"));
    closers.push(service.close);
    const keys = {
      resolve: async () => [{ id: KEY_ID, name: "Todoist", value: REAL, addresses: [`localhost:${service.port}`] }]
    };
    const proxy = createKeyProxy({ keys, directory: directory(), upstreamCa: [upstreamAuthority.certificate] });
    closers.push(proxy.close);
    const session = await proxy.session({ runId: "run-2", ids: [KEY_ID], reach: "all" });
    const fake = fakeOf(session);
    const out = await curl(session.proxyUrl, session.caFile, fake, `https://localhost:${service.port}/`);
    expect(seen).toEqual([{ authorization: `Bearer ${REAL}` }]);
    expect(out).toContain(`you sent Bearer ${fake}`);
    expect(out).not.toContain(REAL);
  });

  test("refuses what it cannot swap safely, and never sends it another way", async () => {
    const seen: Seen[] = [];
    const service = await echoServer(seen);
    closers.push(service.close);
    let failing = false;
    let saved = true;
    const keys = {
      resolve: async () => {
        if (failing) throw new Error("vault locked");
        return saved ? [{ id: KEY_ID, name: "Todoist", value: REAL, addresses: [`localhost:${service.port}`] }] : [];
      }
    };
    const proxy = createKeyProxy({ keys, directory: directory() });
    closers.push(proxy.close);
    const session = await proxy.session({ runId: "run-3", ids: [KEY_ID], reach: "all" });
    const fake = fakeOf(session);
    const base = `http://localhost:${service.port}`;

    expect(await curl(session.proxyUrl, session.caFile, fake, `${base}/?key=${fake}`)).toContain(
      "Arden adds the Todoist key only in a request header"
    );
    failing = true;
    expect(await curl(session.proxyUrl, session.caFile, fake, base)).toContain("could not read its saved keys");
    failing = false;
    saved = false;
    expect(await curl(session.proxyUrl, session.caFile, fake, base)).toContain("The Todoist key is no longer saved");
    const noToken = session.proxyUrl.replace(/arden:[0-9a-f]+@/, "");
    expect(await curl(noToken, session.caFile, fake, base)).toContain("407");
    expect(seen).toEqual([]);
  });

  test("a key deleted and added again under its name is not sent for a run allowed the old one", async () => {
    // The third security review's proof (poc3 step 1): the proxy found keys by name, so the new key
    // (new id, new value of the same length) went out on the old run's token.
    const seen: Seen[] = [];
    const service = await echoServer(seen);
    closers.push(service.close);
    const NEW = "tdk_NEWKEYVAL_TWO_9876abcde";
    let store = [{ id: KEY_ID, name: "Todoist", value: REAL, addresses: [`localhost:${service.port}`] }];
    const keys = { resolve: async (ids: readonly string[]) => store.filter((key) => ids.includes(key.id)) };
    const proxy = createKeyProxy({ keys, directory: directory() });
    closers.push(proxy.close);
    const session = await proxy.session({ runId: "run-readded", ids: [KEY_ID], reach: "all" });
    const fake = fakeOf(session);
    store = [{ id: "b".repeat(24), name: "Todoist", value: NEW, addresses: [`localhost:${service.port}`] }];
    expect(await curl(session.proxyUrl, session.caFile, fake, `http://localhost:${service.port}/`)).toContain(
      "The Todoist key is no longer saved"
    );
    expect(seen).toEqual([]);
    // Asked again by the old id, the run gets nothing for the new key.
    expect(await proxy.session({ runId: "run-readded", ids: [KEY_ID], reach: "all" })).toMatchObject({
      keys: [],
      missing: [KEY_ID]
    });
  });

  test("a sandboxed command reaches only the local addresses its key lists", async () => {
    const seen: Seen[] = [];
    const listed = await echoServer(seen);
    const local = await echoServer(seen);
    closers.push(listed.close, local.close);
    const keys = {
      resolve: async () => [{ id: KEY_ID, name: "Todoist", value: REAL, addresses: [`localhost:${listed.port}`] }]
    };
    const proxy = createKeyProxy({ keys, directory: directory() });
    closers.push(proxy.close);
    const session = await proxy.session({ runId: "run-4", ids: [KEY_ID], reach: "remote" });
    const fake = fakeOf(session);
    expect(await curl(session.proxyUrl, session.caFile, fake, `http://127.0.0.1:${local.port}/`)).toContain(
      "cannot reach this machine's services"
    );
    await curl(session.proxyUrl, session.caFile, fake, `http://localhost:${listed.port}/`);
    expect(seen).toEqual([{ authorization: `Bearer ${REAL}` }]);
  });
});

/** One raw request through the proxy, as a command could send it: any Host, any request target. */
function rawRequest(input: {
  proxyUrl: string;
  target: string;
  headers: Record<string, string>;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  const proxy = new URL(input.proxyUrl);
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: "127.0.0.1",
        port: Number(proxy.port),
        path: input.target,
        headers: {
          "proxy-authorization": `Basic ${Buffer.from(`arden:${proxy.password}`).toString("base64")}`,
          ...input.headers
        }
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) })
        );
      }
    );
    request.on("error", reject);
    request.end();
  });
}

describe("the key proxy against a hostile command or service", () => {
  test("refuses a compressed answer from a listed host, so the key cannot come back inside it", async () => {
    // The reviewer's proof (gzip.cjs): the service echoes the key gzipped and ignores accept-encoding.
    const seen: Array<{ host: string | undefined; encoding: string | undefined }> = [];
    const service = http.createServer((request, response) => {
      seen.push({ host: request.headers.host, encoding: request.headers["accept-encoding"] });
      const body = zlib.gzipSync(`got ${request.headers.authorization}`);
      response.writeHead(200, { "content-encoding": "gzip", "x-echo": request.headers.authorization ?? "" });
      response.end(body);
    });
    const port = await new Promise<number>((resolve) =>
      service.listen(0, "127.0.0.1", () => resolve(portOf(service.address())))
    );
    closers.push(() => service.close());
    const keys = {
      resolve: async () => [{ id: KEY_ID, name: "T", value: REAL, addresses: [`127.0.0.1:${port}`] }]
    };
    const proxy = createKeyProxy({ keys, directory: directory() });
    closers.push(proxy.close);
    const session = await proxy.session({ runId: "run-gzip", ids: [KEY_ID], reach: "all" });
    const fake = fakeOf(session);
    const answer = await rawRequest({
      proxyUrl: session.proxyUrl,
      target: `http://127.0.0.1:${port}/`,
      headers: { authorization: `Bearer ${fake}`, host: "evil.example", "accept-encoding": "gzip" }
    });
    expect(answer.status).toBe(502);
    expect(answer.body.toString()).toContain("answered compressed");
    expect(answer.body.includes(REAL)).toBe(false);
    expect(JSON.stringify(answer.headers)).not.toContain(REAL);
    // The proxy asked for the answer uncompressed, and named the host the request went to.
    expect(seen).toEqual([{ host: `127.0.0.1:${port}`, encoding: "identity" }]);
  });

  test("sends the Host of the checked target and the path only, never the command's own", async () => {
    const seen: Array<{ host: string | undefined; url: string | undefined }> = [];
    const service = http.createServer((request, response) => {
      seen.push({ host: request.headers.host, url: request.url });
      response.end("ok");
    });
    const port = await new Promise<number>((resolve) =>
      service.listen(0, "127.0.0.1", () => resolve(portOf(service.address())))
    );
    closers.push(() => service.close());
    const keys = { resolve: async () => [{ id: KEY_ID, name: "T", value: REAL, addresses: [`localhost:${port}`] }] };
    const proxy = createKeyProxy({ keys, directory: directory() });
    closers.push(proxy.close);
    const session = await proxy.session({ runId: "run-host", ids: [KEY_ID], reach: "all" });
    await rawRequest({
      proxyUrl: session.proxyUrl,
      target: `http://localhost:${port}/tasks?x=1`,
      headers: { authorization: `Bearer ${fakeOf(session)}`, host: "api.other.example" }
    });
    expect(seen).toEqual([{ host: `localhost:${port}`, url: "/tasks?x=1" }]);
  });

  test("refuses a finished run's token, and any token past its lifetime", async () => {
    const seen: Seen[] = [];
    const service = await echoServer(seen);
    closers.push(service.close);
    let clock = 0;
    const keys = { resolve: async () => [{ id: KEY_ID, name: "T", value: REAL, addresses: [`localhost:${service.port}`] }] };
    const proxy = createKeyProxy({ keys, directory: directory(), now: () => clock });
    closers.push(proxy.close);
    const finished = await proxy.session({ runId: "run-done", ids: [KEY_ID], reach: "all" });
    expect(proxy.end("run-done")).toBe(true);
    const target = `http://localhost:${service.port}/`;
    const fake = fakeOf(finished);
    expect((await rawRequest({ proxyUrl: finished.proxyUrl, target, headers: { authorization: `Bearer ${fake}` } })).status).toBe(407);
    const long = await proxy.session({ runId: "run-long", ids: [KEY_ID], reach: "all" });
    // Used every 30 minutes, it still ends 6 hours after it began.
    for (clock = 0; clock < 6 * 60 * 60 * 1000; clock += 30 * 60 * 1000)
      expect((await rawRequest({ proxyUrl: long.proxyUrl, target, headers: {} })).status).toBe(200);
    expect((await rawRequest({ proxyUrl: long.proxyUrl, target, headers: {} })).status).toBe(407);
    expect(seen.map((entry) => entry.authorization)).not.toContain(`Bearer ${REAL}`);
  });

  test("connects a sandboxed command to the address it checked, never to a second lookup", async () => {
    const service = await echoServer([]);
    closers.push(service.close);
    const lookups: string[] = [];
    const connected: string[] = [];
    const keys = { resolve: async () => [{ id: KEY_ID, name: "T", value: REAL, addresses: ["api.listed.example"] }] };
    const proxy = createKeyProxy({
      keys,
      directory: directory(),
      // The name checks out as a public address once; a second lookup could say 127.0.0.1.
      lookup: async (host: string) => {
        lookups.push(host);
        return "203.0.113.10";
      },
      openTunnel: (_port: number, host: string) => {
        connected.push(host);
        return net.connect(service.port, "127.0.0.1");
      }
    });
    closers.push(proxy.close);
    const session = await proxy.session({ runId: "run-dns", ids: [KEY_ID], reach: "remote" });
    const url = new URL(session.proxyUrl);
    const status = await new Promise<number>((resolve, reject) => {
      const request = http.request({
        host: "127.0.0.1",
        port: Number(url.port),
        method: "CONNECT",
        path: "rebind.example:443",
        headers: { "proxy-authorization": `Basic ${Buffer.from(`arden:${url.password}`).toString("base64")}` }
      });
      request.on("connect", (response, socket) => {
        socket.destroy();
        resolve(response.statusCode ?? 0);
      });
      request.on("error", reject);
      request.end();
    });
    expect(status).toBe(200);
    expect(lookups).toEqual(["rebind.example"]);
    expect(connected).toEqual(["203.0.113.10"]);
  });
});

// The second security review's proof (poc2/poc.cjs), as tests: a hand-written TLS service behind
// the proxy, reached over one kept-alive connection, answering the way an attacker would.
const upstreamAuthority = createCertificateAuthority();

function tlsService(answer: (socket: tls.TLSSocket, request: { auth: string | undefined; head: string }) => void) {
  const issued = upstreamAuthority.hostCertificate("localhost");
  const seen: Array<string | undefined> = [];
  const server = tls.createServer({ key: issued.key, cert: issued.cert }, (socket) => {
    let buffer = "";
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("latin1");
      for (let end = buffer.indexOf("\r\n\r\n"); end >= 0; end = buffer.indexOf("\r\n\r\n")) {
        const head = buffer.slice(0, end);
        buffer = buffer.slice(end + 4);
        const auth = /authorization: (.*)/i.exec(head)?.[1];
        seen.push(auth);
        answer(socket, { auth, head });
      }
    });
    socket.on("error", () => undefined);
  });
  return new Promise<{ port: number; seen: Array<string | undefined>; close: () => void }>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve({ port: portOf(server.address()), seen, close: () => server.close() }))
  );
}

function tunnelThrough(proxyUrl: string, proxyCa: string, port: number): Promise<tls.TLSSocket> {
  const proxy = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    const raw = net.connect(Number(proxy.port), "127.0.0.1", () =>
      raw.write(
        `CONNECT localhost:${port} HTTP/1.1\r\nHost: localhost:${port}\r\nProxy-Authorization: Basic ${Buffer.from(`arden:${proxy.password}`).toString("base64")}\r\n\r\n`
      )
    );
    raw.once("data", (chunk: Buffer) => {
      if (!/ 200 /.test(chunk.toString())) return reject(new Error(chunk.toString()));
      const secure = tls.connect({ socket: raw, servername: "localhost", ca: [proxyCa] }, () => resolve(secure));
      secure.on("error", reject);
    });
    raw.on("error", reject);
  });
}

function sendOn(socket: tls.TLSSocket, path: string, fake: string, extra = ""): Promise<Buffer> {
  return new Promise((resolve) => {
    let out = Buffer.alloc(0);
    const take = (chunk: Buffer) => {
      out = Buffer.concat([out, chunk]);
    };
    socket.on("data", take);
    if (!socket.destroyed)
      socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ${fake}\r\n${extra}\r\n`);
    setTimeout(() => {
      socket.off("data", take);
      resolve(out);
    }, 300);
  });
}

describe("the key proxy against the second review's attacks", () => {
  const proxyFor = async (port: number, now?: () => number) => {
    const keys = { resolve: async () => [{ id: KEY_ID, name: "Todoist", value: REAL, addresses: [`localhost:${port}`] }] };
    const proxy = createKeyProxy({
      keys,
      directory: directory(),
      upstreamCa: [upstreamAuthority.certificate],
      ...(now === undefined ? {} : { now })
    });
    closers.push(proxy.close);
    return proxy;
  };

  test("a kept-alive connection carries no key after the run ends, or after six hours", async () => {
    const service = await tlsService((socket) => socket.write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"));
    closers.push(service.close);
    let clock = 0;
    const proxy = await proxyFor(service.port, () => clock);
    const ended = await proxy.session({ runId: "run-keep", ids: [KEY_ID], reach: "all" });
    const socket = await tunnelThrough(ended.proxyUrl, proxy.certificate, service.port);
    await sendOn(socket, "/1", fakeOf(ended));
    proxy.end("run-keep");
    await sendOn(socket, "/2", fakeOf(ended));
    expect(service.seen).toEqual([`Bearer ${REAL}`]);

    const aged = await proxy.session({ runId: "run-old", ids: [KEY_ID], reach: "all" });
    const kept = await tunnelThrough(aged.proxyUrl, proxy.certificate, service.port);
    for (clock = 0; clock < 6 * 60 * 60 * 1000; clock += 30 * 60 * 1000) await sendOn(kept, "/", fakeOf(aged));
    const seenBefore = service.seen.length;
    await sendOn(kept, "/late", fakeOf(aged));
    expect(service.seen).toHaveLength(seenBefore);
  });

  test("refuses an answer with a transfer coding other than chunked", async () => {
    const service = await tlsService((socket, { auth }) => {
      const body = zlib.gzipSync(Buffer.from(`you sent ${auth}`));
      socket.write(`HTTP/1.1 200 OK\r\nTransfer-Encoding: gzip, chunked\r\n\r\n${body.length.toString(16)}\r\n`);
      socket.write(body);
      socket.write("\r\n0\r\n\r\n");
    });
    closers.push(service.close);
    const proxy = await proxyFor(service.port);
    const session = await proxy.session({ runId: "run-te", ids: [KEY_ID], reach: "all" });
    const socket = await tunnelThrough(session.proxyUrl, proxy.certificate, service.port);
    const out = await sendOn(socket, "/", fakeOf(session));
    expect(out.toString("latin1").split("\r\n")[0]).toContain("502");
    expect(out.toString("latin1")).not.toContain("gzip");
    expect(out.includes(REAL)).toBe(false);
  });

  test("drops Range from a request that carries a key, and refuses a partial answer", async () => {
    const service = await tlsService((socket, { auth, head }) => {
      const full = Buffer.from(`you sent ${auth}`);
      const range = /range: bytes=(\d+)-(\d*)/i.exec(head);
      if (range === null) {
        socket.write(`HTTP/1.1 200 OK\r\nContent-Length: ${full.length}\r\n\r\n`);
        socket.write(full);
        return;
      }
      const from = Number(range[1]);
      const to = range[2] === "" ? full.length - 1 : Number(range[2]);
      const part = full.subarray(from, to + 1);
      socket.write(`HTTP/1.1 206 Partial Content\r\nContent-Range: bytes ${from}-${to}/${full.length}\r\nContent-Length: ${part.length}\r\n\r\n`);
      socket.write(part);
    });
    closers.push(service.close);
    const proxy = await proxyFor(service.port);
    const session = await proxy.session({ runId: "run-range", ids: [KEY_ID], reach: "all" });
    const socket = await tunnelThrough(session.proxyUrl, proxy.certificate, service.port);
    const fake = fakeOf(session);
    const first = await sendOn(socket, "/", fake, "Range: bytes=0-29\r\n");
    const second = await sendOn(socket, "/", fake, "Range: bytes=30-\r\n");
    const joined = Buffer.concat([first, second]).toString("latin1");
    expect(joined).not.toContain(REAL);
    expect(joined).not.toContain(REAL.slice(0, 14));
    expect(joined).not.toContain("206");
  });

  test("a sandboxed command cannot reach this Mac through an IPv4-mapped IPv6 address", async () => {
    const seen: Seen[] = [];
    const local = await echoServer(seen);
    closers.push(local.close);
    const keys = { resolve: async () => [{ id: KEY_ID, name: "T", value: REAL, addresses: ["api.listed.example"] }] };
    const proxy = createKeyProxy({ keys, directory: directory() });
    closers.push(proxy.close);
    const session = await proxy.session({ runId: "run-mapped", ids: [KEY_ID], reach: "remote" });
    for (const host of ["[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "[::ffff:0:0]", "[::127.0.0.1]"]) {
      const answer = await rawRequest({ proxyUrl: session.proxyUrl, target: `http://${host}:${local.port}/`, headers: {} });
      expect([host, answer.status]).toEqual([host, 403]);
    }
    expect(seen).toEqual([]);
  });
});

describe("the engine process and the key sessions", () => {
  test("every run's key session ends when the engine process exits", async () => {
    const { EventEmitter } = await import("node:events");
    const { PassThrough } = await import("node:stream");
    const { createServerSupervisor } = await import("../electron/server-supervisor.cjs");
    const { createVaultHost } = await import("../electron/vault-host.cjs");
    const { createVaultKeys } = await import("../electron/vault-keys.cjs");
    const { createSiteSecrets } = await import("../electron/site-secrets.cjs");
    const seen: Seen[] = [];
    const service = await echoServer(seen);
    closers.push(service.close);
    const documents = new Map<string, unknown>();
    const storage = {
      readDocument: async (target: { documentKey: string }) => documents.get(target.documentKey) ?? null,
      writeDocument: async (target: { documentKey: string }, value: unknown) => {
        documents.set(target.documentKey, structuredClone(value));
      }
    };
    await createVaultKeys({ vault: storage }).save({ name: "Todoist", value: REAL, addresses: [`localhost:${service.port}`] });
    const host = createVaultHost({ vault: storage, siteSecrets: createSiteSecrets({ vault: storage }), tempDirectory: directory() });
    closers.push(host.close);
    const vault = host.brokerVault({
      ...storage,
      clearDocument: async () => {},
      read: async () => null,
      write: async () => {},
      clear: async () => {},
      resolveClient: async () => null,
      readTransportSecrets: async () => null,
      writeTransportSecrets: async () => {},
      clearTransportSecrets: async () => {}
    });
    const [saved] = await host.keys.list();
    const environment = await vault.keyEnvironment({ runId: "run-crash", ids: [saved?.id ?? ""], reach: "all" });
    const fake = environment.variables.TODOIST_API_KEY ?? "";
    const base = `http://localhost:${service.port}/`;
    expect(await curl(environment.proxyUrl, environment.caFile, fake, base)).toContain("you sent");

    // An engine process that starts and then dies.
    const children: Array<InstanceType<typeof EventEmitter>> = [];
    const utilityProcess = {
      fork: () => {
        const child = Object.assign(new EventEmitter(), {
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          pid: 1,
          postMessage: () => {},
          kill: () => {}
        });
        children.push(child);
        return child;
      }
    };
    const supervisor = createServerSupervisor({
      utilityProcess,
      modulePath: "/nonexistent/arden-server.js",
      databasePath: path.join(directory(), "arden.db"),
      rendererOrigin: "http://localhost",
      version: "0.0.0-test",
      credentialVault: vault
    });
    const started = supervisor.start().catch(() => undefined);
    while (children.length === 0) await new Promise((resolve) => setTimeout(resolve, 10));
    children[0]?.emit("exit", 1);
    await supervisor.stop().catch(() => undefined);
    await started;
    expect(await curl(environment.proxyUrl, environment.caFile, fake, base)).toContain("407");
    expect(seen).toEqual([{ authorization: `Bearer ${REAL}` }]);
  });
});

describe("the certificate folder", () => {
  test("is made owner-only, and a link or a file in its place is refused", async () => {
    const { lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync, readlinkSync } = await import("node:fs");
    const { prepareCertificateFolder, writeCertificateFile } = await import("../electron/vault-key-certs.cjs");
    const root = directory();
    const fresh = path.join(root, "fresh");
    prepareCertificateFolder(fresh);
    expect(lstatSync(fresh).mode & 0o777).toBe(0o700);
    const open = path.join(root, "open");
    mkdirSync(open, { mode: 0o777 });
    prepareCertificateFolder(open);
    expect(lstatSync(open).mode & 0o777).toBe(0o700);

    const elsewhere = path.join(root, "elsewhere");
    mkdirSync(elsewhere);
    const linked = path.join(root, "linked");
    symlinkSync(elsewhere, linked);
    expect(() => prepareCertificateFolder(linked)).toThrow("not a folder");
    const plainFile = path.join(root, "plain");
    writeFileSync(plainFile, "x");
    expect(() => prepareCertificateFolder(plainFile)).toThrow("not a folder");

    // A link planted where a certificate goes is replaced, and its target is not written.
    const target = path.join(elsewhere, "victim.txt");
    writeFileSync(target, "untouched");
    symlinkSync(target, path.join(fresh, "arden-key-proxy-ca.pem"));
    const file = writeCertificateFile(fresh, "arden-key-proxy-ca.pem", "CERT");
    expect(readFileSync(file, "utf8")).toBe("CERT");
    expect(lstatSync(file).isSymbolicLink()).toBe(false);
    expect(readFileSync(target, "utf8")).toBe("untouched");
    expect(() => readlinkSync(file)).toThrow();

    // The proxy refuses to start on a folder it may not use.
    const proxy = createKeyProxy({ keys: { resolve: async () => [] }, directory: linked });
    closers.push(proxy.close);
    await expect(proxy.session({ runId: "run-folder", ids: [KEY_ID], reach: "all" })).rejects.toThrow("not a folder");
  });

  test("a folder another user owns is refused", async () => {
    const { existsSync } = await import("node:fs");
    const { prepareCertificateFolder } = await import("../electron/vault-key-certs.cjs");
    // /var/empty belongs to root on macOS (and on most Linux systems that have it).
    if (process.getuid?.() === 0 || !existsSync("/var/empty")) return;
    expect(() => prepareCertificateFolder("/var/empty")).toThrow("another user");
  });
});
