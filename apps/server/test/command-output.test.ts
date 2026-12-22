import { ToolExecutionError, type ToolResult } from "@arden-hq/loop"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { expect, it } from "vitest"

import {
  makeManagedOutputWriter,
  managedOutputHandle,
  readManagedOutputDescriptor
} from "../src/artifacts/managed-output/managed-output.js"
import { readCommandOutput } from "../src/tools/command-input.js"
import { localizeOutputs } from "../src/tools/registry.js"
import { spawnLiveProcess } from "../src/terminals/live-process.js"
import { makeTerminalStore } from "../src/terminals/store.js"
import { serverRunContext } from "./kit.js"

const signal = new AbortController().signal

const scenario = async (tools = ["exec_command"]) => {
  const directory = await mkdtemp(path.join(tmpdir(), "arden-output-"))
  const run = serverRunContext({ localTools: async () => new Set(tools) })
  const outputs = makeManagedOutputWriter(path.join(directory, "objects"))
  const execute = localizeOutputs({
    sessionId: run.sessionId,
    localTools: run.localTools,
    observations: run.observations,
    outputs
  }).execute
  if (execute === undefined) throw new Error("Missing result middleware")
  const invoke = (next: () => Promise<ToolResult>, name = "exec_command") =>
    execute({ name, args: { cmd: "run" }, toolCallId: "trial" }, next)
  return {
    outputs,
    run,
    invoke,
    close: () => rm(directory, { recursive: true, force: true })
  }
}

const handle = (result: ToolResult) => {
  const descriptor = readManagedOutputDescriptor(result.host?.["managed_output"])
  if (descriptor === null) throw new Error("Missing saved output")
  return managedOutputHandle(descriptor)
}

const transcript = `${"before\n".repeat(5000)}Málaga ②\n${"after\n".repeat(5000)}`

it.each([0, 7])(
  "reads a saved middle line after exit %i with no second execution",
  async (code) => {
    const { outputs, run, invoke, close } = await scenario()
    try {
      let calls = 0
      const result = await invoke(async () => {
        calls++
        if (code !== 0)
          throw new ToolExecutionError(transcript, { preview: "Exit 7", retryable: false })
        return { content: transcript, preview: "Finished" }
      })
      expect(result.is_error === true).toBe(code !== 0)
      expect(result.preview).toBe(code === 0 ? "Finished" : "Exit 7")
      expect(result.content).not.toContain("Málaga")
      expect(result.content).not.toContain("file_read")
      expect(result.content).toContain("read_output")
      const input = { ref: handle(result), offset: 5001, limit: 1, grep_context: 0 }
      const page = await readCommandOutput(outputs, run, input, signal)
      expect(page.result).toContain("5001|Málaga ②")
      expect(page.result).not.toContain("before")
      const found = await readCommandOutput(outputs, run, { ...input, grep: "②" }, signal)
      expect(found.result).toContain("5001|Málaga ②")
      expect(calls).toBe(1)
      const fresh = serverRunContext({ sessionId: run.sessionId })
      await expect(readCommandOutput(outputs, fresh, input, signal)).rejects.toThrow(
        /unavailable|this run/
      )
      const other = serverRunContext({ sessionId: "other", observations: run.observations })
      await expect(readCommandOutput(outputs, other, input, signal)).rejects.toThrow(
        /unavailable|this run/
      )
    } finally {
      await close()
    }
  }
)

it("continues an oversized line on the same reference without skipping Unicode", async () => {
  const { outputs, run, invoke, close } = await scenario()
  try {
    const source = `${"a".repeat(32765)}${"🐳ƛ".repeat(19000)}end`
    const result = await invoke(async () => ({ content: source, preview: "Long" }))
    const ref = handle(result)
    let column = 1
    let recovered = ""
    for (let i = 0; i < 8; i++) {
      const page = await readCommandOutput(
        outputs,
        run,
        {
          ref,
          offset: 1,
          column,
          limit: 1,
          grep_context: 0
        },
        signal
      )
      const line = page.result.split("\n")[0]
      expect(line?.startsWith("1|")).toBe(true)
      recovered += line?.slice(2)
      if (recovered.length >= source.length) break
      const next = Number(/column=(\d+)/u.exec(page.result)?.[1])
      expect(next).toBeGreaterThan(column)
      column = next
    }
    expect(recovered === source).toBe(true)
  } finally {
    await close()
  }
})

it("bounds selection with long lines and large grep context", async () => {
  const { outputs, run, invoke, close } = await scenario()
  try {
    const content = `${`${"ö".repeat(700)}\n`.repeat(1200)}${"X".repeat(65000)}target`
    const result = await invoke(async () => ({ content, preview: "Long" }))
    const input = { ref: handle(result), offset: 1, limit: 400, grep_context: 50 }
    const found = await readCommandOutput(outputs, run, { ...input, grep: "target" }, signal)
    expect(found.result).toContain("target")
    const many = await readCommandOutput(outputs, run, { ...input, grep: "ö" }, signal)
    const next = many.data["next"]
    expect(next).toMatchObject({ grep_offset: expect.any(Number) })
    if (
      next == null ||
      typeof next !== "object" ||
      !("grep_offset" in next) ||
      typeof next.grep_offset !== "number"
    )
      throw new Error("Missing search cursor")
    const more = await readCommandOutput(
      outputs,
      run,
      {
        ...input,
        grep: "ö",
        grep_offset: next.grep_offset
      },
      signal
    )
    expect(more.result.startsWith(`${next.grep_offset}|`)).toBe(true)
    const page = await readCommandOutput(outputs, run, input, signal)
    expect(Buffer.byteLength(many.result)).toBeLessThan(50 * 1024)
    expect(Buffer.byteLength(page.result)).toBeLessThan(50 * 1024)
  } finally {
    await close()
  }
})

it("never grants command access to other tools' results and hydrates saved data exactly", async () => {
  const { outputs, run, invoke, close } = await scenario()
  try {
    const original = { content: "Receipt", preview: "Success", data: { payload: transcript } }
    const result = await invoke(async () => original, "remote_action")
    expect(result.content).not.toContain("file_read")
    expect(result.content).not.toContain("read_output")
    await expect(
      readCommandOutput(
        outputs,
        run,
        { ref: handle(result), offset: 1, limit: 1, grep_context: 0 },
        signal
      )
    ).rejects.toThrow(/this run/)
    expect(await outputs.hydrateToolResult({ sessionId: run.sessionId, result })).toMatchObject(
      original
    )
  } finally {
    await close()
  }
})

it("keeps the regular file reader when available", async () => {
  const { invoke, close } = await scenario(["exec_command", "file_read"])
  try {
    const result = await invoke(async () => ({ content: transcript, preview: "Done" }))
    expect(result.content).toContain("file_read")
    expect(result.content).not.toContain("read_output")
  } finally {
    await close()
  }
})

it("allows reading an interactive command's saved output in the same run", async () => {
  const { outputs, run, invoke, close } = await scenario(["exec_command", "write_stdin"])
  const terminals = makeTerminalStore()
  try {
    const command =
      "process.stdout.write('before\\n'.repeat(7000)+'Málaga ②\\n'+'after\\n'.repeat(7000))"
    const { id } = terminals.start({
      sessionId: run.sessionId,
      runId: run.runId,
      toolCallId: "original",
      command,
      cwd: tmpdir(),
      approvalMode: "allow",
      access: "host",
      process: spawnLiveProcess(
        { executable: process.execPath, args: ["-e", command], cwd: tmpdir(), env: {} },
        { input: "closed" }
      )
    })
    await terminals.detach(id)
    await terminals.wait(id, { ms: 5000, signal: new AbortController().signal })
    const read = terminals.read(id)
    expect(read?.exit).toEqual({ kind: "code", code: 0 })
    const result = await invoke(
      async () => ({ content: read?.output ?? "", preview: "Exit 0" }),
      "write_stdin"
    )
    expect(result.content).toContain("read_output")
    expect(result.content).not.toContain("Málaga")
    expect(terminals.read(id)?.output).toBe("")
    const page = await readCommandOutput(
      outputs,
      run,
      {
        ref: handle(result),
        offset: 7001,
        limit: 1,
        grep_context: 0
      },
      signal
    )
    expect(page.result).toContain("7001|Málaga ②")
  } finally {
    await terminals.dispose()
    await close()
  }
})
