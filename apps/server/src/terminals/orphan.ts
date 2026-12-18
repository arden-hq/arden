import { isProcessGroupGone, onWindows, signalProcessGroup } from "@arden-hq/std/process"
import { sleep } from "@arden-hq/std/sleep"
import { execFile } from "node:child_process"

import type { DetachedCommand } from "../persistence/terminals/store.js"
import { currentMillis } from "../runtime/clock.js"

export const ORPHAN_STOP = { confirmedDead: "confirmed_dead", unresolved: "unresolved" } as const
export type OrphanStop = (typeof ORPHAN_STOP)[keyof typeof ORPHAN_STOP]

const PS = "/bin/ps"
const PS_TIMEOUT_MS = 500
const POLL_MS = 25
const SETTLE_MS = 1_000
const START_TOLERANCE_MS = 2_000

const IDENTITY = { same: "same", other: "other", unknown: "unknown" } as const
type Identity = (typeof IDENTITY)[keyof typeof IDENTITY]

type ProcessStatus =
  | { readonly kind: "absent" }
  | { readonly kind: "unknown" }
  | { readonly kind: "present"; readonly text: string }

type GroupLeader =
  | { readonly kind: "gone" }
  | { readonly kind: "unknown" }
  | { readonly kind: "running"; readonly started: string }

export const processStart = async (
  pid: number | undefined,
  { ps = PS }: { readonly ps?: string } = {}
): Promise<string | undefined> => {
  if (pid === undefined || onWindows) return undefined
  const leader = await groupLeader(ps, pid)
  return leader.kind === "running" ? leader.started : undefined
}

export const stopOrphan = async (
  command: DetachedCommand,
  { ps = PS, settleMs = SETTLE_MS }: { readonly ps?: string; readonly settleMs?: number } = {}
): Promise<OrphanStop> => {
  const pid = command.pid
  if (pid === undefined || onWindows) return ORPHAN_STOP.unresolved
  const leader = await groupLeader(ps, pid)
  if (leader.kind === "gone") return confirmGroupGone(pid)
  if (leader.kind === "unknown") return ORPHAN_STOP.unresolved
  const identity = await commandIdentity(ps, { ...command, pid }, leader.started)
  if (identity !== IDENTITY.same)
    return identity === IDENTITY.other ? confirmGroupGone(pid) : ORPHAN_STOP.unresolved
  signalProcessGroup(pid, "SIGKILL")
  return awaitGone(pid, currentMillis() + settleMs)
}

const confirmGroupGone = (pid: number): OrphanStop =>
  isProcessGroupGone(pid) ? ORPHAN_STOP.confirmedDead : ORPHAN_STOP.unresolved

const awaitGone = async (pid: number, deadline: number): Promise<OrphanStop> => {
  const state = confirmGroupGone(pid)
  if (state === ORPHAN_STOP.confirmedDead || currentMillis() >= deadline) return state
  await sleep(POLL_MS)
  return awaitGone(pid, deadline)
}

const commandIdentity = async (
  ps: string,
  command: DetachedCommand & { readonly pid: number },
  started: string
): Promise<Identity> => {
  if (command.processStart !== undefined)
    return command.processStart === started ? IDENTITY.same : IDENTITY.other
  if (Math.abs(Date.parse(started) - command.startedAt) > START_TOLERANCE_MS) return IDENTITY.other
  const status = await processStatus(ps, command.pid, "command=")
  if (status.kind !== "present") return status.kind === "absent" ? IDENTITY.other : IDENTITY.unknown
  return status.text.includes(command.command.slice(0, 80)) ? IDENTITY.same : IDENTITY.other
}

const groupLeader = async (ps: string, pid: number): Promise<GroupLeader> => {
  const status = await processStatus(ps, pid, "pgid=,lstart=")
  if (status.kind !== "present") return status.kind === "absent" ? { kind: "gone" } : status
  const [group, ...started] = status.text.split(/\s+/u)
  return group === String(pid) && started.length > 0
    ? { kind: "running", started: started.join(" ") }
    : { kind: "gone" }
}

const processStatus = (ps: string, pid: number, fields: string): Promise<ProcessStatus> =>
  new Promise((resolve) => {
    execFile(
      ps,
      ["-ww", "-o", fields, "-p", String(pid)],
      { encoding: "utf8", timeout: PS_TIMEOUT_MS },
      (error, stdout) => {
        const text = stdout.trim()
        if (text.length > 0)
          return resolve(error === null ? { kind: "present", text } : { kind: "unknown" })
        return resolve(
          error === null || error.code === 1 ? { kind: "absent" } : { kind: "unknown" }
        )
      }
    )
  })
