import type { ModelProvider } from "@arden-hq/loop"
import { HttpStatusError, RetryableProviderError } from "@arden-hq/loop/provider-kit"
import {
  makeOpenAiResponsesProvider as makeLibOpenAiResponsesProvider,
  OpenAiResponsesProviderError,
  statusFailureCode,
  type ConnectResponsesWebSocket,
  type OpenAiResponsesProviderOptions as LibResponsesOptions
} from "@arden-hq/loop/providers/openai-responses"
import { parseJsonText } from "@arden-hq/protocol/common"
import { retryAfterHints } from "@arden-hq/std/retry"
import { after } from "@arden-hq/std/timer"
import { Option, Schema } from "effect"
import { WebSocket } from "ws"

export interface OpenAiCredentialSnapshot {
  readonly accessToken: string
  readonly headers?: Readonly<Record<string, string>>
}

export interface OpenAiCredentialSource {
  readonly get: (options: {
    readonly signal: AbortSignal
    readonly forceRefresh?: boolean
  }) => Promise<OpenAiCredentialSnapshot>
}

export interface OpenAiResponsesProviderOptions {
  readonly transport?: NonNullable<LibResponsesOptions["transport"]>
  readonly websocketHeaders?: NonNullable<LibResponsesOptions["websocketHeaders"]>
  readonly websocketPool?: NonNullable<LibResponsesOptions["websocketPool"]>
  readonly requestHeaders?: NonNullable<LibResponsesOptions["requestHeaders"]>
  readonly observeWebSocketHeaders?: (headers: Headers) => void
  readonly observeWebSocketEvent?: (event: unknown) => void
  readonly capabilities?: ModelProvider["capabilities"]
  readonly baseUrl: string
  readonly providerId?: string
  readonly label?: string
  readonly credentials: OpenAiCredentialSource
  readonly headers?: Readonly<Record<string, string>>
  readonly idleTimeoutMs?: number
  readonly modelPrefix?: string
  readonly defaultInstructions?: string
  readonly instructionsPlacement?: NonNullable<LibResponsesOptions["instructionsPlacement"]>
  readonly omitMaxOutputTokens?: boolean
  readonly cacheScopeHeader?: string
  readonly turnStateHeader?: string
  readonly fetch?: typeof globalThis.fetch
}

const CredentialsSchema = Schema.Struct({
  accessToken: Schema.String.check(Schema.makeFilter((token) => token.trim().length > 0)),
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String))
})

const connectResponsesWebSocket = async ({
  url,
  headers,
  signal,
  onUpgradeHeaders,
  observeHeaders,
  observeEvent
}: Parameters<ConnectResponsesWebSocket>[0] & {
  readonly observeHeaders?: (headers: Headers) => void
  readonly observeEvent?: (event: unknown) => void
}): ReturnType<ConnectResponsesWebSocket> => {
  const socket = new WebSocket(url, { headers: { ...headers }, maxPayload: 16 * 1024 * 1024 })
  socket.on("upgrade", (response) => {
    const out = new Headers()
    const record: Record<string, string> = {}
    for (const [name, value] of Object.entries(response.headers)) {
      if (value !== undefined) {
        const joined = Array.isArray(value) ? value.join(", ") : value
        out.set(name, joined)
        record[name] = joined
      }
    }
    onUpgradeHeaders?.(record)
    observeHeaders?.(out)
  })
  const queue: unknown[] = []
  let waiting: (() => void) | undefined
  let failure: Error | undefined
  let closed = false
  const wake = () => {
    waiting?.()
    waiting = undefined
  }
  const abort = () => socket.terminate()
  signal.addEventListener("abort", abort, { once: true })
  socket.on("message", (data) => {
    try {
      const parsed = parseJsonText(data.toString())
      observeEvent?.(parsed)
      queue.push(parsed)
    } catch (cause) {
      failure = new Error("OpenAI returned invalid WebSocket JSON", { cause })
      socket.terminate()
    }
    wake()
  })
  socket.on("unexpected-response", (_request, response) => {
    const status = response.statusCode ?? 502
    failure = new HttpStatusError(`OpenAI WebSocket handshake failed with status ${status}`, {
      status,
      ...retryAfterHints(response.headers),
      code: statusFailureCode(status, null)
    })
    socket.terminate()
    wake()
  })
  socket.on("error", (cause) => {
    failure ??= cause
    wake()
  })
  socket.on("close", () => {
    closed = true
    signal.removeEventListener("abort", abort)
    wake()
  })
  if (signal.aborted) socket.terminate()
  const deadline = after(10_000, () => {
    failure = new RetryableProviderError("OpenAI WebSocket connection timed out")
    socket.terminate()
    wake()
  })
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve)
      socket.once("error", (cause) =>
        reject(
          signal.aborted ? new DOMException("Operation aborted", "AbortError") : (failure ?? cause)
        )
      )
      socket.once("close", () =>
        reject(
          signal.aborted
            ? new DOMException("Operation aborted", "AbortError")
            : (failure ?? new RetryableProviderError("OpenAI WebSocket closed during connection"))
        )
      )
    })
  } finally {
    signal.removeEventListener("abort", abort)
    deadline.cancel()
  }
  return {
    isClosed: () => socket.readyState !== WebSocket.OPEN || failure !== undefined,
    close: () => {
      signal.removeEventListener("abort", abort)
      socket.close()
    },
    send: (event) => socket.send(JSON.stringify(event)),
    events: {
      async *[Symbol.asyncIterator]() {
        while (true) {
          if (failure !== undefined) throw failure
          if (queue.length > 0) {
            yield queue.shift()
            continue
          }
          if (closed) return
          await new Promise<void>((resolve) => {
            waiting = resolve
          })
        }
      }
    }
  }
}

export const makeOpenAiResponsesProvider = ({
  credentials,
  headers,
  observeWebSocketHeaders,
  observeWebSocketEvent,
  ...options
}: OpenAiResponsesProviderOptions): ModelProvider =>
  makeLibOpenAiResponsesProvider({
    ...options,
    connectWebSocket: (connection) =>
      connectResponsesWebSocket({
        ...connection,
        ...(observeWebSocketHeaders === undefined
          ? {}
          : { observeHeaders: observeWebSocketHeaders }),
        ...(observeWebSocketEvent === undefined ? {} : { observeEvent: observeWebSocketEvent })
      }),
    auth: {
      headers: async ({ signal, forceRefresh }) => {
        const decoded = Schema.decodeUnknownOption(CredentialsSchema)(
          await credentials.get({
            signal,
            ...(forceRefresh === true ? { forceRefresh: true } : {})
          })
        )
        if (Option.isNone(decoded)) {
          throw new OpenAiResponsesProviderError(
            "The account returned invalid credentials",
            "provider_auth"
          )
        }
        return {
          ...headers,
          ...decoded.value.headers,
          authorization: `Bearer ${decoded.value.accessToken}`
        }
      }
    }
  })
