import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { Context, Schema } from "effect"

export interface ArtifactNames {
  readonly names: () => Promise<ReadonlyMap<string, string>>
}

export const ArtifactNameIndex = Context.Reference<ArtifactNames | undefined>(
  "@arden-hq/server/persistence/ArtifactNameIndex",
  { defaultValue: () => undefined }
)

const ManifestName = Schema.fromJsonString(Schema.Struct({ filename: Schema.NonEmptyString }))
const decodeManifestName = Schema.decodeUnknownSync(ManifestName)

const entries = async (path: string): Promise<ReadonlyArray<string>> =>
  readdir(path).catch(() => [])

const nameOf = async (path: string): Promise<string | undefined> => {
  try {
    return decodeManifestName(await readFile(join(path, "manifest.json"), "utf8")).filename
  } catch {
    return undefined
  }
}

export const makeArtifactNames = (conversations: string): ArtifactNames => {
  let index: Promise<ReadonlyMap<string, string>> | undefined
  const build = async (): Promise<ReadonlyMap<string, string>> => {
    const found = new Map<string, string>()
    for (const session of await entries(conversations)) {
      const folder = join(conversations, session, "artifacts")
      for (const ref of await entries(folder)) {
        const filename = await nameOf(join(folder, ref))
        if (filename !== undefined) found.set(ref, filename)
      }
    }
    return found
  }
  return {
    names: () => {
      index ??= build()
      return index
    }
  }
}
