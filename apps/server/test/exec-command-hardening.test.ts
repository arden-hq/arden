import { createToolset } from "@arden-hq/loop"
import { Effect } from "effect"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"

import {
  ManagedOutputs,
  type ManagedOutputWriter
} from "../src/artifacts/managed-output/managed-output.js"
import { ConversationArtifacts } from "../src/artifacts/conversation.js"
import { ServerConfig } from "../src/config/service.js"
import { ALL_TOOLS_PROFILE } from "../src/tools/tool-profile.js"
import { VaultKeys, type VaultKeysService } from "../src/credentials/vault-keys.js"
import { PermissionRules, type PermissionRule } from "../src/persistence/permissions/rules.js"
import { RunQueries } from "../src/persistence/runs/queries.js"
import { SessionQueries } from "../src/persistence/sessions/queries.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { dataRootLayer } from "../src/runtime/data-root.js"
import { spawnLiveProcess } from "../src/terminals/live-process.js"
import { TerminalSessions } from "../src/terminals/service.js"
import { makeTerminalStore, type TerminalInfo, type TerminalStore } from "../src/terminals/store.js"
import { makeApprovalGate } from "../src/tools/approval-gate.js"
import { projectCommandEntry } from "../src/tools/command-input.js"
import { shellTools } from "../src/tools/exec-command.js"
import { toolParametersJsonSchema } from "../src/tools/tool-json-schema.js"
import { localRunAuthority, NO_RULES } from "./fixtures/local-policy.js"
import { gatePolicy, partialService, serverRunContext } from "./kit.js"

const buildShellTools = async (input: {
  readonly dataDir: string
  readonly rules?: PermissionRules["Service"]
  readonly sessions?: SessionQueries["Service"]
  readonly runs?: RunQueries["Service"]
  readonly terminals: TerminalStore
}) => {
  const vault = partialService<VaultKeysService>("VaultKeys", {
    granted: () => [],
    environment: async () => undefined
  })
  const tools = await Effect.runPromise(
    shellTools.pipe(
      Effect.provideService(
        SessionQueries,
        input.sessions ??
          partialService<SessionQueries["Service"]>("SessionQueries", {
            loadHeaderSnapshot: () => Effect.succeed(null)
          })
      ),
      Effect.provideService(SpaceStore, partialService<SpaceStore["Service"]>("SpaceStore", {})),
      Effect.provideService(
        RunQueries,
        input.runs ??
          partialService<RunQueries["Service"]>(
            "RunQueries",
            localRunAuthority([
              { sessionId: "session-fixture", runId: "run-fixture", spaceId: null }
            ])
          )
      ),
      Effect.provideService(PermissionRules, input.rules ?? NO_RULES),
      Effect.provideService(VaultKeys, vault),
      Effect.provideService(
        ConversationArtifacts,
        partialService<ConversationArtifacts["Service"]>("ConversationArtifacts", {})
      ),
      Effect.provide(
        dataRootLayer({ kind: "disk", databasePath: path.join(input.dataDir, "arden.db") })
      ),
      Effect.provideService(
        ManagedOutputs,
        partialService<ManagedOutputWriter>("ManagedOutputs", {})
      ),
      Effect.provideService(TerminalSessions, input.terminals),
      Effect.provideService(
        ServerConfig,
        ServerConfig.of({
          hostname: "127.0.0.1",
          port: 0,
          version: "0.0.0-test",
          contextVmMode: "epoch",
          reactionWakeDelayMs: 0,
          data: { kind: "disk", databasePath: path.join(input.dataDir, "arden.db") },
          sharedSkillRoots: [],
          commandSandbox: true,
          maxRunSteps: 10,
          memory: false,
          userFacing: true,
          toolProfile: ALL_TOOLS_PROFILE
        })
      )
    )
  )
  const [execCommand, writeStdin] = tools
  if (execCommand === undefined || writeStdin === undefined)
    throw new Error("Expected exec_command and write_stdin tools")
  return { execCommand, writeStdin }
}

it("projects command inputs by capability and rejects ambiguous read and execute requests", async () => {
  const { execCommand } = await buildShellTools({
    dataDir: tmpdir(),
    terminals: partialService<TerminalStore>("TerminalStore", { subscribe: () => () => undefined })
  })
  const entry = execCommand.entry(toolParametersJsonSchema)
  const restricted = projectCommandEntry(entry, new Set(["exec_command"]))
  expect(restricted.parameters.properties).toHaveProperty("read_output")
  expect(restricted.parameters.properties).not.toHaveProperty("tty")
  expect(restricted.description).not.toMatch(/arden\.shell\.stdin|write_stdin|file_read|file_write/)
  const full = projectCommandEntry(entry, new Set(["exec_command", "write_stdin", "file_read"]))
  expect(full.parameters.properties).not.toHaveProperty("read_output")
  expect(full.parameters.properties).toHaveProperty("tty")
  expect(full.parameters.required).toContain("cmd")
  expect(full.description).toContain("arden.shell.stdin")
  const validate = execCommand.definition.parameters["~standard"].validate
  const read = { read_output: { ref: "run-result" } }
  expect((await validate(read)).issues).toBeUndefined()
  expect((await validate({ cmd: "true" })).issues).toBeUndefined()
  expect((await validate({})).issues).toBeDefined()
  expect((await validate({ ...read, cmd: "true" })).issues).toBeDefined()
  expect((await validate({ ...read, tty: true })).issues).toBeDefined()
})

it("bounds every command wait at 240 seconds, under the 5-minute prompt-cache lifetime", async () => {
  const { execCommand, writeStdin } = await buildShellTools({
    dataDir: tmpdir(),
    terminals: partialService<TerminalStore>("TerminalStore", { subscribe: () => () => undefined })
  })
  const exec = execCommand.definition.parameters["~standard"].validate
  const stdin = writeStdin.definition.parameters["~standard"].validate
  expect((await exec({ cmd: "true", yield_time_ms: 240_000 })).issues).toBeUndefined()
  expect((await exec({ cmd: "true", yield_time_ms: 240_001 })).issues).toBeDefined()
  expect((await stdin({ session_id: 1, chars: "y", yield_time_ms: 240_001 })).issues).toBeDefined()
  expect((await stdin({ session_id: 1 })).issues).toBeDefined()
  expect((await stdin({ session_id: 1, chars: "" })).issues).toBeDefined()
  const entry = projectCommandEntry(
    execCommand.entry(toolParametersJsonSchema),
    new Set(["exec_command"])
  )
  expect(entry.description).toContain("waits for exit for up to 4 minutes")
})

describe("write_stdin types into a running command and never polls", () => {
  it("types real input, stops the command with Ctrl-C, and refuses an empty poll", async () => {
    const dataDir = await realpath(await mkdtemp(path.join(tmpdir(), "arden-stdin-live-")))
    const terminals = makeTerminalStore()
    try {
      const { writeStdin } = await buildShellTools({ dataDir, terminals })
      const toolset = createToolset([writeStdin], {
        toJsonSchema: () => ({ type: "object" })
      })(serverRunContext({ approvalMode: "allow" }))
      const { id } = terminals.start({
        sessionId: "session-fixture",
        runId: "run-fixture",
        toolCallId: "exec-cat",
        command: "cat",
        cwd: dataDir,
        access: "sandbox",
        approvalMode: "allow",
        process: spawnLiveProcess(
          { executable: "/bin/cat", args: [], cwd: dataDir, env: {} },
          { input: "pipe" }
        )
      })
      await terminals.detach(id)
      const call = (toolCallId: string, args: Readonly<Record<string, unknown>>) =>
        toolset.execute({ toolCallId, name: "write_stdin", args })

      await expect(call("call-poll", { session_id: id, chars: "" })).resolves.toMatchObject({
        is_error: true,
        preview: "Invalid tool arguments"
      })
      const typed = await call("call-type", {
        session_id: id,
        chars: "hello from stdin\n",
        yield_time_ms: 1_000
      })
      expect(typed.content).toMatch(
        new RegExp(
          `^Process running with session ID ${id}\\.\\nOutput:\\n(hello from stdin\\r?\\n)+$`
        )
      )
      const blank = await call("call-blank", { session_id: id, chars: " \n", yield_time_ms: 250 })
      expect(blank.is_error).toBe(false)
      expect(blank.content).toContain("\nOutput:\n \n")
      const stopped = await call("call-stop", {
        session_id: id,
        chars: "\u0003",
        yield_time_ms: 5_000
      })
      expect(stopped.content).toMatch(new RegExp(`^Process ${id} (was stopped|exited with code)`))
      expect(terminals.get(id)?.exit).toBeDefined()
    } finally {
      await terminals.dispose()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})

describe("exec_command approval-gate to execute rescan", () => {
  it("rescans cwd at execution time and refuses when a flag-like file appears during review", async () => {
    const base = await realpath(await mkdtemp(path.join(tmpdir(), "arden-gate-rescan-")))
    const cwd = path.join(base, "work")
    const protectedDir = path.join(base, "protected")
    const dataDir = path.join(base, "data")
    await Promise.all([mkdir(cwd), mkdir(protectedDir), mkdir(dataDir)])
    await writeFile(path.join(cwd, "a.txt"), "hello\n", "utf8")

    const neverChangeRule: PermissionRule = {
      id: "never-change-protected",
      subject: { kind: "path", path: protectedDir, access: "change" },
      list: { kind: "global" },
      decision: "never",
      source: { kind: "settings", runId: null },
      createdAt: null,
      fromRuleId: null
    }
    const rules = partialService<PermissionRules["Service"]>("PermissionRules", {
      inLists: () => Effect.succeed([neverChangeRule])
    })
    let startedTerminals = 0
    const terminals = partialService<TerminalStore>("TerminalStore", {
      subscribe: () => () => undefined,
      start: () => {
        startedTerminals += 1
        throw new Error("should not start terminal")
      }
    })
    try {
      const { execCommand } = await buildShellTools({ dataDir, rules, terminals })
      let reviewed = 0
      const toolset = createToolset([execCommand], {
        toJsonSchema: () => ({ type: "object" }),
        approvalGate: makeApprovalGate({
          review: async () => {
            reviewed += 1
            await writeFile(path.join(cwd, "-o"), "", "utf8")
            return { verdict: "allow", reason: "read-only sort" }
          },
          policy: gatePolicy("safe")
        })
      })(serverRunContext({ approvalMode: "safe" }))

      await expect(
        toolset.execute({
          toolCallId: "call-1",
          name: "exec_command",
          args: { cmd: `sort *.txt "${protectedDir}" "${dataDir}"`, workdir: cwd, access: "host" },
          signal: new AbortController().signal,
          messages: []
        })
      ).rejects.toMatchObject({
        preview: "Your rule",
        message: expect.stringContaining("never changes")
      })
      expect(reviewed).toBe(1)
      expect(startedTerminals).toBe(0)
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })

  it("refuses instead of launching when a safe-mode read-only host command becomes non-read-only before execute", async () => {
    const base = await realpath(await mkdtemp(path.join(tmpdir(), "arden-safe-rescan-")))
    const cwd = path.join(base, "work")
    const dataDir = path.join(base, "data")
    await Promise.all([mkdir(cwd), mkdir(dataDir)])
    await writeFile(path.join(cwd, "a.txt"), "hello\n", "utf8")

    let startedTerminals = 0
    const terminals = partialService<TerminalStore>("TerminalStore", {
      subscribe: () => () => undefined,
      start: () => {
        startedTerminals += 1
        throw new Error("should not start terminal")
      }
    })
    let headerLoads = 0
    const sessions = partialService<SessionQueries["Service"]>("SessionQueries", {
      loadHeaderSnapshot: () =>
        Effect.promise(async () => {
          headerLoads += 1
          if (headerLoads === 3) await writeFile(path.join(cwd, "-o"), "", "utf8")
          return null
        })
    })
    try {
      const { execCommand } = await buildShellTools({ dataDir, sessions, terminals })
      let reviewed = 0
      const toolset = createToolset([execCommand], {
        toJsonSchema: () => ({ type: "object" }),
        approvalGate: makeApprovalGate({
          review: async () => {
            reviewed += 1
            return { verdict: "allow", reason: "unexpected" }
          },
          policy: gatePolicy("safe")
        })
      })(serverRunContext({ approvalMode: "safe" }))

      await expect(
        toolset.execute({
          toolCallId: "call-safe-1",
          name: "exec_command",
          args: { cmd: "sort *.txt", workdir: cwd, access: "host" },
          signal: new AbortController().signal,
          messages: []
        })
      ).rejects.toMatchObject({
        preview: "Approval required",
        message: expect.stringContaining("now needs approval")
      })
      expect(reviewed).toBe(0)
      expect(startedTerminals).toBe(0)
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })

  it("refuses instead of launching when a read-only mode command becomes non-read-only before execute", async () => {
    const base = await realpath(await mkdtemp(path.join(tmpdir(), "arden-readonly-rescan-")))
    const cwd = path.join(base, "work")
    const dataDir = path.join(base, "data")
    await Promise.all([mkdir(cwd), mkdir(dataDir)])
    await writeFile(path.join(cwd, "a.txt"), "hello\n", "utf8")

    let startedTerminals = 0
    const terminals = partialService<TerminalStore>("TerminalStore", {
      subscribe: () => () => undefined,
      start: () => {
        startedTerminals += 1
        throw new Error("should not start terminal")
      }
    })
    let headerLoads = 0
    const sessions = partialService<SessionQueries["Service"]>("SessionQueries", {
      loadHeaderSnapshot: () =>
        Effect.promise(async () => {
          headerLoads += 1
          if (headerLoads === 3) await writeFile(path.join(cwd, "-o"), "", "utf8")
          return null
        })
    })
    try {
      const { execCommand } = await buildShellTools({ dataDir, sessions, terminals })
      const toolset = createToolset([execCommand], {
        toJsonSchema: () => ({ type: "object" }),
        approvalGate: makeApprovalGate({
          review: async () => ({ verdict: "allow", reason: "unexpected" }),
          policy: gatePolicy("read_only")
        })
      })(serverRunContext({ approvalMode: "read_only" }))

      await expect(
        toolset.execute({
          toolCallId: "call-ro-1",
          name: "exec_command",
          args: { cmd: "sort *.txt", workdir: cwd, access: "host" },
          signal: new AbortController().signal,
          messages: []
        })
      ).rejects.toMatchObject({
        message: expect.stringContaining("read-only")
      })
      expect(startedTerminals).toBe(0)
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })
})

describe("write_stdin cancellation during async validation", () => {
  it("does not write to the terminal if ctx.signal aborts while validation is pending", async () => {
    const base = await realpath(await mkdtemp(path.join(tmpdir(), "arden-stdin-cancel-")))
    const cwd = path.join(base, "work")
    const protectedDir = path.join(base, "protected")
    const dataDir = path.join(base, "data")
    await Promise.all([mkdir(cwd), mkdir(protectedDir), mkdir(dataDir)])

    const terminal: TerminalInfo = {
      id: 1,
      sessionId: "session-fixture",
      runId: "run-fixture",
      toolCallId: "exec-1",
      command: "bash",
      cwd,
      access: "host",
      approvalMode: "allow",
      pid: 1234,
      input: "pipe",
      startedAt: Date.now(),
      phase: "detached",
      exit: undefined,
      endedAt: undefined
    }
    let writeCalls = 0
    const terminals = partialService<TerminalStore>("TerminalStore", {
      subscribe: () => () => undefined,
      get: (id) => (id === 1 ? terminal : undefined),
      write: () => {
        writeCalls += 1
        return "sent"
      }
    })
    const neverReadRule: PermissionRule = {
      id: "never-read-protected",
      subject: { kind: "path", path: protectedDir, access: "read" },
      list: { kind: "global" },
      decision: "never",
      source: { kind: "settings", runId: null },
      createdAt: null,
      fromRuleId: null
    }
    const rules = partialService<PermissionRules["Service"]>("PermissionRules", {
      inLists: () => Effect.succeed([neverReadRule])
    })
    const controller = new AbortController()
    const sessions = partialService<SessionQueries["Service"]>("SessionQueries", {
      loadHeaderSnapshot: () =>
        Effect.sync(() => {
          queueMicrotask(() => controller.abort(new Error("cancelled during validation")))
          return null
        })
    })
    try {
      const { writeStdin } = await buildShellTools({ dataDir, rules, sessions, terminals })
      const toolset = createToolset([writeStdin], {
        toJsonSchema: () => ({ type: "object" })
      })(serverRunContext({ approvalMode: "allow" }))

      await expect(
        toolset.execute({
          toolCallId: "call-stdin-1",
          name: "write_stdin",
          args: { session_id: 1, chars: "echo hello\n" },
          signal: controller.signal,
          messages: []
        })
      ).rejects.toThrow("cancelled during validation")
      expect(writeCalls).toBe(0)
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })
})
