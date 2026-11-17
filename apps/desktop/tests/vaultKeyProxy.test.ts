// Run: bun test (from apps/desktop). The key proxy (electron/vault-key-proxy.cjs): a listed address
// gets the real key, every other address only the fake, and what it cannot swap it refuses.
import { plugin } from "bun";
import { afterAll, describe, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";

plugin({
  name: "electron-vendor",
  setup(build) {
    build.onResolve({ filter: /\/vendor\/shared\.cjs$/ }, () => ({
      path: path.join(import.meta.dir, "../src/lib/vault/keyRules.ts")
    }));
  }
});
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
