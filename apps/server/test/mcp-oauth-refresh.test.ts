import { MCP_OAUTH_LOOPBACK_HOST, mcpOAuthRedirectUriFor } from "@arden-hq/protocol/mcp"
import { auth, UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js"
import { expect, it } from "vitest"

import {
  ensureFreshMcpOAuthToken,
  McpOAuthProvider,
  prepareInteractiveMcpOAuth,
  resolveMcpOAuthScope
} from "../src/mcp/oauth.js"
import { KeyedSerialQueue } from "../src/mcp/serial.js"
import { createOAuthRefreshFetch } from "../src/mcp/transport.js"
import type { McpOAuthCredentials, McpOAuthVault } from "../src/mcp/vault.js"

const makeMemoryMcpVault = (
  initial?: Map<string, McpOAuthCredentials>
): {
  readonly vault: McpOAuthVault
  readonly store: Map<string, McpOAuthCredentials>
} => {
  const store = initial ?? new Map<string, McpOAuthCredentials>()
  return {
    store,
    vault: {
      read: async (target) => store.get(target.credentialKey) ?? null,
      write: async (target, value) => {
        store.set(target.credentialKey, structuredClone(value))
      },
      clear: async (target) => {
        store.delete(target.credentialKey)
      },
      resolveClient: async () => null,
      readTransportSecrets: async () => null,
      writeTransportSecrets: async () => undefined,
      clearTransportSecrets: async () => undefined,
      readDocument: async () => null,
      writeDocument: async () => undefined,
      clearDocument: async () => undefined
    }
  }
}

it("appends offline_access when the authorization server advertises it and drops stale DCR registrations", async () => {
  const vercelDiscovery = {
    authorizationServerUrl: "https://vercel.com",
    resourceMetadata: {
      resource: "https://mcp.vercel.com/",
      authorization_servers: ["https://vercel.com"],
      scopes_supported: ["openid"]
    },
    authorizationServerMetadata: {
      issuer: "https://vercel.com",
      authorization_endpoint: "https://vercel.com/oauth/authorize",
      token_endpoint: "https://vercel.com/api/login/oauth/token",
      registration_endpoint: "https://vercel.com/api/login/oauth/register",
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      scopes_supported: ["openid", "email", "offline_access", "profile"],
      token_endpoint_auth_methods_supported: ["none"]
    }
  }
  expect(resolveMcpOAuthScope({ discovery: vercelDiscovery })).toBe("openid offline_access")
  expect(
    resolveMcpOAuthScope({
      configuredScope: "channels:read chat:write",
      discovery: vercelDiscovery
    })
  ).toBe("channels:read chat:write")
  expect(
    resolveMcpOAuthScope({
      discovery: {
        ...vercelDiscovery,
        authorizationServerMetadata: {
          ...vercelDiscovery.authorizationServerMetadata,
          grant_types_supported: ["authorization_code"]
        }
      }
    })
  ).toBe("openid")
  expect(
    resolveMcpOAuthScope({
      discovery: {
        ...vercelDiscovery,
        authorizationServerMetadata: {
          ...vercelDiscovery.authorizationServerMetadata,
          scopes_supported: ["openid", "email"]
        }
      }
    })
  ).toBe("openid")

  const redirectUri = mcpOAuthRedirectUriFor(MCP_OAUTH_LOOPBACK_HOST.ipv4)
  const { vault } = makeMemoryMcpVault(
    new Map([
      [
        "preset:vercel:stale-scope",
        {
          client_information: {
            client_id: "stale-client",
            redirect_uris: [redirectUri],
            issuer: "https://vercel.com",
            scope: "openid"
          },
          discovery: vercelDiscovery
        }
      ],
      [
        "preset:vercel:no-refresh",
        {
          client_information: {
            client_id: "opaque-client",
            redirect_uris: [redirectUri],
            issuer: "https://vercel.com"
          },
          tokens: {
            access_token: "short-lived-only",
            token_type: "Bearer"
          }
        }
      ],
      [
        "preset:vercel:upgraded",
        {
          client_information: {
            client_id: "fresh-client",
            redirect_uris: [redirectUri],
            issuer: "https://vercel.com",
            scope: "openid offline_access"
          }
        }
      ]
    ])
  )

  let redirectedUrl: URL | undefined
  let registeredScope: string | undefined
  const stale = new McpOAuthProvider({
    target: { credentialKey: "preset:vercel:stale-scope", binding: "preset:vercel" },
    vault,
    credentials: new KeyedSerialQueue(),
    onAuthorization: (url) => {
      redirectedUrl = url
    },
    beforeIdentityReplacement: async () => undefined
  })
  const fetchFn = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    if (url === "https://vercel.com/api/login/oauth/register") {
      const payload = JSON.parse(String(init?.body)) as { readonly scope?: string }
      registeredScope = payload.scope
      return Response.json({
        client_id: "newly-registered-client",
        redirect_uris: [redirectUri],
        scope: payload.scope
      })
    }
    if (url.includes("oauth-protected-resource"))
      return Response.json(vercelDiscovery.resourceMetadata)
    return Response.json(vercelDiscovery.authorizationServerMetadata)
  }
  const scope = await prepareInteractiveMcpOAuth({
    provider: stale,
    serverUrl: "https://mcp.vercel.com",
    fetchFn
  })
  expect(scope).toBe("openid offline_access")
  expect(await stale.clientInformation()).toBeUndefined()
  expect(
    await auth(stale, {
      serverUrl: "https://mcp.vercel.com",
      ...(scope === undefined ? {} : { scope }),
      fetchFn
    })
  ).toBe("REDIRECT")
  expect(registeredScope).toBe("openid offline_access")
  expect(redirectedUrl?.searchParams.get("scope")).toBe("openid offline_access")
  expect(redirectedUrl?.searchParams.get("prompt")).toBe("consent")

  const noRefresh = new McpOAuthProvider({
    target: { credentialKey: "preset:vercel:no-refresh", binding: "preset:vercel" },
    vault,
    credentials: new KeyedSerialQueue(),
    onAuthorization: () => undefined,
    beforeIdentityReplacement: async () => undefined
  })
  await noRefresh.prepareInteractiveAuthorization("openid offline_access")
  expect(await noRefresh.clientInformation()).toBeUndefined()

  const upgraded = new McpOAuthProvider({
    target: { credentialKey: "preset:vercel:upgraded", binding: "preset:vercel" },
    vault,
    credentials: new KeyedSerialQueue(),
    onAuthorization: () => undefined,
    beforeIdentityReplacement: async () => undefined
  })
  await upgraded.prepareInteractiveAuthorization("openid offline_access")
  expect((await upgraded.clientInformation())?.client_id).toBe("fresh-client")
})

it("serializes concurrent rotating refresh-token exchanges so parallel 401s never wipe valid tokens", async () => {
  const { vault } = makeMemoryMcpVault()
  const credentials = new KeyedSerialQueue()
  const target = { credentialKey: "preset:vercel", binding: "preset:vercel" }
  const provider = new McpOAuthProvider({
    target,
    vault,
    credentials,
    onAuthorization: () => undefined,
    beforeIdentityReplacement: async () => undefined
  })
  await provider.saveDiscoveryState({
    authorizationServerUrl: "https://vercel.com",
    resourceMetadata: {
      resource: "https://mcp.vercel.com/",
      authorization_servers: ["https://vercel.com"],
      scopes_supported: ["openid"]
    },
    authorizationServerMetadata: {
      issuer: "https://vercel.com",
      authorization_endpoint: "https://vercel.com/oauth/authorize",
      token_endpoint: "https://vercel.com/api/login/oauth/token",
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none"]
    }
  })
  await provider.saveClientInformation({
    client_id: "vercel-client",
    redirect_uris: [mcpOAuthRedirectUriFor(MCP_OAUTH_LOOPBACK_HOST.ipv4)],
    issuer: "https://vercel.com",
    token_endpoint_auth_method: "none"
  })
  await provider.saveTokens({
    access_token: "token-1",
    token_type: "Bearer",
    expires_in: 3_600,
    refresh_token: "refresh-1",
    issuer: "https://vercel.com"
  })

  let activeRefresh = "refresh-1"
  const activeAccess = "token-2"
  let refreshCalls = 0
  let releaseRefresh: (() => void) | undefined
  const refreshStarted = new Promise<void>((resolve) => {
    releaseRefresh = resolve
  })
  let finishRefresh: (() => void) | undefined
  const refreshGate = new Promise<void>((resolve) => {
    finishRefresh = resolve
  })

  const baseFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input))
    if (url.href === "https://vercel.com/api/login/oauth/token") {
      refreshCalls += 1
      const body = new URLSearchParams(String(init?.body))
      const presented = body.get("refresh_token")
      releaseRefresh?.()
      await refreshGate
      if (presented !== activeRefresh) {
        return Response.json({ error: "invalid_grant" }, { status: 400 })
      }
      activeRefresh = "refresh-2"
      return Response.json({
        access_token: activeAccess,
        token_type: "Bearer",
        expires_in: 3_600,
        refresh_token: activeRefresh
      })
    }
    const authHeader = new Headers(init?.headers).get("authorization")
    if (authHeader === `Bearer ${activeAccess}`) {
      return Response.json({ ok: true })
    }
    return new Response("expired", { status: 401 })
  }

  const oauthFetch = createOAuthRefreshFetch({
    serverUrl: new URL("https://mcp.vercel.com"),
    provider,
    credentials,
    credentialKey: target.credentialKey,
    baseFetch
  })

  const first = oauthFetch("https://mcp.vercel.com", {
    method: "POST",
    headers: { Authorization: "Bearer token-1" },
    body: "{}"
  })
  await refreshStarted
  const second = oauthFetch("https://mcp.vercel.com", {
    method: "POST",
    headers: { Authorization: "Bearer token-1" },
    body: "{}"
  })
  const third = ensureFreshMcpOAuthToken({
    provider,
    credentials,
    credentialKey: target.credentialKey,
    serverUrl: "https://mcp.vercel.com",
    fetchFn: baseFetch,
    forceRefreshIfToken: "token-1"
  })

  finishRefresh?.()
  const [res1, res2, res3] = await Promise.all([first, second, third])
  expect(res1.status).toBe(200)
  expect(res2.status).toBe(200)
  expect(res3).toEqual({ kind: "authorized", accessToken: "token-2" })
  expect(refreshCalls).toBe(1)
  expect(await provider.tokens()).toMatchObject({
    access_token: "token-2",
    refresh_token: "refresh-2"
  })
})

it("refreshes expiring tokens proactively, preserves tokens on transient failures, and clears tokens on HTTP 200 permanent errors", async () => {
  const { vault } = makeMemoryMcpVault()
  const credentials = new KeyedSerialQueue()
  const target = { credentialKey: "preset:slack", binding: "preset:slack" }
  const provider = new McpOAuthProvider({
    target,
    vault,
    credentials,
    onAuthorization: () => undefined,
    beforeIdentityReplacement: async () => undefined
  })
  await provider.saveDiscoveryState({
    authorizationServerUrl: "https://mcp.slack.com",
    resourceMetadata: {
      resource: "https://mcp.slack.com",
      authorization_servers: ["https://mcp.slack.com"]
    },
    authorizationServerMetadata: {
      issuer: "https://mcp.slack.com",
      authorization_endpoint: "https://slack.com/oauth/v2_user/authorize",
      token_endpoint: "https://slack.com/api/oauth.v2.user.access",
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["client_secret_post"]
    }
  })
  await provider.saveClientInformation({
    client_id: "slack-client",
    client_secret: "slack-secret",
    redirect_uris: [mcpOAuthRedirectUriFor(MCP_OAUTH_LOOPBACK_HOST.ipv4)],
    issuer: "https://mcp.slack.com",
    token_endpoint_auth_method: "client_secret_post"
  })
  await provider.saveTokens({
    access_token: "expiring-token",
    token_type: "Bearer",
    expires_in: 10,
    refresh_token: "slack-refresh-1",
    issuer: "https://mcp.slack.com"
  })

  let mode: "network_error" | "ok" | "slack_invalid_refresh" = "network_error"
  const mcpAuthHeaders: Array<string | null> = []
  const baseFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input))
    if (url.href === "https://slack.com/api/oauth.v2.user.access") {
      if (mode === "network_error") throw new TypeError("fetch failed")
      if (mode === "slack_invalid_refresh") {
        return Response.json({ ok: false, error: "invalid_refresh_token" }, { status: 200 })
      }
      return Response.json({
        ok: true,
        access_token: "fresh-slack-token",
        token_type: "Bearer",
        expires_in: 43_200,
        refresh_token: "slack-refresh-2"
      })
    }
    mcpAuthHeaders.push(new Headers(init?.headers).get("authorization"))
    return Response.json({ ok: true })
  }

  const oauthFetch = createOAuthRefreshFetch({
    serverUrl: new URL("https://mcp.slack.com/mcp"),
    provider,
    credentials,
    credentialKey: target.credentialKey,
    baseFetch
  })

  const transientFailure = await oauthFetch("https://mcp.slack.com/mcp", {
    method: "POST",
    headers: { Authorization: "Bearer expiring-token" },
    body: "{}"
  }).then(
    () => undefined,
    (cause: unknown) => cause
  )
  expect(transientFailure).toBeInstanceOf(TypeError)
  expect(transientFailure).not.toBeInstanceOf(UnauthorizedError)
  expect(await provider.tokens()).toMatchObject({
    access_token: "expiring-token",
    refresh_token: "slack-refresh-1"
  })

  mode = "ok"
  const recovered = await oauthFetch("https://mcp.slack.com/mcp", {
    method: "POST",
    headers: { Authorization: "Bearer expiring-token" },
    body: "{}"
  })
  expect(recovered.status).toBe(200)
  expect(mcpAuthHeaders).toEqual(["Bearer fresh-slack-token"])
  expect(await provider.tokens()).toMatchObject({
    access_token: "fresh-slack-token",
    refresh_token: "slack-refresh-2"
  })

  mode = "slack_invalid_refresh"
  const revoked = await ensureFreshMcpOAuthToken({
    provider,
    credentials,
    credentialKey: target.credentialKey,
    serverUrl: "https://mcp.slack.com/mcp",
    fetchFn: baseFetch,
    forceRefreshIfToken: "fresh-slack-token"
  })
  expect(revoked).toEqual({ kind: "needs_auth" })
  expect(await provider.tokens()).toBeUndefined()
})
