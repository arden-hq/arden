export const hasAbortName = (cause: { readonly name: string }): boolean =>
  cause.name === "AbortError"

export const abortError = (): Error => {
  const error = new Error("The operation was aborted")
  error.name = "AbortError"
  return error
}

export const isAbortError = (cause: unknown): cause is Error =>
  cause instanceof Error && hasAbortName(cause)

export const raceAbort = <A>(promise: Promise<A>, signal?: AbortSignal): Promise<A> => {
  if (signal === undefined) return promise
  if (signal.aborted) {
    promise.catch(() => undefined)
    return Promise.reject(abortError())
  }
  return new Promise<A>((resolve, reject) => {
    const onAbort = () => reject(abortError())
    signal.addEventListener("abort", onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort)
        resolve(value)
      },
      (cause) => {
        signal.removeEventListener("abort", onAbort)
        reject(cause)
      }
    )
  })
}
