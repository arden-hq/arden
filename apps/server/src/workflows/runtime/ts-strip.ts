import { errorMessage } from "@arden-hq/std/errors"
import nodeModule from "node:module"

export type StripScriptTypeScriptResult =
  | { readonly ok: true; readonly code: string }
  | { readonly ok: false; readonly message: string }

interface BunTranspilerInstance {
  readonly transformSync: (code: string) => string
}

const WRAP_PREFIX = "async function __arden_ts__() {\n"
const WRAP_SUFFIX = "\n}"

const getNodeStripper = ():
  | ((code: string, options: { readonly mode: "strip" }) => string)
  | undefined => {
  const candidate: unknown = Reflect.get(nodeModule, "stripTypeScriptTypes")
  if (typeof candidate !== "function") return undefined
  return (code, options) => {
    const output: unknown = Reflect.apply(candidate, nodeModule, [code, options])
    if (typeof output !== "string") {
      throw new Error("node:module.stripTypeScriptTypes did not return a string")
    }
    return output
  }
}

const formatStripError = (cause: unknown): string => {
  const message = errorMessage(cause, "Invalid TypeScript syntax")
  return message.startsWith("SyntaxError:") ? message : `SyntaxError: ${message}`
}

const getBunTranspiler = (): BunTranspilerInstance | undefined => {
  const bun: unknown = Reflect.get(globalThis, "Bun")
  if (typeof bun !== "object" || bun === null) return undefined
  const ctor: unknown = Reflect.get(bun, "Transpiler")
  if (typeof ctor !== "function") return undefined
  const instance: unknown = Reflect.construct(ctor, [{ loader: "ts" }])
  if (typeof instance !== "object" || instance === null) return undefined
  const transformSync: unknown = Reflect.get(instance, "transformSync")
  if (typeof transformSync !== "function") return undefined
  return {
    transformSync: (input: string) => {
      const output: unknown = Reflect.apply(transformSync, instance, [input])
      if (typeof output !== "string") {
        throw new Error("Bun.Transpiler.transformSync did not return a string")
      }
      return output
    }
  }
}

export const stripScriptTypeScript = (code: string): StripScriptTypeScriptResult => {
  const wrapped = `${WRAP_PREFIX}${code}${WRAP_SUFFIX}`
  const nodeStrip = getNodeStripper()
  if (nodeStrip !== undefined) {
    try {
      const stripped = nodeStrip(wrapped, { mode: "strip" })
      if (!stripped.startsWith(WRAP_PREFIX) || !stripped.endsWith(WRAP_SUFFIX)) {
        return { ok: false, message: "SyntaxError: Invalid script body" }
      }
      return {
        ok: true,
        code: stripped.slice(WRAP_PREFIX.length, -WRAP_SUFFIX.length)
      }
    } catch (cause: unknown) {
      return { ok: false, message: formatStripError(cause) }
    }
  }
  const bunTranspiler = getBunTranspiler()
  if (bunTranspiler === undefined) {
    return { ok: true, code }
  }
  try {
    const trimmed = bunTranspiler.transformSync(wrapped).trimEnd()
    if (!trimmed.startsWith(WRAP_PREFIX)) {
      return { ok: false, message: "SyntaxError: Invalid script body" }
    }
    if (trimmed.endsWith(WRAP_SUFFIX)) {
      return {
        ok: true,
        code: trimmed.slice(WRAP_PREFIX.length, -WRAP_SUFFIX.length)
      }
    }
    if (trimmed.endsWith("}")) {
      return {
        ok: true,
        code: trimmed.slice(WRAP_PREFIX.length, -1)
      }
    }
    return { ok: false, message: "SyntaxError: Invalid script body" }
  } catch (cause: unknown) {
    return { ok: false, message: formatStripError(cause) }
  }
}
