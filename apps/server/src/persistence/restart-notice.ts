import { RESTART_INTERRUPTION } from "@arden-hq/protocol/chat"
import { withoutErrorClass } from "@arden-hq/std/errors"

export { RESTART_INTERRUPTION }

export const RESTART_APPROVAL_DETAIL =
  "This tool was waiting for approval when Arden restarted. Approve or reject it to continue."

export function inArdenWords(text: string): string
export function inArdenWords(text: string | null): string | null
export function inArdenWords(text: string | null): string | null {
  if (text === null) return null
  return withoutErrorClass(text)
}
