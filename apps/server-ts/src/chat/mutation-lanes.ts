import { Effect, Semaphore } from "effect"
import { TASK_TOOL_CALL_PLAN } from "../persistence/work/task-direction.js"
import type { ChatRunnerToolRequest } from "./runner-contract.js"

export interface MutationHalt {
  readonly reason: string
  readonly detail?: string | undefined
  readonly recordedToolCallId?: string
}

export interface MutationLane {
  halt: MutationHalt | undefined
  readonly permit: Semaphore.Semaphore
  readonly backgrounded: Set<string>
}

export interface MutationLanes {
  readonly forRequest: (request: ChatRunnerToolRequest, detached: boolean) => MutationLane
  readonly serialize: <A, E>(
    lane: MutationLane,
    toolCallId: string,
    effect: Effect.Effect<A, E>,
    backgrounded: Promise<void> | undefined
  ) => Effect.Effect<A, E>
}

const makeLane = (): MutationLane => ({
  halt: undefined,
  permit: Semaphore.makeUnsafe(1),
  backgrounded: new Set<string>()
})

export const makeMutationLanes = (): MutationLanes => {
  const foreground = makeLane()
  const detachedDefault = makeLane()
  const detachedByOrigin = new Map<string, MutationLane>()

  const forRequest = (request: ChatRunnerToolRequest, detached: boolean): MutationLane => {
    if (!detached) return foreground
    if (request.plan?.kind !== TASK_TOOL_CALL_PLAN.call) return detachedDefault
    const existing = detachedByOrigin.get(request.plan.toolCallId)
    if (existing !== undefined) return existing
    const created = makeLane()
    detachedByOrigin.set(request.plan.toolCallId, created)
    return created
  }

  const serialize = <A, E>(
    lane: MutationLane,
    toolCallId: string,
    effect: Effect.Effect<A, E>,
    backgrounded: Promise<void> | undefined
  ): Effect.Effect<A, E> =>
    Effect.uninterruptibleMask((restore) =>
      restore(lane.permit.take(1)).pipe(
        Effect.andThen(() => {
          let held = true
          const release = (): void => {
            if (!held) return
            held = false
            Effect.runSync(lane.permit.release(1))
          }
          void backgrounded?.then(
            () => {
              if (!held) return
              lane.backgrounded.add(toolCallId)
              release()
            },
            () => undefined
          )
          return restore(effect).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                lane.backgrounded.delete(toolCallId)
                release()
              })
            )
          )
        })
      )
    )

  return { forRequest, serialize }
}
