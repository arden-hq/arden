import { errorMessage } from "@arden-hq/std/errors"
import { after } from "@arden-hq/std/timer"
import { Option, Schema } from "effect"
import WebSocket from "ws"

const REALTIME_TRANSCRIBE_URL = "wss://api.openai.com/v1/realtime?intent=transcription"
const TRANSCRIBE_MODEL = "gpt-live-transcribe"
const SAMPLE_RATE_24K = 24_000
const MIN_COMMIT_SAMPLES = 2_400
const MAX_PENDING_SAMPLES = SAMPLE_RATE_24K * 6
const CONNECT_TIMEOUT_MS = 10_000

export type TranscribeNoiseReduction = "near_field" | "far_field"

export class TranscribeStreamError extends Error {
  readonly code: string | undefined

  constructor(message: string, code?: string) {
    super(message)
    this.name = "TranscribeStreamError"
    this.code = code
  }
}

const RealtimeEventSchema = Schema.Struct({
  type: Schema.String,
  item_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  delta: Schema.optionalKey(Schema.NullOr(Schema.String)),
  transcript: Schema.optionalKey(Schema.NullOr(Schema.String)),
  error: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        code: Schema.optionalKey(Schema.NullOr(Schema.String)),
        message: Schema.optionalKey(Schema.NullOr(Schema.String))
      })
    )
  )
})

const decodeRealtimeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(RealtimeEventSchema))

export interface TranscribeStreamHandlers {
  readonly onDelta: (delta: string, itemId: string | undefined) => void
  readonly onCompleted: (transcript: string, itemId: string | undefined) => void
  readonly onFailed?: (itemId: string | undefined, message: string, code?: string) => void
  readonly onError: (message: string, code?: string) => void
  readonly onClose?: (code: number) => void
}

function normalizeLanguages(
  languages: readonly string[] | undefined
): readonly string[] | undefined {
  if (languages === undefined || languages.length === 0) return undefined
  const cleaned = languages.map((code) => code.trim()).filter((code) => code.length > 0)
  return cleaned.length > 0 ? cleaned : undefined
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
  private pendingPcm: Int16Array[] = []
  private pendingSamples = 0
  private pendingCommit = false
  private readonly apiKey: string
  private readonly handlers: TranscribeStreamHandlers
  private readonly url: string
  private readonly languages: readonly string[] | undefined
  private readonly prompt: string | undefined
  private readonly noiseReduction: TranscribeNoiseReduction | undefined

  constructor(options: {
    readonly apiKey: string
    readonly handlers: TranscribeStreamHandlers
    readonly url?: string
    readonly languages?: readonly string[] | undefined
    readonly prompt?: string | undefined
    readonly noiseReduction?: TranscribeNoiseReduction | undefined
  }) {
    this.apiKey = options.apiKey
    this.handlers = options.handlers
    this.url = options.url ?? REALTIME_TRANSCRIBE_URL
    this.languages = normalizeLanguages(options.languages)
    this.prompt = options.prompt
    this.noiseReduction = options.noiseReduction
  }

  get isOpen(): boolean {
    return (
      !this.closed && this.ready && this.ws !== undefined && this.ws.readyState === WebSocket.OPEN
    )
  }

  private sendAppend(ws: WebSocket, pcm: Int16Array): void {
    const audio = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString("base64")
    ws.send(JSON.stringify({ type: "input_audio_buffer.append", audio }))
    this.samplesSinceCommit += pcm.length
  }

  private flushPending(ws: WebSocket): void {
    if (this.pendingPcm.length === 0) {
      this.pendingCommit = false
      return
    }
    for (const chunk of this.pendingPcm) {
      if (ws.readyState !== WebSocket.OPEN) break
      this.sendAppend(ws, chunk)
    }
    this.pendingPcm = []
    this.pendingSamples = 0
    if (
      this.pendingCommit &&
      ws.readyState === WebSocket.OPEN &&
      this.samplesSinceCommit >= MIN_COMMIT_SAMPLES
    ) {
      this.samplesSinceCommit = 0
      ws.send(JSON.stringify({ type: "input_audio_buffer.commit" }))
    }
    this.pendingCommit = false
  }

  connect(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (this.closed) {
        reject(new TranscribeStreamError("Transcribe stream is closed"))
        return
      }
      let settled = false
      const timer = after(CONNECT_TIMEOUT_MS, () => {
        if (!settled) {
          settled = true
          this.close()
          reject(new TranscribeStreamError("Timed out connecting to OpenAI transcription stream"))
        }
      })

      const ws = new WebSocket(this.url, {
        headers: { Authorization: `Bearer ${this.apiKey}` }
      })
      this.ws = ws

      ws.on("open", () => {
        const transcription: Record<string, unknown> = {
          model: TRANSCRIBE_MODEL,
          delay: "low",
          ...(this.languages !== undefined ? { languages: [...this.languages] } : {}),
          ...(this.prompt !== undefined && this.prompt !== "" ? { prompt: this.prompt } : {})
        }
        const inputConfig: Record<string, unknown> = {
          format: { type: "audio/pcm", rate: SAMPLE_RATE_24K },
          transcription,
          turn_detection: null,
          ...(this.noiseReduction !== undefined
            ? { noise_reduction: { type: this.noiseReduction } }
            : {})
        }
        ws.send(
          JSON.stringify({
            type: "session.update",
            session: {
              type: "transcription",
              audio: {
                input: inputConfig
              }
            }
          })
        )
      })

      ws.on("message", (data) => {
        const parsed = decodeRealtimeEvent(String(data))
        if (Option.isNone(parsed)) return
        const event = parsed.value
        const itemId = event.item_id ?? undefined
        if (event.type === "session.updated") {
          if (this.closed) return
          this.ready = true
          this.flushPending(ws)
          if (!settled) {
            settled = true
            timer.cancel()
            resolve()
          }
          return
        }
        if (
          event.type === "conversation.item.input_audio_transcription.delta" &&
          typeof event.delta === "string"
        ) {
          this.handlers.onDelta(event.delta, itemId)
          return
        }
        if (event.type === "conversation.item.input_audio_transcription.completed") {
          this.handlers.onCompleted(event.transcript ?? "", itemId)
          return
        }
        if (event.type === "conversation.item.input_audio_transcription.failed") {
          const message = event.error?.message ?? "Transcription item failed"
          const code = event.error?.code ?? undefined
          this.handlers.onFailed?.(itemId, message, code)
          return
        }
        if (event.type === "error") {
          const message = event.error?.message ?? "OpenAI transcription error"
          const code = event.error?.code ?? undefined
          if (!settled) {
            settled = true
            timer.cancel()
            this.close()
            reject(new TranscribeStreamError(message, code))
            return
          }
          this.handlers.onError(message, code)
        }
      })

      ws.on("error", (err) => {
        const message = errorMessage(err, "OpenAI transcription socket error")
        if (!settled) {
          settled = true
          timer.cancel()
          this.close()
          reject(new TranscribeStreamError(message))
          return
        }
        if (!this.closed) this.handlers.onError(message)
      })

      ws.on("close", (code) => {
        this.ready = false
        if (!settled) {
          settled = true
          timer.cancel()
          reject(new TranscribeStreamError(`Transcription stream closed before ready (${code})`))
        }
        if (!this.closed) this.handlers.onClose?.(code)
      })
    })
  }

  appendPcm24k(pcm: Int16Array): void {
    if (this.closed || pcm.length === 0) return
    if (this.ready && this.ws !== undefined && this.ws.readyState === WebSocket.OPEN) {
      this.sendAppend(this.ws, pcm)
      return
    }
    this.pendingPcm.push(pcm.slice())
    this.pendingSamples += pcm.length
    while (this.pendingSamples > MAX_PENDING_SAMPLES && this.pendingPcm.length > 1) {
      const dropped = this.pendingPcm.shift()
      if (dropped !== undefined) this.pendingSamples -= dropped.length
    }
    if (this.pendingSamples < MIN_COMMIT_SAMPLES) {
      this.pendingCommit = false
    }
  }

  commit(): boolean {
    if (this.closed) return false
    if (this.ready && this.ws !== undefined && this.ws.readyState === WebSocket.OPEN) {
      if (this.samplesSinceCommit < MIN_COMMIT_SAMPLES) return false
      this.samplesSinceCommit = 0
      this.ws.send(JSON.stringify({ type: "input_audio_buffer.commit" }))
      return true
    }
    if (this.pendingSamples >= MIN_COMMIT_SAMPLES) {
      this.pendingCommit = true
      return true
    }
    return false
  }

  close(): void {
    this.closed = true
    this.ready = false
    this.pendingPcm = []
    this.pendingSamples = 0
    this.pendingCommit = false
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
  readonly languages?: readonly string[] | undefined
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
    languages: options.languages,
    noiseReduction: "near_field",
    handlers: {
      onDelta: (delta) => {
        collected += delta
      },
      onCompleted: (transcript) => {
        resolveDone?.(transcript.trim() || collected.trim())
      },
      onFailed: (_itemId, message) => {
        rejectDone?.(new Error(message))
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
