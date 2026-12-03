import { sleep } from "@arden-hq/std/sleep"
import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import { disposeRetainedUploadFolders, stageUploadFiles } from "../src/tools/browser-support.js"

const exists = async (filePath: string): Promise<boolean> =>
  stat(filePath).then(
    () => true,
    () => false
  )

describe("browser upload file staging", () => {
  const tempRoots: Array<string> = []

  afterEach(async () => {
    await disposeRetainedUploadFolders()
    await Promise.all(tempRoots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it("keeps retained staged files readable on disk until TTL expiry so Chromium can upload lazily", async () => {
    const rootDir = await mkdtemp(path.join(tmpdir(), "arden-upload-test-"))
    tempRoots.push(rootDir)

    const staged = await stageUploadFiles(
      [
        {
          filename: "Timur_Ganiev_CV.pdf",
          mimeType: "application/pdf",
          bytes: Buffer.from("%PDF-1.7")
        }
      ],
      { rootDir, ttlMs: 80 }
    )
    staged.retain()

    const stagedPath = staged.paths[0]
    expect(stagedPath).toBeDefined()
    if (stagedPath === undefined) return
    expect(await readFile(stagedPath, "utf8")).toBe("%PDF-1.7")

    await sleep(140)
    expect(await exists(stagedPath)).toBe(false)
  })

  it("deletes staged files immediately on cleanup when upload does not attach", async () => {
    const rootDir = await mkdtemp(path.join(tmpdir(), "arden-upload-test-"))
    tempRoots.push(rootDir)

    const staged = await stageUploadFiles(
      [{ filename: "cv.pdf", mimeType: "application/pdf", bytes: Buffer.from("pdf") }],
      { rootDir, ttlMs: 60_000 }
    )
    const stagedPath = staged.paths[0]
    expect(stagedPath).toBeDefined()
    if (stagedPath === undefined) return
    expect(await exists(stagedPath)).toBe(true)

    await staged.cleanup()
    expect(await exists(stagedPath)).toBe(false)
  })
})
