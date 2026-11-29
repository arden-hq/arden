import { Schema } from "effect"
import { describe, expect, it } from "vitest"

import { EvidenceInputSchema, evidenceWords } from "../src/persistence/work/contract.js"
import { savedReportText } from "../src/tools/work.js"
import { TaskPatchSchema } from "../src/persistence/work/task-patch.js"

describe("saved file evidence", () => {
  const criterion = Schema.decodeUnknownSync(EvidenceInputSchema)
  const patch = Schema.decodeUnknownSync(TaskPatchSchema)

  it("cites a saved file by name only", () => {
    expect(criterion({ kind: "attachment", name: "report.md" })).toEqual({
      kind: "attachment",
      name: "report.md"
    })
    expect(() => criterion({ kind: "attachment", attachment_id: 4 })).toThrow()
    expect(() => criterion({ kind: "attachment" })).toThrow()
  })

  it("completion evidence takes the same name", () => {
    const done = patch({
      status: "done",
      completion_result: "Done.",
      completion_evidence: [{ kind: "attachment", name: "report.md", description: "The report" }]
    })
    expect(done.completion_evidence?.[0]).toMatchObject({ name: "report.md" })
    expect(() =>
      patch({
        status: "done",
        completion_result: "Done.",
        completion_evidence: [{ kind: "attachment", description: "The report" }]
      })
    ).toThrow()
  })

  it("words the evidence by the file name only", () => {
    const words = evidenceWords({ kind: "attachment", attachment_id: 4, name: "report.md" })
    expect(words).toContain("report.md")
    expect(words).not.toMatch(/attachment ID|\b4\b/u)
  })
})

describe("saved report text", () => {
  it("names the file and the evidence form without a number", () => {
    const text = savedReportText({
      name: "report.md",
      ref: "report-md~k3x9ab",
      fileUrl: "arden:task/work-x/file/12",
      taskText: "Ship notes",
      taskUrl: "arden:task/work-x",
      status: "open"
    })
    expect(text).toContain('"name":"report-md~k3x9ab"')
    expect(text).not.toContain("attachment_id")
    expect(text).not.toContain("attachment ID")
  })
})
