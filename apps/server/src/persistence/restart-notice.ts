import { RESTART_INTERRUPTION } from "@arden-hq/protocol/chat"
import { withoutErrorClass } from "@arden-hq/std/errors"

export { RESTART_INTERRUPTION }

export const RESTART_APPROVAL_DETAIL =
  "Arden was waiting for your decision when it restarted. Allow once or Deny to continue."

export function inArdenWords(text: string): string
export function inArdenWords(text: string | null): string | null
export function inArdenWords(text: string | null): string | null {
  if (text === null) return null
  return withoutErrorClass(text)
}
