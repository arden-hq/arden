import { Context, Effect, Layer, Predicate, Schema, Scope, Stream } from "effect"
import { encoder as sseEncoder, type Event as SseEvent } from "effect/unstable/encoding/Sse"
import {
  type Headers,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse
} from "effect/unstable/http"
import { ChatStreamError } from "../chat/events.js"
import { StructuredCompletionError } from "../models/structured-completion.js"
import { WikiError } from "../wiki/errors.js"
import {
  completionErrorToHttp,
  failureToResponse,
  isStoreReason,
  logStoreFailure,
  storeErrorToHttp,
  wikiErrorToHttp
} from "./errors.js"

type RouteMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE"

export interface RouteEntry {
  readonly method: RouteMethod
  readonly path: HttpRouter.PathInput
  readonly query?: Schema.Top
}

type ParamsInput = Schema.Struct.Fields
type QueryInput = Schema.Top | Schema.Struct.Fields
type PayloadInput = Schema.Top

type DecodedParams<P extends ParamsInput | undefined> = P extends ParamsInput
  ? Schema.Struct<P>["Type"]
  : Record<string, string | undefined>

type DecodedQuery<Q extends QueryInput | undefined> = Q extends Schema.Top
  ? Q["Type"]
  : Q extends Schema.Struct.Fields
    ? Schema.Struct<Q>["Type"]
    : Record<string, string | ReadonlyArray<string> | undefined>

type DecodedPayload<B extends PayloadInput | undefined> = B extends Schema.Top
  ? B["Type"]
  : undefined

interface RouteSpec<
  S extends Schema.Top,
  P extends ParamsInput | undefined = undefined,
  Q extends QueryInput | undefined = undefined,
  B extends PayloadInput | undefined = undefined
> {
  readonly success: S
  readonly params?: P
  readonly query?: Q
  readonly payload?: B
  readonly status?: number
}

export const RawResponse = Schema.declare(HttpServerResponse.isHttpServerResponse)

interface RouteInput<
  P extends ParamsInput | undefined,
  Q extends QueryInput | undefined,
  B extends PayloadInput | undefined
> {
  readonly params: DecodedParams<P>
  readonly query: DecodedQuery<Q>
  readonly payload: DecodedPayload<B>
  readonly request: HttpServerRequest.HttpServerRequest
}

type RouteHandler<
  Ctx,
  S extends Schema.Top,
  P extends ParamsInput | undefined,
  Q extends QueryInput | undefined,
  B extends PayloadInput | undefined
> = (input: RouteInput<P, Q, B>, ctx: Ctx) => Effect.Effect<S["Type"], unknown, Scope.Scope>

interface DefinedRoute<Ctx> extends RouteEntry {
  readonly build: (ctx: Ctx, services: Context.Context<never>) => HttpRouter.Route<never, never>
}

export interface RouteGroup<R = never> {
  readonly endpoints: ReadonlyArray<RouteEntry>
  readonly layer: Layer.Layer<never, never, HttpRouter.HttpRouter | R>
}

interface RouteAdder<Ctx> {
  <
    S extends Schema.Top,
    P extends ParamsInput | undefined = undefined,
    Q extends QueryInput | undefined = undefined,
    B extends PayloadInput | undefined = undefined
  >(
    path: HttpRouter.PathInput,
    spec: RouteSpec<S, P, Q, B>,
    handler: RouteHandler<Ctx, S, P, Q, B>
  ): DefinedRoute<Ctx>
}

export interface RouteBuilder<Ctx> {
  readonly get: RouteAdder<Ctx>
  readonly post: RouteAdder<Ctx>
  readonly put: RouteAdder<Ctx>
  readonly patch: RouteAdder<Ctx>
  readonly delete: RouteAdder<Ctx>
}

const isStoreErrorShape = (
  value: unknown
): value is {
  readonly reason: Parameters<typeof storeErrorToHttp>[0]["reason"]
  readonly message: string
  readonly operation?: string | undefined
  readonly cause?: unknown
} =>
  Predicate.isObject(value) &&
  "reason" in value &&
  isStoreReason(value.reason) &&
  "message" in value &&
  Predicate.isString(value.message)

const decodePayload = (schema: Schema.Top) => {
  const fromJson = Schema.decodeUnknownEffect(Schema.fromJsonString(schema))
  const fromUnknown = Schema.decodeUnknownEffect(schema)
  return Effect.fn("http.decodePayload")(function* (request: HttpServerRequest.HttpServerRequest) {
    const rawType = request.headers["content-type"] ?? "application/json"
    const mediaType = (rawType.split(";")[0] ?? "").trim().toLowerCase()
    if (mediaType !== "application/json") {
      return yield* Effect.fail(
        HttpServerResponse.text(`Unsupported content-type: ${mediaType}`, { status: 415 })
      )
    }
    const text = yield* request.text.pipe(Effect.orDie)
    const decoded = text === "" ? fromUnknown(undefined) : fromJson(text)
    return yield* decoded.pipe(Effect.mapError(() => HttpServerResponse.empty({ status: 400 })))
  })
}

const toQuerySchema = (query: QueryInput): Schema.Top =>
  Schema.isSchema(query) ? query : Schema.Struct(query)

const handleRouteError = (
  method: RouteMethod,
  path: string,
  error: unknown
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  const direct = failureToResponse(error)
  if (direct !== null) {
    return direct.status >= 500
      ? Effect.logError(`${method} ${path} answered ${direct.status}`, error).pipe(
          Effect.as(direct)
        )
      : Effect.succeed(direct)
  }
  if (error instanceof StructuredCompletionError) {
    const mapped = failureToResponse(completionErrorToHttp(error))
    if (mapped !== null) {
      return mapped.status >= 500
        ? Effect.logError(`${method} ${path} answered ${mapped.status}`, error).pipe(
            Effect.as(mapped)
          )
        : Effect.succeed(mapped)
    }
  }
  if (error instanceof WikiError) {
    const mapped = failureToResponse(wikiErrorToHttp(error))
    if (mapped !== null) {
      return mapped.status >= 500
        ? Effect.logError(`${method} ${path} answered ${mapped.status}`, error).pipe(
            Effect.as(mapped)
          )
        : Effect.succeed(mapped)
    }
  }
  if (isStoreErrorShape(error)) {
    return logStoreFailure(error).pipe(
      Effect.map(
        () =>
          failureToResponse(storeErrorToHttp(error)) ?? HttpServerResponse.empty({ status: 500 })
      )
    )
  }
  if (error instanceof ChatStreamError) {
    return Effect.logError(`${method} ${path} stream failed`, error).pipe(
      Effect.as(HttpServerResponse.empty({ status: 500 }))
    )
  }
  return Effect.logError(`${method} ${path} answered 500`, error).pipe(
    Effect.as(HttpServerResponse.empty({ status: 500 }))
  )
}

const makeRoute = <
  Ctx,
  S extends Schema.Top,
  P extends ParamsInput | undefined = undefined,
  Q extends QueryInput | undefined = undefined,
  B extends PayloadInput | undefined = undefined
>(
  method: RouteMethod,
  path: HttpRouter.PathInput,
  spec: RouteSpec<S, P, Q, B>,
  handler: RouteHandler<Ctx, S, P, Q, B>
): DefinedRoute<Ctx> => {
  const encodeSuccess = Schema.encodeUnknownEffect(spec.success)
  const decodeParams =
    spec.params === undefined ? undefined : Schema.decodeUnknownEffect(Schema.Struct(spec.params))
  const querySchema = spec.query === undefined ? undefined : toQuerySchema(spec.query)
  const decodeQuery =
    querySchema === undefined ? undefined : Schema.decodeUnknownEffect(querySchema)
  const decodeBody = spec.payload === undefined ? undefined : decodePayload(spec.payload)
  const status = spec.status ?? 200
  return {
    method,
    path,
    ...(querySchema === undefined ? {} : { query: querySchema }),
    build: (ctx, services) =>
      HttpRouter.route(
        method,
        path,
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const routeContext = yield* HttpRouter.RouteContext
          const rawQuery = yield* HttpServerRequest.ParsedSearchParams
          const params =
            decodeParams === undefined
              ? routeContext.params
              : yield* decodeParams(routeContext.params).pipe(
                  Effect.mapError(() => HttpServerResponse.empty({ status: 400 }))
                )
          const query =
            decodeQuery === undefined
              ? rawQuery
              : yield* decodeQuery(rawQuery).pipe(
                  Effect.mapError(() => HttpServerResponse.empty({ status: 400 }))
                )
          const payload = decodeBody === undefined ? undefined : yield* decodeBody(request)
          const result = yield* handler(
            {
              params: params as DecodedParams<P>,
              query: query as DecodedQuery<Q>,
              payload: payload as DecodedPayload<B>,
              request
            },
            ctx
          )
          if (HttpServerResponse.isHttpServerResponse(result)) return result
          const encoded = yield* encodeSuccess(result)
          if (encoded === undefined) return HttpServerResponse.empty({ status })
          return HttpServerResponse.jsonUnsafe(encoded, { status })
        }).pipe(
          Effect.catch((error) => handleRouteError(method, path, error)),
          Effect.provideContext(services)
        ) as Effect.Effect<
          HttpServerResponse.HttpServerResponse,
          never,
          | HttpServerRequest.HttpServerRequest
          | HttpRouter.RouteContext
          | HttpServerRequest.ParsedSearchParams
          | Scope.Scope
        >
      )
  }
}

const makeMethod =
  <Ctx>(method: RouteMethod): RouteAdder<Ctx> =>
  (path, spec, handler) =>
    makeRoute(method, path, spec, handler)

export const defineRoutes = <Ctx, RInit>(
  init: Effect.Effect<Ctx, never, RInit>,
  define: (route: RouteBuilder<Ctx>) => ReadonlyArray<DefinedRoute<Ctx>>
): RouteGroup<Exclude<RInit, Scope.Scope>> => {
  const routes = define({
    get: makeMethod<Ctx>("GET"),
    post: makeMethod<Ctx>("POST"),
    put: makeMethod<Ctx>("PUT"),
    patch: makeMethod<Ctx>("PATCH"),
    delete: makeMethod<Ctx>("DELETE")
  })
  const endpoints: ReadonlyArray<RouteEntry> = routes.map(({ method, path, query }) =>
    query === undefined ? { method, path } : { method, path, query }
  )
  const layer = HttpRouter.use(
    Effect.fn("http.registerRoutes")(function* (router) {
      const ctx = yield* init
      const services = Context.omit(Scope.Scope)(yield* Effect.context())
      yield* router.addAll(routes.map((route) => route.build(ctx, services)))
    })
  )
  return { endpoints, layer }
}

const STREAM_FAILURE_EVENT = "effect/httpapi/stream/failure"

export const sseResponse = <E>(
  stream: Stream.Stream<SseEvent, E>,
  headers?: Headers.Input
): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.stream(
    stream.pipe(
      Stream.catchCause((cause) =>
        Stream.succeed<SseEvent>({
          _tag: "Event",
          id: undefined,
          event: STREAM_FAILURE_EVENT,
          data: JSON.stringify(cause)
        })
      ),
      Stream.map((event) => sseEncoder.write(event)),
      Stream.encodeText
    ),
    {
      status: 200,
      contentType: "text/event-stream",
      ...(headers === undefined ? {} : { headers })
    }
  )
