import { parseJsonBody } from "@arden-hq/protocol/common"
import { Effect, Layer, Schema } from "effect"

import { EndpointCallError, failureForStatus } from "../models/endpoints/failure.js"
import {
  EmbeddingModel,
  EmbeddingModelError,
  type EmbeddingDocumentChunk,
  type EmbeddingModelSource
} from "./models.js"

export interface GeminiEmbeddingEndpoint {
  readonly modelId: string
  readonly baseUrl: string
  readonly model: string
  readonly apiKey: string
  readonly fetch: typeof globalThis.fetch
}

const CHUNK_CHARS = 2_000
const OVERLAP_CHARS = 200
const BATCH_SIZE = 16
const TIMEOUT_MS = 30_000

const normalizedBaseUrl = (baseUrl: string): string => baseUrl.trim().replace(/\/+$/u, "")
const bareModel = (model: string): string =>
  model.startsWith("models/") ? model.slice("models/".length) : model

const geminiIndexVersion = ({
  baseUrl,
  model,
  dimensions
}: {
  readonly baseUrl: string
  readonly model: string
  readonly dimensions: number
}): string =>
  `gemini-embeddings:${normalizedBaseUrl(baseUrl)}:${bareModel(model)}:${String(dimensions)}:chars-${String(CHUNK_CHARS)}-${String(OVERLAP_CHARS)}:l2:v1`

const BatchEmbeddingsResponseSchema = Schema.Struct({
  embeddings: Schema.Array(
    Schema.Struct({
      values: Schema.Array(Schema.Finite).check(Schema.isMinLength(1))
    })
  )
})

const wrongFormat = (message: string, cause?: unknown) =>
  new EndpointCallError({
    reason: "wrong_format",
    message,
    ...(cause === undefined ? {} : { cause })
  })

const decodeBatchResponse = Effect.fn("GeminiEmbeddings.decode")(function* (
  body: unknown,
  { count, dimensions }: { readonly count: number; readonly dimensions: number | undefined }
) {
  const decoded = yield* Schema.decodeUnknownEffect(BatchEmbeddingsResponseSchema)(body).pipe(
    Effect.mapError((cause) =>
      wrongFormat("The address did not answer in the Gemini embeddings format", cause)
    )
  )
  if (decoded.embeddings.length !== count)
    return yield* wrongFormat(
      `The endpoint answered ${String(decoded.embeddings.length)} of ${String(count)} texts`
    )
  const width = dimensions ?? decoded.embeddings[0]?.values.length
  if (decoded.embeddings.some((item) => item.values.length !== width))
    return yield* wrongFormat(`The endpoint answered vectors that are not ${String(width)} wide`)
  return yield* Effect.forEach(decoded.embeddings, (item) => {
    const norm = Math.sqrt(item.values.reduce((sum, value) => sum + value * value, 0))
    return norm === 0
      ? Effect.fail(wrongFormat("The endpoint answered a zero vector"))
      : Effect.succeed(Float32Array.from(item.values, (value) => value / norm))
  })
})

const requestGeminiEmbeddings = (
  endpoint: Pick<GeminiEmbeddingEndpoint, "baseUrl" | "model" | "apiKey" | "fetch">,
  texts: ReadonlyArray<string>,
  dimensions: number | undefined
): Effect.Effect<ReadonlyArray<Float32Array>, EndpointCallError> => {
  const modelName = `models/${bareModel(endpoint.model)}`
  return Effect.tryPromise({
    try: (signal) =>
      endpoint.fetch(`${normalizedBaseUrl(endpoint.baseUrl)}/${modelName}:batchEmbedContents`, {
        method: "POST",
        signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
        headers: {
          "x-goog-api-key": endpoint.apiKey,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          requests: texts.map((text) => ({
            model: modelName,
            content: { parts: [{ text }] }
          }))
        })
      }),
    catch: (cause) =>
      new EndpointCallError({ reason: "unreachable", message: "The address did not answer", cause })
  }).pipe(
    Effect.flatMap((response) =>
      response.ok
        ? Effect.tryPromise({
            try: (): Promise<unknown> => parseJsonBody(response),
            catch: (cause) => wrongFormat("The endpoint answered with no JSON", cause)
          })
        : Effect.fail(
            new EndpointCallError({
              reason: failureForStatus(response.status),
              message: `The endpoint answered ${String(response.status)}`
            })
          )
    ),
    Effect.flatMap((body) => decodeBatchResponse(body, { count: texts.length, dimensions }))
  )
}

export const checkGeminiEmbeddingEndpoint = (
  endpoint: Pick<GeminiEmbeddingEndpoint, "baseUrl" | "model" | "apiKey" | "fetch">
): Effect.Effect<number, EndpointCallError> =>
  requestGeminiEmbeddings(endpoint, ["Check"], undefined).pipe(
    Effect.flatMap(([probe]) =>
      probe === undefined
        ? Effect.fail(wrongFormat("The endpoint answered no vector"))
        : Effect.succeed(probe.length)
    )
  )

const chunkDocumentText = (title: string, body: string): ReadonlyArray<EmbeddingDocumentChunk> => {
  const cleanTitle = title.trim()
  const cleanBody = body.trim()
  const full = cleanTitle.length > 0 ? `${cleanTitle}\n\n${cleanBody}` : cleanBody
  if (full.length === 0) return []
  const chunks: EmbeddingDocumentChunk[] = []
  const step = Math.max(1, CHUNK_CHARS - OVERLAP_CHARS)
  for (let start = 0; start < full.length; start += step) {
    const slice = full.slice(start, start + CHUNK_CHARS).trim()
    if (slice.length > 0) chunks.push({ text: slice, excerpt: slice.slice(0, 200) })
    if (start + CHUNK_CHARS >= full.length) break
  }
  return chunks
}

export const geminiEmbeddingSource = (
  endpoint: GeminiEmbeddingEndpoint,
  dimensions: number,
  report: (failure: EndpointCallError | undefined) => Effect.Effect<void>
): EmbeddingModelSource => {
  const indexVersion = geminiIndexVersion({
    baseUrl: endpoint.baseUrl,
    model: endpoint.model,
    dimensions
  })
  return {
    modelId: endpoint.modelId,
    indexVersion,
    dimensions,
    layer: Layer.succeed(
      EmbeddingModel,
      EmbeddingModel.of({
        modelId: endpoint.modelId,
        indexVersion,
        dimensions,
        batchSize: BATCH_SIZE,
        chunkDocument: (doc) => Effect.succeed(chunkDocumentText(doc.title, doc.body)),
        embed: (texts) =>
          texts.length === 0
            ? Effect.succeed([])
            : requestGeminiEmbeddings(endpoint, texts, dimensions).pipe(
                Effect.tap(() => report(undefined)),
                Effect.tapError((failure) => report(failure)),
                Effect.mapError(
                  (cause) =>
                    new EmbeddingModelError({
                      operation: "embed",
                      message: cause.message,
                      cause
                    })
                )
              )
      })
    )
  }
}
