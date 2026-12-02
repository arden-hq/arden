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
import { OpenAiTranscribeStream, upsample16kTo24k } from "./openai-transcribe.js"
import { TranscriptBuffer } from "./transcript.js"

const HOLD_COMMIT_TIMEOUT_MS = 3_000
const SESSION_ROTATE_MS = 50 * 60 * 1_000
const SESSION_FORCE_ROTATE_MS = 55 * 60 * 1_000
const DRAIN_OLD_STREAM_MS = 4_000
const RECONNECT_BACKOFF_MS = [500, 1_000, 2_000, 4_000] as const

interface ChannelRuntime {
  readonly gate: SpeechGate
  readonly stream: {
    appendPcm24k(pcm: Int16Array): void
    commit(): void
    close(): void
  }
  readonly maybeRotate: (force?: boolean) => void
}

export interface ActiveListen {
  readonly mode: AsideAudioMode
  readonly note: string | undefined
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
    { sampleRate: 24_000, threshold: 0.42, minSpeechMs: 160, preSpeechMs: 320, hangoverMs: 750 },
    weights
  )
  const label = channel === "me" ? "Mic" : "Mac audio"
  const noiseReduction = channel === "me" ? "near_field" : undefined
  let closed = false
  let current: OpenAiTranscribeStream | undefined
  let connectedAtMs = now()
  let reconnecting = false
  let rotating = false
  let attempt = 0
  let reconnectTimer: ScheduledTimer | undefined
  const draining = new Set<{ stream: OpenAiTranscribeStream; timer: ScheduledTimer }>()

  const flushStuckPartial = () => {
    if (active.transcript.commitFinal(channel, undefined, now())) {
      emitLive({ kind: "transcript", lines: active.transcript.snapshotLines() })
    }
  }

  const spawnStream = (): OpenAiTranscribeStream => {
    const created = new OpenAiTranscribeStream({
      apiKey,
      noiseReduction,
      ...(url === undefined ? {} : { url }),
      handlers: {
        onDelta: (delta) => {
          active.transcript.appendDelta(channel, delta, now())
          emitLive({ kind: "transcript", lines: active.transcript.snapshotLines() })
        },
        onCompleted: (transcript) => {
          active.transcript.commitFinal(channel, transcript, now())
          emitLive({ kind: "transcript", lines: active.transcript.snapshotLines() })
        },
        onError: (message) => {
          if (current !== created || closed) return
          active.error = `${label} stream error: ${message}`
        },
        onClose: (code) => {
          if (current !== created || closed) return
          flushStuckPartial()
          if (active.state === ASIDE_LISTEN_STATE.listening) {
            scheduleReconnect(code)
          }
        }
      }
    })
    return created
  }

  const scheduleReconnect = (code: number) => {
    if (closed || reconnecting || active.state !== ASIDE_LISTEN_STATE.listening) return
    reconnecting = true
    const delay = RECONNECT_BACKOFF_MS[Math.min(attempt, RECONNECT_BACKOFF_MS.length - 1)] ?? 4_000
    attempt += 1
    if (attempt >= 3) {
      active.error = `${label} stream disconnected (${code}), reconnecting…`
    }
    reconnectTimer = after(delay, () => {
      reconnectTimer = undefined
      if (closed || active.state !== ASIDE_LISTEN_STATE.listening) {
        reconnecting = false
        return
      }
      const next = spawnStream()
      const prev = current
      current = next
      prev?.close()
      void next
        .connect()
        .then(() => {
          if (closed || current !== next) {
            next.close()
            return
          }
          connectedAtMs = now()
          attempt = 0
          reconnecting = false
          if (active.error?.startsWith(`${label} stream`)) {
            active.error = undefined
          }
        })
        .catch(() => {
          reconnecting = false
          if (!closed && current === next && active.state === ASIDE_LISTEN_STATE.listening) {
            scheduleReconnect(code)
          }
        })
    })
  }

  const rotate = () => {
    if (closed || rotating || reconnecting || active.state !== ASIDE_LISTEN_STATE.listening) return
    rotating = true
    const old = current
    const next = spawnStream()
    void next
      .connect()
      .then(() => {
        rotating = false
        if (closed || active.state !== ASIDE_LISTEN_STATE.listening) {
          next.close()
          return
        }
        current = next
        connectedAtMs = now()
        if (old !== undefined) {
          old.commit()
          const entry = {
            stream: old,
            timer: after(DRAIN_OLD_STREAM_MS, () => {
              draining.delete(entry)
              old.close()
            })
          }
          draining.add(entry)
        }
      })
      .catch(() => {
        rotating = false
        next.close()
      })
  }

  const maybeRotate = (force = false) => {
    if (closed || rotating || reconnecting) return
    const age = now() - connectedAtMs
    if (age >= (force ? SESSION_FORCE_ROTATE_MS : SESSION_ROTATE_MS)) {
      rotate()
    }
  }

  const runtime: ChannelRuntime = {
    gate,
    stream: {
      appendPcm24k(pcm) {
        if (closed) return
        maybeRotate(true)
        current?.appendPcm24k(pcm)
      },
      commit() {
        if (closed) return
        current?.commit()
        maybeRotate(false)
      },
      close() {
        closed = true
        reconnectTimer?.cancel()
        reconnectTimer = undefined
        for (const entry of draining) {
          entry.timer.cancel()
          entry.stream.close()
        }
        draining.clear()
        current?.close()
        current = undefined
      }
    },
    maybeRotate
  }

  const connect = async () => {
    const initial = spawnStream()
    current = initial
    await initial.connect()
    connectedAtMs = now()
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

  await Promise.all(
    channelsToOpen.map(async (channel) => {
      const managed = createManagedChannel({ apiKey, channel, active, weights, now, emitLive, url })
      await managed.connect()
      active.channels[channel] = managed.runtime
    })
  )
}

export function createActiveHold(options: {
  readonly apiKey: string
  readonly weights: FireRedVadWeights
  readonly emitLive: (event: AsideLiveEvent) => void
}): ActiveHold {
  const { apiKey, weights, emitLive } = options
  const gate = new SpeechGate({ sampleRate: 24_000, threshold: 0.4, minSpeechMs: 120 }, weights)
  let activeHold: ActiveHold | undefined
  const stream = new OpenAiTranscribeStream({
    apiKey,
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
    if (activeHold.completedText !== undefined) return activeHold.completedText
    activeHold.stream.commit()
    return await new Promise<string>((resolve) => {
      const timer = after(HOLD_COMMIT_TIMEOUT_MS, () => resolve(activeHold.text.trim()))
      activeHold.completedWaiters.push((text) => {
        timer.cancel()
        resolve(text)
      })
    })
  } finally {
    activeHold.stream.close()
  }
}
