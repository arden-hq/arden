import { sha256Hex } from "@arden-hq/std/hash"

import type { Schema } from "effect"

export const scriptAgentKey = (logicalKey: string, specificationHash: string): string =>
  sha256Hex(`${logicalKey}\0${specificationHash}`).slice(0, 20)

export const scriptResultText = (result: {
  readonly value: Schema.Json
  readonly error: { readonly message: string } | null
  readonly changeNote?: string | undefined
}): string => {
  const body =
    result.error?.message ??
    (typeof result.value === "string" ? result.value : JSON.stringify(result.value, null, 2))
  return result.changeNote === undefined ? body : `${result.changeNote}\n\n${body}`
}
