import { NO_PATH_RULES } from "./fixtures/local-policy.js"
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"

import { bubblewrapFailure, type CommandSandbox } from "../src/runtime/command-sandbox.js"
import {
  sandboxUnavailableMessage,
  shellInvocation,
  shellRuntime
} from "../src/tools/shell-invocation.js"
import { runCommandUntil } from "../src/tools/shell-run.js"
import type { LiveProcess } from "../src/terminals/live-process.js"
import { sandboxRule, type LocalPathPolicy } from "../src/storage/local-paths.js"

const root = tmpdir()
const policies: Record<"host_approved" | "approved_local" | "code_agent", LocalPathPolicy> = {
  host_approved: {
    cwd: root,
    readRoots: null,
    writeRoot: null,
    stateRoot: "/nonexistent/arden-state",
    sandbox: "host_approved",
    pathRules: NO_PATH_RULES
  },
  approved_local: {
    cwd: root,
    readRoots: [root],
    writeRoot: root,
    stateRoot: "/home/me/.arden",
    sandbox: "approved_local",
    pathRules: NO_PATH_RULES
  },
  code_agent: {
    cwd: root,
    readRoots: [root],
    writeRoot: root,
    stateRoot: "/home/me/.arden",
    sandbox: "code_agent",
    pathRules: NO_PATH_RULES
  }
}

const linux = (commandSandbox: CommandSandbox) =>
  shellRuntime({
    environment: { PATH: "/usr/bin:/bin" },
    loginPath: undefined,
    homeDirectory: "/home/me",
    temporaryDirectory: root,
    platform: "linux",
    commandSandbox
  })

const backend = async (kind: keyof typeof policies, status: CommandSandbox): Promise<string> => {
  try {
    return (await shellInvocation("echo hi", root, policies[kind], linux(status))).executable
  } catch (cause) {
    return cause instanceof Error ? `refused: ${cause.message}` : "refused"
  }
}

describe("Linux command backend", () => {
  it("runs host access with no sandbox, and a sandboxed kind under bubblewrap or not at all", async () => {
    const statuses = ["ready", "missing", "no_namespaces", "failed"] as const
    const table = Object.fromEntries(
      await Promise.all(
        (["host_approved", "approved_local", "code_agent"] as const).map(async (kind) => [
          kind,
          Object.fromEntries(
            await Promise.all(statuses.map(async (status) => [status, await backend(kind, status)]))
          )
        ])
      )
    )
    expect(table).toEqual({
      host_approved: {
        ready: "/bin/bash",
        missing: "/bin/bash",
        no_namespaces: "/bin/bash",
        failed: "/bin/bash"
      },
      approved_local: {
        ready: "/usr/bin/bwrap",
        missing: `refused: ${sandboxUnavailableMessage("missing")}`,
        no_namespaces: `refused: ${sandboxUnavailableMessage("no_namespaces")}`,
        failed: `refused: ${sandboxUnavailableMessage("failed")}`
      },
      code_agent: {
        ready: "/usr/bin/bwrap",
        missing: `refused: ${sandboxUnavailableMessage("missing")}`,
        no_namespaces: `refused: ${sandboxUnavailableMessage("no_namespaces")}`,
        failed: `refused: ${sandboxUnavailableMessage("failed")}`
      }
    })
  })
})

describe("Linux sandbox rule", () => {
  it("reads the disk, hides secret folders, writes the root and temp, and opens the network only when approved", async () => {
    const home = await realpath(await mkdtemp(path.join(tmpdir(), "arden-bwrap-home-")))
    const workspace = path.join(home, "project")
    const tools = path.join(home, ".local", "bin")
    await Promise.all([
      mkdir(path.join(home, ".ssh"), { recursive: true }),
      mkdir(workspace, { recursive: true }),
      mkdir(tools, { recursive: true })
    ])
    const policy: LocalPathPolicy = {
      ...policies.code_agent,
      cwd: workspace,
      readRoots: [workspace],
      writeRoot: workspace
    }
    const runtime = shellRuntime({
      environment: { PATH: "/usr/bin:/bin" },
      loginPath: undefined,
      homeDirectory: home,
      temporaryDirectory: root,
      platform: "linux",
      commandSandbox: "ready"
    })
    const args = async (network: boolean) =>
      (await shellInvocation("lab run", workspace, { ...policy, network }, runtime)).args.join(" ")
    try {
      const sandboxed = await args(false)
      expect(sandboxed).toContain("--ro-bind / /")
      expect(sandboxed).toContain(`--tmpfs ${path.join(home, ".ssh")}`)
      expect(sandboxed).toContain(`--bind-try ${workspace} ${workspace}`)
      expect(sandboxed).not.toContain(tools)
      expect(sandboxed).toContain("--unshare-net")
      expect(await args(true)).not.toContain("--unshare-net")
      expect((await shellInvocation("lab run", workspace, policy, runtime)).env["HOME"]).toBe(home)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})

describe("Linux sandbox with HOME as its root", () => {
  it("masks secrets after binding the root, so the root cannot reopen them", async () => {
    const home = await realpath(await mkdtemp(path.join(tmpdir(), "arden-bwrap-root-")))
    await mkdir(path.join(home, ".ssh"))
    await writeFile(path.join(home, ".zshrc"), "", "utf8")
    const policy: LocalPathPolicy = {
      ...policies.approved_local,
      cwd: home,
      readRoots: [home],
      writeRoot: home
    }
    const runtime = shellRuntime({
      environment: { PATH: "/usr/bin:/bin" },
      loginPath: undefined,
      homeDirectory: home,
      temporaryDirectory: root,
      platform: "linux",
      commandSandbox: "ready"
    })
    try {
      const args = (await shellInvocation("true", home, policy, runtime)).args
      const position = (flag: string, target: string) =>
        args.findIndex((arg, index) => arg === flag && args[index + 1] === target)
      expect(position("--tmpfs", path.join(home, ".ssh"))).toBeGreaterThan(
        position("--bind-try", home)
      )
      expect(position("--ro-bind-try", home)).toBe(-1)
      expect(position("--ro-bind", path.join(home, ".zshrc"))).toBeGreaterThan(
        position("--bind-try", home)
      )
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})

describe("bubblewrap failure", () => {
  it("never mistakes a command's own stderr for bubblewrap's", () => {
    expect(bubblewrapFailure("mkdir: cannot create directory: Operation not permitted")).toBe(
      undefined
    )
    expect(bubblewrapFailure("bwrap: Creating new namespace failed: Operation not permitted")).toBe(
      "no_namespaces"
    )
  })
})

const exitingProcess = (stderr: string, code: number): LiveProcess => ({
  pid: 1,
  input: "closed",
  onData: (listener) => {
    queueMicrotask(() => listener("stderr", Buffer.from(stderr)))
    return () => {}
  },
  onExit: (listener) => {
    setTimeout(() => listener({ kind: "code", code }), 0)
    return () => {}
  },
  onSpawnError: () => () => {},
  exit: () => undefined,
  write: () => false,
  interrupt: () => {},
  kill: () => {}
})

describe("bubblewrap failure at run time", () => {
  it("names the cause instead of reporting bubblewrap's exit code", async () => {
    await expect(
      runCommandUntil("echo hi", root, new AbortController().signal, policies.approved_local, {
        yieldMs: 60_000,
        ...linux("ready"),
        spawn: () => exitingProcess("bwrap: setting up uid map: Permission denied\n", 1)
      })
    ).rejects.toMatchObject({
      message: sandboxUnavailableMessage("no_namespaces"),
      preview: "Sandbox unavailable"
    })
  })

  it("leaves a sandboxed command's own failure as it is", async () => {
    await expect(
      runCommandUntil("false", root, new AbortController().signal, policies.approved_local, {
        yieldMs: 60_000,
        ...linux("ready"),
        spawn: () => exitingProcess("touch: Operation not permitted\n", 1)
      })
    ).rejects.toMatchObject({ preview: "Exit 1" })
  })

  it("does not spawn a child process if aborted while shellInvocation is awaiting", async () => {
    const controller = new AbortController()
    let spawnCalls = 0
    const pending = runCommandUntil("echo hi", root, controller.signal, policies.approved_local, {
      yieldMs: 60_000,
      ...linux("ready"),
      spawn: () => {
        spawnCalls += 1
        return exitingProcess("", 0)
      }
    })
    queueMicrotask(() => controller.abort())
    await expect(pending).rejects.toMatchObject({ preview: "Command cancelled" })
    expect(spawnCalls).toBe(0)
  })
})

describe("Linux bwrap argument ordering under bounded-parallel async stat", () => {
  it("preserves exact ordered hidden, socket, write-protected, and reopened args across concurrent calls", async () => {
    const home = await realpath(await mkdtemp(path.join(tmpdir(), "arden-bwrap-order-")))
    const workspace = path.join(home, "project")
    const state = path.join(home, ".arden")
    const skills = path.join(state, "skills")
    const neverRead = path.join(workspace, "private")
    const neverChange = path.join(workspace, "frozen")
    const sshSock = path.join(home, "agent.sock")
    await Promise.all([
      mkdir(path.join(home, ".ssh"), { recursive: true }),
      mkdir(path.join(home, ".aws"), { recursive: true }),
      mkdir(path.join(home, ".gnupg"), { recursive: true }),
      mkdir(path.join(home, ".docker", "run"), { recursive: true }),
      mkdir(path.join(home, ".1password"), { recursive: true }),
      mkdir(skills, { recursive: true }),
      mkdir(path.join(workspace, ".git"), { recursive: true }),
      mkdir(path.join(workspace, ".agents"), { recursive: true }),
      mkdir(path.join(workspace, ".codex"), { recursive: true }),
      mkdir(neverRead, { recursive: true }),
      mkdir(neverChange, { recursive: true })
    ])
    await Promise.all([
      writeFile(path.join(home, ".netrc"), "", "utf8"),
      writeFile(path.join(home, ".npmrc"), "", "utf8"),
      writeFile(path.join(home, ".zshrc"), "", "utf8"),
      writeFile(path.join(home, ".bashrc"), "", "utf8"),
      writeFile(path.join(home, ".profile"), "", "utf8"),
      writeFile(sshSock, "", "utf8")
    ])
    const policy: LocalPathPolicy = {
      cwd: workspace,
      readRoots: [workspace],
      readOnlyRoots: [skills],
      writeRoot: workspace,
      stateRoot: state,
      sandbox: "code_agent",
      pathRules: {
        own: undefined,
        rules: [
          {
            id: "never-read",
            subject: { kind: "path", path: neverRead, access: "read" },
            list: { kind: "global" },
            decision: "never",
            source: { kind: "settings", runId: null },
            createdAt: null,
            fromRuleId: null
          },
          {
            id: "never-change",
            subject: { kind: "path", path: neverChange, access: "change" },
            list: { kind: "global" },
            decision: "never",
            source: { kind: "settings", runId: null },
            createdAt: null,
            fromRuleId: null
          }
        ]
      }
    }
    const runtime = shellRuntime({
      environment: { PATH: "/usr/bin:/bin", SSH_AUTH_SOCK: sshSock },
      loginPath: undefined,
      homeDirectory: home,
      temporaryDirectory: root,
      platform: "linux",
      commandSandbox: "ready"
    })
    try {
      const rule = await sandboxRule(policy, home, "linux")
      expect(rule).toBeDefined()
      if (rule === undefined) return
      const invocations = await Promise.all(
        Array.from({ length: 8 }, () => shellInvocation("echo ok", workspace, policy, runtime))
      )
      const [first, ...rest] = invocations
      expect(first).toBeDefined()
      for (const other of rest) expect(other.args).toEqual(first?.args)
      const args = first?.args ?? []
      const sequentialExisting = async (
        targets: ReadonlyArray<string>
      ): Promise<ReadonlyArray<{ readonly path: string; readonly directory: boolean }>> => {
        const found: Array<{ readonly path: string; readonly directory: boolean }> = []
        for (const target of targets) {
          try {
            found.push({ path: target, directory: (await stat(target)).isDirectory() })
          } catch {}
        }
        return found
      }
      const expectedRuleHidden = await sequentialExisting(rule.hidden)
      const expectedWriteProtected = (await sequentialExisting(rule.writeProtected)).map(
        (entry) => entry.path
      )
      const chdirAt = args.indexOf("--chdir")
      const devAt = args.indexOf("--dev")
      expect(devAt).toBeGreaterThan(-1)
      expect(chdirAt).toBeGreaterThan(devAt)
      const mountTokens = args.slice(devAt + 2, chdirAt)
      const bindTry: string[] = []
      const hiddenMounts: Array<{ readonly flag: string; readonly path: string }> = []
      const roBinds: string[] = []
      const roBindTry: string[] = []
      const sectionOrder: string[] = []
      for (let i = 0; i < mountTokens.length;) {
        const flag = mountTokens[i]
        if (flag === "--bind-try") {
          bindTry.push(mountTokens[i + 1] ?? "")
          sectionOrder.push("bind-try")
          i += 3
        } else if (flag === "--tmpfs") {
          hiddenMounts.push({ flag: "--tmpfs", path: mountTokens[i + 1] ?? "" })
          sectionOrder.push("hidden")
          i += 2
        } else if (flag === "--ro-bind" && mountTokens[i + 1] === "/dev/null") {
          hiddenMounts.push({ flag: "--ro-bind /dev/null", path: mountTokens[i + 2] ?? "" })
          sectionOrder.push("hidden")
          i += 3
        } else if (flag === "--ro-bind") {
          roBinds.push(mountTokens[i + 1] ?? "")
          sectionOrder.push("ro-bind")
          i += 3
        } else if (flag === "--ro-bind-try") {
          roBindTry.push(mountTokens[i + 1] ?? "")
          sectionOrder.push("ro-bind-try")
          i += 3
        } else {
          throw new Error(`unexpected mount flag: ${flag}`)
        }
      }
      const uniqueOrder = sectionOrder.filter(
        (section, index) => index === 0 || sectionOrder[index - 1] !== section
      )
      expect(uniqueOrder).toEqual(["bind-try", "hidden", "ro-bind", "ro-bind-try"])
      expect(bindTry).toEqual([workspace, await realpath(root), await realpath("/tmp")])
      const expectedRuleHiddenMounts = expectedRuleHidden.map((entry) => ({
        flag: entry.directory ? "--tmpfs" : "--ro-bind /dev/null",
        path: entry.path
      }))
      expect(hiddenMounts.slice(0, expectedRuleHiddenMounts.length)).toEqual(
        expectedRuleHiddenMounts
      )
      const socketMounts = hiddenMounts.slice(expectedRuleHiddenMounts.length)
      const homeSocketMounts = socketMounts.filter((entry) =>
        entry.path.startsWith(`${home}${path.sep}`)
      )
      expect(homeSocketMounts).toEqual([
        { flag: "--tmpfs", path: path.join(home, ".docker", "run") },
        { flag: "--tmpfs", path: path.join(home, ".1password") },
        { flag: "--ro-bind /dev/null", path: sshSock }
      ])
      expect(roBinds).toEqual(expectedWriteProtected)
      expect(roBindTry).toEqual(rule.reopened)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})
