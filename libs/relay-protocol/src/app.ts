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
  set_muted_spaces: "set_muted_spaces",
  sync_health: "sync_health"
} as const
export type CommandKind = (typeof COMMAND_KIND)[keyof typeof COMMAND_KIND]

export const HEALTH_SYNC_VERSION = 1 as const
export const HEALTH_SYNC_MAX_DAYS = 90
export const HEALTH_SYNC_MAX_WORKOUTS_PER_DAY = 20

export interface HealthWorkout {
  readonly activity_type: string
  readonly duration_min: number
  readonly energy_kcal?: number | null
  readonly distance_km?: number | null
  readonly start_at: string
  readonly end_at: string
}

export interface HealthDailySummary {
  readonly day: string
  readonly timezone: string
  readonly steps?: number | null
  readonly active_energy_kcal?: number | null
  readonly exercise_minutes?: number | null
  readonly distance_km?: number | null
  readonly flights_climbed?: number | null
  readonly sleep_asleep_minutes?: number | null
  readonly sleep_deep_minutes?: number | null
  readonly sleep_rem_minutes?: number | null
  readonly sleep_core_minutes?: number | null
  readonly sleep_awake_minutes?: number | null
  readonly sleep_in_bed_minutes?: number | null
  readonly sleep_start_at?: string | null
  readonly sleep_end_at?: string | null
  readonly resting_heart_rate_bpm?: number | null
  readonly hrv_sdnn_ms?: number | null
  readonly heart_rate_min_bpm?: number | null
  readonly heart_rate_avg_bpm?: number | null
  readonly heart_rate_max_bpm?: number | null
  readonly oxygen_saturation_pct?: number | null
  readonly respiratory_rate_bpm?: number | null
  readonly body_mass_kg?: number | null
  readonly workouts?: readonly HealthWorkout[]
  readonly source_updated_at: string
}

export interface HealthSyncPayload {
  readonly version: typeof HEALTH_SYNC_VERSION
  readonly enabled: boolean
  readonly days: readonly HealthDailySummary[]
}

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

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const isValidDay = (v: unknown): v is string => {
  if (typeof v !== "string") return false
  const match = DAY_PATTERN.exec(v)
  if (match === null) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  )
}
const boundedString =
  (min: number, max: number) =>
  (v: unknown): v is string =>
    typeof v === "string" && v.length >= min && v.length <= max
const finiteNonNeg = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0
const finiteBetween =
  (min: number, max: number) =>
  (v: unknown): v is number =>
    typeof v === "number" && Number.isFinite(v) && v >= min && v <= max

type OptionalField<T> =
  | { readonly ok: true; readonly value: T | null | undefined }
  | { readonly ok: false }

const optionalNullable = <T>(
  record: Readonly<Record<string, unknown>>,
  key: string,
  check: (v: unknown) => v is T
): OptionalField<T> => {
  if (!(key in record) || record[key] === undefined) return { ok: true, value: undefined }
  const raw = record[key]
  if (raw === null) return { ok: true, value: null }
  return check(raw) ? { ok: true, value: raw } : { ok: false }
}

const isShortId = boundedString(1, 64)
const isOptionalTimestamp = boundedString(0, 64)
const isMinutesInDay = finiteBetween(0, 1_440)
const isHeartRateBpm = finiteBetween(20, 250)
const isHrvMs = finiteBetween(0, 1_000)
const isOxygenPct = finiteBetween(0, 100)
const isRespRateBpm = finiteBetween(1, 120)
const isBodyMassKg = finiteBetween(1, 500)

export const decodeHealthWorkout = (value: unknown): HealthWorkout | undefined => {
  if (!isRecord(value)) return undefined
  const activityType = value["activity_type"]
  const durationMin = value["duration_min"]
  const startAt = value["start_at"]
  const endAt = value["end_at"]
  if (
    !isShortId(activityType) ||
    !isMinutesInDay(durationMin) ||
    !isShortId(startAt) ||
    !isShortId(endAt)
  )
    return undefined
  const energyKcal = optionalNullable(value, "energy_kcal", finiteNonNeg)
  const distanceKm = optionalNullable(value, "distance_km", finiteNonNeg)
  if (!energyKcal.ok || !distanceKm.ok) return undefined
  return {
    activity_type: activityType,
    duration_min: durationMin,
    ...(energyKcal.value !== undefined ? { energy_kcal: energyKcal.value } : {}),
    ...(distanceKm.value !== undefined ? { distance_km: distanceKm.value } : {}),
    start_at: startAt,
    end_at: endAt
  }
}

export const decodeHealthDailySummary = (value: unknown): HealthDailySummary | undefined => {
  if (!isRecord(value)) return undefined
  const day = value["day"]
  const timezone = value["timezone"]
  const sourceUpdatedAt = value["source_updated_at"]
  if (!isValidDay(day) || !isShortId(timezone) || !isShortId(sourceUpdatedAt)) return undefined

  const steps = optionalNullable(value, "steps", nonNegInt)
  const activeEnergyKcal = optionalNullable(value, "active_energy_kcal", finiteNonNeg)
  const exerciseMinutes = optionalNullable(value, "exercise_minutes", finiteNonNeg)
  const distanceKm = optionalNullable(value, "distance_km", finiteNonNeg)
  const flightsClimbed = optionalNullable(value, "flights_climbed", nonNegInt)
  const sleepAsleepMinutes = optionalNullable(value, "sleep_asleep_minutes", isMinutesInDay)
  const sleepDeepMinutes = optionalNullable(value, "sleep_deep_minutes", isMinutesInDay)
  const sleepRemMinutes = optionalNullable(value, "sleep_rem_minutes", isMinutesInDay)
  const sleepCoreMinutes = optionalNullable(value, "sleep_core_minutes", isMinutesInDay)
  const sleepAwakeMinutes = optionalNullable(value, "sleep_awake_minutes", isMinutesInDay)
  const sleepInBedMinutes = optionalNullable(value, "sleep_in_bed_minutes", isMinutesInDay)
  const sleepStartAt = optionalNullable(value, "sleep_start_at", isOptionalTimestamp)
  const sleepEndAt = optionalNullable(value, "sleep_end_at", isOptionalTimestamp)
  const restingHeartRateBpm = optionalNullable(value, "resting_heart_rate_bpm", isHeartRateBpm)
  const hrvSdnnMs = optionalNullable(value, "hrv_sdnn_ms", isHrvMs)
  const heartRateMinBpm = optionalNullable(value, "heart_rate_min_bpm", isHeartRateBpm)
  const heartRateAvgBpm = optionalNullable(value, "heart_rate_avg_bpm", isHeartRateBpm)
  const heartRateMaxBpm = optionalNullable(value, "heart_rate_max_bpm", isHeartRateBpm)
  const oxygenSaturationPct = optionalNullable(value, "oxygen_saturation_pct", isOxygenPct)
  const respiratoryRateBpm = optionalNullable(value, "respiratory_rate_bpm", isRespRateBpm)
  const bodyMassKg = optionalNullable(value, "body_mass_kg", isBodyMassKg)

  if (
    !steps.ok ||
    !activeEnergyKcal.ok ||
    !exerciseMinutes.ok ||
    !distanceKm.ok ||
    !flightsClimbed.ok ||
    !sleepAsleepMinutes.ok ||
    !sleepDeepMinutes.ok ||
    !sleepRemMinutes.ok ||
    !sleepCoreMinutes.ok ||
    !sleepAwakeMinutes.ok ||
    !sleepInBedMinutes.ok ||
    !sleepStartAt.ok ||
    !sleepEndAt.ok ||
    !restingHeartRateBpm.ok ||
    !hrvSdnnMs.ok ||
    !heartRateMinBpm.ok ||
    !heartRateAvgBpm.ok ||
    !heartRateMaxBpm.ok ||
    !oxygenSaturationPct.ok ||
    !respiratoryRateBpm.ok ||
    !bodyMassKg.ok
  )
    return undefined

  let workouts: HealthWorkout[] | undefined
  if ("workouts" in value && value["workouts"] !== undefined) {
    const rawWorkouts = value["workouts"]
    if (!Array.isArray(rawWorkouts) || rawWorkouts.length > HEALTH_SYNC_MAX_WORKOUTS_PER_DAY)
      return undefined
    const parsed: HealthWorkout[] = []
    for (const item of rawWorkouts) {
      const decoded = decodeHealthWorkout(item)
      if (decoded === undefined) return undefined
      parsed.push(decoded)
    }
    workouts = parsed
  }

  return {
    day,
    timezone,
    ...(steps.value !== undefined ? { steps: steps.value } : {}),
    ...(activeEnergyKcal.value !== undefined ? { active_energy_kcal: activeEnergyKcal.value } : {}),
    ...(exerciseMinutes.value !== undefined ? { exercise_minutes: exerciseMinutes.value } : {}),
    ...(distanceKm.value !== undefined ? { distance_km: distanceKm.value } : {}),
    ...(flightsClimbed.value !== undefined ? { flights_climbed: flightsClimbed.value } : {}),
    ...(sleepAsleepMinutes.value !== undefined
      ? { sleep_asleep_minutes: sleepAsleepMinutes.value }
      : {}),
    ...(sleepDeepMinutes.value !== undefined ? { sleep_deep_minutes: sleepDeepMinutes.value } : {}),
    ...(sleepRemMinutes.value !== undefined ? { sleep_rem_minutes: sleepRemMinutes.value } : {}),
    ...(sleepCoreMinutes.value !== undefined ? { sleep_core_minutes: sleepCoreMinutes.value } : {}),
    ...(sleepAwakeMinutes.value !== undefined
      ? { sleep_awake_minutes: sleepAwakeMinutes.value }
      : {}),
    ...(sleepInBedMinutes.value !== undefined
      ? { sleep_in_bed_minutes: sleepInBedMinutes.value }
      : {}),
    ...(sleepStartAt.value !== undefined ? { sleep_start_at: sleepStartAt.value } : {}),
    ...(sleepEndAt.value !== undefined ? { sleep_end_at: sleepEndAt.value } : {}),
    ...(restingHeartRateBpm.value !== undefined
      ? { resting_heart_rate_bpm: restingHeartRateBpm.value }
      : {}),
    ...(hrvSdnnMs.value !== undefined ? { hrv_sdnn_ms: hrvSdnnMs.value } : {}),
    ...(heartRateMinBpm.value !== undefined ? { heart_rate_min_bpm: heartRateMinBpm.value } : {}),
    ...(heartRateAvgBpm.value !== undefined ? { heart_rate_avg_bpm: heartRateAvgBpm.value } : {}),
    ...(heartRateMaxBpm.value !== undefined ? { heart_rate_max_bpm: heartRateMaxBpm.value } : {}),
    ...(oxygenSaturationPct.value !== undefined
      ? { oxygen_saturation_pct: oxygenSaturationPct.value }
      : {}),
    ...(respiratoryRateBpm.value !== undefined
      ? { respiratory_rate_bpm: respiratoryRateBpm.value }
      : {}),
    ...(bodyMassKg.value !== undefined ? { body_mass_kg: bodyMassKg.value } : {}),
    ...(workouts !== undefined ? { workouts } : {}),
    source_updated_at: sourceUpdatedAt
  }
}

export const decodeHealthSyncPayload = (value: unknown): HealthSyncPayload | undefined => {
  if (!isRecord(value)) return undefined
  if (value["version"] !== HEALTH_SYNC_VERSION || typeof value["enabled"] !== "boolean")
    return undefined
  const rawDays = value["days"]
  if (!Array.isArray(rawDays) || rawDays.length > HEALTH_SYNC_MAX_DAYS) return undefined
  const days: HealthDailySummary[] = []
  for (const item of rawDays) {
    const decoded = decodeHealthDailySummary(item)
    if (decoded === undefined) return undefined
    days.push(decoded)
  }
  return { version: HEALTH_SYNC_VERSION, enabled: value["enabled"], days }
}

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
