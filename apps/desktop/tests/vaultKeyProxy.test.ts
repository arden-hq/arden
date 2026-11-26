import { afterAll, describe, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import http from "node:http";
import tls from "node:tls";
import net from "node:net";
import { tmpdir } from "node:os";
import zlib from "node:zlib";
import path from "node:path";

const { createKeyProxy } = await import("../electron/vault-key-proxy.cjs");
const { createCertificateAuthority } = await import("../electron/vault-key-certs.cjs");

const REAL = "tdk_Real1234567890abcdefXYZ";
const KEY_ID = "a".repeat(24);
const fakeOf = (session: { keys: ReadonlyArray<{ fake: string }> }): string => session.keys[0]?.fake ?? "";

interface Seen {
  readonly authorization: string | undefined;
}

function echoServer(seen: Seen[]) {
  const handler = (request: http.IncomingMessage, response: http.ServerResponse) => {
    seen.push({ authorization: request.headers.authorization });
    response.setHeader("x-echo", request.headers.authorization ?? "");
    response.end(`you sent ${request.headers.authorization ?? "nothing"}`);
  };
  const server = http.createServer(handler);
  return new Promise<{ port: number; close: () => void }>((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({ port: portOf(server.address()), close: () => server.close() })
    )
  );
}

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
    expect(listedOut).not.toContain(REAL);
    expect(listedOut).toContain(`you sent Bearer ${fake}`);
    expect(listedOut.toLowerCase()).toContain(`x-echo: bearer ${fake.toLowerCase()}`);

    const otherOut = await curl(session.proxyUrl, session.caFile, fake, `http://127.0.0.1:${other.port}/`);
    expect(otherSeen).toEqual([{ authorization: `Bearer ${fake}` }]);
    expect(otherOut).not.toContain(REAL);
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
    expect(seen).toEqual([{ host: `127.0.0.1:${port}`, encoding: "identity" }]);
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
  }, 20_000);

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

    const children: Array<InstanceType<typeof EventEmitter>> = [];
    const utilityProcess = {
      fork: () => {
        const child = Object.assign(new EventEmitter(), {
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          pid: 1,
          postMessage: () => {},
          kill: () => true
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
