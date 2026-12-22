import type { PreparedCode } from "./code-mode-compiler.js"
import type { SandboxCell, SandboxResult } from "./code-mode-sandbox.js"
import type { PackedReplChanges, PackedReplVariables } from "./repl-variable-store.js"

export interface CodeModeWorkerData {
  readonly memoryLimitBytes: number
}

export interface GuestCall {
  readonly call: number
  readonly name: string
  readonly argsJson: string
}

export interface CodeModeJobs {
  readonly prepare: { readonly input: string; readonly output: PreparedCode }
  readonly transform: { readonly input: string; readonly output: string }
  readonly open: { readonly input: undefined; readonly output: void }
  readonly run: { readonly input: SandboxCell; readonly output: SandboxResult }
  readonly reply: {
    readonly input: { readonly call: number; readonly json: string }
    readonly output: void
  }
  readonly limit: { readonly input: number; readonly output: void }
  readonly save: { readonly input: undefined; readonly output: PackedReplVariables | undefined }
  readonly apply: { readonly input: PackedReplChanges; readonly output: ReadonlyArray<string> }
}
