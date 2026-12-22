import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { AGENT_MODE } from "@arden-hq/protocol/chat"
import { SESSION_TYPE } from "@arden-hq/protocol/sessions"
import { errorMessage } from "@arden-hq/std/errors"
import { Effect, Layer, Schema } from "effect"
import { describe, expect, it } from "vitest"

import {
  STRUCTURED_COMPLETION_FAILURE,
  StructuredCompletion,
  StructuredCompletionError
} from "../src/models/structured-completion.js"
import { SessionQueries } from "../src/persistence/sessions/queries.js"
import { ResearchWorkspace, researchWorkspaceId } from "../src/research/workspace.js"
import { researchEvidenceTools } from "../src/tools/research-evidence.js"
import { captureResearchSources } from "../src/tools/research-capture.js"
import { defineServerTool } from "../src/tools/define.js"
import { readToolText, presentToolText } from "../src/tools/text-page.js"
import { EMPTY_PARAMS, readToolMeta } from "../src/tools/tool-kit.js"
import { partialService, serverRunContext } from "./kit.js"

const signal = new AbortController().signal

const researchSessions = (workspaceId: string) =>
  partialService<SessionQueries["Service"]>("SessionQueries", {
    loadHeaderSnapshot: () =>
      Effect.succeed({
        header: {
          sessionId: "research-session",
          name: "Research",
          sessionType: SESSION_TYPE.agent,
          spaceId: null,
          originAutomationId: null,
          archivedAt: null,
          createdAt: "2026-12-09T00:00:00.000Z",
          updatedAt: "2026-12-09T00:00:00.000Z",
          publicRef: "research-session"
        },
        metadata: {
          agent: {
            mode: AGENT_MODE.research,
            research_workspace_id: workspaceId
          }
        }
      })
  })

describe("research refs", () => {
  it("isolates concurrent reads and stores only the redacted source text", async () => {
    const read = defineServerTool({
      name: "read",
      description: "Read a source",
      parameters: EMPTY_PARAMS,
      metadata: readToolMeta({ display_name: "Read", source: "_filesystem" }),
      execute: async () => ""
    })
    const captured: string[] = []
    const capture = captureResearchSources({
      run: serverRunContext(),
      sessions: researchSessions(researchWorkspaceId("quotes")),
      tools: [read],
      scrub: async (text) => text.replaceAll("private", "[redacted]"),
      workspace: partialService<ResearchWorkspace["Service"]>("ResearchWorkspace", {
        captureSources: ({ texts }) => {
          const refs = texts.map((text) => `source-${captured.push(text)}`)
          const revision = captured.length
          return Effect.succeed({
            revision,
            changed: true,
            result: { snapshot_refs: refs }
          })
        }
      })
    })
    const run = serverRunContext({ offerSource: capture.offerSource })
    const execute = capture.execute
    if (execute === undefined) throw new Error("Missing capture middleware")
    const done = Promise.withResolvers<void>()
    const readPage = (id: string, text: string) =>
      execute({ toolCallId: id, name: "read", args: {} }, async () => {
        const output = presentToolText(
          { run, toolCallId: id },
          await readToolText(
            text,
            {
              offset: 1,
              limit: 10,
              grep: "hit",
              grep_context: 0
            },
            signal
          )
        )
        if (id === "first") await done.promise
        return {
          content: output.result.replaceAll("private", "[redacted]"),
          preview: output.preview
        }
      })
    const first = readPage("first", "hit private\nhit two")
    const second = await readPage("second", "hit three\nskip\nhit four")
    done.resolve()
    expect((await first).content).toContain("1|hit [redacted]")
    expect(second.content).toContain("source-2")
    expect((await readPage("none", "other")).content).not.toContain("Research snapshot")
    expect(captured).toEqual(["hit three", "hit four", "hit [redacted]\nhit two"])
  })

  it("commits each read once and rolls the whole read back on a quota error", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arden-passages-"))
    const read = {
      workspaceId: researchWorkspaceId("passages"),
      operationId: randomUUID(),
      locator: "report.txt",
      title: "Report",
      publishedAt: null,
      texts: ["first", "second"]
    }
    try {
      const [failure, saved, repeated] = await Effect.runPromise(
        Effect.gen(function* () {
          const workspace = yield* ResearchWorkspace
          const failure = yield* workspace
            .captureSources({
              ...read,
              texts: ["first", "x".repeat(2 * 1024 * 1024)]
            })
            .pipe(Effect.flip)
          const saved = yield* workspace.captureSources(read)
          const repeated = yield* workspace.captureSources(read)
          return [failure, saved, repeated] as const
        }).pipe(Effect.provide(ResearchWorkspace.layer(root)))
      )
      expect(failure.reason).toBe("quota")
      expect(saved.revision).toBe(1)
      expect(saved.result["snapshot_refs"]).toEqual(["source-1", "source-2"])
      expect(repeated).toEqual({ ...saved, changed: false })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("numbers sources and claims inside the workspace, with no hash", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arden-research-"))
    try {
      const refs = await Effect.runPromise(
        Effect.gen(function* () {
          const workspace = yield* ResearchWorkspace
          const first = yield* workspace.captureSources({
            workspaceId: researchWorkspaceId("chat"),
            operationId: randomUUID(),
            locator: "https://example.com/a",
            title: "A",
            texts: ["alpha"],
            publishedAt: null
          })
          const second = yield* workspace.captureSources({
            workspaceId: researchWorkspaceId("chat"),
            operationId: randomUUID(),
            locator: "https://example.com/b",
            title: "B",
            texts: ["beta"],
            publishedAt: null
          })
          const claimOperation = randomUUID()
          const claim = yield* workspace.claimRecord({
            workspaceId: researchWorkspaceId("chat"),
            expectedRevision: second.revision,
            operationId: claimOperation,
            statement: "Alpha holds",
            qualifiers: [],
            asOf: null
          })
          const replay = yield* workspace.claimRecord({
            workspaceId: researchWorkspaceId("chat"),
            expectedRevision: second.revision,
            operationId: claimOperation,
            statement: "Alpha holds",
            qualifiers: [],
            asOf: null
          })
          const evidence = yield* workspace.evidenceRecord({
            workspaceId: researchWorkspaceId("chat"),
            expectedRevision: claim.revision,
            operationId: randomUUID(),
            claimRef: "claim-1",
            relation: "supports",
            snapshotRef: "source-1",
            start: 0,
            end: 5,
            excerpt: "alpha",
            note: ""
          })
          const checked = yield* workspace.recordChecks({
            workspaceId: researchWorkspaceId("chat"),
            expectedRevision: evidence.revision,
            operationId: randomUUID(),
            checks: [
              {
                claimRef: "claim-1",
                snapshotRef: "source-1",
                verdict: "supports",
                evidenceRefs: [String(evidence.result["evidence_ref"])],
                rationale: "It says so.",
                verifierInputHash: "0".repeat(64)
              }
            ]
          })
          const review = yield* workspace.review(researchWorkspaceId("chat"))
          return [
            first.result["snapshot_refs"],
            second.result["snapshot_refs"],
            claim.result["claim_ref"],
            replay.result["claim_ref"],
            evidence.result["evidence_ref"],
            review.claims[0]?.checks[0]?.checkRef ?? checked
          ]
        }).pipe(Effect.provide(ResearchWorkspace.layer(path.join(root, "research"))))
      )
      expect(refs).toEqual([
        ["source-1"],
        ["source-2"],
        "claim-1",
        "claim-1",
        "evidence-1",
        "check-1"
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("claim_check verifies spans with bounded concurrency, preserves check order, and cancels cleanly on failure or abort", async () => {
    const VerifierUserSchema = Schema.fromJsonString(
      Schema.Struct({
        claim: Schema.Struct({ statement: Schema.String })
      })
    )
    const root = await mkdtemp(path.join(tmpdir(), "arden-research-parallel-"))
    const workspaceId = researchWorkspaceId("chat-parallel")
    let inFlight = 0
    let maxInFlight = 0
    let failOnClaim: number | undefined
    const startedIndices: Array<number> = []
    const interruptedIndices: Array<number> = []
    const workspaceLayer = ResearchWorkspace.layer(path.join(root, "research"))
    const sessionsLayer = Layer.succeed(SessionQueries, researchSessions(workspaceId))
    const structuredLayer = Layer.succeed(
      StructuredCompletion,
      partialService<StructuredCompletion["Service"]>("StructuredCompletion", {
        run: (input) =>
          Effect.tryPromise({
            try: (interrupted) =>
              new Promise((resolve, reject) => {
                const payload = Schema.decodeUnknownSync(VerifierUserSchema)(input.user)
                const index = Number(payload.claim.statement.split(" ")[1])
                startedIndices.push(index)
                inFlight += 1
                maxInFlight = Math.max(maxInFlight, inFlight)
                const signal =
                  input.signal === undefined
                    ? interrupted
                    : AbortSignal.any([interrupted, input.signal])
                const delayMs = failOnClaim === index ? 10 : (9 - index) * 8
                const onAbort = () => {
                  clearTimeout(timer)
                  inFlight -= 1
                  interruptedIndices.push(index)
                  reject(signal.reason)
                }
                const timer = setTimeout(() => {
                  signal.removeEventListener("abort", onAbort)
                  inFlight -= 1
                  if (failOnClaim === index) {
                    reject(new Error(`Verifier failed on claim ${index}`))
                    return
                  }
                  resolve(
                    Schema.decodeUnknownSync(input.output)({
                      verdict: "supports",
                      rationale: `Checked ${index}`
                    })
                  )
                }, delayMs)
                signal.addEventListener("abort", onAbort, { once: true })
              }),
            catch: (cause) =>
              new StructuredCompletionError({
                reason: STRUCTURED_COMPLETION_FAILURE.provider,
                message: errorMessage(cause),
                cause
              })
          })
      })
    )
    const layer = Layer.mergeAll(workspaceLayer, sessionsLayer, structuredLayer)
    try {
      const outcome = await Effect.runPromise(
        Effect.gen(function* () {
          const workspace = yield* ResearchWorkspace
          const tools = yield* researchEvidenceTools
          const claimCheck = tools.find((tool) => tool.definition.name === "claim_check")
          if (claimCheck === undefined) return yield* Effect.die("claim_check tool missing")
          const sourceText = "claim 1 claim 2 claim 3 claim 4 claim 5 claim 6 claim 7 claim 8"
          let revision = (yield* workspace.captureSources({
            workspaceId,
            operationId: randomUUID(),
            locator: "https://example.com/report",
            title: "Report",
            texts: [sourceText],
            publishedAt: null
          })).revision
          for (let index = 1; index <= 8; index += 1) {
            const claim = yield* workspace.claimRecord({
              workspaceId,
              expectedRevision: revision,
              operationId: randomUUID(),
              statement: `Claim ${index}`,
              qualifiers: [],
              asOf: null
            })
            const label = `claim ${index}`
            const start = sourceText.indexOf(label)
            const evidence = yield* workspace.evidenceRecord({
              workspaceId,
              expectedRevision: claim.revision,
              operationId: randomUUID(),
              claimRef: String(claim.result["claim_ref"]),
              relation: "supports",
              snapshotRef: "source-1",
              start,
              end: start + label.length,
              excerpt: label,
              note: ""
            })
            revision = evidence.revision
          }

          failOnClaim = 6
          const failed = yield* Effect.tryPromise(() =>
            claimCheck.definition.execute(
              { expected_revision: revision },
              {
                run: serverRunContext({ sessionId: "research-session" }),
                toolCallId: "call-check-fail",
                signal: new AbortController().signal,
                messages: []
              }
            )
          ).pipe(Effect.exit)
          const afterFailure = yield* workspace.review(workspaceId)
          const startedOnFailure = [...startedIndices]
          const interruptedOnFailure = [...interruptedIndices]

          failOnClaim = undefined
          startedIndices.length = 0
          interruptedIndices.length = 0
          const abortController = new AbortController()
          setTimeout(() => abortController.abort(new Error("cancelled")), 12)
          const aborted = yield* Effect.tryPromise(() =>
            claimCheck.definition.execute(
              { expected_revision: revision },
              {
                run: serverRunContext({ sessionId: "research-session" }),
                toolCallId: "call-check-abort",
                signal: abortController.signal,
                messages: []
              }
            )
          ).pipe(Effect.exit)
          const afterAbort = yield* workspace.review(workspaceId)
          const startedOnAbort = [...startedIndices]
          const interruptedOnAbort = [...interruptedIndices]

          inFlight = 0
          maxInFlight = 0
          yield* Effect.promise(() =>
            claimCheck.definition.execute(
              { expected_revision: revision },
              {
                run: serverRunContext({ sessionId: "research-session" }),
                toolCallId: "call-check-ok",
                signal: new AbortController().signal,
                messages: []
              }
            )
          )
          const afterSuccess = yield* workspace.review(workspaceId)
          return {
            revisionBefore: revision,
            failedTag: failed._tag,
            afterFailure,
            startedOnFailure,
            interruptedOnFailure,
            abortedTag: aborted._tag,
            afterAbort,
            startedOnAbort,
            interruptedOnAbort,
            afterSuccess
          }
        }).pipe(Effect.provide(layer))
      )
      expect(outcome.failedTag).toBe("Failure")
      expect(outcome.startedOnFailure).toHaveLength(6)
      expect(outcome.interruptedOnFailure.length).toBeGreaterThanOrEqual(1)
      expect(outcome.afterFailure.revision).toBe(outcome.revisionBefore)
      expect(outcome.afterFailure.claims.every((claim) => claim.checks.length === 0)).toBe(true)

      expect(outcome.abortedTag).toBe("Failure")
      expect(outcome.startedOnAbort).toHaveLength(6)
      expect(outcome.interruptedOnAbort.length).toBeGreaterThanOrEqual(1)
      expect(outcome.afterAbort.revision).toBe(outcome.revisionBefore)
      expect(outcome.afterAbort.claims.every((claim) => claim.checks.length === 0)).toBe(true)

      expect(maxInFlight).toBeGreaterThan(1)
      expect(maxInFlight).toBeLessThanOrEqual(6)
      expect(
        outcome.afterSuccess.claims.map((claim) => [
          claim.claimRef,
          claim.checks[0]?.checkRef,
          claim.checks[0]?.rationale
        ])
      ).toEqual(
        Array.from({ length: 8 }, (_, index) => [
          `claim-${index + 1}`,
          `check-${index + 1}`,
          `Checked ${index + 1}`
        ])
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
