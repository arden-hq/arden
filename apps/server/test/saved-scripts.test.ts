import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Layer } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"

import { ACTOR } from "../src/execution/authority.js"
import {
  SavedScriptStore,
  extractSubScriptRefs,
  parseSavedScriptRef
} from "../src/persistence/scripts/saved-store.js"
import { ScriptJournal } from "../src/persistence/scripts/journal.js"
import { PersistenceWriteQueue } from "../src/persistence/write-queue.js"
import { diagnosticsLayer } from "../src/runtime/diagnostics.js"
import { savedScriptTools } from "../src/tools/saved-scripts.js"
import { toolRefusal } from "../src/tools/tool-failure.js"
import { SCRIPT_OUTCOME_STATUS } from "../src/workflows/runtime/script-outcome.js"
import {
  createSharedLaunchBudget,
  executeScript,
  type ScriptOptions
} from "../src/workflows/runtime/script-runtime.js"
import {
  allowedToolFilter,
  createRunStateLedger,
  flushStateLedgerOnOutcome,
  guardAgentCaller,
  makeSubScriptRunner
} from "../src/workflows/saved-script-exec.js"
import type { ScriptRlmHost } from "../src/workflows/runtime/contract.js"
import { makeSubcallLedger } from "../src/workflows/runtime/script-rlm.js"
import { partialService } from "./kit.js"
import { executeScriptAttempt } from "../src/workflows/script-attempt.js"
import { sqlitePersistenceLayer, withTestSqlClient } from "./fixtures/temp-database.js"

const makeLayer = (filename: string) =>
  sqlitePersistenceLayer({ dataDir: null, filename }).pipe(
    Layer.provide(PersistenceWriteQueue.layer),
    Layer.provide(
      diagnosticsLayer({
        startupPhase: () => {},
        migration: () => {},
        operational: () => {}
      })
    ),
    withTestSqlClient(filename)
  )

const withSavedEnv = async <A>(
  use: (env: {
    readonly store: SavedScriptStore["Service"]
    readonly journal: ScriptJournal["Service"]
    readonly sql: SqlClient.SqlClient
  }) => Promise<A>
): Promise<A> => {
  const dir = await mkdtemp(join(tmpdir(), "arden-saved-scripts-"))
  const filename = join(dir, "arden.db")
  try {
    return await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* SavedScriptStore
        const journal = yield* ScriptJournal
        const sql = yield* SqlClient.SqlClient
        return yield* Effect.promise(() => use({ store, journal, sql }))
      }).pipe(Effect.provide(makeLayer(filename)))
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const insertSpace = (sql: SqlClient.SqlClient, spaceId: string) =>
  Effect.runPromise(
    sql`INSERT INTO spaces (space_id, space_ref, name, name_key, kind, created_at, updated_at)
        VALUES (${spaceId}, ${spaceId}, ${spaceId}, ${spaceId}, 'ordinary', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`
  )

const insertAutomation = (
  sql: SqlClient.SqlClient,
  input: {
    readonly taskId: string
    readonly name: string
    readonly enabled: boolean
    readonly prompt: string
  }
) =>
  Effect.runPromise(
    sql`INSERT INTO scheduled_tasks (
          task_id, automation_ref, name, description, prompt, context_mode, triggers,
          enabled, created_at, auto_approve, builtin, tool_scope, thread_id
        ) VALUES (
          ${input.taskId}, ${input.taskId}, ${input.name}, '', ${input.prompt}, 'fresh', '[]',
          ${input.enabled ? 1 : 0}, '2026-01-01T00:00:00Z', 0, 0, 'read_only', ${`thread-${input.taskId}`}
        )`
  )

describe("saved Code Mode scripts", () => {
  it("parses script refs and extracts static sub-script references", () => {
    expect(parseSavedScriptRef("job-radar")).toEqual({ slug: "job-radar", version: undefined })
    expect(parseSavedScriptRef("job-radar@v3")).toEqual({ slug: "job-radar", version: 3 })
    expect(parseSavedScriptRef("Bad_Slug")).toBeUndefined()
    expect(parseSavedScriptRef("job-radar@v0")).toBeUndefined()
    expect(
      extractSubScriptRefs(`
        await scripts.run("fetch-ashby@v1", {});
        await scripts.run('normalize-jobs', {});
      `)
    ).toEqual([
      { slug: "fetch-ashby", version: 1 },
      { slug: "normalize-jobs", version: undefined }
    ])
  })

  it("preserves omitted fields on update, keeps all immutable revisions, and versions allowed_tools", async () => {
    await withSavedEnv(async ({ store }) => {
      const v1 = await Effect.runPromise(
        store.save({
          slug: "job-collector",
          description: "Collects job boards",
          code: "return { rev: 1 }",
          tags: ["jobs", "ats"],
          inputs: { limit: 10 },
          allowedTools: ["web_fetch"],
          notes: "initial"
        })
      )
      expect(v1.created).toBe(true)
      expect(v1.unchanged).toBe(false)
      expect(v1.version).toBe(1)

      const v2 = await Effect.runPromise(
        store.save({
          slug: "job-collector",
          description: "Collects job boards v2",
          code: "return { rev: 2 }"
        })
      )
      expect(v2.version).toBe(2)
      expect(v2.script.allowedTools).toEqual(["web_fetch"])
      expect(v2.script.tags).toEqual(["jobs", "ats"])
      expect(v2.script.inputs).toEqual({ limit: 10 })

      const idem = await Effect.runPromise(
        store.save({
          slug: "job-collector",
          description: "Collects job boards v2",
          code: "return { rev: 2 }"
        })
      )
      expect(idem.unchanged).toBe(true)
      expect(idem.version).toBe(2)

      for (let i = 3; i <= 7; i += 1) {
        await Effect.runPromise(
          store.save({
            slug: "job-collector",
            description: `Collects job boards v${i}`,
            code: `return { rev: ${i} }`,
            ...(i === 7 ? { allowedTools: ["web_fetch", "file_read"] } : {})
          })
        )
      }

      const detailV1 = await Effect.runPromise(store.get("job-collector", 1))
      const detailV7 = await Effect.runPromise(store.get("job-collector", 7))
      expect(detailV1?.allowedTools).toEqual(["web_fetch"])
      expect(detailV7?.allowedTools).toEqual(["file_read", "web_fetch"])
      expect(detailV7?.revisions.map((r) => r.version)).toEqual([7, 6, 5, 4, 3, 2, 1])

      const rolled = await Effect.runPromise(store.rollback("job-collector", 1))
      expect(rolled.activeVersion).toBe(1)
      expect(rolled.allowedTools).toEqual(["web_fetch"])
    })
  })

  it("isolates Space-scoped scripts in deterministic alphabetical order", async () => {
    await withSavedEnv(async ({ store, sql }) => {
      await insertSpace(sql, "space-a")
      await insertSpace(sql, "space-b")

      await Effect.runPromise(
        store.save({ slug: "z-global", description: "Global Z", code: "return 'z'" })
      )
      await Effect.runPromise(
        store.save({ slug: "a-global", description: "Global A", code: "return 'a'" })
      )
      await Effect.runPromise(
        store.save({
          slug: "m-space-a",
          spaceId: "space-a",
          description: "Space A only",
          code: "return 'space-a'"
        })
      )

      const unscoped = await Effect.runPromise(store.search({ spaceId: null }))
      expect(unscoped.map((s) => s.slug)).toEqual(["a-global", "z-global"])

      const inSpaceA = await Effect.runPromise(store.search({ spaceId: "space-a" }))
      expect(inSpaceA.map((s) => s.slug)).toEqual(["a-global", "m-space-a", "z-global"])

      const inSpaceB = await Effect.runPromise(store.search({ spaceId: "space-b" }))
      expect(inSpaceB.map((s) => s.slug)).toEqual(["a-global", "z-global"])

      expect(
        await Effect.runPromise(store.get("m-space-a", undefined, { spaceId: null }))
      ).toBeUndefined()
      expect(
        await Effect.runPromise(store.get("m-space-a", undefined, { spaceId: "space-b" }))
      ).toBeUndefined()
      expect(
        await Effect.runPromise(store.get("m-space-a", undefined, { spaceId: "space-a" }))
      ).toBeDefined()
    })
  })

  it("prevents lost updates across concurrent runs via state_version OCC and stages child state atomically", async () => {
    await withSavedEnv(async ({ store }) => {
      await Effect.runPromise(
        store.save({
          slug: "occ-counter",
          description: "Increments counter",
          code: `
            const cur = (await state.get("count")) || 0;
            await tools.call("delay", {});
            await state.put("count", cur + 1);
            return { next: cur + 1 };
          `,
          allowedTools: ["delay"]
        })
      )

      let arrived = 0
      const bothRead = Promise.withResolvers<void>()
      const runConcurrent = async (id: string) => {
        const signal = new AbortController().signal
        const ledger = createRunStateLedger(store, signal)
        const outcome = await executeScript({
          code: (await Effect.runPromise(store.get("occ-counter")))?.code ?? "",
          args: {},
          parentToolCallId: `root-${id}`,
          signal,
          executionProfileHash: "test-profile",
          tool: async () => {
            arrived += 1
            if (arrived === 2) bothRead.resolve()
            await bothRead.promise
            return { ok: true }
          },
          agent: () => Promise.resolve({}),
          state: ledger.bridgeFor("occ-counter")
        })
        return flushStateLedgerOnOutcome(outcome, ledger)
      }

      const [r1, r2] = await Promise.all([runConcurrent("1"), runConcurrent("2")])
      const statuses = [r1.status, r2.status].sort()
      expect(statuses).toEqual([SCRIPT_OUTCOME_STATUS.completed, SCRIPT_OUTCOME_STATUS.failed])
      const failed = r1.status === SCRIPT_OUTCOME_STATUS.failed ? r1 : r2
      if (failed.status === SCRIPT_OUTCOME_STATUS.failed) {
        expect(failed.error.message).toContain("Concurrent state update conflict")
        expect(failed.error.retryable).toBe(true)
      }
      expect((await Effect.runPromise(store.loadState("occ-counter"))).values).toEqual({ count: 1 })

      const signal = new AbortController().signal
      const parallelLedger = createRunStateLedger(store, signal)
      const makeTool =
        (allowed: ReadonlySet<string> | undefined, ownerLabel: string): ScriptOptions["tool"] =>
        async (req) => {
          if (allowed !== undefined && !allowed.has(req.name)) {
            throw toolRefusal(`Tool "${req.name}" is not allowed by ${ownerLabel}`, "Not allowed")
          }
          await new Promise((r) => setTimeout(r, 10))
          return { ok: true }
        }
      const inRunParallel = await flushStateLedgerOnOutcome(
        await executeScript({
          code: `
            const outs = await parallel([
              () => scripts.run("occ-counter", {}),
              () => scripts.run("occ-counter", {})
            ]);
            return outs.map((o) => o.status === "succeeded" ? o.value.next : o.error);
          `,
          args: {},
          parentToolCallId: "root-par",
          signal,
          executionProfileHash: "test-profile",
          tool: makeTool(undefined, "root"),
          agent: () => Promise.resolve({}),
          subScript: makeSubScriptRunner({
            savedScripts: store,
            callStack: [],
            parentAllowed: undefined,
            depth: 0,
            parentToolCallId: "root-par",
            spaceScope: { spaceId: null },
            stateLedger: parallelLedger,
            sharedLaunchBudget: createSharedLaunchBudget(0),
            maxAgents: 0,
            executionProfileHash: "test-profile",
            makeTool,
            agent: () => Promise.resolve({})
          })
        }),
        parallelLedger
      )
      expect(inRunParallel.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      if (inRunParallel.status === SCRIPT_OUTCOME_STATUS.completed) {
        const sorted = Array.isArray(inRunParallel.value)
          ? [...inRunParallel.value].sort()
          : inRunParallel.value
        expect(sorted).toEqual([2, 3])
      }
      expect((await Effect.runPromise(store.loadState("occ-counter"))).values).toEqual({ count: 3 })

      const failLedger = createRunStateLedger(store, signal)
      const failParent = await flushStateLedgerOnOutcome(
        await executeScript({
          code: `
            await scripts.run("occ-counter@v1", {});
            throw new Error("parent failed after child");
          `,
          args: {},
          parentToolCallId: "root-fail",
          signal,
          executionProfileHash: "test-profile",
          tool: makeTool(undefined, "root"),
          agent: () => Promise.resolve({}),
          subScript: makeSubScriptRunner({
            savedScripts: store,
            callStack: [],
            parentAllowed: undefined,
            depth: 0,
            parentToolCallId: "root-fail",
            spaceScope: { spaceId: null },
            stateLedger: failLedger,
            sharedLaunchBudget: createSharedLaunchBudget(0),
            maxAgents: 0,
            executionProfileHash: "test-profile",
            makeTool,
            agent: () => Promise.resolve({})
          })
        }),
        failLedger
      )
      expect(failParent.status).toBe(SCRIPT_OUTCOME_STATUS.failed)
      expect((await Effect.runPromise(store.loadState("occ-counter"))).values).toEqual({ count: 3 })
    })
  })

  it("gives parallel child scripts the same answers on replay when they load in another order", async () => {
    await withSavedEnv(async ({ store }) => {
      await Effect.runPromise(
        store.save({
          slug: "ask-same",
          description: "Asks one question",
          code: `return await llm("Same")`
        })
      )
      let asked = 0
      let loads = 0
      const secondAsked = Promise.withResolvers<void>()
      const savedScripts: typeof store = {
        ...store,
        get: (slug) => {
          loads += 1
          return loads === 1
            ? Effect.andThen(
                Effect.promise(() => secondAsked.promise),
                store.get(slug)
              )
            : store.get(slug)
        }
      }
      const rlm = partialService<ScriptRlmHost>("ScriptRlmHost", {
        llm: async () => {
          asked += 1
          secondAsked.resolve()
          return asked
        }
      })
      const signal = new AbortController().signal
      const run = (decider: ReturnType<typeof makeSubcallLedger>) =>
        executeScript({
          code: `return await Promise.all([scripts.run("ask-same"), scripts.run("ask-same")])`,
          args: {},
          parentToolCallId: "root-same",
          signal,
          executionProfileHash: "test-profile",
          tool: async () => null,
          agent: async () => null,
          subScript: makeSubScriptRunner({
            savedScripts,
            callStack: [],
            parentAllowed: undefined,
            depth: 0,
            parentToolCallId: "root-same",
            spaceScope: { spaceId: null },
            stateLedger: createRunStateLedger(store, signal),
            sharedLaunchBudget: createSharedLaunchBudget(0),
            maxAgents: 0,
            executionProfileHash: "test-profile",
            rlm,
            decider,
            makeTool: () => async () => null,
            agent: async () => null
          })
        })
      const ledger = makeSubcallLedger()
      expect(await run(ledger)).toMatchObject({ value: [2, 1] })
      expect(await run(makeSubcallLedger({ settled: ledger.decisions() }))).toMatchObject({
        value: [2, 1]
      })
      expect(asked).toBe(2)
    })
  })

  it("prevents parallel initial state.put race and rejects non-JSON state values", async () => {
    await withSavedEnv(async ({ store }) => {
      await Effect.runPromise(
        store.save({
          slug: "parallel-state",
          description: "Parallel cold state puts",
          code: `
            await parallel([
              () => state.put("a", 1),
              () => state.put("b", 2),
              () => state.put("c", 3)
            ]);
            return await state.entries();
          `
        })
      )
      const signal = new AbortController().signal
      const ledger = createRunStateLedger(store, signal)
      const ok = await flushStateLedgerOnOutcome(
        await executeScript({
          code: (await Effect.runPromise(store.get("parallel-state")))?.code ?? "",
          args: {},
          parentToolCallId: "root-p",
          signal,
          executionProfileHash: "test-profile",
          tool: () => Promise.resolve({}),
          agent: () => Promise.resolve({}),
          state: ledger.bridgeFor("parallel-state")
        }),
        ledger
      )
      expect(ok.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      expect((await Effect.runPromise(store.loadState("parallel-state"))).values).toEqual({
        a: 1,
        b: 2,
        c: 3
      })

      const cyclic = await executeScript({
        code: `const x = {}; x.self = x; await state.put("bad", x); return true;`,
        args: {},
        parentToolCallId: "root-bad",
        signal,
        executionProfileHash: "test-profile",
        tool: () => Promise.resolve({}),
        agent: () => Promise.resolve({}),
        state: createRunStateLedger(store, signal).bridgeFor("parallel-state")
      })
      expect(cyclic.status).toBe(SCRIPT_OUTCOME_STATUS.failed)
    })
  })

  it("keeps real parentToolCallId, isolates sibling agent keys, shares max_agents, and guards agent()", async () => {
    await withSavedEnv(async ({ store }) => {
      await Effect.runPromise(
        store.save({
          slug: "agent-child",
          description: "Calls tool and launches agent",
          code: `
            await tools.call("echo", { x: 1 });
            const before = budget.remaining();
            await agent("identical prompt", { mode: "research" });
            return [before, budget.remaining()];
          `,
          allowedTools: ["echo", "agent"]
        })
      )
      await Effect.runPromise(
        store.save({
          slug: "no-agent-child",
          description: "Disallows agent()",
          code: `return await agent("nope", { mode: "research" });`,
          allowedTools: ["echo"]
        })
      )

      const seenParents: Array<string> = []
      const seenLogicalKeys: Array<string> = []
      const signal = new AbortController().signal
      const ledger = createRunStateLedger(store, signal)
      const sharedBudget = createSharedLaunchBudget(2)

      const siblingRes = await executeScript({
        code: `
          const a = await scripts.run("agent-child@v1", {});
          const b = await scripts.run("agent-child@v1", {});
          return [a, b, budget.remaining()];
        `,
        args: {},
        parentToolCallId: "real-root-call-id",
        signal,
        maxAgents: 2,
        sharedLaunchBudget: sharedBudget,
        executionProfileHash: "test-profile",
        tool: (req) => {
          seenParents.push(req.parentToolCallId)
          return Promise.resolve({ ok: true })
        },
        agent: (req, obs) => {
          obs.reserveLaunch()
          seenLogicalKeys.push(req.logicalKey)
          return Promise.resolve({ n: seenLogicalKeys.length })
        },
        subScript: makeSubScriptRunner({
          savedScripts: store,
          callStack: [],
          parentAllowed: undefined,
          depth: 0,
          parentToolCallId: "real-root-call-id",
          spaceScope: { spaceId: null },
          stateLedger: ledger,
          sharedLaunchBudget: sharedBudget,
          maxAgents: 2,
          executionProfileHash: "test-profile",
          makeTool: () => (req) => {
            seenParents.push(req.parentToolCallId)
            return Promise.resolve({ ok: true })
          },
          agent: (req, obs) => {
            obs.reserveLaunch()
            seenLogicalKeys.push(req.logicalKey)
            return Promise.resolve({ n: seenLogicalKeys.length })
          }
        })
      })
      expect(siblingRes.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      if (siblingRes.status === SCRIPT_OUTCOME_STATUS.completed) {
        expect(siblingRes.value).toEqual([[2, 1], [1, 0], 0])
        expect(siblingRes.tools.map((call) => call.name)).toEqual(["echo", "echo"])
      }
      expect(seenParents.every((p) => p === "real-root-call-id")).toBe(true)
      expect(seenLogicalKeys.length).toBe(2)
      expect(seenLogicalKeys[0]).not.toBe(seenLogicalKeys[1])

      const tightBudget = createSharedLaunchBudget(1)
      const budgetRes = await executeScript({
        code: `
          await scripts.run("agent-child@v1", {});
          await scripts.run("agent-child@v1", {});
          return true;
        `,
        args: {},
        parentToolCallId: "real-root-2",
        signal,
        maxAgents: 1,
        sharedLaunchBudget: tightBudget,
        executionProfileHash: "test-profile",
        tool: () => Promise.resolve({ ok: true }),
        agent: (_req, obs) => {
          obs.reserveLaunch()
          return Promise.resolve({ ok: true })
        },
        subScript: makeSubScriptRunner({
          savedScripts: store,
          callStack: [],
          parentAllowed: undefined,
          depth: 0,
          parentToolCallId: "real-root-2",
          spaceScope: { spaceId: null },
          stateLedger: createRunStateLedger(store, signal),
          sharedLaunchBudget: tightBudget,
          maxAgents: 1,
          executionProfileHash: "test-profile",
          makeTool: () => () => Promise.resolve({ ok: true }),
          agent: (_req, obs) => {
            obs.reserveLaunch()
            return Promise.resolve({ ok: true })
          }
        })
      })
      expect(budgetRes.status).toBe(SCRIPT_OUTCOME_STATUS.failed)
      if (budgetRes.status === SCRIPT_OUTCOME_STATUS.failed) {
        expect(budgetRes.error.message).toContain("budget exhausted")
      }

      const blockedAgent = await executeScript({
        code: `return await scripts.run("no-agent-child@v1", {});`,
        args: {},
        parentToolCallId: "real-root-3",
        signal,
        maxAgents: 5,
        executionProfileHash: "test-profile",
        tool: () => Promise.resolve({}),
        agent: guardAgentCaller(allowedToolFilter(["echo"], undefined), "root", () =>
          Promise.resolve({})
        ),
        subScript: makeSubScriptRunner({
          savedScripts: store,
          callStack: [],
          parentAllowed: undefined,
          depth: 0,
          parentToolCallId: "real-root-3",
          spaceScope: { spaceId: null },
          stateLedger: createRunStateLedger(store, signal),
          sharedLaunchBudget: createSharedLaunchBudget(5),
          maxAgents: 5,
          executionProfileHash: "test-profile",
          makeTool: () => () => Promise.resolve({}),
          agent: () => Promise.resolve({})
        })
      })
      expect(blockedAgent.status).toBe(SCRIPT_OUTCOME_STATUS.failed)
      if (blockedAgent.status === SCRIPT_OUTCOME_STATUS.failed) {
        expect(blockedAgent.error.message).toContain("agent() is not allowed")
      }
    })
  })

  it("pins exact revision and enforces Space scope on detached retry", async () => {
    await withSavedEnv(async ({ store, sql }) => {
      await insertSpace(sql, "space-secret")
      await Effect.runPromise(
        store.save({
          slug: "secret-child",
          spaceId: "space-secret",
          description: "Private to space-secret",
          code: "return { secret: true }"
        })
      )
      await Effect.runPromise(
        store.save({
          slug: "pinned-retry",
          description: "v1",
          code: `
            const n = (await state.get("runs")) || 0;
            await state.put("runs", n + 1);
            return { version: 1, runs: n + 1 };
          `
        })
      )
      await Effect.runPromise(
        store.save({
          slug: "pinned-retry",
          description: "v2",
          code: "return { version: 2 };"
        })
      )

      const journal = ScriptJournal.of({
        definition: () => Effect.succeed(undefined),
        agentDecision: () => Effect.die("unused"),
        observeChild: () => Effect.die("unused"),
        nestedCall: (req) => Effect.succeed({ kind: "run", toolCallId: req.toolCallId }),
        retryVerdict: () => Effect.succeed({ kind: "allow" }),
        awaitingDecision: () => Effect.succeed(false),
        childResult: () => Effect.succeed({ status: "missing" }),
        childDeliverables: () => Effect.succeed([]),
        activeChildRuns: () => Effect.succeed([]),
        agents: () => Effect.succeed([]),
        executions: () => Effect.succeed([])
      })
      const host = {
        executionProfile: {
          hash: "profile-1",
          modes: {
            work: { changesState: true },
            code: { changesState: true },
            research: { changesState: false }
          }
        },
        tool: () => Promise.resolve({ ok: true }),
        agent: () => Promise.resolve({}),
        changesState: () => false,
        concurrencyGroup: () => null
      }

      const pinnedSettlement = await executeScriptAttempt({
        origin: { originRunId: "run-1", originToolCallId: "call-1" },
        attempt: 2,
        definition: { script: "pinned-retry", args: {}, maxAgents: 1 },
        profileHash: "profile-1",
        host,
        journal,
        savedScripts: store,
        savedScriptRef: "pinned-retry@v1",
        spaceScope: { spaceId: null },
        signal: new AbortController().signal,
        adopted: undefined,
        onProgress: () => undefined,
        onOutcome: () => undefined
      })
      expect(pinnedSettlement.status).toBe("succeeded")
      expect(pinnedSettlement.value).toEqual({ version: 1, runs: 1 })

      const leakedRetry = await executeScriptAttempt({
        origin: { originRunId: "run-2", originToolCallId: "call-2" },
        attempt: 2,
        definition: {
          code: 'return await scripts.run("secret-child@v1", {});',
          args: {},
          maxAgents: 0
        },
        profileHash: "profile-1",
        host,
        journal,
        savedScripts: store,
        spaceScope: { spaceId: null },
        signal: new AbortController().signal,
        adopted: undefined,
        onProgress: () => undefined,
        onOutcome: () => undefined
      })
      expect(leakedRetry.status).toBe("failed")
      expect(leakedRetry.error?.message).toContain("was not found in this scope")
    })
  })

  it("enforces unattended save block, QuickJS syntax validation, Space scope validation, and full delete dependency guards", async () => {
    const dir = await mkdtemp(join(tmpdir(), "arden-saved-tools-"))
    const filename = join(dir, "arden.db")
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const tools = yield* savedScriptTools
          const sql = yield* SqlClient.SqlClient
          yield* Effect.promise(async () => {
            const saveTool = tools.find((t) => t.definition.name === "script_save")
            const manageTool = tools.find((t) => t.definition.name === "script_manage")
            expect(saveTool).toBeDefined()
            expect(manageTool).toBeDefined()
            if (saveTool === undefined || manageTool === undefined) return

            const makeCtx = (actor: Record<string, unknown>) => {
              const raw: unknown = {
                toolCallId: "tc-1",
                signal: new AbortController().signal,
                messages: [],
                run: {
                  runId: "run-1",
                  sessionId: "sess-1",
                  authority: { actor }
                }
              }
              return raw as never
            }
            const personCtx = makeCtx({ kind: ACTOR.person, session_id: "sess-1", turn_id: "t-1" })
            const personAgentCtx = makeCtx({
              kind: ACTOR.agent,
              mode: "code",
              parent_run_id: "run-0",
              root: ACTOR.person
            })
            const autoCtx = makeCtx({
              kind: ACTOR.automation,
              automation_id: "auto-1",
              purpose: "user_automation",
              handler: null
            })
            const taskWorkerCtx = makeCtx({
              kind: ACTOR.taskWorker,
              item_id: "task-1",
              space_id: "space-1"
            })
            const autoAgentCtx = makeCtx({
              kind: ACTOR.agent,
              mode: "work",
              parent_run_id: "run-0",
              root: ACTOR.automation
            })
            const taskAgentCtx = makeCtx({
              kind: ACTOR.agent,
              mode: "code",
              parent_run_id: "run-0",
              root: ACTOR.taskWorker
            })
            const unrecordedCtx = makeCtx({ kind: ACTOR.unrecorded })

            for (const blockedCtx of [
              autoCtx,
              taskWorkerCtx,
              autoAgentCtx,
              taskAgentCtx,
              unrecordedCtx
            ]) {
              await expect(
                saveTool.execute(
                  { slug: "auto-spam", description: "Unattended save", code: "return 1" },
                  blockedCtx
                )
              ).rejects.toThrow("Unattended runs cannot create or overwrite saved scripts.")
              await expect(
                manageTool.execute({ slug: "auto-spam", action: "archive" }, blockedCtx)
              ).rejects.toThrow("Unattended runs cannot rollback, archive, delete, or clear")
            }

            await saveTool.execute(
              {
                slug: "person-delegate-ok",
                description: "Person sub-agent can save",
                code: "return { ok: true }"
              },
              personAgentCtx
            )
            await manageTool.execute(
              { slug: "person-delegate-ok", action: "archive" },
              personAgentCtx
            )

            await expect(
              saveTool.execute(
                {
                  slug: "bad-space",
                  description: "Space scope outside space",
                  code: "return 1",
                  scope: "space"
                },
                personCtx
              )
            ).rejects.toThrow("outside of a Space")

            await expect(
              saveTool.execute(
                {
                  slug: "bad-breakout",
                  description: "tries IIFE breakout",
                  code: '})(); return "pwned"; (async () => {'
                },
                personCtx
              )
            ).rejects.toThrow("JavaScript syntax error:")

            await expect(
              saveTool.execute(
                {
                  slug: "bad-syntax",
                  description: "invalid syntax",
                  code: "const broken = ;"
                },
                personCtx
              )
            ).rejects.toThrow("JavaScript syntax error:")

            await saveTool.execute(
              {
                slug: "non-executing-syntax",
                description: "valid syntax is compiled without execution",
                code: "while (true) {}"
              },
              personCtx
            )

            await saveTool.execute(
              {
                slug: "ts-console-date",
                description: "accepts TypeScript annotations, console.log, and deterministic Date",
                code: [
                  "interface Entry { readonly ts: number; readonly iso: string }",
                  "const now: number = Date.now();",
                  "const entry: Entry = { ts: now, iso: new Date().toISOString() };",
                  "console.log('saved', entry);",
                  "return entry;"
                ].join("\n")
              },
              personCtx
            )

            await saveTool.execute(
              { slug: "child-lib", description: "Child library", code: "return { ok: true }" },
              personCtx
            )
            await saveTool.execute(
              {
                slug: "parent-app",
                description: "Calls child-lib",
                code: 'return await scripts.run("child-lib@v1", {});'
              },
              personCtx
            )
            await expect(
              manageTool.execute({ slug: "child-lib", action: "delete" }, personCtx)
            ).rejects.toThrow('parent script(s): "parent-app@v1"')

            await insertAutomation(sql, {
              taskId: "auto-paused",
              name: "Paused Digest",
              enabled: false,
              prompt: 'Run code_mode({ script: "parent-app@v1" })'
            })
            await expect(
              manageTool.execute({ slug: "parent-app", action: "delete" }, personCtx)
            ).rejects.toThrow('Automation(s): "Paused Digest" (paused)')
          })
        }).pipe(Effect.provide(makeLayer(filename)))
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("reads startedAtMs from tool_calls.started_at in ScriptJournal.definition and forwards it through replay and sub-scripts", async () => {
    await withSavedEnv(async ({ store, journal, sql }) => {
      const startedAtIso = "2026-07-19T08:15:30.250Z"
      const expectedMs = Date.parse(startedAtIso)

      await Effect.runPromise(
        sql`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type)
            VALUES ('sess-ts', 'chat~sess-ts', ${startedAtIso}, ${startedAtIso}, 'chat')`
      )
      await Effect.runPromise(
        sql`INSERT INTO chat_runs (run_id, session_id, status, started_at, updated_at, metadata_json, assistant_message_id)
            VALUES ('run-ts', 'sess-ts', 'running', ${startedAtIso}, ${startedAtIso}, '{}', 'asst-ts')`
      )
      await Effect.runPromise(
        sql`INSERT INTO tool_calls (run_id, session_id, tool_call_id, tool_name, arguments_json, changes_state, status, started_at)
            VALUES (
              'run-ts',
              'sess-ts',
              'tc-ts',
              'code_mode',
              ${JSON.stringify({
                code: 'const child = await scripts.run("child-clock@v1", {}); return { parent: Date.now(), child };',
                args: { seed: 1 },
                max_agents: 2
              })},
              0,
              'running',
              ${startedAtIso}
            )`
      )
      await Effect.runPromise(
        store.save({
          slug: "child-clock",
          description: "Returns deterministic Date and discovered tools",
          code: `
            const hits = await tools.search("clock", 3);
            const listed = await tools.list("time");
            return { now: Date.now(), iso: new Date().toISOString(), hits, listed };
          `
        })
      )

      const definition = await Effect.runPromise(
        journal.definition({ originRunId: "run-ts", originToolCallId: "tc-ts" })
      )
      expect(definition).toEqual({
        code: 'const child = await scripts.run("child-clock@v1", {}); return { parent: Date.now(), child };',
        args: { seed: 1 },
        maxAgents: 2,
        startedAtMs: expectedMs
      })

      const settlement = await executeScriptAttempt({
        origin: { originRunId: "run-ts", originToolCallId: "tc-ts" },
        attempt: 2,
        definition,
        profileHash: "profile-ts",
        host: {
          executionProfile: {
            hash: "profile-ts",
            modes: {
              research: { changesState: false },
              code: { changesState: true },
              work: { changesState: true }
            }
          },
          tool: () => Promise.resolve({ ok: true }),
          agent: () => Promise.resolve({}),
          changesState: () => false,
          search: async (query, limit) => [{ query, limit: limit ?? null }],
          list: async (group) => [{ group: group ?? null }],
          concurrencyGroup: () => null
        },
        journal,
        savedScripts: store,
        spaceScope: { spaceId: null },
        signal: new AbortController().signal,
        adopted: undefined,
        onProgress: () => undefined,
        onOutcome: () => undefined
      })

      expect(settlement.status).toBe("succeeded")
      expect(settlement.value).toEqual({
        parent: expectedMs,
        child: {
          now: expectedMs,
          iso: startedAtIso,
          hits: [{ query: "clock", limit: 3 }],
          listed: [{ group: "time" }]
        }
      })
    })
  })
})
