import { mcpOAuthClientReferences } from "@arden-hq/protocol/mcp"
import { WEB_PROTOCOL } from "@arden-hq/std/url"
import { auth } from "@modelcontextprotocol/sdk/client/auth.js"
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js"

import { ensureFreshMcpOAuthToken, McpOAuthCallbacks, McpOAuthProvider } from "./oauth.js"
import type { KeyedSerialQueue } from "./serial.js"
import { createSameOriginFetch } from "./transport.js"
import { clearMcpOAuthCredentials, resolveMcpOAuthClient, type McpOAuthVault } from "./vault.js"

const TRUSTED_GITHUB_HOSTS = new Set(["github.com", "api.githubcopilot.com"])
const GITHUB_WEB_ORIGIN = `${WEB_PROTOCOL.https}//github.com`
const GITHUB_MCP_URL = "https://api.githubcopilot.com/mcp"
const GITHUB_RESOURCE_METADATA_URL = new URL(
  "https://api.githubcopilot.com/.well-known/oauth-protected-resource/mcp"
)
const GITHUB_TARGET = { credentialKey: "preset:github", binding: "preset:github" }

export interface GitHubOAuth {
  readonly cancel: () => void
  readonly hasGrant: () => Promise<boolean>
  readonly token: () => Promise<string | undefined>
  readonly clear: () => Promise<void>
  readonly start: (input: {
    readonly beforeCommit: () => Promise<void>
    readonly onConnected: () => Promise<void>
    readonly onFailure: () => Promise<void>
  }) => Promise<string>
}

export const makeGitHubOAuth = ({
  vault,
  credentials,
  callbacks,
  operations,
  fetch = createSameOriginFetch()
}: {
  readonly vault: McpOAuthVault | undefined
  readonly credentials: KeyedSerialQueue
  readonly callbacks: Pick<McpOAuthCallbacks, "start" | "register" | "cancel">
  readonly operations: KeyedSerialQueue
  readonly fetch?: FetchLike
}): GitHubOAuth => {
  let pending: { readonly controller: AbortController } | undefined
  const provider = (onAuthorization: (url: URL) => void, beforeCommit: () => Promise<void>) =>
    new McpOAuthProvider({
      target: GITHUB_TARGET,
      ...(vault === undefined ? {} : { vault }),
      credentials,
      staticOAuth: {
        credentialKey: GITHUB_TARGET.credentialKey,
        clientType: "confidential",
        expectedIssuer: "https://github.com/login/oauth",
        ...mcpOAuthClientReferences.github,
        scopes: ["offline_access"]
      },
      onAuthorization,
      beforeIdentityReplacement: beforeCommit
    })
  const trustedFetch =
    (signal?: AbortSignal): FetchLike =>
    (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.protocol !== WEB_PROTOCOL.https || !TRUSTED_GITHUB_HOSTS.has(url.hostname))
        throw new Error("GitHub sign-in advertised an untrusted endpoint")
      const timeout = AbortSignal.timeout(10_000)
      return fetch(input, {
        ...init,
        signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout])
      })
    }
  const authOptions = (signal?: AbortSignal, authorizationCode?: string) => ({
    serverUrl: GITHUB_MCP_URL,
    resourceMetadataUrl: GITHUB_RESOURCE_METADATA_URL,
    scope: "offline_access",
    fetchFn: trustedFetch(signal),
    ...(authorizationCode === undefined ? {} : { authorizationCode })
  })
  const persistent = provider(
    () => undefined,
    async () => undefined
  )
  const cancel = (): void => {
    callbacks.cancel("github")
    pending?.controller.abort()
    pending = undefined
  }
  return {
    cancel,
    hasGrant: async () => (await persistent.tokens()) !== undefined,
    token: async () => {
      const result = await ensureFreshMcpOAuthToken({
        provider: persistent,
        credentials,
        credentialKey: GITHUB_TARGET.credentialKey,
        serverUrl: GITHUB_MCP_URL,
        resourceMetadataUrl: GITHUB_RESOURCE_METADATA_URL,
        fetchFn: trustedFetch()
      })
      return result.kind === "authorized" ? result.accessToken : undefined
    },
    clear: async () => {
      cancel()
      await credentials.run(`${GITHUB_TARGET.credentialKey}:refresh`, () =>
        credentials.run(GITHUB_TARGET.credentialKey, () =>
          clearMcpOAuthCredentials(vault, GITHUB_TARGET)
        )
      )
    },
    start: async ({ beforeCommit, onConnected, onFailure }) => {
      await resolveMcpOAuthClient(vault, mcpOAuthClientReferences.github)
      await callbacks.start()
      cancel()
      const controller = new AbortController()
      let authorizationUrl: URL | undefined
      const interactive = provider((url) => {
        if (url.origin !== GITHUB_WEB_ORIGIN)
          throw new Error("GitHub sign-in has an untrusted destination")
        authorizationUrl = url
      }, beforeCommit)
      const request = { controller }
      pending = request
      try {
        await interactive.prepareInteractiveAuthorization()
        await auth(interactive, authOptions(controller.signal))
        if (authorizationUrl === undefined || pending !== request)
          throw new Error("GitHub sign-in could not start")
        callbacks.register(
          await interactive.state(),
          "github",
          (code) =>
            operations.run("github", async () => {
              if (pending !== request) return
              try {
                await auth(interactive, authOptions(controller.signal, code))
                if (pending !== request) return
                await credentials.run(`${GITHUB_TARGET.credentialKey}:refresh`, () =>
                  interactive.commitInteractiveAuthorization()
                )
                pending = undefined
                await onConnected()
              } catch {
                if (pending !== request) return
                pending = undefined
                await onFailure()
              }
            }),
          () =>
            operations.run("github", async () => {
              if (pending !== request) return
              cancel()
              await onFailure()
            })
        )
        return authorizationUrl.toString()
      } catch (cause) {
        if (pending === request) cancel()
        throw cause
      }
    }
  }
}
