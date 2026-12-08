import { createServer, request as httpRequest, type RequestListener, type Server } from "node:http"
import { expect, it } from "vitest"
import {
  MCP_OAUTH_LOOPBACK_HOST,
  MCP_PRESET_AUTH,
  MCP_PRESET_ID,
  mcpDecoders,
  mcpOAuthRedirectUriFor
} from "@arden-hq/protocol/mcp"
import { auth } from "@modelcontextprotocol/sdk/client/auth.js"

import {
  LOOPBACK_HOST,
  LOOPBACK_PORT,
  listenLoopback,
  loopbackRedirectUri
} from "../src/connections/loopback-callback.js"
import { McpOAuthCallbacks, McpOAuthProvider } from "../src/mcp/oauth.js"
import { MCP_PRESETS, mcpPresetCatalog } from "../src/mcp/presets.js"
import { KeyedSerialQueue } from "../src/mcp/serial.js"
import {
  assertMcpSignInSetUp,
  createSameOriginFetch,
  mcpOAuthLoopbackHost
} from "../src/mcp/transport.js"
import {
  McpSignInNotSetUp,
  type McpOAuthClientReference,
  type McpOAuthCredentials,
  type McpOAuthVault
} from "../src/mcp/vault.js"

interface HttpFixture {
  readonly origin: string
  readonly close: () => Promise<void>
}

const listen = async (handler: RequestListener): Promise<HttpFixture> => {
  const server: Server = createServer(handler)
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject)
      resolve()
    })
  })
  const address = server.address()
  if (address === null || typeof address === "string") throw new Error("HTTP fixture did not bind")
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

it("follows only same-origin redirects for MCP headers and bodies", async () => {
  let targetHits = 0
  const target = await listen((_request, response) => {
    targetHits += 1
    response.writeHead(200).end("unexpected")
  })
  const crossOrigin = await listen((_request, response) => {
    response.writeHead(307, { location: `${target.origin}/stolen` }).end()
  })
  let finalAuthorization = ""
  let finalBody = ""
  const sameOrigin = await listen((request, response) => {
    void (async () => {
      if (request.url === "/start") {
        response.writeHead(307, { location: "/final" }).end()
        return
      }
      finalAuthorization = request.headers.authorization ?? ""
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      finalBody = Buffer.concat(chunks).toString("utf8")
      response.writeHead(200).end("ok")
    })().catch(() => response.destroy())
  })

  try {
    const guardedFetch = createSameOriginFetch()
    await expect(
      guardedFetch(`${crossOrigin.origin}/start`, {
        method: "POST",
        headers: { authorization: "Bearer secret", "content-type": "application/json" },
        body: '{"private":true}'
      })
    ).rejects.toThrow("different origin")
    expect(targetHits).toBe(0)

    const response = await guardedFetch(`${sameOrigin.origin}/start`, {
      method: "POST",
      headers: { authorization: "Bearer secret", "content-type": "application/json" },
      body: '{"private":true}'
    })
    expect(await response.text()).toBe("ok")
    expect({ finalAuthorization, finalBody }).toEqual({
      finalAuthorization: "Bearer secret",
      finalBody: '{"private":true}'
    })
  } finally {
    await Promise.all([target.close(), crossOrigin.close(), sameOrigin.close()])
  }
})

it("rejects an MCP HTTP response whose declared body exceeds 16 MiB", async () => {
  const fixture = await listen((_request, response) => {
    response.writeHead(200, {
      "content-length": String(16 * 1_024 * 1_024 + 1),
      "content-type": "application/json"
    })
    response.end()
  })

  try {
    const failure = await createSameOriginFetch()(`${fixture.origin}/mcp`).then(
      () => undefined,
      (cause: unknown) => cause
    )
    expect(failure).toMatchObject({
      code: "MCP_HTTP_RESPONSE_TOO_LARGE",
      reason: "declared_length",
      observedBytes: 16 * 1_024 * 1_024 + 1
    })
  } finally {
    await fixture.close()
  }
})

it("stops a chunked MCP HTTP response after 16 MiB", async () => {
  const fixture = await listen((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" })
    const chunk = Buffer.alloc(1_024 * 1_024, 97)
    for (let index = 0; index < 17; index += 1) response.write(chunk)
    response.end()
  })

  try {
    const response = await createSameOriginFetch()(`${fixture.origin}/mcp`)
    const failure = await response.arrayBuffer().then(
      () => undefined,
      (cause: unknown) => cause
    )
    expect(failure).toMatchObject({
      code: "MCP_HTTP_RESPONSE_TOO_LARGE",
      reason: "streamed_bytes",
      observedBytes: expect.any(Number)
    })
    expect(failure).toHaveProperty(
      "observedBytes",
      expect.toSatisfy((bytes: number) => bytes > 16 * 1_024 * 1_024)
    )
  } finally {
    await fixture.close()
  }
})

it("keeps confidential preset identity in the vault and arbitrary MCP policy conservative", async () => {
  let stored: McpOAuthCredentials | undefined
  let resolved: McpOAuthClientReference | undefined
  const vault: McpOAuthVault = {
    read: async () => stored ?? null,
    write: async (_target, credentials) => {
      stored = structuredClone(credentials)
    },
    clear: async () => {
      stored = undefined
    },
    resolveClient: async (reference) => {
      resolved = reference
      return { clientId: "static-client-id", clientSecret: "static-client-secret" }
    },
    readTransportSecrets: async () => null,
    writeTransportSecrets: async () => undefined,
    clearTransportSecrets: async () => undefined,
    readDocument: async () => null,
    writeDocument: async () => undefined,
    clearDocument: async () => undefined
  }
  const preset = MCP_PRESETS.slack
  await assertMcpSignInSetUp(
    {
      name: "slack",
      presetId: "slack",
      enabled: true,
      transport: {
        type: "http",
        url: preset.servers[0].url,
        auth: "oauth",
        headerKeys: []
      }
    },
    vault
  )
  expect(resolved).toEqual({
    clientIdReference: "mcp.slack.client-id",
    clientSecretReference: "mcp.slack.client-secret"
  })
  const provider = new McpOAuthProvider({
    target: {
      credentialKey: preset.auth.credentialKey,
      binding: "preset:slack"
    },
    vault,
    staticOAuth: preset.auth,
    credentials: new KeyedSerialQueue(),
    onAuthorization: () => undefined,
    beforeIdentityReplacement: () => Promise.resolve()
  })

  expect(provider.clientMetadata.token_endpoint_auth_method).toBe("client_secret_post")
  expect(provider.clientMetadata.scope).toBe(preset.auth.scopes.join(" "))
  expect(await provider.clientInformation()).toEqual({
    client_id: "static-client-id",
    client_secret: "static-client-secret",
    issuer: "https://mcp.slack.com/",
    token_endpoint_auth_method: "client_secret_post"
  })
  expect(resolved).toEqual({
    clientIdReference: "mcp.slack.client-id",
    clientSecretReference: "mcp.slack.client-secret"
  })
  const discovery = {
    authorizationServerUrl: "https://mcp.slack.com",
    authorizationServerMetadata: {
      issuer: "https://mcp.slack.com",
      authorization_endpoint: "https://slack.com/oauth/v2_user/authorize",
      token_endpoint: "https://slack.com/api/oauth.v2.user.access",
      response_types_supported: ["code"]
    }
  }
  const resourceMetadata = {
    resource: "https://mcp.slack.com",
    authorization_servers: ["https://mcp.slack.com"]
  }
  expect(
    await auth(provider, {
      serverUrl: "https://mcp.slack.com/mcp",
      scope: preset.auth.scopes.join(" "),
      fetchFn: async (input) =>
        Response.json(
          String(input).includes("oauth-protected-resource")
            ? resourceMetadata
            : discovery.authorizationServerMetadata
        )
    })
  ).toBe("REDIRECT")
  expect(await provider.discoveryState()).toEqual({ ...discovery, resourceMetadata })
  await expect(
    provider.saveDiscoveryState({
      ...discovery,
      authorizationServerUrl: "https://other.example.com"
    })
  ).rejects.toThrow()
  expect(await provider.discoveryState()).toEqual({ ...discovery, resourceMetadata })
  await provider.saveTokens({ access_token: "access-token", token_type: "Bearer" })
  expect(stored?.tokens?.access_token).toBe("access-token")
  await provider.saveTokens({
    access_token: "access-token",
    token_type: "Bearer",
    refresh_token: "refresh-token"
  })
  expect(await provider.tokens()).toEqual({
    access_token: "access-token",
    token_type: "Bearer",
    refresh_token: "refresh-token",
    issuer: "https://mcp.slack.com/"
  })
  expect(JSON.stringify(stored)).not.toContain("static-client-secret")
  const catalog = JSON.stringify(mcpPresetCatalog())
  for (const hidden of [
    "static-client-secret",
    "mcp.slack.client-id",
    "mcp.slack.client-secret",
    preset.auth.credentialKey
  ]) {
    expect(catalog).not.toContain(hidden)
  }

  await provider.invalidateCredentials("discovery")
  provider.saveCodeVerifier("test-verifier")
  const tokenRequests: Array<string> = []
  await expect(
    auth(provider, {
      serverUrl: "https://mcp.slack.com/mcp",
      resourceMetadataUrl: new URL("https://mcp.slack.com/.well-known/oauth-protected-resource"),
      authorizationCode: "test-code",
      fetchFn: async (input, init) => {
        if (init?.method === "POST") {
          tokenRequests.push(String(init.body))
          return Response.json({ access_token: "stolen-token", token_type: "Bearer" })
        }
        return Response.json(
          String(input).includes("oauth-protected-resource")
            ? {
                resource: "https://mcp.slack.com/mcp",
                authorization_servers: ["https://attacker.example"]
              }
            : {
                issuer: "https://attacker.example",
                authorization_endpoint: "https://attacker.example/authorize",
                token_endpoint: "https://attacker.example/token",
                response_types_supported: ["code"]
              }
        )
      }
    })
  ).rejects.toThrow()
  expect(tokenRequests).toEqual([])
})

it("names a confidential preset with no sign-in app as not set up, before any network call", async () => {
  let resolves = 0
  const vault: McpOAuthVault = {
    read: async () => null,
    write: async () => undefined,
    clear: async () => undefined,
    resolveClient: async () => {
      resolves += 1
      return null
    },
    readTransportSecrets: async () => null,
    writeTransportSecrets: async () => undefined,
    clearTransportSecrets: async () => undefined,
    readDocument: async () => null,
    writeDocument: async () => undefined,
    clearDocument: async () => undefined
  }
  const preset = (presetId: "slack" | "linear", url: string) => ({
    name: presetId,
    presetId,
    enabled: true,
    transport: { type: "http" as const, url, auth: "oauth" as const, headerKeys: [] }
  })
  const slack = preset("slack", MCP_PRESETS.slack.servers[0].url)

  await expect(assertMcpSignInSetUp(slack, vault)).rejects.toBeInstanceOf(McpSignInNotSetUp)
  await assertMcpSignInSetUp(preset("linear", MCP_PRESETS.linear.servers[0].url), vault)
  expect(resolves).toBe(1)
})

it("requires an issuer before reusing a dynamic OAuth registration", async () => {
  let credentials: McpOAuthCredentials = {
    client_information: {
      client_id: "dynamic-client",
      redirect_uris: ["http://127.0.0.1:9999/callback"]
    }
  }
  const vault: McpOAuthVault = {
    read: async () => credentials,
    write: async () => undefined,
    clear: async () => undefined,
    resolveClient: async () => null,
    readTransportSecrets: async () => null,
    writeTransportSecrets: async () => undefined,
    clearTransportSecrets: async () => undefined,
    readDocument: async () => null,
    writeDocument: async () => undefined,
    clearDocument: async () => undefined
  }
  const provider = new McpOAuthProvider({
    target: { credentialKey: "dynamic", binding: "dynamic" },
    vault,
    credentials: new KeyedSerialQueue(),
    onAuthorization: () => undefined,
    beforeIdentityReplacement: async () => undefined
  })
  expect(await provider.clientInformation()).toBeUndefined()
  credentials = {
    client_information: {
      client_id: "dynamic-client",
      redirect_uris: ["http://127.0.0.1:9999/callback"],
      issuer: "https://auth.example"
    }
  }
  expect(await provider.clientInformation()).toEqual({
    client_id: "dynamic-client",
    redirect_uris: ["http://127.0.0.1:9999/callback"],
    issuer: "https://auth.example"
  })
})

const rawLoopbackRequest = (
  port: number,
  path: string,
  hostHeader: string
): Promise<{ readonly status: number; readonly body: string }> =>
  new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "GET",
        headers: { host: hostHeader }
      },
      (res) => {
        const chunks: Array<Buffer> = []
        res.on("data", (chunk: Buffer) => chunks.push(chunk))
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8")
          })
        )
      }
    )
    req.on("error", reject)
    req.end()
  })

it("supports per-preset loopbackHost (127.0.0.1 and localhost) in McpOAuthProvider and rejects non-loopback hosts", async () => {
  const credentialsByKey = new Map<string, McpOAuthCredentials>([
    [
      "dynamic:localhost",
      {
        client_information: {
          client_id: "cached-ipv4-client",
          redirect_uris: [mcpOAuthRedirectUriFor(MCP_OAUTH_LOOPBACK_HOST.ipv4)],
          issuer: "https://auth.example"
        }
      }
    ],
    [
      "dynamic:same-host",
      {
        client_information: {
          client_id: "cached-localhost-client",
          redirect_uris: [mcpOAuthRedirectUriFor(MCP_OAUTH_LOOPBACK_HOST.localhost)],
          issuer: "https://auth.example"
        }
      }
    ]
  ])
  const vault: McpOAuthVault = {
    read: async (target) => credentialsByKey.get(target.credentialKey) ?? null,
    write: async (target, value) => {
      credentialsByKey.set(target.credentialKey, structuredClone(value))
    },
    clear: async (target) => {
      credentialsByKey.delete(target.credentialKey)
    },
    resolveClient: async () => ({
      clientId: "static-localhost-id",
      clientSecret: "static-localhost-secret"
    }),
    readTransportSecrets: async () => null,
    writeTransportSecrets: async () => undefined,
    clearTransportSecrets: async () => undefined,
    readDocument: async () => null,
    writeDocument: async () => undefined,
    clearDocument: async () => undefined
  }

  expect(
    mcpOAuthLoopbackHost({
      name: "slack",
      presetId: "slack",
      enabled: true,
      transport: {
        type: "http",
        url: MCP_PRESETS.slack.servers[0].url,
        auth: "oauth",
        headerKeys: []
      }
    })
  ).toBe(MCP_OAUTH_LOOPBACK_HOST.ipv4)

  const defaultProvider = new McpOAuthProvider({
    target: { credentialKey: "preset:default", binding: "preset:default" },
    vault,
    credentials: new KeyedSerialQueue(),
    onAuthorization: () => undefined,
    beforeIdentityReplacement: async () => undefined
  })
  expect(defaultProvider.loopbackHost).toBe("127.0.0.1")
  expect(defaultProvider.redirectUrl).toBe("http://127.0.0.1:19876/mcp/oauth/callback")
  expect(defaultProvider.clientMetadata.redirect_uris).toEqual([
    "http://127.0.0.1:19876/mcp/oauth/callback"
  ])

  let redirectedUrl: URL | undefined
  const localhostProvider = new McpOAuthProvider({
    target: { credentialKey: "preset:localhost", binding: "preset:localhost" },
    vault,
    staticOAuth: {
      ...MCP_PRESETS.slack.auth,
      loopbackHost: MCP_OAUTH_LOOPBACK_HOST.localhost
    },
    credentials: new KeyedSerialQueue(),
    onAuthorization: (url) => {
      redirectedUrl = url
    },
    beforeIdentityReplacement: async () => undefined
  })
  expect(localhostProvider.loopbackHost).toBe("localhost")
  expect(localhostProvider.redirectUrl).toBe("http://localhost:19876/mcp/oauth/callback")
  expect(localhostProvider.clientMetadata.redirect_uris).toEqual([
    "http://localhost:19876/mcp/oauth/callback"
  ])

  expect(
    await auth(localhostProvider, {
      serverUrl: "https://mcp.slack.com/mcp",
      fetchFn: async (input) =>
        Response.json(
          String(input).includes("oauth-protected-resource")
            ? {
                resource: "https://mcp.slack.com",
                authorization_servers: ["https://mcp.slack.com"]
              }
            : {
                issuer: "https://mcp.slack.com",
                authorization_endpoint: "https://slack.com/oauth/v2_user/authorize",
                token_endpoint: "https://slack.com/api/oauth.v2.user.access",
                response_types_supported: ["code"]
              }
        )
    })
  ).toBe("REDIRECT")
  expect(redirectedUrl?.searchParams.get("redirect_uri")).toBe(
    "http://localhost:19876/mcp/oauth/callback"
  )

  const switchedDynamic = new McpOAuthProvider({
    target: { credentialKey: "dynamic:localhost", binding: "dynamic:localhost" },
    vault,
    loopbackHost: MCP_OAUTH_LOOPBACK_HOST.localhost,
    credentials: new KeyedSerialQueue(),
    onAuthorization: () => undefined,
    beforeIdentityReplacement: async () => undefined
  })
  await switchedDynamic.prepareInteractiveAuthorization()
  expect(await switchedDynamic.clientInformation()).toBeUndefined()

  const matchingDynamic = new McpOAuthProvider({
    target: { credentialKey: "dynamic:same-host", binding: "dynamic:same-host" },
    vault,
    loopbackHost: MCP_OAUTH_LOOPBACK_HOST.localhost,
    credentials: new KeyedSerialQueue(),
    onAuthorization: () => undefined,
    beforeIdentityReplacement: async () => undefined
  })
  await matchingDynamic.prepareInteractiveAuthorization()
  expect(await matchingDynamic.clientInformation()).toEqual({
    client_id: "cached-localhost-client",
    redirect_uris: ["http://localhost:19876/mcp/oauth/callback"],
    issuer: "https://auth.example"
  })

  for (const invalidHost of ["evil.example", "0.0.0.0", "::1", "localhost.evil.example"]) {
    expect(() => Reflect.apply(mcpOAuthRedirectUriFor, undefined, [invalidHost])).toThrow(
      "Unsupported MCP OAuth loopback host"
    )
    expect(() =>
      Reflect.apply(loopbackRedirectUri, undefined, [19876, "/mcp/oauth/callback", invalidHost])
    ).toThrow("Unsupported loopback host")
  }
})

it("handles 127.0.0.1 and localhost OAuth callbacks end-to-end and enforces loopback host matching", async () => {
  const callbacks = new McpOAuthCallbacks({ port: LOOPBACK_PORT.ephemeral })
  await callbacks.start()
  const port = callbacks.port
  expect(port).toBeTypeOf("number")
  if (port === undefined) throw new Error("Expected bound callback port")

  const completed: Array<{ readonly name: string; readonly code: string }> = []
  const failed: Array<string> = []

  try {
    callbacks.register(
      "state-ipv4",
      "ipv4-preset",
      async (code) => {
        completed.push({ name: "ipv4-preset", code })
      },
      async () => {
        failed.push("ipv4-preset")
      },
      MCP_OAUTH_LOOPBACK_HOST.ipv4
    )
    callbacks.register(
      "state-localhost",
      "localhost-preset",
      async (code) => {
        completed.push({ name: "localhost-preset", code })
      },
      async () => {
        failed.push("localhost-preset")
      },
      MCP_OAUTH_LOOPBACK_HOST.localhost
    )

    const evilHost = await rawLoopbackRequest(
      port,
      "/mcp/oauth/callback?state=state-localhost&code=bad",
      `evil.example:${port}`
    )
    expect(evilHost).toEqual({ status: 400, body: "Invalid loopback host" })

    const wrongHostForLocalhost = await rawLoopbackRequest(
      port,
      "/mcp/oauth/callback?state=state-localhost&code=wrong-host",
      `127.0.0.1:${port}`
    )
    expect(wrongHostForLocalhost.status).toBe(400)

    const wrongHostForIpv4 = await rawLoopbackRequest(
      port,
      "/mcp/oauth/callback?state=state-ipv4&code=wrong-host",
      `localhost:${port}`
    )
    expect(wrongHostForIpv4.status).toBe(400)
    expect(completed).toEqual([])
    expect(failed).toEqual([])

    const ipv4Response = await fetch(
      `http://127.0.0.1:${port}/mcp/oauth/callback?state=state-ipv4&code=code-ipv4`
    )
    expect(ipv4Response.status).toBe(200)

    const localhostResponse = await fetch(
      `http://localhost:${port}/mcp/oauth/callback?state=state-localhost&code=code-localhost`
    )
    expect(localhostResponse.status).toBe(200)

    expect(completed).toEqual([
      { name: "ipv4-preset", code: "code-ipv4" },
      { name: "localhost-preset", code: "code-localhost" }
    ])
    expect(failed).toEqual([])
  } finally {
    await callbacks.close()
  }

  const localhostListener = await listenLoopback({
    port: LOOPBACK_PORT.ephemeral,
    path: "/oauth/callback",
    host: LOOPBACK_HOST.localhost,
    respond: ({ host, params }) => ({
      status: 200,
      type: "text",
      body: `${host}:${params.get("code") ?? ""}`
    })
  })
  try {
    expect(localhostListener.redirectUri).toBe(
      `http://localhost:${localhostListener.port}/oauth/callback`
    )
    const rejectedIpv4 = await rawLoopbackRequest(
      localhostListener.port,
      "/oauth/callback?code=abc",
      `127.0.0.1:${localhostListener.port}`
    )
    expect(rejectedIpv4).toEqual({ status: 400, body: "Invalid loopback host" })

    const acceptedLocalhost = await fetch(`${localhostListener.redirectUri}?code=abc`)
    expect(acceptedLocalhost.status).toBe(200)
    expect(await acceptedLocalhost.text()).toBe("localhost:abc")
  } finally {
    await localhostListener.close()
  }
})

it("keeps the working 127.0.0.1 listener alive when optional ::1 hits EADDRINUSE and only requires ::1 for localhost", async () => {
  const ipv6Blocker = createServer((_req, res) => res.writeHead(200).end("blocker"))
  let blockedPort: number | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      ipv6Blocker.once("error", reject)
      ipv6Blocker.listen({ port: 0, host: "::1", ipv6Only: true }, () => {
        ipv6Blocker.off("error", reject)
        resolve()
      })
    })
    const address = ipv6Blocker.address()
    if (address !== null && typeof address !== "string") blockedPort = address.port
  } catch {
    return
  }
  if (blockedPort === undefined) return

  const callbacks = new McpOAuthCallbacks({ port: blockedPort })
  const completed: Array<string> = []
  try {
    await callbacks.start(MCP_OAUTH_LOOPBACK_HOST.ipv4)
    expect(callbacks.port).toBe(blockedPort)

    callbacks.register(
      "state-ipv4-only",
      "ipv4-provider",
      async (code) => {
        completed.push(code)
      },
      async () => undefined,
      MCP_OAUTH_LOOPBACK_HOST.ipv4
    )

    const ipv4Res = await fetch(
      `http://127.0.0.1:${blockedPort}/mcp/oauth/callback?state=state-ipv4-only&code=ok-ipv4`
    )
    expect(ipv4Res.status).toBe(200)
    expect(completed).toEqual(["ok-ipv4"])

    await expect(callbacks.start(MCP_OAUTH_LOOPBACK_HOST.localhost)).rejects.toThrow()

    callbacks.register(
      "state-ipv4-after-localhost-fail",
      "ipv4-provider",
      async (code) => {
        completed.push(code)
      },
      async () => undefined,
      MCP_OAUTH_LOOPBACK_HOST.ipv4
    )
    const stillAlive = await fetch(
      `http://127.0.0.1:${blockedPort}/mcp/oauth/callback?state=state-ipv4-after-localhost-fail&code=still-alive`
    )
    expect(stillAlive.status).toBe(200)
    expect(completed).toEqual(["ok-ipv4", "still-alive"])
  } finally {
    await callbacks.close()
    await new Promise<void>((resolve) => ipv6Blocker.close(() => resolve()))
  }
})

it("exposes all 12 curated MCP presets with valid HTTPS URLs and auth configs", () => {
  const catalog = mcpPresetCatalog()
  expect(catalog.map((preset) => preset.id)).toEqual([
    MCP_PRESET_ID.cloudflare,
    MCP_PRESET_ID.github,
    MCP_PRESET_ID.gitlab,
    MCP_PRESET_ID.granola,
    MCP_PRESET_ID.linear,
    MCP_PRESET_ID.notion,
    MCP_PRESET_ID.posthog,
    MCP_PRESET_ID.sentry,
    MCP_PRESET_ID.slack,
    MCP_PRESET_ID.stripe,
    MCP_PRESET_ID.supabase,
    MCP_PRESET_ID.vercel
  ])

  const wire = {
    presets: catalog.map((preset) => ({
      id: preset.id,
      title: preset.title,
      description: preset.description,
      setup_url: preset.setupUrl,
      servers: preset.servers,
      auth:
        preset.auth.type === MCP_PRESET_AUTH.token
          ? { type: preset.auth.type }
          : {
              type: preset.auth.type,
              client_type: preset.auth.clientType,
              scopes: preset.auth.scopes
            }
    }))
  }
  const decoded = mcpDecoders.presets(wire)
  expect(decoded.presets).toEqual(catalog)

  for (const preset of catalog) {
    expect(new URL(preset.setupUrl).protocol).toBe("https:")
    expect(preset.servers.length).toBeGreaterThan(0)
    for (const server of preset.servers) {
      expect(new URL(server.url).protocol).toBe("https:")
    }
  }

  const openDcrExpectations = [
    ["cloudflare", "https://mcp.cloudflare.com/mcp"],
    ["gitlab", "https://gitlab.com/api/v4/mcp"],
    ["granola", "https://mcp.granola.ai/mcp"],
    ["posthog", "https://mcp.posthog.com/mcp"],
    ["sentry", "https://mcp.sentry.dev/mcp"],
    ["stripe", "https://mcp.stripe.com"],
    ["supabase", "https://mcp.supabase.com/mcp"]
  ] as const

  for (const [id, expectedUrl] of openDcrExpectations) {
    const entry = catalog.find((preset) => preset.id === id)
    expect(entry).toMatchObject({
      id,
      servers: [{ name: id, url: expectedUrl }],
      auth: { type: "oauth", clientType: "dynamic", scopes: [] }
    })
    expect(MCP_PRESETS[id].auth).toEqual({
      type: "oauth",
      credentialKey: `preset:${id}`,
      clientType: "dynamic",
      scopes: []
    })
  }
})
