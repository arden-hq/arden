import { Stream } from "effect"

import { decodeSseFrameStreamEffect, decodeServerEventStreamEffect } from "./sse-effect.js"
import { asyncIterableBoundary } from "../common/boundary.js"
import type { DecodedServerEventFrame, SseDecodeOptions, SseFrame } from "./contracts.js"

export function decodeServerEventStream(
  input: AsyncIterable<string | Uint8Array>,
  options?: SseDecodeOptions
): AsyncIterable<DecodedServerEventFrame> {
  const stream = Stream.toAsyncIterable(decodeServerEventStreamEffect(input, options))
  return asyncIterableBoundary(stream, "Invalid server event stream", "stream")
}

export function decodeSseFrameStream(
  input: AsyncIterable<string | Uint8Array>,
  options?: SseDecodeOptions
): AsyncIterable<SseFrame> {
  const stream = Stream.toAsyncIterable(decodeSseFrameStreamEffect(input, options))
  return asyncIterableBoundary(stream, "Invalid SSE stream", "stream")
}
