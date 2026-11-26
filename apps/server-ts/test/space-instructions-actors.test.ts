import { byteLength } from "@arden-hq/std/text"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { expect, it } from "vitest"
import { CliTools } from "../src/cli-tools/service.js"
import { runtimeUpdate } from "../src/context/runtime-update.js"
import { SESSION_ORIGIN_SOURCE, type SessionOrigin } from "../src/context/session-origin.js"
import { SPACE_INSTRUCTIONS_MAX_BYTES } from "../src/context/space-render.js"
import { composeTurnContext, type TurnContextServices } from "../src/context/turn-context.js"
import { ACTOR, type Actor, type RunAuthority } from "../src/execution/authority.js"
import type { Memory, MemoryTurn } from "../src/memory/service.js"
import { AnswerBlockStore } from "../src/persistence/answer-blocks/store.js"
import {
  SPACE_JOB_PROMPT,
  TASK_SPEAKS_IN,
  type SpaceReviewSnapshot,
  type TaskWorkerSnapshot
} from "../src/persistence/automations/job-prompt.js"
import { AutomationId } from "../src/persistence/automations/model.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { FocusChoiceStore } from "../src/persistence/focus-choices/store.js"
import { JOB_PURPOSE, type JobPurpose } from "../src/persistence/job-classification.js"
import { ApprovalPolicyStore } from "../src/persistence/permissions/approval-policy.js"
import { PermissionRules } from "../src/persistence/permissions/rules.js"
import { RunQueries } from "../src/persistence/runs/queries.js"
import { SessionQueries } from "../src/persistence/sessions/queries.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { TodoStore } from "../src/persistence/todos/store.js"
import { WorkStore } from "../src/persistence/work/store.js"
import { renderSpaceJobPrompt, renderSpaceReviewPrompt } from "../src/prompts/space-jobs.js"
import { SkillCatalog } from "../src/skills/service.js"
import { makeToolApprovalPolicy } from "../src/tools/approval-policy.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { partialService, runAuthority } from "./kit.js"

const AT = "2026-11-20T08:00:00.000Z"
const SECRET_CORE_FACT = "SECRET_OWNER_CORE_MEMORY_NEVER_LEAK"
const INSTRUCTIONS_V1 = "Always cite PR numbers and never merge without green CI."
const INSTRUCTIONS_V2 = "Require two reviewer approvals before merging."

type LoadedHeader = NonNullable<
  Effect.Effect.Success<ReturnType<SessionQueries["Service"]["loadHistoryHeader"]>>
>

const makeServices = (memoryCalls: Array<string>) =>
  Effect.gen(function* () {
    const memoryTurn: MemoryTurn = {
      revision: "rev-1",
      readContent: () => Effect.die("readContent unused in this test"),
      spaceList: () => () => ({ text: undefined, sources: [] }),
      sources: () =>
        Effect.succeed({
          standing: () => ({
            text: `## Core Memory\n\n${SECRET_CORE_FACT}`,
            sources: [{ kind: "core", page_id: "me", version: "v1", bytes: 48, outcome: "whole" }]
          }),
          recall: () => ({ text: "## Memory recall\n\nRecalled owner note.", sources: [] })
        })
    }
    return {
      sessions: yield* SessionQueries,
      runs: yield* RunQueries,
      skills: partialService<SkillCatalog["Service"]>("SkillCatalog", {
        promptCatalog: () => Effect.succeed(undefined)
      }),
      memory: partialService<Memory["Service"]>("Memory", {
        withTurn: (use) => {
          memoryCalls.push("withTurn")
          return use(memoryTurn)
        }
      }),
      todos: yield* TodoStore,
      spaces: yield* SpaceStore,
      work: yield* WorkStore,
      wiki: partialService("Wiki", {}),
      cliTools: partialService<CliTools["Service"]>("CliTools", {
        known: () => Effect.succeed(undefined)
      }),
      focusChoices: yield* FocusChoiceStore,
      answerBlocks: yield* AnswerBlockStore,
      chat: yield* ChatWriteStore,
      permissions: makeToolApprovalPolicy({
        policy: yield* ApprovalPolicyStore,
        rules: yield* PermissionRules
      }),
      rules: yield* PermissionRules,
      dataDir: "/nonexistent"
    } satisfies TurnContextServices
  })

const spaceAuthority = (
  sessionId: string,
  actor: Actor,
  spaceId: string | null = "space-eng"
): RunAuthority =>
  runAuthority({
    actor,
    owns: {
      session_id: sessionId,
      space_id: spaceId,
      automation_id: actor.kind === ACTOR.automation ? actor.automation_id : null,
      chain_depth: 0,
      task_item_id: actor.kind === ACTOR.taskWorker ? actor.item_id : null
    },
    unattended: actor.kind !== ACTOR.person
  })

const seedSpaceAndRun = (input: {
  readonly instructions: string | null
  readonly sessionId: string
  readonly sessionSpaceId: string | null
  readonly runId: string
  readonly authority: RunAuthority
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`INSERT OR REPLACE INTO spaces (space_id, name, name_key, instructions, instructions_source, inference_policy, created_at, updated_at)
      VALUES ('space-eng', 'Engineering', 'engineering', ${input.instructions}, 'manual', '{"enabled":true}', ${AT}, ${AT})`
    yield* sql`INSERT OR REPLACE INTO sessions (session_id, public_ref, started_at, last_activity, session_type, space_id)
      VALUES (${input.sessionId}, ${`chat~${input.sessionId}`}, ${AT}, ${AT}, 'chat', ${input.sessionSpaceId})`
    yield* sql`INSERT OR REPLACE INTO chat_runs (run_id, session_id, status, started_at, updated_at, metadata_json, authority_json, assistant_message_id)
      VALUES (${input.runId}, ${input.sessionId}, 'running', ${AT}, ${AT}, '{}', ${JSON.stringify(input.authority)}, ${`assistant-${input.runId}`})`
  })

const automationOrigin = (header: LoadedHeader, purpose: JobPurpose): SessionOrigin => ({
  source: SESSION_ORIGIN_SOURCE.scheduledTask,
  automationId: AutomationId.make("auto-1"),
  policy: { purpose, threadId: null, contextMode: "continue" },
  header,
  fork: false,
  ownRun: true
})

const composeFor = (
  services: TurnContextServices,
  sessionId: string,
  runId: string,
  originOf: (header: LoadedHeader) => SessionOrigin
) =>
  Effect.gen(function* () {
    const header = yield* services.sessions.loadHistoryHeader(sessionId)
    if (header === null) throw new Error(`Missing header for ${sessionId}`)
    return yield* composeTurnContext(services, originOf(header), {
      sessionId,
      runId,
      messages: [],
      signal: new AbortController().signal
    })
  })

it("delivers Space.instructions to a Space-scoped user Automation without leaking owner Core Memory", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const memoryCalls: Array<string> = []
      const services = yield* makeServices(memoryCalls)
      const authority = spaceAuthority("session-auto", {
        kind: ACTOR.automation,
        automation_id: "auto-1",
        purpose: JOB_PURPOSE.userAutomation,
        handler: null
      })
      yield* seedSpaceAndRun({
        instructions: INSTRUCTIONS_V1,
        sessionId: "session-auto",
        sessionSpaceId: "space-eng",
        runId: "run-auto",
        authority
      })
      const composed = yield* composeFor(services, "session-auto", "run-auto", (header) =>
        automationOrigin(header, JOB_PURPOSE.userAutomation)
      )
      const keys = composed.sections.map((section) => section.key)
      const fullText = composed.sections.map((section) => section.text).join("\n\n")
      expect(keys).toContain("Space instructions")
      expect(keys).not.toContain("Core Memory")
      expect(keys).not.toContain("Current Space")
      expect(keys).not.toContain("Memory recall")
      expect(fullText).toContain(INSTRUCTIONS_V1)
      expect(fullText).not.toContain(SECRET_CORE_FACT)
      expect(memoryCalls).toEqual([])
    })
  )
})

it("delivers Space.instructions to Task workers, Space reviews and Space subagents, and updates live across turns", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const memoryCalls: Array<string> = []
      const services = yield* makeServices(memoryCalls)
      const cases: ReadonlyArray<{
        readonly id: string
        readonly sessionSpaceId: string | null
        readonly actor: Actor
        readonly originOf: (header: LoadedHeader) => SessionOrigin
      }> = [
        {
          id: "task-worker",
          sessionSpaceId: null,
          actor: { kind: ACTOR.taskWorker, item_id: "task-1", space_id: "space-eng" },
          originOf: (header) => automationOrigin(header, JOB_PURPOSE.taskExecution)
        },
        {
          id: "space-review",
          sessionSpaceId: "space-eng",
          actor: { kind: ACTOR.spaceReview, space_id: "space-eng" },
          originOf: (header) => automationOrigin(header, JOB_PURPOSE.spaceReview)
        },
        {
          id: "subagent",
          sessionSpaceId: "space-eng",
          actor: {
            kind: ACTOR.agent,
            mode: "work",
            parent_run_id: "parent-run",
            root: ACTOR.person
          },
          originOf: (header) => ({ source: SESSION_ORIGIN_SOURCE.agent, mode: "work", header })
        }
      ]
      for (const testCase of cases) {
        const sessionId = `session-${testCase.id}`
        const runId = `run-${testCase.id}`
        yield* seedSpaceAndRun({
          instructions: INSTRUCTIONS_V1,
          sessionId,
          sessionSpaceId: testCase.sessionSpaceId,
          runId,
          authority: spaceAuthority(sessionId, testCase.actor)
        })
        const turn1 = yield* composeFor(services, sessionId, runId, testCase.originOf)
        expect(turn1.sections.find((s) => s.key === "Space instructions")?.text).toContain(
          INSTRUCTIONS_V1
        )
        expect(turn1.sections.some((s) => s.key === "Core Memory")).toBe(false)
        const update1 = runtimeUpdate({ presented: undefined, current: turn1, endNoteDue: false })
        if (update1 === undefined) throw new Error("Expected initial runtime update")

        yield* sql`UPDATE spaces SET instructions = ${INSTRUCTIONS_V2} WHERE space_id = 'space-eng'`
        const turn2 = yield* composeFor(services, sessionId, runId, testCase.originOf)
        const update2 = runtimeUpdate({
          presented: update1.state,
          current: turn2,
          endNoteDue: false
        })
        expect(update2?.kind).toBe("delta")
        expect(update2?.text).toContain(INSTRUCTIONS_V2)

        yield* sql`UPDATE spaces SET instructions = NULL WHERE space_id = 'space-eng'`
        const turn3 = yield* composeFor(services, sessionId, runId, testCase.originOf)
        const update3 = runtimeUpdate({
          presented: update2?.state,
          current: turn3,
          endNoteDue: false
        })
        expect(update3?.kind).toBe("delta")
        expect(update3?.text).toContain("## Space instructions\n\nNo longer applies.")
      }
      expect(memoryCalls).toEqual([])
    })
  )
})

it("truncates Space.instructions to the 4,000-byte budget", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const services = yield* makeServices([])
      const oversized = `${"A".repeat(SPACE_INSTRUCTIONS_MAX_BYTES)}TAIL_SHOULD_BE_CUT`
      yield* seedSpaceAndRun({
        instructions: oversized,
        sessionId: "session-budget",
        sessionSpaceId: "space-eng",
        runId: "run-budget",
        authority: spaceAuthority("session-budget", {
          kind: ACTOR.automation,
          automation_id: "auto-budget",
          purpose: JOB_PURPOSE.userAutomation,
          handler: null
        })
      })
      const composed = yield* composeFor(services, "session-budget", "run-budget", (header) =>
        automationOrigin(header, JOB_PURPOSE.userAutomation)
      )
      const section = composed.sections.find((candidate) => candidate.key === "Space instructions")
      expect(section?.text).toContain(
        "[Cut to fit: the rest of the Space instructions is left out.]"
      )
      expect(section?.text).not.toContain("TAIL_SHOULD_BE_CUT")
      const bodyStart = section?.text.indexOf("AAA") ?? -1
      expect(bodyStart).toBeGreaterThan(0)
      expect(byteLength(section?.text.slice(bodyStart) ?? "")).toBeLessThanOrEqual(
        SPACE_INSTRUCTIONS_MAX_BYTES
      )
    })
  )
})

it("never delivers Space.instructions to system automations or unrecorded runs", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const services = yield* makeServices([])
      const blocked: ReadonlyArray<{ readonly id: string; readonly actor: Actor }> = [
        {
          id: "system-auto",
          actor: {
            kind: ACTOR.automation,
            automation_id: "sys:memory",
            purpose: JOB_PURPOSE.system,
            handler: "memory_capture"
          }
        },
        { id: "unrecorded", actor: { kind: ACTOR.unrecorded } },
        {
          id: "agent-unrecorded-root",
          actor: {
            kind: ACTOR.agent,
            mode: "work",
            parent_run_id: "parent-run",
            root: ACTOR.unrecorded
          }
        }
      ]
      for (const entry of blocked) {
        const sessionId = `session-${entry.id}`
        const runId = `run-${entry.id}`
        yield* seedSpaceAndRun({
          instructions: INSTRUCTIONS_V1,
          sessionId,
          sessionSpaceId: "space-eng",
          runId,
          authority: spaceAuthority(sessionId, entry.actor)
        })
        const composed = yield* composeFor(services, sessionId, runId, (header) =>
          automationOrigin(header, JOB_PURPOSE.system)
        )
        const text = composed.sections.map((section) => section.text).join("\n\n")
        expect(composed.sections.some((section) => section.key === "Space instructions")).toBe(
          false
        )
        expect(text).not.toContain(INSTRUCTIONS_V1)
      }
    })
  )
})

it("person runs keep Space.instructions inside Current Space without a duplicate Space instructions section", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const memoryCalls: Array<string> = []
      const services = yield* makeServices(memoryCalls)
      yield* seedSpaceAndRun({
        instructions: INSTRUCTIONS_V1,
        sessionId: "session-person",
        sessionSpaceId: "space-eng",
        runId: "run-person",
        authority: spaceAuthority("session-person", {
          kind: ACTOR.person,
          session_id: "session-person",
          turn_id: "turn-1"
        })
      })
      const composed = yield* composeFor(services, "session-person", "run-person", (header) => ({
        source: SESSION_ORIGIN_SOURCE.personal,
        header,
        starting: undefined,
        special: undefined
      }))
      expect(composed.sections.find((section) => section.key === "Current Space")?.text).toContain(
        INSTRUCTIONS_V1
      )
      expect(composed.sections.some((section) => section.key === "Space instructions")).toBe(false)
      expect(memoryCalls).toEqual(["withTurn"])
    })
  )
})

it("space-jobs prompts do not duplicate Space instructions", () => {
  const reviewSpace: SpaceReviewSnapshot = {
    spaceId: "space-eng",
    name: "Engineering",
    instructions: INSTRUCTIONS_V1,
    pagePath: "projects/engineering.md",
    inferenceEnabled: true,
    openTasks: []
  }
  const reviewPrompt = renderSpaceReviewPrompt(reviewSpace)
  expect(reviewPrompt).not.toContain("## Space instructions")
  expect(reviewPrompt).not.toContain(INSTRUCTIONS_V1)

  const workerTask: TaskWorkerSnapshot = {
    itemId: "task-1",
    text: "Ship release",
    body: "Cut v1",
    state: undefined,
    dueAt: undefined,
    nextAttemptAt: undefined,
    blockReason: undefined,
    status: "open",
    owner: "worker",
    blocked: false,
    waitingOn: undefined,
    updatedAt: AT,
    space: {
      spaceId: "space-eng",
      spaceName: "Engineering",
      spaceInstructions: INSTRUCTIONS_V1,
      pagePath: "projects/engineering.md"
    },
    speaksIn: TASK_SPEAKS_IN.space,
    comments: [],
    history: [],
    saved: [],
    stalledRuns: 0,
    openQuestion: undefined,
    contract: { lines: [], met: [] }
  }
  const workerPrompt = renderSpaceJobPrompt({
    kind: SPACE_JOB_PROMPT.taskExecution,
    task: workerTask
  })
  expect(workerPrompt).not.toContain("## Space instructions")
  expect(workerPrompt).not.toContain(INSTRUCTIONS_V1)
})
