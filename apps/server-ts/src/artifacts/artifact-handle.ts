import { Effect } from "effect"

import { namedPublicRef } from "../persistence/public-ref.js"
import type { ConversationArtifactManifest } from "./conversation-model.js"

export const artifactHandle = (artifact: {
  readonly filename: string
  readonly ref: string
}): string => namedPublicRef(artifact.filename, artifact.ref)

export interface ArtifactLookup<E> {
  readonly list: (
    sessionId: string
  ) => Effect.Effect<ReadonlyArray<ConversationArtifactManifest>, E>
}

export const findArtifact = Effect.fn("findArtifact")(function* <E>(
  artifacts: ArtifactLookup<E>,
  sessionIds: ReadonlyArray<string>,
  given: string
) {
  const named: Array<{ session: string; manifest: ConversationArtifactManifest }> = []
  for (const session of new Set(sessionIds)) {
    for (const manifest of yield* artifacts.list(session)) {
      if (artifactHandle(manifest) === given || manifest.ref === given) return { session, manifest }
      if (manifest.filename === given) named.push({ session, manifest })
    }
  }
  return named.length === 1 ? named[0] : undefined
})
