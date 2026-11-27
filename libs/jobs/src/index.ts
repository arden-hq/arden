import { errorMessage, redactedFailureText } from "@arden-hq/std/errors"
import { backoffDelayMs } from "@arden-hq/std/retry"
import { sleep as stdSleep } from "@arden-hq/std/sleep"

export type MaybePromise<A> = A | PromiseLike<A>

export interface JobLease<Payload> {
  readonly id: string
  readonly token: string
  readonly attempt: number
  readonly payload: Payload
  readonly leasedAt: number
  readonly expiresAt: number
}

export interface JobLeaseRef {
  readonly id: string
  readonly token: string
}

export interface JobClaimInput {
  readonly workerId: string
  readonly limit: number
  readonly now: number
  readonly leaseDurationMs: number
}

export interface JobRenewInput extends JobLeaseRef {
  readonly workerId: string
  readonly now: number
  readonly leaseDurationMs: number
}

export interface JobCompleteInput<Result> extends JobLeaseRef {
  readonly completedAt: number
  readonly result: Result
}

export interface JobFailInput extends JobLeaseRef {
  readonly failedAt: number
  readonly error: string
  readonly retryAt: number | null
}

export interface JobReleaseInput extends JobLeaseRef {
  readonly releasedAt: number
}

export interface JobDriver<Payload, Result> {
  recoverExpired(now: number): MaybePromise<number>
  claim(input: JobClaimInput): MaybePromise<ReadonlyArray<JobLease<Payload>>>
  renew(input: JobRenewInput): MaybePromise<JobLease<Payload>>
  complete(input: JobCompleteInput<Result>): MaybePromise<void>
  fail(input: JobFailInput): MaybePromise<void>
  release(input: JobReleaseInput): MaybePromise<void>
  nextDueAt(now: number): MaybePromise<number | undefined>
}

export interface JobExecutionContext {
  readonly signal: AbortSignal
}

export type JobExecutor<Payload, Result> = (
  job: JobLease<Payload>,
  context: JobExecutionContext
) => MaybePromise<Result>

export class JobLeaseLostError extends Error {
  override readonly name = "JobLeaseLostError"
  constructor(readonly jobId: string) {
    super(`Lease lost for job ${jobId}`)
  }
}

export interface JobWorkerOptions<Payload, Result> {
  readonly driver: JobDriver<Payload, Result>
  readonly execute: JobExecutor<Payload, Result>
  readonly workerId?: string
  readonly concurrency?: number | (() => MaybePromise<number>)
  readonly idleTimeoutMs?: number
  readonly leaseDurationMs?: number
  readonly maxAttempts?: number
  readonly retryDelayMs?: (attempt: number) => number
  readonly now: () => number
  readonly sleep?: (durationMs: number, signal: AbortSignal) => Promise<void>
  readonly onError?: (error: unknown) => MaybePromise<void>
}

export interface JobWorkerSnapshot {
  readonly running: boolean
  readonly activeCount: number
  readonly capacity: number | undefined
  readonly lastAdmitAt: number | undefined
  readonly lastClaimAt: number | undefined
  readonly nextWakeAt: number | undefined
  readonly activeJobIds: ReadonlyArray<string>
}

export interface JobWorker {
  readonly workerId: string
  readonly running: boolean
  snapshot(): JobWorkerSnapshot
  start(): void
  quiesce(): void
  stop(): Promise<void>
  wake(): void
  runOnce(): Promise<number>
}

const positiveInt = (value: number, label: string): number => {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TypeError(`${label} must be a positive safe integer`)
  }
  return value
}

const failureText = (cause: unknown): string =>
  redactedFailureText(
    cause instanceof Error ? `${cause.name}: ${cause.message}` : errorMessage(cause)
  ) || "Job execution failed"

const defaultRetryDelay = (attempt: number): number =>
  backoffDelayMs({ initialMs: 1_000, maxMs: 60_000 }, attempt)

export const makeJobWorker = <Payload, Result>(
  options: JobWorkerOptions<Payload, Result>
): JobWorker => {
  const { driver, execute, now } = options
  const concurrency = options.concurrency ?? 1
  if (typeof concurrency === "number") positiveInt(concurrency, "concurrency")
  const idleTimeoutMs = positiveInt(options.idleTimeoutMs ?? 60_000, "idleTimeoutMs")
  const leaseDurationMs = positiveInt(options.leaseDurationMs ?? 30_000, "leaseDurationMs")
  const maxAttempts = positiveInt(options.maxAttempts ?? 5, "maxAttempts")
  const workerId = options.workerId?.trim() || globalThis.crypto.randomUUID()
  const sleep = options.sleep ?? stdSleep
  const retryDelay = options.retryDelayMs ?? defaultRetryDelay
  const active = new Map<string, { controller: AbortController; lease: JobLease<Payload> }>()
  const pending = new Set<Promise<void>>()
  let capacity: number | undefined
  let lastAdmitAt: number | undefined
  let lastClaimAt: number | undefined
  let nextWakeAt: number | undefined
  let claiming: Promise<ReadonlyArray<Promise<void>>> | undefined
  let loop: Promise<void> | undefined
  let stopping = false
  let accepting = true
  let recovered = false
  let wakeRequested = false
  let interruptIdle: (() => void) | undefined

  const report = async (cause: unknown): Promise<void> => {
    try {
      await options.onError?.(cause)
    } catch {}
  }

  const safely = async (fn: () => MaybePromise<unknown>): Promise<void> => {
    try {
      await fn()
    } catch (cause) {
      await report(cause)
    }
  }

  const renewLoop = async (state: { controller: AbortController; lease: JobLease<Payload> }) => {
    const interval = Math.max(1, Math.floor(leaseDurationMs / 2))
    while (!state.controller.signal.aborted) {
      try {
        await sleep(interval, state.controller.signal)
      } catch {
        return
      }
      if (state.controller.signal.aborted) return
      try {
        state.lease = await driver.renew({
          id: state.lease.id,
          token: state.lease.token,
          workerId,
          now: now(),
          leaseDurationMs
        })
      } catch (cause) {
        state.controller.abort(cause)
        await report(cause)
        return
      }
    }
  }

  const nextRetryAt = async (attempt: number): Promise<number | null> => {
    if (attempt >= maxAttempts) return null
    let delay: number
    try {
      delay = retryDelay(attempt)
    } catch (cause) {
      await report(cause)
      delay = defaultRetryDelay(attempt)
    }
    return (
      now() +
      (Number.isFinite(delay) && delay >= 0 ? Math.floor(delay) : defaultRetryDelay(attempt))
    )
  }

  const process = async (initial: JobLease<Payload>): Promise<void> => {
    const release = (lease: JobLeaseRef) =>
      safely(() => driver.release({ id: lease.id, token: lease.token, releasedAt: now() }))
    if (stopping || !accepting) return release(initial)
    const controller = new AbortController()
    const key = `${initial.id}\0${initial.token}`
    const state = { controller, lease: initial }
    const failWithBackoff = (cause: unknown) =>
      safely(async () =>
        driver.fail({
          id: state.lease.id,
          token: state.lease.token,
          failedAt: now(),
          error: failureText(cause),
          retryAt: await nextRetryAt(initial.attempt)
        })
      )
    active.set(key, state)
    const renewal = renewLoop(state)
    try {
      let result: Result
      try {
        result = await execute(initial, { signal: controller.signal })
        if (controller.signal.aborted) {
          throw controller.signal.reason ?? new JobLeaseLostError(initial.id)
        }
      } catch (cause) {
        if (stopping) await release(state.lease)
        else {
          if (!(cause instanceof JobLeaseLostError) && !controller.signal.aborted) {
            await failWithBackoff(cause)
          }
          await report(cause)
        }
        return
      }
      try {
        await driver.complete({
          id: state.lease.id,
          token: state.lease.token,
          completedAt: now(),
          result
        })
      } catch (cause) {
        await report(cause)
        await failWithBackoff(cause)
      }
    } finally {
      controller.abort()
      await renewal
      active.delete(key)
    }
  }

  function wake(): void {
    wakeRequested = true
    interruptIdle?.()
  }

  const admit = (): Promise<ReadonlyArray<Promise<void>>> =>
    (claiming ??= (async () => {
      if (!accepting) return []
      if (!recovered) {
        await driver.recoverExpired(now())
        recovered = true
      }
      lastAdmitAt = now()
      capacity =
        typeof concurrency === "number"
          ? concurrency
          : positiveInt(await concurrency(), "concurrency")
      const limit = capacity - pending.size
      if (stopping || !accepting || limit <= 0) return []
      const leases = await driver.claim({ workerId, limit, now: now(), leaseDurationMs })
      lastClaimAt = now()
      return leases.map((lease) => {
        const execution = process(lease)
          .catch(report)
          .finally(() => {
            pending.delete(execution)
            wake()
          })
        pending.add(execution)
        return execution
      })
    })().finally(() => {
      claiming = undefined
    }))

  const run = async (): Promise<void> => {
    try {
      while (!stopping) {
        wakeRequested = false
        const delay = await (async () => {
          if (!accepting) return idleTimeoutMs
          const executions = await admit()
          if (executions.length > 0) return undefined
          const at = now()
          const due = await driver.nextDueAt(at)
          return due === undefined || due <= at
            ? idleTimeoutMs
            : Math.min(idleTimeoutMs, Math.max(0, due - now()))
        })().catch(async (cause: unknown) => {
          await report(cause)
          return Math.min(1_000, idleTimeoutMs)
        })
        if (delay === undefined || stopping || wakeRequested) continue
        const controller = new AbortController()
        interruptIdle = () => controller.abort()
        nextWakeAt = now() + delay
        try {
          await sleep(delay, controller.signal)
        } catch {
        } finally {
          interruptIdle = undefined
          nextWakeAt = undefined
        }
      }
    } finally {
      for (const state of active.values())
        state.controller.abort(new DOMException("The job was cancelled", "AbortError"))
      await Promise.allSettled(pending)
    }
  }

  return {
    workerId,
    get running() {
      return loop !== undefined && !stopping && accepting
    },
    snapshot: () => ({
      running: loop !== undefined && !stopping && accepting,
      activeCount: pending.size,
      capacity,
      lastAdmitAt,
      lastClaimAt,
      nextWakeAt,
      activeJobIds: [...active.values()].map(({ lease }) => lease.id)
    }),
    start() {
      if (loop !== undefined) return
      stopping = false
      accepting = true
      loop = run()
    },
    quiesce() {
      accepting = false
      interruptIdle?.()
    },
    async stop() {
      const current = loop
      if (current === undefined) return
      stopping = true
      interruptIdle?.()
      for (const state of active.values())
        state.controller.abort(new DOMException("The job was cancelled", "AbortError"))
      await current
      if (loop === current) loop = undefined
    },
    wake,
    async runOnce() {
      if (!accepting) return 0
      const executions = await admit()
      await Promise.all(executions)
      return executions.length
    }
  }
}
