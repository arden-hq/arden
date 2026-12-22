import { workerData } from "node:worker_threads"
import { notify, serveWorker } from "../../lib/worker-host.js"
import { prepareCode } from "./code-mode-compiler.js"
import type { CodeModeJobs, CodeModeWorkerData, GuestCall } from "./code-mode-jobs.js"
import { createSandbox, type Sandbox } from "./code-mode-sandbox.js"
import { transformReplCell } from "./repl-transform.js"

const { memoryLimitBytes }: CodeModeWorkerData = workerData
let opened: Promise<Sandbox> | undefined
const sandbox = (): Promise<Sandbox> =>
  (opened ??= createSandbox({ memoryLimitBytes, onCall: (call) => notify<GuestCall>(call) }))

serveWorker<CodeModeJobs>({
  prepare: prepareCode,
  transform: (code) => transformReplCell(code).code,
  open: async () => void (await sandbox()),
  run: async (cell) => (await sandbox()).run(cell),
  reply: async (input) => (await sandbox()).reply(input),
  limit: async (bytes) => (await sandbox()).setMemoryLimit(bytes),
  save: async () => (await sandbox()).save(),
  apply: async (changes) => (await sandbox()).apply(changes)
})
