import { SERVER_BOOT_HEADER } from "@arden-hq/protocol/daemon"
import { Cause, Effect } from "effect"
import {
  type HttpMethod,
  HttpRouter,
  HttpServerError,
  HttpServerRequest,
  HttpServerResponse
} from "effect/unstable/http"
import { randomUUID } from "node:crypto"
import { ServerLifecycle } from "../../runtime/lifecycle.js"

const UUID_REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const READ_METHODS: ReadonlySet<HttpMethod.HttpMethod> = new Set(["GET", "HEAD", "OPTIONS"])

export const isRequestId = (value: string | undefined): value is string =>
  value !== undefined && UUID_REQUEST_ID.test(value)

export const BootIdMiddleware = HttpRouter.middleware(
  Effect.gen(function* () {
    const bootId = yield* Effect.sync(randomUUID)
    return (httpApp) =>
      Effect.map(httpApp, (response) =>
        HttpServerResponse.setHeader(response, SERVER_BOOT_HEADER, bootId)
      )
  }),
  { global: true }
)

export const LifecycleMiddleware = HttpRouter.middleware(
  Effect.gen(function* () {
    const lifecycle = yield* ServerLifecycle
    return Effect.fn("LifecycleMiddleware")(function* <E, R>(
      httpApp: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
    ) {
      const request = yield* HttpServerRequest.HttpServerRequest
      if (lifecycle.isAccepting() || READ_METHODS.has(request.method)) return yield* httpApp
      return HttpServerResponse.empty({ status: 503 })
    })
  }),
  { global: true }
)

const withRequestId = Effect.fn("RequestIdMiddleware")(function* <E, R>(
  httpApp: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
) {
  const request = yield* HttpServerRequest.HttpServerRequest
  const supplied = request.headers["x-request-id"]
  const requestId = isRequestId(supplied) ? supplied : yield* Effect.sync(randomUUID)
  const response = yield* httpApp.pipe(
    Effect.annotateLogs("request_id", requestId),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logError(cause).pipe(
            Effect.andThen(HttpServerError.causeResponse(cause)),
            Effect.map(([res]) => res)
          )
    )
  )
  if (response.status >= 500) {
    yield* Effect.logError("Request answered 5xx").pipe(
      Effect.annotateLogs({
        request_id: requestId,
        method: request.method,
        resource: `/${request.url.split(/[/?#]/).find((segment) => segment !== "") ?? ""}`,
        status: response.status
      })
    )
  }
  return HttpServerResponse.setHeader(response, "x-request-id", requestId)
})

export const RequestIdMiddleware = HttpRouter.middleware((httpApp) => withRequestId(httpApp), {
  global: true
})
