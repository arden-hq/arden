import { MCP_AUTH, MCP_TRANSPORT } from "@arden-hq/protocol/mcp"
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js"
import type { McpStoredServer } from "../persistence/mcp/store.js"
import { ensureFreshMcpOAuthToken, McpOAuthProvider } from "./oauth.js"
import type { KeyedSerialQueue } from "./serial.js"
import {
  createSameOriginFetch,
  mcpOAuthLoopbackHost,
  mcpOAuthVaultTarget,
  mcpStaticOAuth
} from "./transport.js"
import type { McpOAuthVault } from "./vault.js"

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
  const result = await ensureFreshMcpOAuthToken({
    provider,
    credentials,
    credentialKey: target.credentialKey,
    serverUrl,
    fetchFn
  })
  return result.kind === "authorized" ? result.accessToken : undefined
}
