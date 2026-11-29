import { Effect } from "effect"
import { describe, expect, it } from "vitest"

import { artifactHandle, findArtifact } from "../src/artifacts/artifact-handle.js"
import type { ConversationArtifactManifest } from "../src/artifacts/conversation-model.js"

const manifest = (ref: string, filename: string) =>
  ({ ref, filename }) as unknown as ConversationArtifactManifest

const lookup = {
  list: (session: string) =>
    Effect.succeed(
      session === "one"
        ? [
            manifest(`file-${"a".repeat(32)}`, "report.pdf"),
            manifest(`viz-${"b".repeat(32)}`, "image.png")
          ]
        : [manifest(`file-${"c".repeat(32)}`, "image.png")]
    )
}

describe("artifact handles", () => {
  it("names a file by its own name and a short suffix, never the hash", () => {
    const handle = artifactHandle({ filename: "report.pdf", ref: `file-${"a".repeat(32)}` })
    expect(handle).toMatch(/^report-pdf~[0-9a-z]{6}$/u)
    expect(handle).not.toMatch(/[a-f0-9]{16}/u)
  })

  it("finds an artifact by handle, and by unique file name, and refuses the stored ref", async () => {
    const report = artifactHandle({ filename: "report.pdf", ref: `file-${"a".repeat(32)}` })
    const run = (given: string) =>
      Effect.runPromise(findArtifact(lookup, ["one", "two"], given)).then((found) =>
        found.kind === "found" ? found.session : found.kind
      )
    expect(await run(report)).toBe("one")
    expect(await run("report.pdf")).toBe("one")
    expect(await run(`file-${"c".repeat(32)}`)).toBe("missing")
    expect(await run(`file-${"a".repeat(32)}`)).toBe("missing")
    expect(await run("image.png")).toBe("ambiguous")
    expect(await run("missing.txt")).toBe("missing")
  })
})
