import { spawn, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import { afterEach, describe, expect, it } from "vitest"
import type { DetachedCommand } from "../src/persistence/terminals/store.js"
import { ORPHAN_STOP, processStart, stopOrphan } from "../src/terminals/orphan.js"

const children: Array<ChildProcess> = []

afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL")
})

const orphan = async (): Promise<{ readonly child: ChildProcess; readonly pid: number }> => {
  const child = spawn("/bin/sleep", ["30"], { detached: true, stdio: "ignore" })
  children.push(child)
  await once(child, "spawn")
  if (child.pid === undefined) throw new Error("sleep did not start")
  return { child, pid: child.pid }
}

const command = (pid: number, processStart: string | undefined): DetachedCommand => ({
  sessionId: "session",
  clientId: "client",
  toolCallId: "exec",
  terminalId: 1,
  pid,
  processStart,
  command: "sleep 30",
  approvalMode: "allow",
  startedAt: Date.now()
})

describe.skipIf(process.platform === "win32")("orphaned detached commands", () => {
  it("kills a recorded process group and confirms it ended", async () => {
    const { child, pid } = await orphan()
    const started = await processStart(pid)
    expect(started).toEqual(expect.any(String))
    const exited = once(child, "exit")
    expect(await stopOrphan(command(pid, started))).toBe(ORPHAN_STOP.confirmedDead)
    expect(await exited).toEqual([null, "SIGKILL"])
    expect(await processStart(pid)).toBeUndefined()
  })

  it("reports a process it cannot inspect as unresolved and leaves it running", async () => {
    const { child, pid } = await orphan()
    const started = await processStart(pid)
    expect(await stopOrphan(command(pid, started), { ps: "/nonexistent/ps" })).toBe(
      ORPHAN_STOP.unresolved
    )
    expect({ exitCode: child.exitCode, signal: child.signalCode }).toEqual({
      exitCode: null,
      signal: null
    })
    expect(await processStart(pid)).toBe(started)
  })

  it("leaves a live group with a reused process ID unresolved", async () => {
    const { child, pid } = await orphan()
    expect(await stopOrphan(command(pid, "Mon Jan  1 00:00:00 2001"))).toBe(ORPHAN_STOP.unresolved)
    expect({ exitCode: child.exitCode, signal: child.signalCode }).toEqual({
      exitCode: null,
      signal: null
    })
  })

  it("leaves a leaderless process group unresolved while a descendant is alive", async () => {
    const child = spawn("/bin/sh", ["-c", "sleep 30 &"], { detached: true, stdio: "ignore" })
    const pid = child.pid
    if (pid === undefined) throw new Error("shell did not start")
    await once(child, "exit")
    try {
      expect(process.kill(-pid, 0)).toBe(true)
      expect(await processStart(pid)).toBeUndefined()
      expect(await stopOrphan(command(pid, undefined))).toBe(ORPHAN_STOP.unresolved)
      expect(process.kill(-pid, 0)).toBe(true)
    } finally {
      process.kill(-pid, "SIGKILL")
    }
  })

  it("reports a command without a process ID as unresolved", async () => {
    expect(await stopOrphan({ ...command(1, undefined), pid: undefined })).toBe(
      ORPHAN_STOP.unresolved
    )
  })
})
