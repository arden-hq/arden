import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"

import type { DriveUploadStore } from "../src/persistence/drive-uploads/store.js"
import type { GoogleToolConnections } from "../src/tools/google-accounts.js"
import type { SharedFileAccess } from "../src/tools/shared-files.js"
import { makeDriveFileTools, UploadParametersSchema } from "../src/tools/google-drive-upload.js"
import { parseFileRef } from "../src/tools/google-drive-support.js"

describe("drive folder reference", () => {
  it("takes the folder as the file_ref drive_search printed, so the model never splits an id", () => {
    expect(parseFileRef("ann@example.com:1AbCdEfGhIjKlMnOp")).toEqual({
      accountRef: "ann@example.com",
      id: "1AbCdEfGhIjKlMnOp"
    })
  })

  it("takes a Drive folder link", () => {
    expect(parseFileRef("https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp")).toEqual({
      id: "1AbCdEfGhIjKlMnOp"
    })
    expect(
      parseFileRef("https://drive.google.com/drive/u/0/folders/1AbCdEfGhIjKlMnOp?hl=en").id
    ).toBe("1AbCdEfGhIjKlMnOp")
  })

  it("drive_upload names the folder by that reference", () => {
    const decoded = Schema.decodeUnknownSync(UploadParametersSchema)({
      account_ref: "ann@example.com",
      file: { path: "/tmp/a.txt" },
      folder: "ann@example.com:1AbCdEfGhIjKlMnOp",
      operation_key: "upload-a"
    })
    expect(decoded.folder).toBe("ann@example.com:1AbCdEfGhIjKlMnOp")
    expect(Object.keys(decoded)).not.toContain("folder_id")
  })
})

describe("drive_upload", () => {
  it("refuses a malformed folder before it reserves anything at Google", async () => {
    const calls: Array<string> = []
    const tools = makeDriveFileTools({
      google: { accounts: () => [] } as unknown as GoogleToolConnections,
      files: {
        prepare: async () => {
          calls.push("prepare")
          return []
        }
      } as unknown as SharedFileAccess,
      uploads: {
        get: () => Effect.sync(() => undefined),
        reserve: () => Effect.sync(() => calls.push("reserve"))
      } as unknown as DriveUploadStore["Service"]
    })
    const upload = tools.find((tool) => tool.definition.name === "drive_upload")
    const ctx = {
      run: { sessionId: "chat" },
      signal: new AbortController().signal,
      toolCallId: "call-1",
      messages: []
    }
    await expect(
      upload?.definition.approvalPrompt?.(
        {
          account_ref: "ann@example.com",
          file: { path: "/tmp/a.txt" },
          folder: "not a folder",
          operation_key: "upload-a"
        },
        ctx as never
      )
    ).rejects.toThrow(/file_ref/u)
    expect(calls).toEqual([])
  })
})
