import { describe, expect, it } from "vitest"
import {
  deriveAuthority,
  unrecordedAuthority,
  type AdmissionFacts,
  type ExecutionOwner,
  type RunAuthority
} from "../src/execution/authority.js"
import {
  handedAuthority,
  narrow,
  widerAxes,
  type AgentRequest
} from "../src/execution/delegation.js"
import type { RunPolicy } from "../src/execution/policy.js"
import type { RunContext } from "../src/persistence/runs/stored-context.js"

const policy = (overrides: Partial<RunPolicy> = {}): RunPolicy => ({
  authority_session_id: "chat-1",
  budget_id: "budget",
  budget_generation: 0,
  execution: { mode: "inline", observe: false },
  capabilities: ["all"],
  auto_approve: false,
  google_accounts: null,
  space: null,
  ...overrides
})

const space = (spaceId: string): NonNullable<RunPolicy["space"]> => ({
  space_id: spaceId,
  generation: 1,
  inference: { enabled: false }
})

const personTurn = (sessionId: string): RunContext => ({
  origin: { kind: "chat", session_id: sessionId, turn_id: "turn-1" },
  task: null
})

const automation = (
  id: string,
  purpose: "system" | "task_execution",
  overrides: { readonly handler?: string; readonly owner_space_id?: string } = {}
): ExecutionOwner => {
  switch (purpose) {
    case "system":
      return { kind: "automation", key: id, purpose, handler: overrides.handler ?? null }
    case "task_execution":
      return { kind: "task", key: id, spaceId: overrides.owner_space_id ?? null }
  }
}

const facts = (overrides: Partial<AdmissionFacts>): AdmissionFacts => ({
  sessionId: "chat-1",
  context: personTurn("chat-1"),
  policy: policy(),
  originOwner: null,
  chatOwner: null,
  ...overrides
})

const request = (overrides: Partial<AgentRequest> = {}): AgentRequest => ({
  mode: "research",
  sessionId: "agent-chat",
  parentRunId: "parent-run",
  workspaceRoot: null,
  taskItemId: null,
  ...overrides
})

const narrowed = (parent: RunAuthority, overrides: Partial<AgentRequest> = {}): RunAuthority => {
  const result = narrow(parent, request(overrides))
  if (result.kind !== "narrowed") throw new Error(`expected a delegate, got ${result.reason}`)
  return result.authority
}

describe("memory authority lattice", () => {
  const memoryCapture = deriveAuthority(
    facts({
      sessionId: "capture-chat",
      context: {
        origin: { kind: "automation", automation_id: "builtin-capture", occurrence_id: "o1" },
        task: null
      },
      policy: policy({ authority_session_id: "capture-chat" }),
      originOwner: automation("builtin-capture", "system", { handler: "memory_capture" }),
      chatOwner: automation("builtin-capture", "system", { handler: "memory_capture" })
    })
  )
  const person = deriveAuthority(facts({}))
  const spaceA = deriveAuthority(
    facts({
      sessionId: "task-chat-a",
      context: {
        origin: { kind: "task", item_id: "task-1", occurrence_id: "o1" },
        task: { item_id: "task-1", generation: 1 }
      },
      policy: policy({ space: space("space-a"), execution: { mode: "worker", observe: false } }),
      chatOwner: automation("tasks-a", "task_execution", { owner_space_id: "space-a" })
    })
  )
  const spaceB = deriveAuthority(
    facts({
      sessionId: "task-chat-b",
      context: {
        origin: { kind: "task", item_id: "task-2", occurrence_id: "o1" },
        task: { item_id: "task-2", generation: 1 }
      },
      policy: policy({ space: space("space-b"), execution: { mode: "worker", observe: false } }),
      chatOwner: automation("tasks-b", "task_execution", { owner_space_id: "space-b" })
    })
  )
  const none = unrecordedAuthority("unrecorded-chat")

  const authorities = [
    { name: "Global", authority: person },
    { name: "Capture", authority: memoryCapture },
    { name: "Space(a)", authority: spaceA },
    { name: "Space(b)", authority: spaceB },
    { name: "None", authority: none }
  ] as const

  it("never widens Capture to Global or Space when handing authority or checking widerAxes", () => {
    const handed = handedAuthority(memoryCapture, person, request({ sessionId: "chat-1" }))
    expect(handed.memory).toEqual({ _tag: "Capture" })
    expect(widerAxes(handed, memoryCapture)).toEqual([])

    const reverseHanded = handedAuthority(
      person,
      memoryCapture,
      request({ sessionId: "capture-chat" })
    )
    expect(reverseHanded.memory).toEqual({ _tag: "Capture" })
    expect(widerAxes(reverseHanded, person)).toEqual([])

    const captureDelegate = narrowed(memoryCapture)
    expect(widerAxes({ ...captureDelegate, memory: { _tag: "Global" } }, memoryCapture)).toEqual([
      "memory"
    ])
    expect(
      widerAxes(
        { ...captureDelegate, memory: { _tag: "Space", space_id: "space-a" } },
        memoryCapture
      )
    ).toEqual(["memory"])
    expect(widerAxes({ ...captureDelegate, memory: { _tag: "Capture" } }, memoryCapture)).toEqual(
      []
    )
    expect(widerAxes({ ...captureDelegate, memory: { _tag: "None" } }, memoryCapture)).toEqual([])
  })

  it("satisfies the bounded meet-semilattice across every pair of memory authorities", () => {
    const expectedMeet = {
      "Global/Global": { _tag: "Global" },
      "Global/Capture": { _tag: "Capture" },
      "Global/Space(a)": { _tag: "Space", space_id: "space-a" },
      "Global/Space(b)": { _tag: "Space", space_id: "space-b" },
      "Global/None": { _tag: "None" },
      "Capture/Global": { _tag: "Capture" },
      "Capture/Capture": { _tag: "Capture" },
      "Capture/Space(a)": { _tag: "None" },
      "Capture/Space(b)": { _tag: "None" },
      "Capture/None": { _tag: "None" },
      "Space(a)/Global": { _tag: "Space", space_id: "space-a" },
      "Space(a)/Capture": { _tag: "None" },
      "Space(a)/Space(a)": { _tag: "Space", space_id: "space-a" },
      "Space(a)/Space(b)": { _tag: "None" },
      "Space(a)/None": { _tag: "None" },
      "Space(b)/Global": { _tag: "Space", space_id: "space-b" },
      "Space(b)/Capture": { _tag: "None" },
      "Space(b)/Space(a)": { _tag: "None" },
      "Space(b)/Space(b)": { _tag: "Space", space_id: "space-b" },
      "Space(b)/None": { _tag: "None" },
      "None/Global": { _tag: "None" },
      "None/Capture": { _tag: "None" },
      "None/Space(a)": { _tag: "None" },
      "None/Space(b)": { _tag: "None" },
      "None/None": { _tag: "None" }
    } as const

    const expectedWithin = {
      "Global/Global": true,
      "Global/Capture": false,
      "Global/Space(a)": false,
      "Global/Space(b)": false,
      "Global/None": false,
      "Capture/Global": true,
      "Capture/Capture": true,
      "Capture/Space(a)": false,
      "Capture/Space(b)": false,
      "Capture/None": false,
      "Space(a)/Global": true,
      "Space(a)/Capture": false,
      "Space(a)/Space(a)": true,
      "Space(a)/Space(b)": false,
      "Space(a)/None": false,
      "Space(b)/Global": true,
      "Space(b)/Capture": false,
      "Space(b)/Space(a)": false,
      "Space(b)/Space(b)": true,
      "Space(b)/None": false,
      "None/Global": true,
      "None/Capture": true,
      "None/Space(a)": true,
      "None/Space(b)": true,
      "None/None": true
    } as const

    const actualMeet: Record<string, RunAuthority["memory"]> = {}
    const actualWithin: Record<string, boolean> = {}
    for (const left of authorities) {
      for (const right of authorities) {
        const key = `${left.name}/${right.name}`
        const handed = handedAuthority(left.authority, right.authority, request())
        actualMeet[key] = handed.memory
        const delegate = narrowed(right.authority)
        actualWithin[key] = !widerAxes(
          { ...delegate, memory: left.authority.memory },
          right.authority
        ).includes("memory")
      }
    }

    expect(actualMeet).toEqual(expectedMeet)
    expect(actualWithin).toEqual(expectedWithin)
  })
})
