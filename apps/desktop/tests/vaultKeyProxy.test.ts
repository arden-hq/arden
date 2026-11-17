// Run: bun test (from apps/desktop). The key proxy (electron/vault-key-proxy.cjs): a listed address
// gets the real key, every other address only the fake, and what it cannot swap it refuses.
import { useVendorSource } from "./electronVendor";
import { afterAll, describe, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import https from "node:https";
import { tmpdir } from "node:os";
import zlib from "node:zlib";
import path from "node:path";

useVendorSource();
const { createKeyProxy, fakeShapedLike } = await import("../electron/vault-key-proxy.cjs");
const { createCertificateAuthority } = await import("../electron/vault-key-certs.cjs");

const REAL = "tdk_Real1234567890abcdefXYZ";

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
      resolve: async (names: readonly string[]) =>
        names.includes("Todoist") ? [{ name: "Todoist", value: REAL, addresses: [`localhost:${listed.port}`] }] : []
    };
    const proxy = createKeyProxy({ keys, directory: directory() });
    closers.push(proxy.close);
    const session = await proxy.session({ runId: "run-1", names: ["Todoist"], reach: "all" });
    const fake = session.variables["Todoist"] ?? "";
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
      resolve: async () => [{ name: "Todoist", value: REAL, addresses: [`localhost:${service.port}`] }]
    };
    const proxy = createKeyProxy({ keys, directory: directory(), upstreamCa: [upstreamAuthority.certificate] });
    closers.push(proxy.close);
    const session = await proxy.session({ runId: "run-2", names: ["Todoist"], reach: "all" });
    const fake = session.variables["Todoist"] ?? "";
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
        return saved ? [{ name: "Todoist", value: REAL, addresses: [`localhost:${service.port}`] }] : [];
      }
    };
    const proxy = createKeyProxy({ keys, directory: directory() });
    closers.push(proxy.close);
    const session = await proxy.session({ runId: "run-3", names: ["Todoist"], reach: "all" });
    const fake = session.variables["Todoist"] ?? "";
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

  test("a sandboxed command reaches only the local addresses its key lists", async () => {
    const seen: Seen[] = [];
    const listed = await echoServer(seen);
    const local = await echoServer(seen);
    closers.push(listed.close, local.close);
    const keys = {
      resolve: async () => [{ name: "Todoist", value: REAL, addresses: [`localhost:${listed.port}`] }]
    };
    const proxy = createKeyProxy({ keys, directory: directory() });
    closers.push(proxy.close);
    const session = await proxy.session({ runId: "run-4", names: ["Todoist"], reach: "remote" });
    const fake = session.variables["Todoist"] ?? "";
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
      resolve: async () => [{ name: "T", value: REAL, addresses: [`127.0.0.1:${port}`] }]
    };
    const proxy = createKeyProxy({ keys, directory: directory() });
    closers.push(proxy.close);
    const session = await proxy.session({ runId: "run-gzip", names: ["T"], reach: "all" });
    const fake = session.variables["T"] ?? "";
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
    const keys = { resolve: async () => [{ name: "T", value: REAL, addresses: [`localhost:${port}`] }] };
    const proxy = createKeyProxy({ keys, directory: directory() });
    closers.push(proxy.close);
    const session = await proxy.session({ runId: "run-host", names: ["T"], reach: "all" });
    await rawRequest({
      proxyUrl: session.proxyUrl,
      target: `http://localhost:${port}/tasks?x=1`,
      headers: { authorization: `Bearer ${session.variables["T"] ?? ""}`, host: "api.other.example" }
    });
    expect(seen).toEqual([{ host: `localhost:${port}`, url: "/tasks?x=1" }]);
  });

  test("refuses a finished run's token, and any token past its lifetime", async () => {
    const seen: Seen[] = [];
    const service = await echoServer(seen);
    closers.push(service.close);
    let clock = 0;
    const keys = { resolve: async () => [{ name: "T", value: REAL, addresses: [`localhost:${service.port}`] }] };
    const proxy = createKeyProxy({ keys, directory: directory(), now: () => clock });
    closers.push(proxy.close);
    const finished = await proxy.session({ runId: "run-done", names: ["T"], reach: "all" });
    expect(proxy.end("run-done")).toBe(true);
    const target = `http://localhost:${service.port}/`;
    const fake = finished.variables["T"] ?? "";
    expect((await rawRequest({ proxyUrl: finished.proxyUrl, target, headers: { authorization: `Bearer ${fake}` } })).status).toBe(407);
    const long = await proxy.session({ runId: "run-long", names: ["T"], reach: "all" });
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
    const keys = { resolve: async () => [{ name: "T", value: REAL, addresses: ["api.listed.example"] }] };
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
    const session = await proxy.session({ runId: "run-dns", names: ["T"], reach: "remote" });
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
