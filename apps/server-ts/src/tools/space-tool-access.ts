import { ToolExecutionError } from "@arden-hq/loop"
import { Effect } from "effect"

import {
  SpaceStore,
  SpaceStoreError,
  spaceChoices,
  type PersistedSpace
} from "../persistence/spaces/store.js"
import { SessionQueries, type SessionQueryFailure } from "../persistence/sessions/queries.js"
import { WorkStore } from "../persistence/work/store.js"
import { toolFailure } from "./tool-failure.js"
import type { ServerRunContext } from "./run-context.js"
import { STORE_REASON } from "../persistence/errors.js"

export interface SpaceToolServices {
  readonly spaces: SpaceStore["Service"]
  readonly sessions: SessionQueries["Service"]
  readonly work: WorkStore["Service"]
}

interface SpaceTarget {
  readonly space: PersistedSpace
}

const sessionFailure = (cause: SessionQueryFailure): ToolExecutionError =>
  toolFailure(
    { reason: cause.reason, message: `Could not resolve the current Space: ${cause.message}` },
    "Space unavailable"
  )

export const spaceFailure = (error: SpaceStoreError): ToolExecutionError =>
  error.reason === STORE_REASON.conflict
    ? new ToolExecutionError(error.message, { preview: "Space changed", retryable: false })
    : toolFailure(error, "Space unavailable")

export const noSpace = async (
  services: { readonly spaces: SpaceStore["Service"] },
  requestedSpaceId: string | undefined,
  signal: AbortSignal
): Promise<ToolExecutionError> => {
  const spaces = await Effect.runPromise(
    services.spaces.list().pipe(Effect.mapError(spaceFailure)),
    {
      signal
    }
  )
  return new ToolExecutionError(
    `${
      requestedSpaceId === undefined
        ? "This Automation chat is in no Space, so name the Space."
        : `No active Space exists with id '${requestedSpaceId}'.`
    } ${spaceChoices(spaces)}`,
    {
      preview: requestedSpaceId === undefined ? "Space required" : "Space not found",
      retryable: false
    }
  )
}

export const resolveSpace = async (
  services: Pick<SpaceToolServices, "spaces" | "sessions">,
  run: ServerRunContext,
  requestedSpaceId: string | undefined,
  signal: AbortSignal
): Promise<SpaceTarget> => {
  const header = await Effect.runPromise(
    services.sessions.loadHistoryHeader(run.sessionId).pipe(Effect.mapError(sessionFailure)),
    { signal }
  )
  const spaceId = requestedSpaceId ?? header?.spaceId ?? undefined
  if (spaceId === undefined) throw await noSpace(services, undefined, signal)
  const space = await Effect.runPromise(
    services.spaces.get(spaceId).pipe(Effect.mapError(spaceFailure)),
    { signal }
  )
  if (space === null) throw await noSpace(services, spaceId, signal)
  return { space }
}
