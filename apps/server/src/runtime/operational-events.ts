import type { OperationalEvent } from "@arden-hq/protocol/daemon"
import { errorChain, errorMessage, failureText } from "@arden-hq/std/errors"
import { Cause } from "effect"

type Occurrence = "version" | "occurredAt"

export type OperationalEventInput = OperationalEvent extends infer Event
  ? Event extends OperationalEvent
    ? Omit<Event, Occurrence>
    : never
  : never

const chainedMessage = (error: unknown): string => {
  const messages: Array<string> = []
  for (const link of errorChain(error)) {
    const message = link.message.trim()
    if (message.length > 0 && !messages.some((kept) => kept.includes(message)))
      messages.push(message)
  }
  return messages.length > 0 ? messages.join(": ") : errorMessage(error)
}

export const serializeOperationalCause = (cause: unknown): string | null => {
  if (cause === undefined || cause === null) return null
  const rendered = Cause.isCause(cause)
    ? Cause.prettyErrors(cause).map(chainedMessage).join("; ")
    : chainedMessage(cause)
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
