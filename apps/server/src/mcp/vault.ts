import { parseJsonText } from "@arden-hq/protocol/common"
import {
  MCP_FOLDER,
  MCP_TRANSPORT,
  type McpFolderInput,
  type McpTransportInput
} from "@arden-hq/protocol/mcp"
import { Predicate, Schema } from "effect"

import {
  decodeVaultValue,
  requireVault,
  VaultError,
  vaultOperation,
  type CredentialVault
} from "../credentials/vault.js"
import type { McpStoredServer, McpStoredTransport } from "../persistence/mcp/store.js"
import { MCP_OPERATION, mcpError, type McpSaveOperation } from "./errors.js"

const JsonRecordSchema = Schema.Record(Schema.String, Schema.Json)
const STORAGE = "MCP credential"
const opt = Schema.optionalKey

const McpOAuthCredentialsSchema = Schema.Struct({
  tokens: opt(JsonRecordSchema),
  client_information: opt(JsonRecordSchema),
  discovery: opt(JsonRecordSchema)
})
export type McpOAuthCredentials = typeof McpOAuthCredentialsSchema.Type

const McpOAuthStaticClientSchema = Schema.Struct({
  clientId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8_192)),
  clientSecret: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16_384))
})
const McpTransportSecretsSchema = Schema.Record(
  Schema.String.check(Schema.isPattern(/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/)),
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16_384))
)

export interface McpOAuthVaultTarget {
  readonly credentialKey: string
  readonly binding: string
}
export interface McpOAuthClientReference {
  readonly clientIdReference: string
  readonly clientSecretReference: string
}
export interface McpOAuthStaticClient {
  readonly clientId: string
  readonly clientSecret: string
}
export interface McpTransportSecretTarget {
  readonly secretKey: string
  readonly binding: string
}
export interface McpOAuthVault extends CredentialVault {
  readonly read: (target: McpOAuthVaultTarget) => Promise<unknown | null>
  readonly write: (target: McpOAuthVaultTarget, credentials: McpOAuthCredentials) => Promise<void>
  readonly clear: (target: McpOAuthVaultTarget) => Promise<void>
  readonly resolveClient: (reference: McpOAuthClientReference) => Promise<unknown | null>
  readonly readTransportSecrets: (target: McpTransportSecretTarget) => Promise<unknown | null>
  readonly writeTransportSecrets: (
    target: McpTransportSecretTarget,
    secrets: Readonly<Record<string, string>>
  ) => Promise<void>
  readonly clearTransportSecrets: (target: McpTransportSecretTarget) => Promise<void>
}

export class McpSignInNotSetUp extends Error {
  constructor() {
    super("MCP OAuth client identity is not configured")
    this.name = "McpSignInNotSetUp"
  }
}

export const MCP_CREDENTIALS_UNREADABLE =
  "Arden couldn’t read secure app credentials. Try restarting Arden."

const mcpTransportSecretTarget = (config: McpStoredServer): McpTransportSecretTarget => ({
  secretKey: `transport:${config.name}`,
  binding: `server:${config.name}`
})

const withVault = <A>(
  vault: McpOAuthVault | undefined,
  message: string,
  fn: (owner: McpOAuthVault) => Promise<A>
): Promise<A> => {
  const owner = requireVault(vault, STORAGE)
  return vaultOperation(message, () => fn(owner))
}

const clearVault = async (
  vault: McpOAuthVault | undefined,
  message: string,
  fn: (owner: McpOAuthVault) => Promise<void>
): Promise<void> => {
  if (vault !== undefined) await vaultOperation(message, () => fn(vault))
}

export const readMcpOAuthCredentials = async (
  vault: McpOAuthVault | undefined,
  target: McpOAuthVaultTarget
): Promise<McpOAuthCredentials> => {
  const value = await withVault(vault, "Secure MCP OAuth credentials could not be read", (o) =>
    o.read(target)
  )
  return value === null
    ? {}
    : decodeVaultValue(McpOAuthCredentialsSchema, value, "Secure MCP OAuth credentials are invalid")
}

const displayIdentity = (value: unknown): string | undefined => {
  if (!Predicate.isString(value)) return undefined
  const id = value.trim()
  return id.length > 0 && id.length <= 512 && !/[\u0000-\u001F\u007F]/u.test(id) ? id : undefined
}

const recordIdentity = (value: unknown): string | undefined =>
  Schema.is(JsonRecordSchema)(value)
    ? (displayIdentity(value.email) ??
      displayIdentity(value.preferred_username) ??
      displayIdentity(value.name))
    : undefined

const jwtIdentity = (value: unknown): string | undefined => {
  if (!Predicate.isString(value) || value.length > 65_536) return undefined
  const payload = value.split(".")[1]
  if (payload === undefined) return undefined
  try {
    return recordIdentity(parseJsonText(Buffer.from(payload, "base64url").toString("utf8")))
  } catch {
    return undefined
  }
}

export const readMcpOAuthAccountIdentity = async (
  vault: McpOAuthVault | undefined,
  target: McpOAuthVaultTarget
): Promise<string | null> => {
  const tokens = (await readMcpOAuthCredentials(vault, target)).tokens
  if (tokens === undefined) return null
  const team = Schema.is(JsonRecordSchema)(tokens.team)
    ? displayIdentity(tokens.team.name)
    : undefined
  return (
    recordIdentity(tokens) ??
    jwtIdentity(tokens.id_token) ??
    recordIdentity(tokens.user) ??
    recordIdentity(tokens.authed_user) ??
    recordIdentity(tokens.account) ??
    team ??
    null
  )
}

export const writeMcpOAuthCredentials = async (
  vault: McpOAuthVault | undefined,
  target: McpOAuthVaultTarget,
  credentials: McpOAuthCredentials
): Promise<void> =>
  withVault(vault, "Secure MCP OAuth credentials could not be saved", (o) =>
    o.write(target, credentials)
  )

export const clearMcpOAuthCredentials = (
  vault: McpOAuthVault | undefined,
  target: McpOAuthVaultTarget
): Promise<void> =>
  clearVault(vault, "Secure MCP OAuth credentials could not be cleared", (o) => o.clear(target))

export const resolveMcpOAuthClient = async (
  vault: McpOAuthVault | undefined,
  reference: McpOAuthClientReference
): Promise<McpOAuthStaticClient> => {
  const value = await withVault(vault, "MCP OAuth client identity could not be read", (o) =>
    o.resolveClient(reference)
  )
  if (value === null) throw new McpSignInNotSetUp()
  return decodeVaultValue(McpOAuthStaticClientSchema, value, "MCP OAuth client identity is invalid")
}

const readMcpTransportSecrets = async (
  vault: McpOAuthVault | undefined,
  target: McpTransportSecretTarget,
  keys: ReadonlyArray<string>
): Promise<Readonly<Record<string, string>>> => {
  if (keys.length === 0) return {}
  const value = await withVault(vault, "Secure MCP transport secrets could not be read", (o) =>
    o.readTransportSecrets(target)
  )
  if (value === null)
    throw new VaultError("unavailable", "Secure MCP transport secrets are unavailable")
  const secrets = await decodeVaultValue(
    McpTransportSecretsSchema,
    value,
    "Secure MCP transport secrets are invalid"
  )
  return Object.fromEntries(
    keys.map((key) => {
      const secret = secrets[key]
      if (secret === undefined)
        throw new VaultError("invalid", `Secure MCP transport secret ${key} is missing`)
      return [key, secret]
    })
  )
}

const writeMcpTransportSecrets = async (
  vault: McpOAuthVault | undefined,
  target: McpTransportSecretTarget,
  secrets: Readonly<Record<string, string>>
): Promise<void> => {
  if (Object.keys(secrets).length === 0) return clearMcpTransportSecrets(vault, target)
  const owner = requireVault(vault, STORAGE)
  const validated = await decodeVaultValue(
    McpTransportSecretsSchema,
    secrets,
    "Secure MCP transport secrets are invalid"
  )
  await vaultOperation("Secure MCP transport secrets could not be saved", () =>
    owner.writeTransportSecrets(target, validated)
  )
}

const clearMcpTransportSecrets = (
  vault: McpOAuthVault | undefined,
  target: McpTransportSecretTarget
): Promise<void> =>
  clearVault(vault, "Secure MCP transport secrets could not be cleared", (o) =>
    o.clearTransportSecrets(target)
  )

const storedFolder = (
  input: McpFolderInput,
  existing: McpStoredTransport | undefined
): string | null => {
  if (input.kind === MCP_FOLDER.folder) return input.path
  if (input.kind === MCP_FOLDER.home) return null
  return existing?.type === MCP_TRANSPORT.stdio ? existing.cwd : null
}

export interface McpServerSecrets {
  readonly read: (config: McpStoredServer) => Promise<Readonly<Record<string, string>>>
  readonly next: (
    name: string,
    input: McpTransportInput,
    existing: McpStoredServer | undefined,
    operation: McpSaveOperation
  ) => Promise<{
    readonly transport: McpStoredTransport
    readonly secrets: Readonly<Record<string, string>>
    readonly previousSecrets: Readonly<Record<string, string>>
  }>
  readonly save: (
    config: McpStoredServer,
    secrets: Readonly<Record<string, string>>
  ) => Promise<void>
  readonly clear: (config: McpStoredServer) => Promise<void>
}

export const makeMcpServerSecrets = (vault: McpOAuthVault | undefined): McpServerSecrets => {
  const read = (config: McpStoredServer) =>
    readMcpTransportSecrets(
      vault,
      mcpTransportSecretTarget(config),
      config.transport.type === MCP_TRANSPORT.stdio
        ? config.transport.environmentKeys
        : config.transport.headerKeys
    )

  return {
    read,
    next: async (_name, input, existing, operation) => {
      const previousSecrets = existing === undefined ? {} : await read(existing)
      const retainedSource = existing?.transport.type === input.type ? previousSecrets : undefined
      const patch = input.type === MCP_TRANSPORT.stdio ? input.environment : input.headers
      if (operation === MCP_OPERATION.create && patch.retain.length > 0)
        throw mcpError("create", "invalid", "New MCP servers cannot retain unknown secrets")
      const retained = Object.fromEntries(
        patch.retain.map((key) => {
          const value = retainedSource?.[key]
          if (value === undefined)
            throw mcpError("update", "invalid", `MCP secret ${key} does not exist`)
          return [key, value]
        })
      )
      const secrets = { ...retained, ...patch.set }
      const secretKeys = Object.keys(secrets).sort()
      const transport: McpStoredTransport =
        input.type === MCP_TRANSPORT.stdio
          ? {
              type: "stdio",
              command: input.command,
              args: input.args,
              environmentKeys: secretKeys,
              cwd: storedFolder(input.cwd, existing?.transport)
            }
          : { type: "http", url: input.url, auth: input.auth, headerKeys: secretKeys }
      return { transport, secrets, previousSecrets }
    },
    save: (config, secrets) =>
      writeMcpTransportSecrets(vault, mcpTransportSecretTarget(config), secrets),
    clear: (config) => clearMcpTransportSecrets(vault, mcpTransportSecretTarget(config))
  }
}
