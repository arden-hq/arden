const COMPACT_THRESHOLD = 64

const abortError = (signal: AbortSignal): Error => {
  const reason: unknown = signal.reason
  if (reason instanceof Error) return reason
  const message = typeof reason === "string" && reason.length > 0 ? reason : "Operation aborted"
  return new Error(message)
}

export const waitForPromiseOrAbort = async <A>(
  promise: Promise<A>,
  signal: AbortSignal
): Promise<A> => {
  const aborted = Promise.withResolvers<never>()
  const onAbort = (): void => aborted.reject(abortError(signal))
  signal.addEventListener("abort", onAbort, { once: true })
  if (signal.aborted) onAbort()
  try {
    return await Promise.race([aborted.promise, promise])
  } finally {
    signal.removeEventListener("abort", onAbort)
  }
}

interface SemaphoreWaiter {
  settled: boolean
  readonly grant: (release: () => void) => void
  readonly cleanup: () => void
}

export interface AbortableSemaphore {
  readonly acquire: (signal: AbortSignal) => Promise<() => void>
}

export const makeAbortableSemaphore = (
  permits: number,
  onIdle?: () => void
): AbortableSemaphore => {
  if (!Number.isInteger(permits) || permits < 1) {
    throw new RangeError(`Semaphore permits must be a positive integer, got ${permits}`)
  }
  let available = permits
  let queue: Array<SemaphoreWaiter | undefined> = []
  let head = 0

  const compact = (): void => {
    if (head >= queue.length) {
      queue = []
      head = 0
      return
    }
    if (head >= COMPACT_THRESHOLD && head * 2 >= queue.length) {
      queue = queue.slice(head)
      head = 0
    }
  }

  const nextActive = (): SemaphoreWaiter | undefined => {
    while (head < queue.length) {
      const waiter = queue[head]
      queue[head] = undefined
      head += 1
      if (waiter !== undefined && !waiter.settled) {
        compact()
        return waiter
      }
    }
    compact()
    return undefined
  }

  const release = (): void => {
    const waiter = nextActive()
    if (waiter !== undefined) {
      waiter.settled = true
      waiter.cleanup()
      waiter.grant(makeReleaser())
      return
    }
    available += 1
    if (available === permits) onIdle?.()
  }

  const makeReleaser = (): (() => void) => {
    let released = false
    return () => {
      if (released) return
      released = true
      release()
    }
  }

  return {
    acquire: (signal) => {
      if (signal.aborted) return Promise.reject(abortError(signal))
      if (available > 0) {
        available -= 1
        return Promise.resolve(makeReleaser())
      }
      return new Promise((resolve, reject) => {
        const onAbort = (): void => {
          if (waiter.settled) return
          waiter.settled = true
          reject(abortError(signal))
        }
        const waiter: SemaphoreWaiter = {
          settled: false,
          grant: resolve,
          cleanup: () => signal.removeEventListener("abort", onAbort)
        }
        signal.addEventListener("abort", onAbort, { once: true })
        queue.push(waiter)
      })
    }
  }
}

interface LockWaiter {
  readonly write: boolean
  settled: boolean
  released: boolean
  readonly grant: (release: () => void) => void
  readonly cleanup: () => void
}

export interface AbortableReadWriteLock {
  readonly acquire: (write: boolean, signal: AbortSignal) => Promise<() => void>
}

export const makeAbortableReadWriteLock = (): AbortableReadWriteLock => {
  let queue: Array<LockWaiter | undefined> = []
  let head = 0
  let readers = 0
  let writer = false

  const compact = (): void => {
    if (head >= queue.length) {
      queue = []
      head = 0
      return
    }
    if (head >= COMPACT_THRESHOLD && head * 2 >= queue.length) {
      queue = queue.slice(head)
      head = 0
    }
  }

  const peekActive = (): LockWaiter | undefined => {
    while (head < queue.length) {
      const waiter = queue[head]
      if (waiter !== undefined && !waiter.settled) return waiter
      queue[head] = undefined
      head += 1
    }
    compact()
    return undefined
  }

  const dequeueActive = (): LockWaiter | undefined => {
    const waiter = peekActive()
    if (waiter === undefined) return undefined
    queue[head] = undefined
    head += 1
    compact()
    return waiter
  }

  const release = (waiter: LockWaiter): void => {
    if (waiter.released) return
    waiter.released = true
    if (waiter.write) writer = false
    else readers -= 1
    drain()
  }

  const grant = (waiter: LockWaiter): void => {
    waiter.settled = true
    waiter.cleanup()
    if (waiter.write) writer = true
    else readers += 1
    waiter.grant(() => release(waiter))
  }

  const grantQueuedReaders = (): void => {
    for (let next = peekActive(); next !== undefined && !next.write; next = peekActive()) {
      const reader = dequeueActive()
      if (reader !== undefined) grant(reader)
    }
  }

  const drain = (): void => {
    if (writer) return
    if (readers > 0) {
      grantQueuedReaders()
      return
    }
    const first = dequeueActive()
    if (first === undefined) return
    grant(first)
    if (first.write) return
    grantQueuedReaders()
  }

  return {
    acquire: (write, signal) => {
      if (signal.aborted) return Promise.reject(abortError(signal))
      if (!write && !writer && peekActive() === undefined) {
        readers += 1
        let released = false
        return Promise.resolve(() => {
          if (released) return
          released = true
          readers -= 1
          drain()
        })
      }
      if (write && !writer && readers === 0 && peekActive() === undefined) {
        writer = true
        let released = false
        return Promise.resolve(() => {
          if (released) return
          released = true
          writer = false
          drain()
        })
      }
      return new Promise((resolve, reject) => {
        const onAbort = (): void => {
          if (waiter.settled) return
          waiter.settled = true
          reject(abortError(signal))
          drain()
        }
        const waiter: LockWaiter = {
          write,
          settled: false,
          released: false,
          grant: resolve,
          cleanup: () => signal.removeEventListener("abort", onAbort)
        }
        signal.addEventListener("abort", onAbort, { once: true })
        queue.push(waiter)
        drain()
      })
    }
  }
}
