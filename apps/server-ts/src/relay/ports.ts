import type { SseFrame, SseFrameId } from "@arden-hq/protocol"
import {
  deviceId,
  fromB64url,
  generateEd25519,
  generateX25519,
  toB64url,
  type CommandAckState,
  type CommandKind,
  type Ed25519KeyPair,
  type X25519KeyPair
} from "@arden-hq/relay-protocol"
import { Schema } from "effect"
import {
  decodeVaultValue,
  readSecureDocument,
  writeSecureDocument,
  type CredentialVault
} from "../credentials/vault.js"
import type { PairedDevice, PushTarget, RelayCommandRecord } from "../persistence/relay/store.js"

export interface LoopbackResponse {
  readonly status: number
  readonly body: Schema.Json
}

export interface Loopback {
  readonly request: (input: {
    readonly method: "GET" | "POST"
    readonly path: string
    readonly body?: Schema.Json
    readonly signal?: AbortSignal
  }) => Promise<LoopbackResponse>
  readonly events: (input: {
    readonly path: string
    readonly lastEventId: SseFrameId
    readonly signal: AbortSignal
  }) => AsyncIterable<Pick<SseFrame, "id" | "data">>
}

export interface CommandLog {
  readonly find: (cid: string) => Promise<RelayCommandRecord | undefined>
  readonly begin: (input: {
    readonly cid: string
    readonly kind: CommandKind
  }) => Promise<RelayCommandRecord | undefined>
  readonly finish: (input: {
    readonly cid: string
    readonly state: CommandAckState
    readonly result: Schema.Json | undefined
  }) => Promise<void>
}

export interface DeviceRegistry {
  readonly list: () => Promise<ReadonlyArray<PairedDevice>>
  readonly add: (
    device: Omit<PairedDevice, "addedAt" | "lastSeenAt" | "push">
  ) => Promise<PairedDevice>
  readonly revoke: (dev: string) => Promise<boolean>
  readonly seen: (dev: string, at: Date) => Promise<void>
  readonly setPush: (dev: string, push: PushTarget | undefined) => Promise<void>
}

type RelayLogLevel = "info" | "warning"

export type RelayLog = (
  level: RelayLogLevel,
  message: string,
  fields?: Readonly<Record<string, string | number | boolean>>
) => void

export interface MacIdentity {
  readonly macId: string
  readonly ed: Ed25519KeyPair
  readonly x: X25519KeyPair
}

const IDENTITY_TARGET = { documentKey: "relay:identity", binding: "relay:identity:v1" }
const Key = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/))
const IdentityDoc = Schema.Struct({ version: Schema.Literal(1), ed: Key, x: Key })

const fromSeeds = (edSeed: Uint8Array, xSeed: Uint8Array): MacIdentity => {
  const ed = generateEd25519(edSeed)
  return { macId: deviceId(ed.publicKey), ed, x: generateX25519(xSeed) }
}

export const loadMacIdentity = async (vault: CredentialVault | undefined): Promise<MacIdentity> => {
  const stored = await readSecureDocument(vault, IDENTITY_TARGET)
  if (stored !== null) {
    const doc = await decodeVaultValue(IdentityDoc, stored, "Relay keys are invalid")
    return fromSeeds(fromB64url(doc.ed), fromB64url(doc.x))
  }
  const identity = fromSeeds(generateEd25519().secretKey, generateX25519().secretKey)
  await writeSecureDocument(vault, IDENTITY_TARGET, {
    version: 1,
    ed: toB64url(identity.ed.secretKey),
    x: toB64url(identity.x.secretKey)
  })
  return identity
}
