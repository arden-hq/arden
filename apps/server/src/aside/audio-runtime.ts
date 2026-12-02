import {
  ASIDE_AUDIO_MODE,
  ASIDE_LISTEN_STATE,
  type AsideAudioMode,
  type AsideChannel,
  type AsideListenState,
  type AsideLiveEvent
} from "@arden-hq/protocol/aside"
import { errorMessage } from "@arden-hq/std/errors"
import { after } from "@arden-hq/std/timer"

type ScheduledTimer = ReturnType<typeof after>
import { SpeechGate, type FireRedVadWeights } from "./firered-vad.js"
import {
  OpenAiTranscribeStream,
  TranscribeStreamError,
  upsample16kTo24k
} from "./openai-transcribe.js"
import { TranscriptBuffer } from "./transcript.js"

const HOLD_COMMIT_TIMEOUT_MS = 3_000
const SESSION_ROTATE_MS = 50 * 60 * 1_000
const SESSION_FORCE_ROTATE_MS = 55 * 60 * 1_000
const ROTATE_FAILURE_COOLDOWN_MS = 60_000
const DRAIN_OLD_STREAM_MS = 4_000
const STOP_DRAIN_MS = 900
const SAMPLE_RATE_24K = 24_000
const MIN_COMMIT_SAMPLES = 2_400
const MAX_CHANNEL_BUFFER_SAMPLES = SAMPLE_RATE_24K * 6
const RECONNECT_BACKOFF_MS = [500, 1_000, 2_000, 4_000] as const

const FATAL_AUTH_PATTERN =
  /invalid_api_key|incorrect api key|unauthorized|authentication|invalid x-api-key|\b401\b|\b403\b|forbidden|insufficient_quota/i

function isFatalAuthError(message: string, code?: string): boolean {
  if (code !== undefined && FATAL_AUTH_PATTERN.test(code)) return true
  return FATAL_AUTH_PATTERN.test(message)
}

interface ChannelRuntime {
  readonly gate: SpeechGate
  readonly stream: {
    appendPcm24k(pcm: Int16Array): void
    commit(): boolean
    close(): void
  }
  readonly maybeRotate: (force?: boolean) => void
  readonly hasPendingFinals: () => boolean
  readonly waitForDrain: (timeoutMs: number) => Promise<void>
}

export interface ActiveListen {
  readonly mode: AsideAudioMode
  readonly note: string | undefined
  languages: readonly string[] | undefined
  readonly transcript: TranscriptBuffer
  readonly channels: Partial<Record<AsideChannel, ChannelRuntime>>
  state: Exclude<AsideListenState, "off">
  stoppedAtMs: number | undefined
  error: string | undefined
}

export interface ActiveHold {
  readonly gate: SpeechGate
  readonly stream: OpenAiTranscribeStream
  readonly connectPromise: Promise<void>
  text: string
  completedText: string | undefined
  readonly completedWaiters: Array<(text: string) => void>
  error: string | undefined
}

export function decodePcm24k(pcmBase64: string, sampleRate: 16_000 | 24_000): Int16Array {
  const rawBuf = Buffer.from(pcmBase64, "base64")
  const sampleCount = Math.floor(rawBuf.byteLength / 2)
  const pcm = new Int16Array(sampleCount)
  for (let i = 0; i < sampleCount; i++) {
    pcm[i] = rawBuf.readInt16LE(i * 2)
  }
  return sampleRate === 24_000 ? pcm : upsample16kTo24k(pcm)
}

export function closeListenStreams(active: ActiveListen): void {
  for (const channel of ["me", "them"] as const) {
    const rt = active.channels[channel]
    if (rt !== undefined) {
      for (const ev of rt.gate.flush()) {
        if (ev.kind === "speech_end") rt.stream.commit()
      }
      rt.stream.close()
      delete active.channels[channel]
    }
  }
}

export async function drainAndCloseListenStreams(
  active: ActiveListen,
  drainMs: number = STOP_DRAIN_MS
): Promise<void> {
  const captured: Array<{ readonly channel: AsideChannel; readonly rt: ChannelRuntime }> = []
  for (const channel of ["me", "them"] as const) {
    const rt = active.channels[channel]
    if (rt === undefined) continue
    for (const ev of rt.gate.flush()) {
      if (ev.kind === "speech_end") rt.stream.commit()
    }
    rt.stream.commit()
    captured.push({ channel, rt })
  }

  if (captured.some(({ rt }) => rt.hasPendingFinals()) && drainMs > 0) {
    await Promise.all(captured.map(({ rt }) => rt.waitForDrain(drainMs)))
  }

  for (const { channel, rt } of captured) {
    rt.stream.close()
    if (active.channels[channel] === rt) {
      delete active.channels[channel]
    }
  }
}

function createManagedChannel(options: {
  readonly apiKey: string
  readonly channel: AsideChannel
  readonly active: ActiveListen
  readonly weights: FireRedVadWeights
  readonly now: () => number
  readonly emitLive: (event: AsideLiveEvent) => void
  readonly url?: string | undefined
}): { readonly runtime: ChannelRuntime; readonly connect: () => Promise<void> } {
  const { apiKey, channel, active, weights, now, emitLive, url } = options
  const gate = new SpeechGate(
    { sampleRate: 24_000, threshold: 0.36, minSpeechMs: 100, preSpeechMs: 280, hangoverMs: 600 },
    weights
  )
  const label = channel === "me" ? "Mic" : "Mac audio"
  const noiseReduction = channel === "me" ? "near_field" : undefined
  let closed = false
  let fatal = false
  let nextGen = 0
  let activeGen = 0
  let current: OpenAiTranscribeStream | undefined
  let pendingStream: OpenAiTranscribeStream | undefined
  let connectedAtMs = now()
  let transition: "idle" | "reconnecting" | "rotating" = "idle"
  let rotateBlockedUntilMs = 0
  let attempt = 0
  let reconnectTimer: ScheduledTimer | undefined
  let pendingCommits = 0
  let bufferedPcm: Int16Array[] = []
  let bufferedSamples = 0
  let bufferedCommit = false
  const draining = new Set<{
    readonly gen: number
    readonly stream: OpenAiTranscribeStream
    readonly timer: ScheduledTimer
  }>()
  const drainWaiters = new Set<() => void>()

  const notifyDrainWaiters = () => {
    if (pendingCommits > 0 || active.transcript.hasPartials(channel)) return
    for (const resolve of drainWaiters) resolve()
    drainWaiters.clear()
  }

  const clearChannelBuffer = () => {
    bufferedPcm = []
    bufferedSamples = 0
    bufferedCommit = false
  }

  const bufferPcm = (pcm: Int16Array) => {
    bufferedPcm.push(pcm.slice())
    bufferedSamples += pcm.length
    while (bufferedSamples > MAX_CHANNEL_BUFFER_SAMPLES && bufferedPcm.length > 1) {
      const dropped = bufferedPcm.shift()
      if (dropped !== undefined) bufferedSamples -= dropped.length
    }
    if (bufferedSamples < MIN_COMMIT_SAMPLES) {
      bufferedCommit = false
    }
  }

  const flushChannelBufferTo = (stream: OpenAiTranscribeStream) => {
    if (bufferedPcm.length === 0) {
      bufferedCommit = false
      return
    }
    for (const chunk of bufferedPcm) {
      stream.appendPcm24k(chunk)
    }
    const shouldCommit = bufferedCommit
    clearChannelBuffer()
    if (shouldCommit && stream.commit()) {
      pendingCommits += 1
    }
  }

  const flushGenPartials = (gen: number) => {
    if (active.transcript.flushPartials(channel, `${gen}:`, now())) {
      emitLive({ kind: "transcript", lines: active.transcript.snapshotLines() })
    }
  }

  const spawnStream = (): { readonly gen: number; readonly stream: OpenAiTranscribeStream } => {
    const gen = ++nextGen
    const created = new OpenAiTranscribeStream({
      apiKey,
      languages: active.languages,
      noiseReduction,
      ...(url === undefined ? {} : { url }),
      handlers: {
        onDelta: (delta, itemId) => {
          const key = `${gen}:${itemId ?? "default"}`
          active.transcript.appendDelta(channel, delta, now(), key)
          emitLive({ kind: "transcript", lines: active.transcript.snapshotLines() })
        },
        onCompleted: (transcript, itemId) => {
          const key = `${gen}:${itemId ?? "default"}`
          if (pendingCommits > 0) pendingCommits -= 1
          active.transcript.commitFinal(channel, transcript, now(), key)
          emitLive({ kind: "transcript", lines: active.transcript.snapshotLines() })
          notifyDrainWaiters()
        },
        onFailed: (itemId, message, code) => {
          const key = `${gen}:${itemId ?? "default"}`
          if (pendingCommits > 0) pendingCommits -= 1
          active.transcript.commitFinal(channel, "", now(), key)
          emitLive({ kind: "transcript", lines: active.transcript.snapshotLines() })
          if (current === created && !closed) {
            if (isFatalAuthError(message, code)) {
              fatal = true
              transition = "idle"
              reconnectTimer?.cancel()
              reconnectTimer = undefined
              created.close()
              current = undefined
            }
            active.error = `${label} stream error: ${message}`
          }
          notifyDrainWaiters()
        },
        onError: (message, code) => {
          if (closed) return
          if (created !== current && created !== pendingStream) return
          if (isFatalAuthError(message, code)) {
            fatal = true
            transition = "idle"
            reconnectTimer?.cancel()
            reconnectTimer = undefined
            active.error = `${label} stream error: ${message}`
            created.close()
            if (current === created) current = undefined
            if (pendingStream === created) pendingStream = undefined
            return
          }
          if (current !== created) return
          active.error = `${label} stream error: ${message}`
        },
        onClose: (code) => {
          flushGenPartials(gen)
          if (closed) return
          if (current !== created) {
            notifyDrainWaiters()
            return
          }
          current = undefined
          pendingCommits = 0
          notifyDrainWaiters()
          if (!fatal && active.state === ASIDE_LISTEN_STATE.listening) {
            scheduleReconnect(code)
          }
        }
      }
    })
    return { gen, stream: created }
  }

  const scheduleReconnect = (code: number) => {
    if (closed || fatal || active.state !== ASIDE_LISTEN_STATE.listening) return
    if (transition === "reconnecting") return
    if (transition === "rotating") {
      pendingStream?.close()
      pendingStream = undefined
    }
    transition = "reconnecting"
    const delay = RECONNECT_BACKOFF_MS[Math.min(attempt, RECONNECT_BACKOFF_MS.length - 1)] ?? 4_000
    attempt += 1
    if (attempt >= 3) {
      active.error = `${label} stream disconnected (${code}), reconnecting…`
    }
    reconnectTimer?.cancel()
    reconnectTimer = after(delay, () => {
      reconnectTimer = undefined
      if (closed || fatal || active.state !== ASIDE_LISTEN_STATE.listening) {
        transition = "idle"
        return
      }
      const prev = current
      const { gen, stream: next } = spawnStream()
      pendingStream = next
      prev?.close()
      void next
        .connect()
        .then(() => {
          if (pendingStream === next) pendingStream = undefined
          if (closed || fatal || active.state !== ASIDE_LISTEN_STATE.listening) {
            next.close()
            transition = "idle"
            return
          }
          current = next
          activeGen = gen
          connectedAtMs = now()
          attempt = 0
          transition = "idle"
          if (active.error?.startsWith(`${label} stream`)) {
            active.error = undefined
          }
          flushChannelBufferTo(next)
        })
        .catch((err: unknown) => {
          if (pendingStream === next) pendingStream = undefined
          next.close()
          transition = "idle"
          const msg = errorMessage(err, "Could not reconnect transcription stream.")
          const errCode = err instanceof TranscribeStreamError ? err.code : undefined
          if (isFatalAuthError(msg, errCode)) {
            fatal = true
            active.error = `${label} stream error: ${msg}`
            return
          }
          if (!closed && active.state === ASIDE_LISTEN_STATE.listening) {
            scheduleReconnect(code)
          }
        })
    })
  }

  const rotate = () => {
    if (
      closed ||
      fatal ||
      transition !== "idle" ||
      active.state !== ASIDE_LISTEN_STATE.listening ||
      now() < rotateBlockedUntilMs
    ) {
      return
    }
    transition = "rotating"
    const old = current
    const oldGen = activeGen
    const { gen, stream: next } = spawnStream()
    pendingStream = next
    void next
      .connect()
      .then(() => {
        if (pendingStream === next) pendingStream = undefined
        if (
          closed ||
          fatal ||
          transition !== "rotating" ||
          active.state !== ASIDE_LISTEN_STATE.listening
        ) {
          next.close()
          if (transition === "rotating") transition = "idle"
          return
        }
        current = next
        activeGen = gen
        connectedAtMs = now()
        transition = "idle"
        flushChannelBufferTo(next)
        if (old !== undefined && old.isOpen) {
          if (old.commit()) pendingCommits += 1
          const entry = {
            gen: oldGen,
            stream: old,
            timer: after(DRAIN_OLD_STREAM_MS, () => {
              draining.delete(entry)
              flushGenPartials(oldGen)
              old.close()
              notifyDrainWaiters()
            })
          }
          draining.add(entry)
        } else {
          old?.close()
        }
      })
      .catch((err: unknown) => {
        if (pendingStream === next) pendingStream = undefined
        next.close()
        if (transition === "rotating") transition = "idle"
        const msg = errorMessage(err, "Could not rotate transcription stream.")
        const errCode = err instanceof TranscribeStreamError ? err.code : undefined
        if (isFatalAuthError(msg, errCode)) {
          fatal = true
          active.error = `${label} stream error: ${msg}`
          return
        }
        rotateBlockedUntilMs = now() + ROTATE_FAILURE_COOLDOWN_MS
      })
  }

  const maybeRotate = (force = false) => {
    if (closed || fatal || transition !== "idle") return
    const age = now() - connectedAtMs
    if (age >= (force ? SESSION_FORCE_ROTATE_MS : SESSION_ROTATE_MS)) {
      rotate()
    }
  }

  const runtime: ChannelRuntime = {
    gate,
    stream: {
      appendPcm24k(pcm) {
        if (closed || fatal) return
        maybeRotate(true)
        if (current !== undefined && current.isOpen) {
          current.appendPcm24k(pcm)
        } else {
          bufferPcm(pcm)
        }
      },
      commit() {
        if (closed || fatal) return false
        let committed = false
        if (current !== undefined && current.isOpen) {
          if (current.commit()) {
            pendingCommits += 1
            committed = true
          }
        } else if (bufferedSamples >= MIN_COMMIT_SAMPLES) {
          bufferedCommit = true
          committed = true
        }
        maybeRotate(false)
        return committed
      },
      close() {
        closed = true
        transition = "idle"
        reconnectTimer?.cancel()
        reconnectTimer = undefined
        clearChannelBuffer()
        pendingStream?.close()
        pendingStream = undefined
        for (const entry of draining) {
          entry.timer.cancel()
          flushGenPartials(entry.gen)
          entry.stream.close()
        }
        draining.clear()
        if (activeGen > 0) flushGenPartials(activeGen)
        current?.close()
        current = undefined
        pendingCommits = 0
        for (const resolve of drainWaiters) resolve()
        drainWaiters.clear()
      }
    },
    maybeRotate,
    hasPendingFinals: () => pendingCommits > 0 || active.transcript.hasPartials(channel),
    waitForDrain: (timeoutMs) => {
      if (closed || (pendingCommits === 0 && !active.transcript.hasPartials(channel))) {
        return Promise.resolve()
      }
      return new Promise<void>((resolve) => {
        let done = false
        const finish = () => {
          if (done) return
          done = true
          timer.cancel()
          drainWaiters.delete(finish)
          resolve()
        }
        const timer = after(timeoutMs, finish)
        drainWaiters.add(finish)
      })
    }
  }

  const connect = async () => {
    const { gen, stream: initial } = spawnStream()
    pendingStream = initial
    try {
      await initial.connect()
      if (closed) {
        initial.close()
        return
      }
      current = initial
      activeGen = gen
      connectedAtMs = now()
      flushChannelBufferTo(initial)
    } finally {
      if (pendingStream === initial) pendingStream = undefined
    }
  }

  return { runtime, connect }
}

export async function openListenStreams(options: {
  readonly apiKey: string
  readonly active: ActiveListen
  readonly weights: FireRedVadWeights
  readonly now: () => number
  readonly emitLive: (event: AsideLiveEvent) => void
  readonly url?: string | undefined
}): Promise<void> {
  const { apiKey, active, weights, now, emitLive, url } = options
  const channelsToOpen: readonly AsideChannel[] =
    active.mode === ASIDE_AUDIO_MODE.both ? ["me", "them"] : ["me"]

  const managedList = channelsToOpen.map((channel) => {
    const managed = createManagedChannel({ apiKey, channel, active, weights, now, emitLive, url })
    active.channels[channel] = managed.runtime
    return managed
  })

  try {
    await Promise.all(managedList.map((managed) => managed.connect()))
  } catch (err) {
    closeListenStreams(active)
    throw err
  }
}

export function createActiveHold(options: {
  readonly apiKey: string
  readonly weights: FireRedVadWeights
  readonly languages?: readonly string[] | undefined
  readonly emitLive: (event: AsideLiveEvent) => void
}): ActiveHold {
  const { apiKey, weights, languages, emitLive } = options
  const gate = new SpeechGate({ sampleRate: 24_000, threshold: 0.36, minSpeechMs: 100 }, weights)
  let activeHold: ActiveHold | undefined
  const stream = new OpenAiTranscribeStream({
    apiKey,
    languages,
    noiseReduction: "near_field",
    handlers: {
      onDelta: (delta) => {
        if (activeHold === undefined) return
        activeHold.text += delta
        emitLive({ kind: "hold-transcript", text: activeHold.text.trim() })
      },
      onCompleted: (transcript) => {
        if (activeHold === undefined) return
        const finalText = transcript.trim() || activeHold.text.trim()
        activeHold.completedText = finalText
        emitLive({ kind: "hold-transcript", text: finalText })
        for (const resolve of activeHold.completedWaiters.splice(0)) {
          resolve(finalText)
        }
      },
      onFailed: (_itemId, message) => {
        if (activeHold === undefined) return
        activeHold.error = message
        for (const resolve of activeHold.completedWaiters.splice(0)) {
          resolve(activeHold.text.trim())
        }
      },
      onError: (message) => {
        if (activeHold === undefined) return
        activeHold.error = message
        for (const resolve of activeHold.completedWaiters.splice(0)) {
          resolve(activeHold.text.trim())
        }
      }
    }
  })
  const connectPromise = stream.connect().catch((err: unknown) => {
    if (activeHold !== undefined) {
      activeHold.error = errorMessage(err, "Could not connect hold transcription stream.")
    }
  })
  activeHold = {
    gate,
    stream,
    connectPromise,
    text: "",
    completedText: undefined,
    completedWaiters: [],
    error: undefined
  }
  return activeHold
}

export async function finalizeActiveHold(activeHold: ActiveHold): Promise<string> {
  try {
    await activeHold.connectPromise
    if (activeHold.error !== undefined) throw new Error(activeHold.error)
    if (activeHold.completedText !== undefined) return activeHold.completedText
    if (!activeHold.stream.commit()) return activeHold.text.trim()
    const result = await new Promise<string>((resolve) => {
      const timer = after(HOLD_COMMIT_TIMEOUT_MS, () => resolve(activeHold.text.trim()))
      activeHold.completedWaiters.push((text) => {
        timer.cancel()
        resolve(text)
      })
    })
    if (activeHold.error !== undefined && result === "") {
      throw new Error(activeHold.error)
    }
    return result
  } finally {
    activeHold.stream.close()
  }
}
