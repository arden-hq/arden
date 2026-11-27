import { Effect, Schema, type SchemaAST } from "effect"
import { ProtocolError, type ProtocolErrorKind } from "./errors.js"

export const runBoundary = <A>(
  program: Effect.Effect<A, unknown>,
  message: string,
  kind: ProtocolErrorKind
): A => {
  try {
    return Effect.runSync(program)
  } catch {
    throw new ProtocolError(message, { kind })
  }
}

export const strict: SchemaAST.ParseOptions = { onExcessProperty: "error" }

export const decoderFor = <T>(
  schema: Schema.Decoder<T>,
  message: string,
  options?: SchemaAST.ParseOptions
): ((value: unknown) => T) => {
  const decode = Schema.decodeUnknownEffect(schema)
  return (value) => runBoundary(decode(value, options), message, "decode")
}

export const strictDecoderFor = <T>(
  schema: Schema.Decoder<T>,
  message: string
): ((value: unknown) => T) => decoderFor(schema, message, strict)

export const projectedDecoderFor = <T, A>(
  schema: Schema.Decoder<T>,
  project: (decoded: T) => A,
  message: string,
  options?: SchemaAST.ParseOptions
): ((value: unknown) => A) => {
  const decode = Schema.decodeUnknownEffect(schema)
  return (value) => runBoundary(Effect.map(decode(value, options), project), message, "decode")
}

export const strictProjectedDecoderFor = <T, A>(
  schema: Schema.Decoder<T>,
  project: (decoded: T) => A,
  message: string
): ((value: unknown) => A) => projectedDecoderFor(schema, project, message, strict)

export const strictEncoderFor = <T, A = T>(
  schema: Schema.Decoder<T>,
  message: string,
  toWire?: (value: A) => unknown
): ((value: A) => string) => {
  const decode = Schema.decodeUnknownEffect(schema)
  return (value) =>
    runBoundary(
      Effect.map(decode(toWire ? toWire(value) : value, strict), JSON.stringify),
      message,
      "encode"
    )
}

export const routeFor = <T, A = string>(
  schema: Schema.Decoder<T>,
  render: (decoded: T) => A,
  message: string
): ((value: T) => A) => {
  const decode = Schema.decodeUnknownEffect(schema)
  return (value) => runBoundary(Effect.map(decode(value, strict), render), message, "encode")
}

export const makeEncoder =
  <A>(
    encode: (value: A) => Effect.Effect<string, unknown>,
    message: string
  ): ((value: A) => string) =>
  (value: A): string =>
    runBoundary(encode(value), message, "encode")

export const asyncIterableBoundary = <A>(
  source: AsyncIterable<A>,
  message: string,
  kind: ProtocolErrorKind
): AsyncIterable<A> =>
  (async function* () {
    try {
      for await (const value of source) yield value
    } catch {
      throw new ProtocolError(message, { kind })
    }
  })()
