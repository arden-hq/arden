import { Schema } from "effect"
import { describe, expect, it } from "vitest"

import { UploadParametersSchema } from "../src/tools/google-drive-upload.js"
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
