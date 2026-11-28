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
          return [
            first.result["snapshot_ref"],
            second.result["snapshot_ref"],
            claim.result["claim_ref"],
            replay.result["claim_ref"]
          ]
        }).pipe(Effect.provide(ResearchWorkspace.layer(path.join(root, "research"))))
      )
      expect(refs).toEqual(["source-1", "source-2", "claim-1", "claim-1"])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
