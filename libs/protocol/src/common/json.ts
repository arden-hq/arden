export type JsonPrimitive = string | number | boolean | null

export type JsonValue =
  | JsonPrimitive
  | ReadonlyArray<JsonValue>
  | { readonly [key: string]: JsonValue }

export type JsonRecord = Readonly<Record<string, unknown>>

type DeepReadonly<T> =
  T extends ReadonlyArray<infer U>
    ? ReadonlyArray<DeepReadonly<U>>
    : T extends Record<string, unknown>
      ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
      : T

export type Mapped<F extends (...args: never[]) => unknown> = DeepReadonly<ReturnType<F>>
