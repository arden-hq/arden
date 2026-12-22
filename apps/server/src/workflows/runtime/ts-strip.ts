import { errorMessage } from "@arden-hq/std/errors"
import { stripTypeScriptTypes } from "node:module"

export type StripScriptTypeScriptResult =
  | { readonly ok: true; readonly code: string }
  | { readonly ok: false; readonly message: string }

const WRAP_PREFIX = "async function __arden_ts__() {\n"
const WRAP_SUFFIX = "\n}"

const formatStripError = (cause: unknown): string => {
  const message = errorMessage(cause, "Invalid TypeScript syntax")
  return message.startsWith("SyntaxError:") ? message : `SyntaxError: ${message}`
}

export const stripScriptTypeScript = (code: string): StripScriptTypeScriptResult => {
  try {
    const stripped = stripTypeScriptTypes(`${WRAP_PREFIX}${code}${WRAP_SUFFIX}`, { mode: "strip" })
    return stripped.startsWith(WRAP_PREFIX) && stripped.endsWith(WRAP_SUFFIX)
      ? { ok: true, code: stripped.slice(WRAP_PREFIX.length, -WRAP_SUFFIX.length) }
      : { ok: false, message: "SyntaxError: Invalid script body" }
  } catch (cause: unknown) {
    return { ok: false, message: formatStripError(cause) }
  }
}
