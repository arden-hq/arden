import type { OperationalEvent } from "@arden-hq/protocol/daemon"
import { errorMessage, failureText } from "@arden-hq/std/errors"
import { Cause } from "effect"

type Occurrence = "version" | "occurredAt"

export type OperationalEventInput = OperationalEvent extends infer Event
  ? Event extends OperationalEvent
    ? Omit<Event, Occurrence>
    : never
  : never

export const serializeOperationalCause = (cause: unknown): string | null => {
  if (cause === undefined || cause === null) return null
  const rendered = Cause.isCause(cause)
    ? Cause.prettyErrors(cause)
        .map((error) => errorMessage(error))
        .join("; ")
    : errorMessage(cause)
  return failureText(rendered, "Unknown failure")
}

export const operationalCauseText = (cause: unknown): string =>
  serializeOperationalCause(cause) ?? "Unknown failure"

export const operationalEvent = (
  input: OperationalEventInput,
  occurredAt: string
): OperationalEvent =>
  ("cause" in input
    ? { ...input, cause: operationalCauseText(input.cause), version: 1, occurredAt }
    : { ...input, version: 1, occurredAt }) as OperationalEvent
