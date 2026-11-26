import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { DAEMON_ACCESS_STATUS } from "@/api/daemonAccess";
import { SERVICE_STATUS } from "@/lib/desktop/bridgeValues";

const ORIGINAL_FETCH = globalThis.fetch;
const WIKI_PAGES_PATH = "/admin/wiki/pages";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
});

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  Reflect.deleteProperty(window, "ardenDesktop");
});

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

function installServiceBridge(): void {
  const readyState = {
    status: SERVICE_STATUS.ready,
    revision: 1,
    suspended: false,
    detail: null,
    migration: null
  };
  Reflect.set(window, "ardenDesktop", {
    service: {
      access: async () => ({
        status: DAEMON_ACCESS_STATUS.ready,
        serverUrl: "http://127.0.0.1:41999",
        capability: "test-capability"
      }),
      state: async () => readyState,
      onState: () => () => {}
    }
  });
}

function requestUrl(input: string | URL | Request): URL {
  if (typeof input === "string") return new URL(input);
  return input instanceof URL ? input : new URL(input.url);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

test("memory index coalesces concurrent reads and hits the daemon directly on subsequent reads", async () => {
  installServiceBridge();

  let listCalls = 0;
  const firstDeferred = Promise.withResolvers<Response>();
  const pagePayload = (version: string) => ({
    kind: "snapshot",
    repository_head: `head-${version}`,
    next: { kind: "end" },
    pages: [
      {
        page_id: "p1",
        path: "notes/hello.md",
        title: "Hello",
        aliases: [],
        lifecycle: { kind: "active" },
        resource_state: "active",
        version,
        repository_head: `head-${version}`,
        metadata: {},
        excerpt: { kind: "blank" },
        created: { kind: "unrecorded" },
        updated: { kind: "unrecorded" }
      }
    ]
  });

  Reflect.set(globalThis, "fetch", (input: string | URL | Request) => {
    if (requestUrl(input).pathname === WIKI_PAGES_PATH) {
      listCalls += 1;
      if (listCalls === 1) return firstDeferred.promise;
      return Promise.resolve(jsonResponse(pagePayload("v2")));
    }
    return Promise.resolve(jsonResponse({}, 404));
  });

  const { listMemoryArtifactSummaries } = await import("@/api/memoryArtifacts");

  const first = listMemoryArtifactSummaries();
  const second = listMemoryArtifactSummaries();
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
  expect(listCalls).toBe(1);

  firstDeferred.resolve(jsonResponse(pagePayload("v1")));
  const [res1, res2] = await Promise.all([first, second]);
  expect(res1.artifacts[0]?.revision).toBe("v1");
  expect(res2.artifacts[0]?.revision).toBe("v1");

  const third = await listMemoryArtifactSummaries();
  expect(listCalls).toBe(2);
  expect(third.artifacts[0]?.revision).toBe("v2");
});

test("rejected listWikiPages clears in-flight state, emits 0 unhandled rejections, and lets the next read succeed", async () => {
  installServiceBridge();

  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);

  let attempts = 0;
  Reflect.set(globalThis, "fetch", (input: string | URL | Request) => {
    if (requestUrl(input).pathname === WIKI_PAGES_PATH) {
      attempts += 1;
      if (attempts === 1) return Promise.resolve(jsonResponse({ detail: "daemon down" }, 500));
      return Promise.resolve(
        jsonResponse({
          kind: "snapshot",
          repository_head: "head-recovered",
          next: { kind: "end" },
          pages: [
            {
              page_id: "p1",
              path: "notes/recovered.md",
              title: "Recovered",
              aliases: [],
              lifecycle: { kind: "active" },
              resource_state: "active",
              version: "v3",
              repository_head: "head-recovered",
              metadata: {},
              excerpt: { kind: "blank" },
              created: { kind: "unrecorded" },
              updated: { kind: "unrecorded" }
            }
          ]
        })
      );
    }
    return Promise.resolve(jsonResponse({}, 404));
  });

  try {
    const { listMemoryArtifactSummaries } = await import("@/api/memoryArtifacts");

    let caught: unknown;
    try {
      await listMemoryArtifactSummaries();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(unhandled).toEqual([]);

    const recovered = await listMemoryArtifactSummaries();
    expect(attempts).toBe(2);
    expect(recovered.artifacts[0]?.revision).toBe("v3");
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});
