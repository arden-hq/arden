import { isRecord } from "@arden-hq/std/json"
import { parseJsonText } from "@arden-hq/std/json-text"
import { randomBytes } from "@noble/hashes/utils.js"
import { concat, fromB64url, fromUtf8, toB64url, toHex, utf8 } from "./encoding.js"

export const APP_MESSAGE_TAG = {
  hs1: "hs1",
  hs2: "hs2",
  resume: "resume",
  req: "req",
  cancel: "cancel",
  sub: "sub",
  unsub: "unsub",
  ack: "ack",
  cmd: "cmd",
  res: "res",
  ev: "ev",
  reset: "reset",
  cmd_ack: "cmd_ack",
  part: "part"
} as const
export type AppMessageTag = (typeof APP_MESSAGE_TAG)[keyof typeof APP_MESSAGE_TAG]

export type HandshakeMessage =
  | { readonly t: typeof APP_MESSAGE_TAG.hs1; readonly e: string }
  | { readonly t: typeof APP_MESSAGE_TAG.hs2; readonly e: string }

export const HTTP_METHOD = {
  GET: "GET",
  POST: "POST",
  PUT: "PUT",
  PATCH: "PATCH",
  DELETE: "DELETE"
} as const
export type HttpMethod = (typeof HTTP_METHOD)[keyof typeof HTTP_METHOD]

export const COMMAND_KIND = {
  send: "send",
  answer: "answer",
  decide: "decide",
  stop: "stop",
  capture: "capture",
  register_push: "register_push",
  set_keep_awake: "set_keep_awake",
  set_muted_spaces: "set_muted_spaces"
} as const
export type CommandKind = (typeof COMMAND_KIND)[keyof typeof COMMAND_KIND]

export const COMMAND_ACK_STATE = {
  done: "done",
  stopping: "stopping",
  rejected: "rejected"
} as const
export type CommandAckState = (typeof COMMAND_ACK_STATE)[keyof typeof COMMAND_ACK_STATE]

export const RESET_REASON = {
  gap: "gap",
  overflow: "overflow",
  forbidden: "forbidden",
  limit: "limit"
} as const
export type ResetReason = (typeof RESET_REASON)[keyof typeof RESET_REASON]

export interface ResumeMessage {
  readonly t: typeof APP_MESSAGE_TAG.resume
  readonly streams: Readonly<Record<string, number>>
  readonly pending: readonly string[]
}
export interface RequestMessage {
  readonly t: typeof APP_MESSAGE_TAG.req
  readonly rid: string
  readonly method: HttpMethod
  readonly path: string
  readonly body?: unknown
}
export interface CancelMessage {
  readonly t: typeof APP_MESSAGE_TAG.cancel
  readonly rid: string
}
export interface SubscribeMessage {
  readonly t: typeof APP_MESSAGE_TAG.sub
  readonly sid: string
  readonly path: string
  readonly from_seq?: number
}
export interface UnsubscribeMessage {
  readonly t: typeof APP_MESSAGE_TAG.unsub
  readonly sid: string
}
export interface AckMessage {
  readonly t: typeof APP_MESSAGE_TAG.ack
  readonly sid: string
  readonly seq: number
}
export interface CommandMessage {
  readonly t: typeof APP_MESSAGE_TAG.cmd
  readonly cid: string
  readonly ts: number
  readonly kind: CommandKind
  readonly args: unknown
}
export type PhoneMessage =
  | ResumeMessage
  | RequestMessage
  | CancelMessage
  | SubscribeMessage
  | UnsubscribeMessage
  | AckMessage
  | CommandMessage

export interface ResponseMessage {
  readonly t: typeof APP_MESSAGE_TAG.res
  readonly rid: string
  readonly status: number
  readonly body: unknown
}
export interface EventMessage {
  readonly t: typeof APP_MESSAGE_TAG.ev
  readonly sid: string
  readonly seq: number
  readonly data: unknown
}
export interface ResetMessage {
  readonly t: typeof APP_MESSAGE_TAG.reset
  readonly sid: string
  readonly reason: ResetReason
}
export interface CommandAckMessage {
  readonly t: typeof APP_MESSAGE_TAG.cmd_ack
  readonly cid: string
  readonly state: CommandAckState
  readonly result?: unknown
}
export type MacMessage = ResponseMessage | EventMessage | ResetMessage | CommandAckMessage

const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.length > 0
const nonNegInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0
const oneOf = <V extends string>(table: Readonly<Record<string, V>>, v: unknown): V | undefined =>
  Object.values(table).find((c) => c === v)

export const decodeHandshake = (value: unknown): HandshakeMessage | undefined => {
  if (!isRecord(value) || !nonEmpty(value["e"])) return undefined
  const t = value["t"]
  return t === APP_MESSAGE_TAG.hs1 || t === APP_MESSAGE_TAG.hs2 ? { t, e: value["e"] } : undefined
}

export const decodePhoneMessage = (value: unknown): PhoneMessage | undefined => {
  if (!isRecord(value)) return undefined
  const t = value["t"]
  if (t === APP_MESSAGE_TAG.resume) {
    const { streams, pending } = value
    if (!isRecord(streams) || !Object.values(streams).every(nonNegInt)) return undefined
    if (!Array.isArray(pending) || !pending.every(nonEmpty)) return undefined
    return {
      t,
      streams: Object.fromEntries(
        Object.entries(streams).filter((e): e is [string, number] => nonNegInt(e[1]))
      ),
      pending
    }
  }
  if (t === APP_MESSAGE_TAG.req) {
    const method = oneOf(HTTP_METHOD, value["method"])
    if (!nonEmpty(value["rid"]) || method === undefined || !nonEmpty(value["path"]))
      return undefined
    return "body" in value
      ? { t, rid: value["rid"], method, path: value["path"], body: value["body"] }
      : { t, rid: value["rid"], method, path: value["path"] }
  }
  if (t === APP_MESSAGE_TAG.cancel)
    return nonEmpty(value["rid"]) ? { t, rid: value["rid"] } : undefined
  if (t === APP_MESSAGE_TAG.sub) {
    const { sid, path, from_seq } = value
    if (!nonEmpty(sid) || !nonEmpty(path)) return undefined
    if (from_seq === undefined) return { t, sid, path }
    return nonNegInt(from_seq) ? { t, sid, path, from_seq } : undefined
  }
  if (t === APP_MESSAGE_TAG.unsub)
    return nonEmpty(value["sid"]) ? { t, sid: value["sid"] } : undefined
  if (t === APP_MESSAGE_TAG.ack)
    return nonEmpty(value["sid"]) && nonNegInt(value["seq"])
      ? { t, sid: value["sid"], seq: value["seq"] }
      : undefined
  if (t === APP_MESSAGE_TAG.cmd) {
    const kind = oneOf(COMMAND_KIND, value["kind"])
    return nonEmpty(value["cid"]) && nonNegInt(value["ts"]) && kind !== undefined
      ? { t, cid: value["cid"], ts: value["ts"], kind, args: value["args"] }
      : undefined
  }
  return undefined
}

export const decodeMacMessage = (value: unknown): MacMessage | undefined => {
  if (!isRecord(value)) return undefined
  const t = value["t"]
  if (t === APP_MESSAGE_TAG.res)
    return nonEmpty(value["rid"]) && nonNegInt(value["status"])
      ? { t, rid: value["rid"], status: value["status"], body: value["body"] }
      : undefined
  if (t === APP_MESSAGE_TAG.ev)
    return nonEmpty(value["sid"]) && nonNegInt(value["seq"])
      ? { t, sid: value["sid"], seq: value["seq"], data: value["data"] }
      : undefined
  if (t === APP_MESSAGE_TAG.reset) {
    const reason = oneOf(RESET_REASON, value["reason"])
    return nonEmpty(value["sid"]) && reason !== undefined
      ? { t, sid: value["sid"], reason }
      : undefined
  }
  if (t === APP_MESSAGE_TAG.cmd_ack) {
    const state = oneOf(COMMAND_ACK_STATE, value["state"])
    if (!nonEmpty(value["cid"]) || state === undefined) return undefined
    return "result" in value
      ? { t, cid: value["cid"], state, result: value["result"] }
      : { t, cid: value["cid"], state }
  }
  return undefined
}

export const uuidv7 = ({ now = Date.now(), random = randomBytes(10) } = {}): string => {
  const bytes = new Uint8Array(16)
  const view = new DataView(bytes.buffer)
  view.setUint16(0, Math.floor(now / 2 ** 32))
  view.setUint32(2, now >>> 0)
  bytes.set(random.subarray(0, 10), 6)
  bytes[6] = 0x70 | ((bytes[6] ?? 0) & 0x0f)
  bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f)
  const hex = toHex(bytes)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export const PART_THRESHOLD = 64 * 1024
export const PART_BYTES = (PART_THRESHOLD / 4) * 3
export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024

export interface PartMessage {
  readonly t: typeof APP_MESSAGE_TAG.part
  readonly mid: string
  readonly i: number
  readonly n: number
  readonly data: string
}

export const encodeAppMessage = (
  message: PhoneMessage | MacMessage,
  { newId = () => uuidv7() }: { newId?: () => string } = {}
): Uint8Array[] => {
  const json = utf8(JSON.stringify(message))
  if (json.length <= PART_THRESHOLD) return [json]
  if (json.length > MAX_MESSAGE_BYTES)
    throw new Error(`app message over ${MAX_MESSAGE_BYTES} bytes`)
  const mid = newId()
  const n = Math.ceil(json.length / PART_BYTES)
  return Array.from({ length: n }, (_, i) => {
    const part: PartMessage = {
      t: APP_MESSAGE_TAG.part,
      mid,
      i,
      n,
      data: toB64url(json.subarray(i * PART_BYTES, (i + 1) * PART_BYTES))
    }
    return utf8(JSON.stringify(part))
  })
}

export class PartAssembler {
  #current: { mid: string; n: number; chunks: Uint8Array[]; bytes: number } | undefined

  receive(plaintext: Uint8Array): unknown {
    const value: unknown = parseJsonText(fromUtf8(plaintext))
    if (!isRecord(value) || value["t"] !== APP_MESSAGE_TAG.part) {
      if (this.#current !== undefined)
        throw new Error("message interleaved with an unfinished part sequence")
      return value
    }
    const { mid, i, n, data } = value
    if (!nonEmpty(mid) || !nonNegInt(i) || !nonNegInt(n) || n < 1 || typeof data !== "string")
      throw new Error("malformed part")
    const current = this.#current ?? { mid, n, chunks: [], bytes: 0 }
    if (current.mid !== mid || current.n !== n || current.chunks.length !== i) {
      this.#current = undefined
      throw new Error(`unexpected part ${i}/${n} of ${mid}`)
    }
    const chunk = fromB64url(data)
    current.chunks.push(chunk)
    current.bytes += chunk.length
    if (current.bytes > MAX_MESSAGE_BYTES) {
      this.#current = undefined
      throw new Error(`reassembled message over ${MAX_MESSAGE_BYTES} bytes`)
    }
    if (current.chunks.length < n) {
      this.#current = current
      return undefined
    }
    this.#current = undefined
    return parseJsonText(fromUtf8(concat(...current.chunks)))
  }
}
