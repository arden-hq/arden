import { toError } from "@arden-hq/std/errors"
import { Worker } from "node:worker_threads"

export type Jobs<Table> = {
  readonly [Kind in keyof Table]: { readonly input: unknown; readonly output: unknown }
}

export type WorkerRequest<Table extends Jobs<Table>> = {
  readonly [Kind in keyof Table]: {
    readonly id: number
    readonly kind: Kind
    readonly input: Table[Kind]["input"]
  }
}[keyof Table]

export type WorkerMessage<Notice> =
  | { readonly type: "done"; readonly id: number; readonly output: unknown }
  | { readonly type: "failed"; readonly id: number; readonly error: Error }
  | { readonly type: "notice"; readonly notice: Notice }

export interface WorkerClient<Table extends Jobs<Table>> {
  readonly ask: <Kind extends keyof Table>(
    kind: Kind,
    input: Table[Kind]["input"]
  ) => Promise<Table[Kind]["output"]>
  readonly close: () => Promise<void>
  readonly isClosed: () => boolean
}

const SOURCE_HOOKS = `data:text/javascript,${encodeURIComponent(`
import { registerHooks } from "node:module"
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context)
    } catch (cause) {
      if (!specifier.endsWith(".js")) throw cause
      return next(specifier.slice(0, -3) + ".ts", context)
    }
  }
})
`)}`

export const openWorker = <Table extends Jobs<Table>, Notice = never>(options: {
  readonly name: string
  readonly base: string
  readonly workerData?: unknown
  readonly onNotice?: (notice: Notice) => void
}): WorkerClient<Table> => {
  const isSource = options.base.endsWith(".ts")
  const worker = new Worker(new URL(`./${options.name}.${isSource ? "ts" : "js"}`, options.base), {
    workerData: options.workerData,
    ...(isSource
      ? { execArgv: ["--no-warnings", "--conditions=arden-source", "--import", SOURCE_HOOKS] }
      : {})
  })
  const pending = new Map<number, PromiseWithResolvers<unknown>>()
  let nextId = 0
  let closed: Error | undefined
  const end = (cause: Error): void => {
    closed ??= cause
    for (const waiter of pending.values()) waiter.reject(closed)
    pending.clear()
  }
  worker.on("message", (message: WorkerMessage<Notice>) => {
    if (closed !== undefined) return
    if (message.type === "notice") return options.onNotice?.(message.notice)
    const waiter = pending.get(message.id)
    pending.delete(message.id)
    if (pending.size === 0) worker.unref()
    if (message.type === "done") waiter?.resolve(message.output)
    else waiter?.reject(message.error)
  })
  worker.on("error", (cause) => end(toError(cause)))
  worker.on("exit", (code) => end(new Error(`${options.name} stopped (${code})`)))
  worker.unref()
  return {
    ask: (kind, input) => {
      if (closed !== undefined) return Promise.reject(closed)
      const waiter = Promise.withResolvers<unknown>()
      const id = nextId++
      worker.postMessage({ id, kind, input })
      if (pending.size === 0) worker.ref()
      pending.set(id, waiter)
      return waiter.promise
    },
    close: async () => {
      end(new Error(`${options.name} was closed`))
      await worker.terminate()
    },
    isClosed: () => closed !== undefined
  }
}
