import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"

import { ResearchWorkspace, researchWorkspaceId } from "../src/research/workspace.js"

describe("research refs", () => {
  it("numbers sources and claims inside the workspace, with no hash", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arden-research-"))
    try {
      const refs = await Effect.runPromise(
        Effect.gen(function* () {
          const workspace = yield* ResearchWorkspace
          const first = yield* workspace.captureSource({
            workspaceId: researchWorkspaceId("chat"),
            operationId: randomUUID(),
            locator: "https://example.com/a",
            title: "A",
            text: "alpha",
            publishedAt: null
          })
          const second = yield* workspace.captureSource({
            workspaceId: researchWorkspaceId("chat"),
            operationId: randomUUID(),
            locator: "https://example.com/b",
            title: "B",
            text: "beta",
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
            first.result["snapshot_ref"],
            second.result["snapshot_ref"],
            claim.result["claim_ref"],
            replay.result["claim_ref"],
            evidence.result["evidence_ref"],
            review.claims[0]?.checks[0]?.checkRef ?? checked
          ]
        }).pipe(Effect.provide(ResearchWorkspace.layer(path.join(root, "research"))))
      )
      expect(refs).toEqual([
        "source-1",
        "source-2",
        "claim-1",
        "claim-1",
        "evidence-1",
        "check-1"
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
