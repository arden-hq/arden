import { openWorker, type WorkerClient } from "../lib/worker-client.js"
import { makeAbortableSemaphore, waitForPromiseOrAbort } from "../workflows/runtime/concurrency.js"
import type {
  ContentJobs,
  FittedImage,
  HtmlContent,
  HtmlRequest,
  PdfText,
  SelectRequest,
  PngRequest,
  SelectOutcome
} from "./jobs.js"

export {
  MATCH_BUDGET_MS,
  MATCH_LIMIT,
  PDF_TEXT,
  textLines,
  WEB_FORMAT,
  type PdfText,
  type SourcePassage,
  type TextSelection,
  type TextSelectOptions
} from "./jobs.js"

const MAX_WORKERS = 2

const slots = makeAbortableSemaphore(MAX_WORKERS)
const idle: Array<WorkerClient<ContentJobs>> = []

const run = async <Kind extends keyof ContentJobs>(
  kind: Kind,
  input: ContentJobs[Kind]["input"],
  signal: AbortSignal
): Promise<ContentJobs[Kind]["output"]> => {
  const release = await slots.acquire(signal)
  let client: WorkerClient<ContentJobs> | undefined
  try {
    client = idle.pop() ?? openWorker({ name: "content-worker", base: import.meta.url })
    return await waitForPromiseOrAbort(client.ask(kind, input), signal)
  } finally {
    release()
    if (signal.aborted) void client?.close()
    else if (client !== undefined && !client.isClosed()) idle.push(client)
  }
}

export const readHtml = (request: HtmlRequest, signal: AbortSignal): Promise<HtmlContent> =>
  run("html", request, signal)

export const readPdfText = (bytes: Uint8Array, signal: AbortSignal): Promise<PdfText> =>
  run("pdf", bytes, signal)

export const selectLines = (request: SelectRequest, signal: AbortSignal): Promise<SelectOutcome> =>
  run("select", request, signal)

export const fitPng = async (
  request: PngRequest,
  signal: AbortSignal
): Promise<(FittedImage & { readonly data: Buffer }) | undefined> => {
  const fitted = await run("png", request, signal)
  if (fitted === undefined) return undefined
  const { buffer, byteOffset, byteLength } = fitted.data
  return { ...fitted, data: Buffer.from(buffer, byteOffset, byteLength) }
}
