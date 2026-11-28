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

export const ARTIFACT_MATCH = {
  found: "found",
  ambiguous: "ambiguous",
  missing: "missing"
} as const

export type ArtifactMatch =
  | {
      readonly kind: typeof ARTIFACT_MATCH.found
      readonly session: string
      readonly manifest: ConversationArtifactManifest
    }
  | { readonly kind: typeof ARTIFACT_MATCH.ambiguous; readonly handles: ReadonlyArray<string> }
  | { readonly kind: typeof ARTIFACT_MATCH.missing }

export const findArtifact = Effect.fn("findArtifact")(function* <E>(
  artifacts: ArtifactLookup<E>,
  sessionIds: ReadonlyArray<string>,
  given: string
) {
  const named: Array<{ session: string; manifest: ConversationArtifactManifest }> = []
  for (const session of new Set(sessionIds)) {
    for (const manifest of yield* artifacts.list(session)) {
      if (artifactHandle(manifest) === given || manifest.ref === given)
        return { kind: ARTIFACT_MATCH.found, session, manifest } satisfies ArtifactMatch
      if (manifest.filename === given) named.push({ session, manifest })
    }
  }
  const [only, other] = named
  if (only === undefined) return { kind: ARTIFACT_MATCH.missing } satisfies ArtifactMatch
  if (other === undefined) return { kind: ARTIFACT_MATCH.found, ...only } satisfies ArtifactMatch
  return {
    kind: ARTIFACT_MATCH.ambiguous,
    handles: named.map(({ manifest }) => artifactHandle(manifest))
  } satisfies ArtifactMatch
})

export const ambiguousArtifactWords = (given: string, handles: ReadonlyArray<string>): string =>
  `Several files are named ${JSON.stringify(given)}. Name one by its handle: ${handles.join(", ")}.`
