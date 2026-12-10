import { createToolset } from "@arden-hq/loop"
import { Effect } from "effect"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"

import { ConversationArtifacts } from "../src/artifacts/conversation.js"
import { ServerConfig } from "../src/config/service.js"
import { VaultKeys, type VaultKeysService } from "../src/credentials/vault-keys.js"
import { PermissionRules, type PermissionRule } from "../src/persistence/permissions/rules.js"
import { RunQueries } from "../src/persistence/runs/queries.js"
import { SessionQueries } from "../src/persistence/sessions/queries.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { dataRootLayer } from "../src/runtime/data-root.js"
import { TerminalSessions } from "../src/terminals/service.js"
import type { TerminalInfo, TerminalStore } from "../src/terminals/store.js"
import { makeApprovalGate } from "../src/tools/approval-gate.js"
import { shellTools } from "../src/tools/exec-command.js"
import { localRunAuthority, NO_RULES } from "./fixtures/local-policy.js"
import { gatePolicy, partialService, serverRunContext } from "./kit.js"

const buildShellTools = async (input: {
  readonly dataDir: string
  readonly rules?: PermissionRules["Service"]
  readonly sessions?: SessionQueries["Service"]
  readonly runs?: RunQueries["Service"]
  readonly terminals: TerminalStore
}) => {
  const vault: VaultKeysService = {
    granted: () => [],
    environment: async () => undefined
  } as unknown as VaultKeysService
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
          (localRunAuthority([
            { sessionId: "session-fixture", runId: "run-fixture", spaceId: null }
          ]) as unknown as RunQueries["Service"])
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
      Effect.provideService(TerminalSessions, input.terminals),
      Effect.provideService(ServerConfig, {
        commandSandbox: true
      } as unknown as ServerConfig["Service"])
    )
  )
  const [execCommand, writeStdin] = tools
  if (execCommand === undefined || writeStdin === undefined)
    throw new Error("Expected exec_command and write_stdin tools")
  return { execCommand, writeStdin }
}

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
