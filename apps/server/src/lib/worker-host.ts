import { errorMessage } from "@arden-hq/std/errors"
import { parentPort } from "node:worker_threads"
import type { WorkerMessage, WorkerRequest } from "./worker-client.js"

export const serveWorker = <
  Table extends {
    readonly [Kind in keyof Table]: { readonly input: unknown; readonly output: unknown }
  }
>(handlers: {
  readonly [Kind in keyof Table]: (
    input: Table[Kind]["input"]
  ) => Table[Kind]["output"] | Promise<Table[Kind]["output"]>
}): void => {
  const answer = async ({ id, kind, input }: WorkerRequest<Table>): Promise<void> => {
    try {
      send({ type: "done", id, output: await handlers[kind](input) })
    } catch (cause) {
      send({ type: "failed", id, error: new Error(errorMessage(cause)) })
    }
  }
  parentPort?.on("message", (request: WorkerRequest<Table>) => void answer(request))
}

export const notify = <Notice>(notice: Notice): void => send({ type: "notice", notice })

const send = (message: WorkerMessage<unknown>): void => parentPort?.postMessage(message)
