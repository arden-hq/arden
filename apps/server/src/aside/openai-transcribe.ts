import { errorMessage } from "@arden-hq/std/errors"
import { after } from "@arden-hq/std/timer"
import { Option, Schema } from "effect"
import WebSocket from "ws"

const REALTIME_TRANSCRIBE_URL = "wss://api.openai.com/v1/realtime?intent=transcription"
const TRANSCRIBE_MODEL = "gpt-live-transcribe"
const SAMPLE_RATE_24K = 24_000
const MIN_COMMIT_SAMPLES = 2_400
const CONNECT_TIMEOUT_MS = 10_000

const RealtimeEventSchema = Schema.Struct({
  type: Schema.String,
  delta: Schema.optionalKey(Schema.String),
  transcript: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(
    Schema.Struct({
      message: Schema.optionalKey(Schema.String)
    })
  )
})

const decodeRealtimeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(RealtimeEventSchema))

export interface TranscribeStreamHandlers {
  readonly onDelta: (delta: string) => void
  readonly onCompleted: (transcript: string) => void
  readonly onError: (message: string) => void
  readonly onClose?: (code: number) => void
}

export function upsample16kTo24k(pcm16k: Int16Array): Int16Array {
  const outLen = Math.floor((pcm16k.length * 3) / 2)
  const out = new Int16Array(outLen)
  for (let i = 0; i < outLen; i++) {
    const pos = (i * 2) / 3
    const idx = Math.floor(pos)
    const frac = pos - idx
    const s0 = pcm16k[idx] ?? 0
    const s1 = pcm16k[idx + 1] ?? s0
    out[i] = Math.round(s0 + (s1 - s0) * frac)
  }
  return out
}

export class OpenAiTranscribeStream {
  private ws: WebSocket | undefined
  private ready = false
  private closed = false
  private samplesSinceCommit = 0
  private readonly queued: string[] = []
  private readonly apiKey: string
  private readonly handlers: TranscribeStreamHandlers
  private readonly url: string

  constructor(options: {
    readonly apiKey: string
    readonly handlers: TranscribeStreamHandlers
    readonly url?: string
  }) {
    this.apiKey = options.apiKey
    this.handlers = options.handlers
    this.url = options.url ?? REALTIME_TRANSCRIBE_URL
  }

  connect(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (this.closed) {
        reject(new Error("Transcribe stream is closed"))
        return
      }
      let settled = false
      const timer = after(CONNECT_TIMEOUT_MS, () => {
        if (!settled) {
          settled = true
          this.close()
          reject(new Error("Timed out connecting to OpenAI transcription stream"))
        }
      })

      const ws = new WebSocket(this.url, {
        headers: { Authorization: `Bearer ${this.apiKey}` }
      })
      this.ws = ws

      ws.on("open", () => {
        ws.send(
          JSON.stringify({
            type: "session.update",
            session: {
              type: "transcription",
              audio: {
                input: {
                  format: { type: "audio/pcm", rate: SAMPLE_RATE_24K },
                  transcription: { model: TRANSCRIBE_MODEL, delay: "low" },
                  turn_detection: null
                }
              }
            }
          })
        )
      })

      ws.on("message", (data) => {
        const parsed = decodeRealtimeEvent(String(data))
        if (Option.isNone(parsed)) return
        const event = parsed.value
        if (event.type === "session.updated") {
          this.ready = true
          for (const frame of this.queued) {
            if (ws.readyState === WebSocket.OPEN) ws.send(frame)
          }
          this.queued.length = 0
          if (!settled) {
            settled = true
            timer.cancel()
            resolve()
          }
          return
        }
        if (
          event.type === "conversation.item.input_audio_transcription.delta" &&
          event.delta !== undefined
        ) {
          this.handlers.onDelta(event.delta)
          return
        }
        if (event.type === "conversation.item.input_audio_transcription.completed") {
          this.handlers.onCompleted(event.transcript ?? "")
          return
        }
        if (event.type === "error") {
          const message = event.error?.message ?? "OpenAI transcription error"
          if (!settled) {
            settled = true
            timer.cancel()
            reject(new Error(message))
          }
          this.handlers.onError(message)
        }
      })

      ws.on("error", (err) => {
        const message = errorMessage(err, "OpenAI transcription socket error")
        if (!settled) {
          settled = true
          timer.cancel()
          reject(new Error(message))
        }
        if (!this.closed) this.handlers.onError(message)
      })

      ws.on("close", (code) => {
        this.ready = false
        if (!settled) {
          settled = true
          timer.cancel()
          reject(new Error(`Transcription stream closed before ready (${code})`))
        }
        if (!this.closed) this.handlers.onClose?.(code)
      })
    })
  }

  appendPcm24k(pcm: Int16Array): void {
    if (this.closed || pcm.length === 0) return
    const audio = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString("base64")
    const frame = JSON.stringify({ type: "input_audio_buffer.append", audio })
    this.samplesSinceCommit += pcm.length
    if (this.ready && this.ws !== undefined && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(frame)
    } else {
      this.queued.push(frame)
    }
  }

  commit(): void {
    if (this.closed || this.samplesSinceCommit < MIN_COMMIT_SAMPLES) return
    this.samplesSinceCommit = 0
    const frame = JSON.stringify({ type: "input_audio_buffer.commit" })
    if (this.ready && this.ws !== undefined && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(frame)
    } else {
      this.queued.push(frame)
    }
  }

  close(): void {
    this.closed = true
    this.ready = false
    this.queued.length = 0
    const ws = this.ws
    this.ws = undefined
    if (
      ws !== undefined &&
      (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)
    ) {
      ws.close()
    }
  }
}

export async function transcribeOnce(options: {
  readonly apiKey: string
  readonly pcm24k: Int16Array
  readonly timeoutMs?: number
}): Promise<string> {
  if (options.pcm24k.length < MIN_COMMIT_SAMPLES) return ""
  const timeoutMs = options.timeoutMs ?? 12_000
  let collected = ""
  let resolveDone: ((text: string) => void) | undefined
  let rejectDone: ((err: Error) => void) | undefined

  const finished = new Promise<string>((resolve, reject) => {
    resolveDone = resolve
    rejectDone = reject
  })

  const stream = new OpenAiTranscribeStream({
    apiKey: options.apiKey,
    handlers: {
      onDelta: (delta) => {
        collected += delta
      },
      onCompleted: (transcript) => {
        resolveDone?.(transcript.trim() || collected.trim())
      },
      onError: (message) => {
        rejectDone?.(new Error(message))
      }
    }
  })

  const timer = after(timeoutMs, () => {
    resolveDone?.(collected.trim())
  })

  try {
    await stream.connect()
    const chunkSamples = 4_800
    for (let offset = 0; offset < options.pcm24k.length; offset += chunkSamples) {
      stream.appendPcm24k(options.pcm24k.subarray(offset, offset + chunkSamples))
    }
    stream.commit()
    return await finished
  } finally {
    timer.cancel()
    stream.close()
  }
}
