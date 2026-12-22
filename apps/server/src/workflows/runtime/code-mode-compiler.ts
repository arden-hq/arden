import { getQuickJS } from "quickjs-emscripten"
import { CPU_LIMIT_MESSAGE, guestErrorMessage, readableRuntimeError } from "./guest-errors.js"
import { stripScriptTypeScript } from "./ts-strip.js"

const MEMORY_LIMIT_BYTES = 8 * 1024 * 1024
const STACK_LIMIT_BYTES = 1024 * 1024
const TIMEOUT_MS = 2_000

export type PreparedCode =
  | { readonly ok: true; readonly code: string }
  | { readonly ok: false; readonly message: string }

export const prepareCode = async (code: string): Promise<PreparedCode> => {
  const jsError = await syntaxError(code)
  if (jsError === undefined) return { ok: true, code }
  const stripped = stripScriptTypeScript(code)
  if (!stripped.ok) return { ok: false, message: stripped.message }
  const strippedError = await syntaxError(stripped.code)
  return strippedError === undefined
    ? { ok: true, code: stripped.code }
    : { ok: false, message: strippedError }
}

const syntaxError = async (code: string): Promise<string | undefined> => {
  const quickJs = await getQuickJS()
  const runtime = quickJs.newRuntime()
  const context = runtime.newContext()
  try {
    runtime.setMemoryLimit(MEMORY_LIMIT_BYTES)
    runtime.setMaxStackSize(STACK_LIMIT_BYTES)
    const deadline = performance.now() + TIMEOUT_MS
    let timedOut = false
    runtime.setInterruptHandler(() => {
      timedOut ||= performance.now() >= deadline
      return timedOut
    })
    const evaluated = context.evalCode(
      `(() => {
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
      new AsyncFunction(${JSON.stringify('"use strict";\n')} + ${JSON.stringify(code)});
    })()`,
      "validate.js"
    )
    if (evaluated.error !== undefined) {
      const message = guestErrorMessage(context.dump(evaluated.error))
      evaluated.error.dispose()
      return timedOut ? CPU_LIMIT_MESSAGE : readableRuntimeError(message)
    }
    evaluated.value.dispose()
    return undefined
  } finally {
    runtime.removeInterruptHandler()
    context.dispose()
    runtime.dispose()
  }
}
