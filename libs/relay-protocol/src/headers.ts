import { isRecord } from "@arden-hq/std/json"

export const ROLE = { mac: "mac", phone: "phone" } as const
export type Role = (typeof ROLE)[keyof typeof ROLE]
const roles: ReadonlySet<unknown> = new Set(Object.values(ROLE))
export const isRole = (value: unknown): value is Role => roles.has(value)

export const PRESENCE_STATE = { online: "online", asleep: "asleep", offline: "offline" } as const
export type PresenceState = (typeof PRESENCE_STATE)[keyof typeof PRESENCE_STATE]
const presenceStates: ReadonlySet<unknown> = new Set(Object.values(PRESENCE_STATE))
export const isPresenceState = (value: unknown): value is PresenceState => presenceStates.has(value)
export const AWAKE_STATE = { online: PRESENCE_STATE.online, asleep: PRESENCE_STATE.asleep } as const
export type AwakeState = (typeof AWAKE_STATE)[keyof typeof AWAKE_STATE]

export const HEADER_TAG = {
  auth: "auth",
  msg: "msg",
  queued: "queued",
  qack: "qack",
  presence: "presence",
  add_device: "add_device",
  remove_device: "remove_device",
  leave: "leave",
  pair_deny: "pair_deny",
  pair_offer: "pair_offer",
  push: "push",
  challenge: "challenge",
  ready: "ready",
  pair_pending: "pair_pending",
  stored: "stored",
  undeliverable: "undeliverable",
  pair_request: "pair_request",
  pair_gone: "pair_gone",
  pair_offered: "pair_offered",
  device_added: "device_added",
  device_removed: "device_removed",
  left: "left",
  device_left: "device_left",
  pushed: "pushed",
  error: "error"
} as const
export type HeaderTag = (typeof HEADER_TAG)[keyof typeof HEADER_TAG]

export const APNS_ENVIRONMENT = { sandbox: "sandbox", production: "production" } as const
export type ApnsEnvironment = (typeof APNS_ENVIRONMENT)[keyof typeof APNS_ENVIRONMENT]
export const PUSH_PRIORITY = { high: "high", normal: "normal" } as const
export type PushPriority = (typeof PUSH_PRIORITY)[keyof typeof PUSH_PRIORITY]
export const UNDELIVERABLE_REASON = {
  offline: "offline",
  unknown_peer: "unknown_peer",
  queue_full: "queue_full"
} as const
export type UndeliverableReason = (typeof UNDELIVERABLE_REASON)[keyof typeof UNDELIVERABLE_REASON]
export const PUSH_STATUS = {
  accepted: "accepted",
  rejected: "rejected",
  unavailable: "unavailable"
} as const
export type PushStatus = (typeof PUSH_STATUS)[keyof typeof PUSH_STATUS]
// https://developer.apple.com/documentation/usernotifications/handling-notification-responses-from-apns
export const APNS_REASON = {
  BadDeviceToken: "BadDeviceToken",
  ExpiredProviderToken: "ExpiredProviderToken",
  Unregistered: "Unregistered"
} as const
export type ApnsReason = (typeof APNS_REASON)[keyof typeof APNS_REASON]
export const RELAY_ERROR_CODE = {
  bad_frame: "bad_frame",
  auth_failed: "auth_failed",
  unknown_device: "unknown_device",
  forbidden: "forbidden",
  bad_signature: "bad_signature",
  mac_offline: "mac_offline",
  limit: "limit"
} as const
export type RelayErrorCode = (typeof RELAY_ERROR_CODE)[keyof typeof RELAY_ERROR_CODE]
// https://developer.apple.com/documentation/usernotifications/generating-a-remote-notification
export const MAX_PUSH_PAYLOAD_BYTES = 4096

export const CloseCode = {
  Protocol: 4000,
  AuthFailed: 4001,
  Revoked: 4003,
  Replaced: 4004,
  Denied: 4005,
  Left: 4006,
  Timeout: 4008,
  TooBig: 1009
} as const

export interface AuthHeader {
  readonly t: typeof HEADER_TAG.auth
  readonly mac: string
  readonly dev: string
  readonly role: Role
  readonly sig: string
  readonly ed_pub?: string
  readonly x_pub?: string
  readonly name?: string
  readonly pair_token?: string
}
export interface MsgOutHeader {
  readonly t: typeof HEADER_TAG.msg
  readonly to: string
  readonly id: string
}
export interface QueuedOutHeader {
  readonly t: typeof HEADER_TAG.queued
  readonly id: string
}
export interface QackHeader {
  readonly t: typeof HEADER_TAG.qack
  readonly id: string
}
export interface PresenceOutHeader {
  readonly t: typeof HEADER_TAG.presence
  readonly state: AwakeState
}
export interface AddDeviceHeader {
  readonly t: typeof HEADER_TAG.add_device
  readonly dev: string
  readonly ed_pub: string
  readonly name: string
  readonly sig_mac: string
}
export interface RemoveDeviceHeader {
  readonly t: typeof HEADER_TAG.remove_device
  readonly dev: string
  readonly sig_mac: string
}
export interface LeaveHeader {
  readonly t: typeof HEADER_TAG.leave
  readonly sig: string
}
export interface PairDenyHeader {
  readonly t: typeof HEADER_TAG.pair_deny
  readonly dev: string
}
export interface PairOfferHeader {
  readonly t: typeof HEADER_TAG.pair_offer
  readonly token_hash: string
  readonly expires: number
}
export interface PushHeader {
  readonly t: typeof HEADER_TAG.push
  readonly id: string
  readonly dev: string
  readonly token: string
  readonly env: ApnsEnvironment
  readonly topic: string
  readonly collapse_id: string
  readonly category?: string
  readonly priority: PushPriority
}

export type ClientHeader =
  | AuthHeader
  | MsgOutHeader
  | QueuedOutHeader
  | QackHeader
  | PresenceOutHeader
  | AddDeviceHeader
  | RemoveDeviceHeader
  | LeaveHeader
  | PairOfferHeader
  | PairDenyHeader
  | PushHeader

export interface Peer {
  readonly dev: string
  readonly role: Role
  readonly name: string
  readonly online: boolean
  readonly state: PresenceState
  readonly last_seen: number
}
export interface ChallengeHeader {
  readonly t: typeof HEADER_TAG.challenge
  readonly nonce: string
  readonly now: number
}
export interface ReadyHeader {
  readonly t: typeof HEADER_TAG.ready
  readonly peers: readonly Peer[]
}
export interface PairPendingHeader {
  readonly t: typeof HEADER_TAG.pair_pending
}
export interface MsgInHeader {
  readonly t: typeof HEADER_TAG.msg
  readonly from: string
  readonly id: string
}
export interface QueuedInHeader {
  readonly t: typeof HEADER_TAG.queued
  readonly id: string
  readonly from: string
}
export interface StoredHeader {
  readonly t: typeof HEADER_TAG.stored
  readonly id: string
}
export interface UndeliverableHeader {
  readonly t: typeof HEADER_TAG.undeliverable
  readonly id: string
  readonly reason: UndeliverableReason
}
export interface PresenceInHeader {
  readonly t: typeof HEADER_TAG.presence
  readonly dev: string
  readonly state: PresenceState
  readonly last_seen: number
}
export interface PairRequestHeader {
  readonly t: typeof HEADER_TAG.pair_request
  readonly dev: string
  readonly ed_pub: string
  readonly x_pub: string
  readonly name: string
}
export interface PairGoneHeader {
  readonly t: typeof HEADER_TAG.pair_gone
  readonly dev: string
}
export interface PairOfferedHeader {
  readonly t: typeof HEADER_TAG.pair_offered
  readonly token_hash: string
}
export interface DeviceAddedHeader {
  readonly t: typeof HEADER_TAG.device_added
  readonly dev: string
}
export interface DeviceRemovedHeader {
  readonly t: typeof HEADER_TAG.device_removed
  readonly dev: string
}
export interface LeftHeader {
  readonly t: typeof HEADER_TAG.left
}
export interface DeviceLeftHeader {
  readonly t: typeof HEADER_TAG.device_left
  readonly dev: string
  readonly sig: string
}
export type PushOutcome =
  | { readonly status: typeof PUSH_STATUS.accepted }
  | {
      readonly status: typeof PUSH_STATUS.rejected | typeof PUSH_STATUS.unavailable
      readonly reason: string
    }
export type PushedHeader = {
  readonly t: typeof HEADER_TAG.pushed
  readonly id: string
} & PushOutcome
export interface ErrorHeader {
  readonly t: typeof HEADER_TAG.error
  readonly code: RelayErrorCode
  readonly message: string
}

export type RelayHeader =
  | ChallengeHeader
  | ReadyHeader
  | PairPendingHeader
  | MsgInHeader
  | QueuedInHeader
  | StoredHeader
  | UndeliverableHeader
  | PresenceInHeader
  | PairRequestHeader
  | PairGoneHeader
  | PairOfferedHeader
  | DeviceAddedHeader
  | DeviceRemovedHeader
  | LeftHeader
  | DeviceLeftHeader
  | PushedHeader
  | ErrorHeader

const devPattern = /^[A-Za-z0-9_-]{22}$/
export const isDeviceId = (value: unknown): value is string =>
  typeof value === "string" && devPattern.test(value)

type Field = { readonly parse: (value: unknown) => unknown; readonly optional?: true }
const req = (parse: (value: unknown) => unknown): Field => ({ parse })
const opt = (field: Field): Field => ({ parse: field.parse, optional: true })
const str = req((v) => (typeof v === "string" ? v : undefined))
const match = (re: RegExp) => req((v) => (typeof v === "string" && re.test(v) ? v : undefined))
const num = req((v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined))
const bool = req((v) => (typeof v === "boolean" ? v : undefined))
const oneOf = (table: Readonly<Record<string, string>>) => {
  const allowed: ReadonlySet<unknown> = new Set(Object.values(table))
  return req((v) => (allowed.has(v) ? v : undefined))
}
const dev = match(devPattern)
const id = match(/^[A-Za-z0-9_-]{1,64}$/)
const key = match(/^[A-Za-z0-9_-]{43}$/)
const sig = match(/^[A-Za-z0-9_-]{86}$/)
const name = req((v) => (typeof v === "string" && v.length >= 1 && v.length <= 64 ? v : undefined))

function parseShape(
  record: Record<string, unknown>,
  shape: Record<string, Field>
): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {}
  for (const [field, spec] of Object.entries(shape)) {
    const raw = record[field]
    if (raw === undefined) {
      if (spec.optional) continue
      return undefined
    }
    const parsed = spec.parse(raw)
    if (parsed === undefined) return undefined
    out[field] = parsed
  }
  return out
}

const PEER_SHAPE: Record<string, Field> = {
  dev,
  role: oneOf(ROLE),
  name: str,
  online: bool,
  state: oneOf(PRESENCE_STATE),
  last_seen: num
}

const peerList = req((v) => {
  if (!Array.isArray(v)) return undefined
  const out: Record<string, unknown>[] = []
  for (const item of v) {
    const parsed = isRecord(item) ? parseShape(item, PEER_SHAPE) : undefined
    if (parsed === undefined) return undefined
    out.push(parsed)
  }
  return out
})

const CLIENT_SHAPES: Record<string, Record<string, Field>> = {
  auth: {
    mac: dev,
    dev,
    role: oneOf(ROLE),
    sig,
    ed_pub: opt(key),
    x_pub: opt(key),
    name: opt(name),
    pair_token: opt(key)
  },
  msg: { to: dev, id },
  queued: { id },
  qack: { id },
  presence: { state: oneOf(AWAKE_STATE) },
  add_device: { dev, ed_pub: key, name, sig_mac: sig },
  remove_device: { dev, sig_mac: sig },
  leave: { sig },
  pair_offer: { token_hash: key, expires: num },
  pair_deny: { dev },
  push: {
    id,
    dev,
    token: match(/^[0-9a-fA-F]{64,200}$/),
    env: oneOf(APNS_ENVIRONMENT),
    topic: match(/^[A-Za-z0-9.-]{1,128}$/),
    collapse_id: id,
    category: opt(match(/^[A-Za-z0-9._-]{1,64}$/)),
    priority: oneOf(PUSH_PRIORITY)
  }
}

const RELAY_SHAPES: Record<string, Record<string, Field>> = {
  challenge: { nonce: key, now: num },
  ready: { peers: peerList },
  pair_pending: {},
  msg: { from: dev, id },
  queued: { id, from: dev },
  stored: { id },
  undeliverable: { id, reason: oneOf(UNDELIVERABLE_REASON) },
  presence: { dev, state: oneOf(PRESENCE_STATE), last_seen: num },
  pair_request: { dev, ed_pub: key, x_pub: key, name },
  pair_gone: { dev },
  pair_offered: { token_hash: key },
  device_added: { dev },
  device_removed: { dev },
  left: {},
  device_left: { dev, sig },
  error: { code: oneOf(RELAY_ERROR_CODE), message: str }
}

function parseTagged<T>(
  shapes: Record<string, Record<string, Field>>,
  header: unknown
): T | undefined {
  if (!isRecord(header) || typeof header["t"] !== "string") return undefined
  const tag = header["t"]
  const shape = Object.hasOwn(shapes, tag) ? shapes[tag] : undefined
  if (shape === undefined) return undefined
  const body = parseShape(header, shape)
  if (body === undefined) return undefined
  const out: Record<string, unknown> = { t: tag, ...body }
  return out as T
}

export const parseClientHeader = (header: unknown): ClientHeader | undefined =>
  parseTagged<ClientHeader>(CLIENT_SHAPES, header)

export const parseRelayHeader = (header: unknown): RelayHeader | undefined => {
  if (isRecord(header) && header["t"] === HEADER_TAG.pushed) {
    const base = parseShape(header, { id, status: oneOf(PUSH_STATUS) })
    if (base === undefined) return undefined
    if (base["status"] === PUSH_STATUS.accepted) {
      const out: Record<string, unknown> = {
        t: HEADER_TAG.pushed,
        id: base["id"],
        status: PUSH_STATUS.accepted
      }
      return out as PushedHeader
    }
    const reason = str.parse(header["reason"])
    if (reason === undefined) return undefined
    const out: Record<string, unknown> = { t: HEADER_TAG.pushed, ...base, reason }
    return out as PushedHeader
  }
  return parseTagged<RelayHeader>(RELAY_SHAPES, header)
}
