import { MCP_AUTH, MCP_TRANSPORT } from "@arden-hq/protocol/mcp"
import { auth } from "@modelcontextprotocol/sdk/client/auth.js"
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js"
import type { McpStoredServer } from "../persistence/mcp/store.js"
import { isAuthorized, McpOAuthProvider } from "./oauth.js"
import type { KeyedSerialQueue } from "./serial.js"
import {
  createSameOriginFetch,
  mcpOAuthLoopbackHost,
  mcpOAuthVaultTarget,
  mcpStaticOAuth
} from "./transport.js"
import type { McpOAuthVault } from "./vault.js"

const REFRESH_SKEW_SECONDS = 60

export const readPresetOAuthToken = async ({
  config,
  vault,
  credentials,
  fetchFn = createSameOriginFetch()
}: {
  readonly config: McpStoredServer
  readonly vault: McpOAuthVault | undefined
  readonly credentials: KeyedSerialQueue
  readonly fetchFn?: FetchLike
}): Promise<string | undefined> => {
  if (
    !config.enabled ||
    config.transport.type !== MCP_TRANSPORT.http ||
    config.transport.auth !== MCP_AUTH.oauth
  ) {
    return undefined
  }
  const serverUrl = config.transport.url
  const target = mcpOAuthVaultTarget(config)
  const staticOAuth = mcpStaticOAuth(config)
  const provider = new McpOAuthProvider({
    target,
    ...(vault === undefined ? {} : { vault }),
    ...(staticOAuth === undefined ? {} : { staticOAuth }),
    loopbackHost: mcpOAuthLoopbackHost(config),
    credentials,
    onAuthorization: () => undefined,
    beforeIdentityReplacement: async () => undefined
  })
  return credentials.run(`${target.credentialKey}:refresh`, async () => {
    const tokens = await provider.tokens()
    if (tokens === undefined) return undefined
    if (tokens.expires_in === undefined || tokens.expires_in > REFRESH_SKEW_SECONDS) {
      return tokens.access_token
    }
    if (tokens.refresh_token === undefined) return undefined
    const authorized = isAuthorized(
      await auth(provider, {
        serverUrl,
        ...(staticOAuth === undefined ? {} : { scope: staticOAuth.scopes.join(" ") }),
        fetchFn
      })
    )
    return authorized ? (await provider.tokens())?.access_token : undefined
  })
}
