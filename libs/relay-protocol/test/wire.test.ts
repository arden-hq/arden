import fc from "fast-check"
import { describe, expect, it } from "vitest"
import {
  COMMAND_KIND,
  decodeFrame,
  decodeHealthDailySummary,
  decodeHealthSyncPayload,
  decodeHealthWorkout,
  decodeMacMessage,
  decodePhoneMessage,
  encodeAppMessage,
  encodeFrame,
  HEALTH_SYNC_MAX_DAYS,
  HEALTH_SYNC_MAX_WORKOUTS_PER_DAY,
  HEALTH_SYNC_VERSION,
  MAX_FRAME_BYTES,
  PART_BYTES,
  PART_THRESHOLD,
  PartAssembler,
  parseClientHeader,
  parseRelayHeader,
  utf8,
  uuidv7
} from "@arden-hq/relay-protocol"

const dev = "AbcdefghijklmnopqrstuV"
const key = "A".repeat(43)
const sig = "B".repeat(86)

const overlongHeaderFrame = (() => {
  const text = JSON.stringify({
    t: "x",
    pad: "a".repeat(8193 - utf8(JSON.stringify({ t: "x", pad: "" })).length)
  })
  const header = utf8(text)
  return new Uint8Array([1, header.length >> 8, header.length & 0xff, ...header])
})()

describe("relay frame codec", () => {
  it("decodes what it encodes: any header with a string t, any body", () => {
    const header = fc
      .tuple(fc.string(), fc.dictionary(fc.string(), fc.jsonValue({ maxDepth: 2 })))
      .map(([t, extra]) => ({ ...extra, t }))
    fc.assert(
      fc.property(header, fc.uint8Array({ maxLength: 64 }), (header, body) => {
        expect(decodeFrame(encodeFrame(header, body))).toEqual({
          ok: true,
          header: JSON.parse(JSON.stringify(header)),
          headerBytes: utf8(JSON.stringify(header)),
          body
        })
      })
    )
  })

  it("answers any bytes from the network with a frame or a reason, never a throw", () => {
    const headerText = fc.oneof(fc.json({ maxDepth: 2 }), fc.string())
    const frame = fc
      .tuple(
        fc.constantFrom(0, 1, 2),
        headerText.map(utf8),
        fc.option(fc.nat({ max: 0xffff })),
        fc.uint8Array({ maxLength: 8 }),
        fc.uint8Array({ maxLength: 4 })
      )
      .map(([version, header, declared, noise, body]) => {
        const length = declared ?? header.length
        return new Uint8Array([version, length >> 8, length & 0xff, ...noise, ...header, ...body])
      })
    fc.assert(
      fc.property(fc.oneof(frame, fc.uint8Array({ maxLength: 32 })), (bytes) => {
        const decoded = decodeFrame(bytes)
        if (decoded.ok) expect(typeof decoded.header.t).toBe("string")
        else
          expect(["too_large", "bad_version", "truncated", "bad_header"]).toContain(decoded.reason)
      })
    )
  })

  it("rejects bad version, truncation, oversize and non-object headers", () => {
    const good = encodeFrame({ t: "qack" })
    const badVersion = good.slice()
    badVersion[0] = 2
    expect([
      decodeFrame(badVersion),
      decodeFrame(good.slice(0, 4)),
      decodeFrame(new Uint8Array(MAX_FRAME_BYTES + 1)),
      decodeFrame(new Uint8Array([1, 0, 2, 0x5b, 0x5d])),
      decodeFrame(new Uint8Array([1, 0, 2, 0x7b, 0x7d])),
      decodeFrame(new Uint8Array([1, 0, 4, 0x6e, 0x75, 0x6c, 0x6c])),
      decodeFrame(overlongHeaderFrame)
    ]).toEqual([
      { ok: false, reason: "bad_version" },
      { ok: false, reason: "truncated" },
      { ok: false, reason: "too_large" },
      { ok: false, reason: "bad_header" },
      { ok: false, reason: "bad_header" },
      { ok: false, reason: "bad_header" },
      { ok: false, reason: "bad_header" }
    ])
  })

  it("encodes a frame of exactly the limit and refuses one byte more", () => {
    const overhead = encodeFrame({ t: "msg" }).length
    expect(encodeFrame({ t: "msg" }, new Uint8Array(MAX_FRAME_BYTES - overhead)).length).toBe(
      MAX_FRAME_BYTES
    )
    expect(() =>
      encodeFrame({ t: "msg" }, new Uint8Array(MAX_FRAME_BYTES - overhead + 1))
    ).toThrow()
  })

  it("encodes a header of exactly 8 KiB and refuses one byte more", () => {
    const header = (bytes: number) => ({
      t: "x",
      pad: "a".repeat(bytes - utf8(JSON.stringify({ t: "x", pad: "" })).length)
    })
    expect(encodeFrame(header(8192)).length).toBe(3 + 8192)
    expect(() => encodeFrame(header(8193))).toThrow()
  })
})

describe("header parsing", () => {
  it("accepts well-formed client headers and drops unknown fields", () => {
    expect(parseClientHeader({ t: "msg", to: dev, id: "abc", extra: 1 })).toEqual({
      t: "msg",
      to: dev,
      id: "abc"
    })
    expect(
      parseClientHeader({
        t: "auth",
        mac: dev,
        dev,
        role: "phone",
        sig,
        ed_pub: key,
        x_pub: key,
        name: "iPhone",
        pair_token: key
      })
    ).toEqual({
      t: "auth",
      mac: dev,
      dev,
      role: "phone",
      sig,
      ed_pub: key,
      x_pub: key,
      name: "iPhone",
      pair_token: key
    })
    expect(parseClientHeader({ t: "pair_deny", dev })).toEqual({ t: "pair_deny", dev })
  })

  it("rejects malformed client headers", () => {
    expect([
      parseClientHeader({ t: "msg", to: "short", id: "abc" }),
      parseClientHeader({ t: "msg", to: dev, id: "has space" }),
      parseClientHeader({ t: "auth", mac: dev, dev, role: "tablet", sig }),
      parseClientHeader({ t: "auth", mac: dev, dev, role: "mac", sig, ed_pub: "x" }),
      parseClientHeader({ t: "presence", state: "offline" }),
      parseClientHeader({ t: "pair_deny", dev: "short" }),
      parseClientHeader({ t: "nope" })
    ]).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, undefined])
  })

  it("parses relay headers with peers", () => {
    const peer = { dev, role: "mac", name: "Mac", online: false, state: "asleep", last_seen: 5 }
    expect(parseRelayHeader({ t: "ready", peers: [peer] })).toEqual({ t: "ready", peers: [peer] })
    expect(parseRelayHeader({ t: "ready", peers: [{ ...peer, online: "no" }] })).toBeUndefined()
  })

  it("parses push headers with an optional category and rejects bad tokens, envs and topics", () => {
    const push = {
      t: "push",
      id: "p1",
      dev,
      token: "ab".repeat(32),
      env: "sandbox",
      topic: "com.arden.ios",
      collapse_id: "ask_1",
      priority: "high"
    }
    expect(parseClientHeader(push)).toEqual(push)
    expect(parseClientHeader({ ...push, category: "arden.approval" })).toEqual({
      ...push,
      category: "arden.approval"
    })
    expect([
      parseClientHeader({ ...push, token: "zz".repeat(32) }),
      parseClientHeader({ ...push, token: "ab" }),
      parseClientHeader({ ...push, env: "staging" }),
      parseClientHeader({ ...push, topic: "com/arden" }),
      parseClientHeader({ ...push, category: "" }),
      parseClientHeader({ ...push, id: undefined })
    ]).toEqual([undefined, undefined, undefined, undefined, undefined, undefined])
  })

  it("parses pushed replies: a reason only when not accepted", () => {
    expect(parseRelayHeader({ t: "pushed", id: "p1", status: "accepted" })).toEqual({
      t: "pushed",
      id: "p1",
      status: "accepted"
    })
    expect(
      parseRelayHeader({ t: "pushed", id: "p1", status: "rejected", reason: "Unregistered" })
    ).toEqual({ t: "pushed", id: "p1", status: "rejected", reason: "Unregistered" })
    expect(parseRelayHeader({ t: "pushed", id: "p1", status: "unavailable" })).toBeUndefined()
  })
})

describe("app messages", () => {
  it("delivers any message whole: one plaintext when it fits, else parts that reassemble", () => {
    const char = fc.constantFrom("a", "é", "€", "😀", '"', "\\", "\u0000")
    const body = fc
      .tuple(
        char,
        fc.integer({ min: 0, max: 3 * PART_BYTES }),
        fc.string({ unit: char, maxLength: 8 })
      )
      .map(([unit, bytes, tail]) => unit.repeat(Math.ceil(bytes / utf8(unit).length)) + tail)
    fc.assert(
      fc.property(body, fc.nat(), (body, status) => {
        const message = { t: "res", rid: "r", status, body } as const
        const parts = encodeAppMessage(message, { newId: () => "m1" })
        const json = utf8(JSON.stringify(message))
        if (json.length <= PART_THRESHOLD) expect(parts).toEqual([json])
        const assembler = new PartAssembler()
        const results = parts.map((part) => assembler.receive(part))
        expect(results.slice(0, -1).every((result) => result === undefined)).toBe(true)
        expect(decodeMacMessage(results.at(-1))).toEqual(message)
      }),
      { numRuns: 20 }
    )
  })

  it("sends a message of exactly the threshold as one plaintext", () => {
    const base = { t: "res", rid: "r", status: 200, body: "" } as const
    const body = "x".repeat(PART_THRESHOLD - utf8(JSON.stringify(base)).length)
    const message = { ...base, body }
    expect(encodeAppMessage(message, { newId: () => "m1" }).length).toBe(1)
    expect(
      encodeAppMessage({ ...message, body: `${body}x` }, { newId: () => "m1" }).length
    ).toBeGreaterThan(1)
  })

  it("throws on a part out of order", () => {
    const large = { t: "res", rid: "r", status: 200, body: "x".repeat(PART_THRESHOLD * 2) } as const
    const parts = encodeAppMessage(large, { newId: () => "m1" })
    const assembler = new PartAssembler()
    const [first, , third] = parts
    if (first === undefined || third === undefined) throw new Error("expected three parts")
    assembler.receive(first)
    expect(() => assembler.receive(third)).toThrow()
  })

  it("decodes phone messages and rejects bad ones", () => {
    expect(decodePhoneMessage({ t: "cmd", cid: "c", ts: 1, kind: "stop", args: {} })).toEqual({
      t: "cmd",
      cid: "c",
      ts: 1,
      kind: "stop",
      args: {}
    })
    expect(decodePhoneMessage({ t: "req", rid: "r", method: "TRACE", path: "/x" })).toBeUndefined()
    expect(decodePhoneMessage({ t: "resume", streams: { s: -1 }, pending: [] })).toBeUndefined()
  })

  it("makes RFC 9562 UUIDv7 ids", () => {
    const id = uuidv7({ now: 0x0192f0c47a00, random: new Uint8Array(10).fill(0xff) })
    expect(id).toBe("0192f0c4-7a00-7fff-bfff-ffffffffffff")
  })
})

describe("sync_health payload codec", () => {
  const workout = {
    activity_type: "running",
    duration_min: 42.5,
    energy_kcal: 410.2,
    distance_km: 7.4,
    start_at: "2026-12-07T07:10:00Z",
    end_at: "2026-12-07T07:52:30Z"
  }

  const day = {
    day: "2026-12-07",
    timezone: "America/Los_Angeles",
    steps: 9412,
    active_energy_kcal: 612.5,
    exercise_minutes: 45,
    distance_km: 8.1,
    flights_climbed: 12,
    sleep_asleep_minutes: 438,
    sleep_deep_minutes: 84,
    sleep_rem_minutes: 102,
    sleep_core_minutes: 252,
    sleep_awake_minutes: 18,
    sleep_in_bed_minutes: 470,
    sleep_start_at: "2026-12-06T23:12:00-08:00",
    sleep_end_at: "2026-12-07T07:02:00-08:00",
    resting_heart_rate_bpm: 56,
    hrv_sdnn_ms: 48.3,
    heart_rate_min_bpm: 49,
    heart_rate_avg_bpm: 71.5,
    heart_rate_max_bpm: 168,
    oxygen_saturation_pct: 98.4,
    respiratory_rate_bpm: 14.2,
    body_mass_kg: 72.4,
    workouts: [workout],
    source_updated_at: "2026-12-07T18:00:00Z"
  }

  it("round-trips sync_health commands through app message encoding and decoding", () => {
    const payload = {
      version: HEALTH_SYNC_VERSION,
      enabled: true,
      days: [day]
    }
    const message = {
      t: "cmd" as const,
      cid: "health-1",
      ts: 1733594400000,
      kind: COMMAND_KIND.sync_health,
      args: payload
    }
    const parts = encodeAppMessage(message, { newId: () => "m-health" })
    const assembler = new PartAssembler()
    const assembled = parts.map((part) => assembler.receive(part)).at(-1)
    const phone = decodePhoneMessage(assembled)
    expect(phone).toEqual(message)
    if (phone?.t !== "cmd") throw new Error("expected cmd message")
    expect(decodeHealthSyncPayload(phone.args)).toEqual(payload)
  })

  it("accepts disabled empty payloads, nullable fields, and strips excess keys", () => {
    expect(
      decodeHealthSyncPayload({
        version: 1,
        enabled: false,
        days: [],
        extra: "ignored"
      })
    ).toEqual({
      version: 1,
      enabled: false,
      days: []
    })

    expect(
      decodeHealthDailySummary({
        day: "2026-12-07",
        timezone: "UTC",
        steps: null,
        sleep_start_at: null,
        source_updated_at: "2026-12-07T18:00:00Z",
        unknown: 123
      })
    ).toEqual({
      day: "2026-12-07",
      timezone: "UTC",
      steps: null,
      sleep_start_at: null,
      source_updated_at: "2026-12-07T18:00:00Z"
    })
  })

  it("rejects malformed sync_health payloads, out-of-range values, and oversized batches", () => {
    const tooManyDays = Array.from({ length: HEALTH_SYNC_MAX_DAYS + 1 }, () => day)
    const tooManyWorkouts = Array.from(
      { length: HEALTH_SYNC_MAX_WORKOUTS_PER_DAY + 1 },
      () => workout
    )
    expect([
      decodeHealthSyncPayload(null),
      decodeHealthSyncPayload({ version: 2, enabled: true, days: [] }),
      decodeHealthSyncPayload({ version: 1, enabled: "yes", days: [] }),
      decodeHealthSyncPayload({ version: 1, enabled: true, days: tooManyDays }),
      decodeHealthDailySummary({ ...day, day: "2026-02-30" }),
      decodeHealthDailySummary({ ...day, day: "2026/12/07" }),
      decodeHealthDailySummary({ ...day, timezone: "" }),
      decodeHealthDailySummary({ ...day, source_updated_at: "" }),
      decodeHealthDailySummary({ ...day, steps: -1 }),
      decodeHealthDailySummary({ ...day, steps: 10.5 }),
      decodeHealthDailySummary({ ...day, flights_climbed: 1.2 }),
      decodeHealthDailySummary({ ...day, active_energy_kcal: Number.NaN }),
      decodeHealthDailySummary({ ...day, sleep_asleep_minutes: 1441 }),
      decodeHealthDailySummary({ ...day, resting_heart_rate_bpm: 19 }),
      decodeHealthDailySummary({ ...day, heart_rate_max_bpm: 251 }),
      decodeHealthDailySummary({ ...day, hrv_sdnn_ms: 1001 }),
      decodeHealthDailySummary({ ...day, oxygen_saturation_pct: 101 }),
      decodeHealthDailySummary({ ...day, respiratory_rate_bpm: 0 }),
      decodeHealthDailySummary({ ...day, body_mass_kg: 501 }),
      decodeHealthDailySummary({ ...day, workouts: tooManyWorkouts }),
      decodeHealthWorkout({ ...workout, activity_type: "" }),
      decodeHealthWorkout({ ...workout, duration_min: 1441 }),
      decodeHealthWorkout({ ...workout, energy_kcal: -5 }),
      decodeHealthWorkout({ ...workout, end_at: "" })
    ]).toEqual(Array.from({ length: 24 }, () => undefined))
  })
})
