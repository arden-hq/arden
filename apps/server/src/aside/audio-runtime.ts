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
import { SpeechGate, type FireRedVadWeights } from "./firered-vad.js"
import { OpenAiTranscribeStream, upsample16kTo24k } from "./openai-transcribe.js"
import { TranscriptBuffer } from "./transcript.js"

const HOLD_COMMIT_TIMEOUT_MS = 3_000

interface ChannelRuntime {
  readonly gate: SpeechGate
  readonly stream: OpenAiTranscribeStream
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

export async function openListenStreams(options: {
  readonly apiKey: string
  readonly active: ActiveListen
  readonly weights: FireRedVadWeights
  readonly now: () => number
  readonly emitLive: (event: AsideLiveEvent) => void
}): Promise<void> {
  const { apiKey, active, weights, now, emitLive } = options
  const channelsToOpen: readonly AsideChannel[] =
    active.mode === ASIDE_AUDIO_MODE.both ? ["me", "them"] : ["me"]

  await Promise.all(
    channelsToOpen.map(async (channel) => {
      const gate = new SpeechGate({ sampleRate: 24_000, threshold: 0.35, minSpeechMs: 80 }, weights)
      const stream = new OpenAiTranscribeStream({
        apiKey,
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
            active.error = `${channel === "me" ? "Mic" : "Mac audio"} stream error: ${message}`
          },
          onClose: (code) => {
            if (active.state === ASIDE_LISTEN_STATE.listening && code !== 1000) {
              active.error = `${channel === "me" ? "Mic" : "Mac audio"} stream disconnected (${code})`
            }
          }
        }
      })
      await stream.connect()
      active.channels[channel] = { gate, stream }
    })
  )
}

export function createActiveHold(options: {
  readonly apiKey: string
  readonly weights: FireRedVadWeights
  readonly emitLive: (event: AsideLiveEvent) => void
}): ActiveHold {
  const { apiKey, weights, emitLive } = options
  const gate = new SpeechGate({ sampleRate: 24_000, threshold: 0.35, minSpeechMs: 80 }, weights)
  let activeHold: ActiveHold | undefined
  const stream = new OpenAiTranscribeStream({
    apiKey,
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
