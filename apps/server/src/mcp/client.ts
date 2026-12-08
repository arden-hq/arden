import { after, type Timer } from "@arden-hq/std/timer"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js"
import {
  CallToolResultSchema,
  ListToolsResultSchema,
  ResultSchema,
  type CallToolResult
} from "@modelcontextprotocol/sdk/types.js"

import type { McpToolBinding } from "./catalog.js"
import type { McpChannel } from "./channel.js"
import { mcpError, McpTimeoutError } from "./errors.js"
import { SafeMcpJsonSchemaValidator, sanitizeMcpListToolsResult } from "./schema-validator.js"
import type { McpOwnedTransport } from "./transport.js"

const CALL_TIMEOUT_MS = 60_000
const CALL_MAX_TOTAL_MS = 30 * 60_000
const CLOSE_TIMEOUT_MS = 2_000

export interface McpToolCall {
  readonly serverName: string
  readonly remoteName: string
  readonly contract: string
  readonly arguments: Readonly<Record<string, unknown>>
  readonly signal: AbortSignal
  readonly execution?: {
    readonly run_id: string
    readonly tool_call_id: string
    readonly chat_id: string
  }
  readonly onSent?: () => void
  readonly onProgress?: (progress: {
    readonly progress: number
    readonly total?: number
    readonly message?: string
  }) => void
}

export interface ClosableClient {
  readonly client?: Client
  readonly transport?: McpOwnedTransport
}

const promiseWithTimeout = async <A>(
  promise: Promise<A>,
  timeoutMs: number,
  onTimeout: () => void | Promise<void>
): Promise<A> => {
  let timer: Timer | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = after(timeoutMs, () => {
      void Promise.resolve(onTimeout()).then(
        () => reject(new McpTimeoutError(timeoutMs)),
        (cause: unknown) => reject(new McpTimeoutError(timeoutMs, { cause }))
      )
    })
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    timer?.cancel()
  }
}

class ArdenMcpClient extends Client {
  override async listTools(
    params?: Parameters<Client["listTools"]>[0],
    options?: Parameters<Client["listTools"]>[1]
  ): ReturnType<Client["listTools"]> {
    const raw = await this.request(
      { method: "tools/list", ...(params === undefined ? {} : { params }) },
      ResultSchema,
      options
    )
    return ListToolsResultSchema.parse(sanitizeMcpListToolsResult(raw))
  }
}

export const makeMcpClient = (): Client =>
  new ArdenMcpClient(
    { name: "arden", version: "0.1.0" },
    { capabilities: {}, jsonSchemaValidator: new SafeMcpJsonSchemaValidator() }
  )

export const connectMcpClient = (
  client: Client,
  transport: McpOwnedTransport | McpChannel,
  timeoutMs: number
): Promise<void> =>
  promiseWithTimeout(client.connect(transport as unknown as Transport), timeoutMs, () =>
    client.close()
  )

export const closeMcpClient = async (entry: ClosableClient | undefined): Promise<void> => {
  if (entry?.client === undefined) return
  entry.client.onclose = () => undefined
  await promiseWithTimeout(entry.client.close(), CLOSE_TIMEOUT_MS, () =>
    entry.transport?.close()
  ).catch(() => undefined)
}

export const callMcpTool = async ({
  client,
  binding,
  input
}: {
  readonly client: Client
  readonly binding: McpToolBinding
  readonly input: McpToolCall
}): Promise<CallToolResult> => {
  input.onSent?.()
  const result = await client.callTool(
    {
      name: input.remoteName,
      arguments: input.arguments,
      ...(binding.executionIdentity !== true || input.execution === undefined
        ? {}
        : { _meta: { "arden/execution": input.execution } })
    },
    undefined,
    {
      signal: input.signal,
      timeout: CALL_TIMEOUT_MS,
      maxTotalTimeout: CALL_MAX_TOTAL_MS,
      resetTimeoutOnProgress: true,
      onprogress: (progress) =>
        input.onProgress?.({
          progress: progress.progress,
          ...(progress.total === undefined ? {} : { total: progress.total }),
          ...(progress.message === undefined ? {} : { message: progress.message })
        })
    }
  )
  const parsed = CallToolResultSchema.safeParse(result)
  if (!parsed.success) throw mcpError("call", "unavailable", "MCP task execution is unsupported")
  if (binding.validateOutput !== undefined && parsed.data.isError !== true) {
    if (parsed.data.structuredContent === undefined) {
      throw mcpError("call", "unavailable", "MCP tool omitted its declared structured result")
    }
    if (!binding.validateOutput(parsed.data.structuredContent).valid) {
      throw mcpError("call", "unavailable", "MCP tool returned an invalid structured result")
    }
  }
  return parsed.data
}
