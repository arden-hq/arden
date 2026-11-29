import { Effect, Schema } from "effect"

export const preserveOrMap =
  <E>(
    isOwn: (value: unknown) => value is E,
    wrap: (cause: unknown) => E
  ): ((cause: unknown) => E) =>
  (cause) =>
    isOwn(cause) ? cause : wrap(cause)

export const requireNonEmpty = <E>(
  value: string,
  onInvalid: (cause: unknown) => E
): Effect.Effect<string, E> =>
  Schema.decodeUnknownEffect(Schema.NonEmptyString)(value).pipe(Effect.mapError(onInvalid))
