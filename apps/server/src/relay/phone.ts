import { ANONYMOUS_FRAME, SSE_FRAME_ID, type SseFrameId } from "@arden-hq/protocol"
import {
  ANSWER_SHAPE,
  APPROVAL_REPLY,
  APPROVED_AS,
  ARGUMENT_EDITS,
  CANCEL_TARGET,
  CHAT_CAPTURE,
  DECISION_ASKED,
  FOLDER_ATTACH,
  RELAY_COMMAND,
  REQUESTED_MODE,
  SENT_FROM,
  STANDING_GRANT,
  TOOL_DECISION
} from "@arden-hq/protocol/chat"
import { QUESTION_TEXT } from "@arden-hq/protocol/runs"
import { sessionRoutes, type CreateSessionRequest } from "@arden-hq/protocol/sessions"
import {
  APP_MESSAGE_TAG,
  COMMAND_ACK_STATE,
  COMMAND_KIND,
  type CommandAckState,
  type CommandKind,
  type CommandMessage,
  type EventMessage,
  type HttpMethod,
  type MacMessage,
  type PhoneMessage,
  type ResetMessage
} from "@arden-hq/relay-protocol"
import { errorMessage } from "@arden-hq/std/errors"
import { ladderDelayMs } from "@arden-hq/std/retry"
import { sleep } from "@arden-hq/std/sleep"
import { after, type Timer } from "@arden-hq/std/timer"
import { Option, Predicate, Schema } from "effect"
import { RELAY_COMMAND_STATE, type PushTarget } from "../persistence/relay/store.js"
import { HealthSyncPayloadSchema } from "../persistence/health/store.js"
import { currentMillis } from "../runtime/clock.js"
import {
  sessionChatModel,
  sessionName,
  sessionOrigin,
  sessionSpace
} from "../sessions/session-states.js"
import type { CommandLog, Loopback, LoopbackResponse, RelayLog } from "./ports.js"

const RELAY_BASE = new URL("http://relay.invalid")
const CHAT_MESSAGE_PATH = "/chat/message"
const ALLOWED_ROUTES: ReadonlyArray<{
  readonly method: "GET" | "POST"
  readonly pattern: RegExp
  readonly query: ReadonlySet<string>
}> = [
  { method: "GET", pattern: /^\/mobile\/home$/, query: new Set() },
  { method: "GET", pattern: /^\/mobile\/spaces$/, query: new Set() },
  {
    method: "GET",
    pattern: /^\/mobile\/sessions\/[^/]+\/conversation$/,
    query: new Set(["before"])
  },
  { method: "POST", pattern: /^\/spaces\/[^/]+\/conversation$/, query: new Set() },
  { method: "POST", pattern: /^\/sessions\/[^/]+\/read$/, query: new Set() }
]

type StreamRoute = { readonly kind: "bus" | "chat"; readonly path: string }

const normalizePath = (path: string): URL | undefined => {
  if (!path.startsWith("/") || path.startsWith("//")) return undefined
  try {
    const url = new URL(path, RELAY_BASE)
    return url.host === RELAY_BASE.host && url.hash === "" ? url : undefined
  } catch {
    return undefined
  }
}

const allowedRequest = (
  method: HttpMethod,
  path: string
): { readonly method: "GET" | "POST"; readonly path: string } | undefined => {
  const url = normalizePath(path)
  if (url === undefined) return undefined
  const route = ALLOWED_ROUTES.find(
    (candidate) => candidate.method === method && candidate.pattern.test(url.pathname)
  )
  if (route === undefined) return undefined
  for (const key of url.searchParams.keys()) if (!route.query.has(key)) return undefined
  return { method: route.method, path: `${url.pathname}${url.search}` }
}

const allowedStream = (path: string): StreamRoute | undefined => {
  const url = normalizePath(path)
  if (url === undefined || url.search !== "") return undefined
  if (url.pathname === "/automations/events") return { kind: "bus", path: url.pathname }
  return /^\/chat\/events\/[^/]+$/.test(url.pathname)
    ? { kind: "chat", path: url.pathname }
    : undefined
}

const Id = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))
const Words = Schema.String.check(Schema.isMaxLength(100_000))
const Images = Schema.optionalKey(
  Schema.Array(
    Schema.Struct({
      media_type: Schema.Literals(["image/png", "image/jpeg"]),
      data: Schema.String.check(Schema.isMinLength(1))
    })
  ).check(Schema.isMaxLength(4))
)

const CommandSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(COMMAND_KIND.send),
    args: Schema.Struct({
      session_id: Id,
      text: Words,
      images: Images,
      reply_to: Schema.optionalKey(
        Schema.Struct({
          message_id: Id,
          role: Schema.Literals(["user", "assistant"]),
          content: Words
        })
      )
    })
  }),
  Schema.Struct({
    kind: Schema.Literal(COMMAND_KIND.answer),
    args: Schema.Struct({
      question_id: Id,
      text: Schema.String,
      option_id: Schema.optionalKey(Schema.NullOr(Id)),
      option_ids: Schema.optionalKey(
        Schema.Array(Id).check(Schema.isMinLength(1), Schema.isMaxLength(6))
      )
    })
  }),
  Schema.Struct({
    kind: Schema.Literal(COMMAND_KIND.decide),
    args: Schema.Struct({
      run_id: Id,
      tool_id: Id,
      approve: Schema.Boolean,
      asked_at: Schema.optionalKey(Id)
    })
  }),
  Schema.Struct({
    kind: Schema.Literal(COMMAND_KIND.stop),
    args: Schema.Struct({ session_id: Id })
  }),
  Schema.Struct({
    kind: Schema.Literal(COMMAND_KIND.capture),
    args: Schema.Struct({
      text: Words,
      space_id: Schema.optionalKey(Schema.NullOr(Id)),
      images: Images
    })
  }),
  Schema.Struct({
    kind: Schema.Literal(COMMAND_KIND.register_push),
    args: Schema.Struct({
      token: Schema.String.check(Schema.isPattern(/^[0-9a-fA-F]{64,200}$/)),
      environment: Schema.Literals(["sandbox", "production"]),
      topic: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9.-]{1,128}$/))
    })
  }),
  Schema.Struct({
    kind: Schema.Literal(COMMAND_KIND.set_keep_awake),
    args: Schema.Struct({ on: Schema.Boolean })
  }),
  Schema.Struct({
    kind: Schema.Literal(COMMAND_KIND.set_muted_spaces),
    args: Schema.Struct({
      space_ids: Schema.Array(Id).check(Schema.isMaxLength(500))
    })
  }),
  Schema.Struct({
    kind: Schema.Literal(COMMAND_KIND.sync_health),
    args: HealthSyncPayloadSchema
  })
])

type Command = typeof CommandSchema.Type
const decodeCommandValue = Schema.decodeUnknownOption(CommandSchema)
const decodeCommand = (kind: CommandKind, args: unknown): Command | undefined =>
  Option.getOrUndefined(decodeCommandValue({ kind, args }, { onExcessProperty: "ignore" }))

export type CommandOutcome = {
  readonly state: CommandAckState
  readonly result: Schema.Json | undefined
}

const ok = (response: LoopbackResponse): boolean => response.status >= 200 && response.status < 300

const rejected = (message: string): CommandOutcome => ({
  state: COMMAND_ACK_STATE.rejected,
  result: { message }
})

const FALLBACK_FAILURE = "Your Mac couldn't do that."

const failureMessage = (path: string, response: LoopbackResponse): string => {
  const body = response.body
  if (Predicate.isObject(body) && "message" in body) {
    const value = body.message
    if (typeof value === "string" && value.trim() !== "") return value
  }
  switch (response.status) {
    case 503:
      return path === CHAT_MESSAGE_PATH
        ? "Arden has no model set up on your Mac right now."
        : FALLBACK_FAILURE
    case 409:
      return "That was already handled."
    case 404:
      return "That's no longer there."
    default:
      return FALLBACK_FAILURE
  }
}

const messageBody = (input: {
  readonly sessionId: string
  readonly text: string
  readonly clientId: string
  readonly images: ReadonlyArray<{ readonly media_type: string; readonly data: string }> | undefined
  readonly replyTo: Schema.Json
  readonly capture: Schema.Json
}): Schema.Json => ({
  session_id: input.sessionId,
  message: input.text,
  client_id: input.clientId,
  images: (input.images ?? []).map(({ media_type, data }) => ({ type: "image", media_type, data })),
  reply_to: input.replyTo,
  approval_reply: { kind: APPROVAL_REPLY.none },
  approval_mode: { kind: REQUESTED_MODE.current },
  sent_from: { kind: SENT_FROM.typed },
  capture: input.capture,
  output_schema: { kind: ANSWER_SHAPE.free }
})

interface Call {
  readonly path: string
  readonly response: LoopbackResponse
}

const refusal = ({ path, response }: Call): CommandOutcome =>
  rejected(failureMessage(path, response))

const settled = (call: Call): CommandOutcome =>
  ok(call.response) ? { state: COMMAND_ACK_STATE.done, result: call.response.body } : refusal(call)

export const runCommand = async (
  loopback: Loopback,
  cid: string,
  command: Exclude<
    Command,
    {
      readonly kind:
        | typeof COMMAND_KIND.register_push
        | typeof COMMAND_KIND.set_keep_awake
        | typeof COMMAND_KIND.set_muted_spaces
        | typeof COMMAND_KIND.sync_health
    }
  >
): Promise<CommandOutcome> => {
  const post = async (path: string, body: Schema.Json): Promise<Call> => ({
    path,
    response: await loopback.request({ method: "POST", path, body })
  })
  switch (command.kind) {
    case COMMAND_KIND.send:
      return settled(
        await post(
          CHAT_MESSAGE_PATH,
          messageBody({
            sessionId: command.args.session_id,
            text: command.args.text,
            clientId: cid,
            images: command.args.images,
            replyTo: command.args.reply_to === undefined ? [] : [command.args.reply_to],
            capture: { kind: CHAT_CAPTURE.none }
          })
        )
      )
    case COMMAND_KIND.answer: {
      const { option_id: choice, option_ids: choices, text, question_id } = command.args
      const words = text.trim()
      const answer = (() => {
        if (choices !== undefined)
          return {
            kind: "choices",
            choice_ids: choices,
            typed:
              words === ""
                ? { kind: QUESTION_TEXT.none }
                : { kind: QUESTION_TEXT.given, text: words }
          }
        if (choice === undefined || choice === null) return { kind: "text", text }
        return { kind: "choice", choice_id: choice }
      })()
      return settled(
        await post(`/chat/questions/${encodeURIComponent(question_id)}/answer`, {
          client_id: cid,
          answer
        })
      )
    }
    case COMMAND_KIND.decide:
      return settled(
        await post("/tools/result", {
          run_id: command.args.run_id,
          tool_id: command.args.tool_id,
          result: "",
          decision: command.args.approve
            ? {
                kind: TOOL_DECISION.approved,
                grant: { kind: STANDING_GRANT.once },
                folder: FOLDER_ATTACH.keep,
                edits: { kind: ARGUMENT_EDITS.asAsked },
                as: APPROVED_AS.asAsked
              }
            : { kind: TOOL_DECISION.denied, grant: { kind: STANDING_GRANT.once } },
          asked:
            command.args.asked_at === undefined
              ? { kind: DECISION_ASKED.unstated }
              : { kind: DECISION_ASKED.at, at: command.args.asked_at },
          command: { kind: RELAY_COMMAND.command, id: cid }
        })
      )
    case COMMAND_KIND.stop: {
      const call = await post("/cancel", {
        kind: CANCEL_TARGET.session,
        session_id: command.args.session_id,
        hold_queue: false
      })
      if (ok(call.response))
        return { state: COMMAND_ACK_STATE.stopping, result: call.response.body }
      return call.response.status === 404
        ? { state: COMMAND_ACK_STATE.done, result: null }
        : refusal(call)
    }
    case COMMAND_KIND.capture: {
      const created = await post(sessionRoutes.collection, {
        name: sessionName(undefined),
        space: sessionSpace(command.args.space_id),
        chat_model: sessionChatModel(undefined),
        origin: sessionOrigin(undefined)
      } satisfies CreateSessionRequest)
      const body = created.response.body
      const sessionId =
        ok(created.response) && Predicate.isObject(body) && "session_id" in body
          ? body.session_id
          : undefined
      if (typeof sessionId !== "string") return refusal(created)
      const sent = await post(
        CHAT_MESSAGE_PATH,
        messageBody({
          sessionId,
          text: command.args.text,
          clientId: cid,
          images: command.args.images,
          replyTo: [],
          capture: { kind: CHAT_CAPTURE.capture, via: "phone" }
        })
      )
      return ok(sent.response)
        ? { state: COMMAND_ACK_STATE.done, result: { session_id: sessionId } }
        : refusal(sent)
    }
  }
}

const STREAM_RETRY_MS = [500, 1_000, 2_000, 5_000, 10_000] as const
const decodeStreamData = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

type StreamSink = (message: EventMessage | ResetMessage) => void

class RelayStream {
  readonly sid: string
  readonly route: StreamRoute
  readonly #loopback: Loopback
  readonly #log: RelayLog
  #ring: Array<{ readonly seq: number; readonly data: Schema.Json; readonly bytes: number }> = []
  #nextSeq = 1
  #sent = 0
  #acked = 0
  #inFlightBytes = 0
  #lastEventId: SseFrameId = ANONYMOUS_FRAME
  #upstream = new AbortController()
  #sink: StreamSink | undefined

  constructor(sid: string, route: StreamRoute, loopback: Loopback, log: RelayLog) {
    this.sid = sid
    this.route = route
    this.#loopback = loopback
    this.#log = log
    void this.#run(this.#upstream.signal)
  }

  attach(sink: StreamSink, fromSeq: number | undefined): void {
    this.#sink = sink
    const last = this.#nextSeq - 1
    const oldest = this.#ring[0]?.seq ?? this.#nextSeq
    if (fromSeq === undefined) {
      if (last > 0) this.#restart()
      return
    }
    if (fromSeq > last || fromSeq + 1 < oldest) {
      sink({ t: "reset", sid: this.sid, reason: "gap" })
      this.#restart()
      return
    }
    this.#sent = fromSeq
    this.#acked = fromSeq
    this.#inFlightBytes = 0
    this.#pump()
  }

  detach(): void {
    this.#sink = undefined
  }

  ack(seq: number): void {
    const nextAcked = Math.max(this.#acked, Math.min(seq, this.#sent))
    for (let s = this.#acked + 1; s <= nextAcked; s++)
      this.#inFlightBytes = Math.max(0, this.#inFlightBytes - (this.#entry(s)?.bytes ?? 0))
    this.#acked = nextAcked
    this.#pump()
  }

  close(): void {
    this.#sink = undefined
    this.#upstream.abort()
  }

  #entry(seq: number) {
    const first = this.#ring[0]
    return first === undefined ? undefined : this.#ring[seq - first.seq]
  }

  #pump(): void {
    const sink = this.#sink
    if (sink === undefined) return
    while (this.#sent < this.#nextSeq - 1) {
      if (this.#sent - this.#acked >= 256) return
      if (this.#inFlightBytes >= 1024 * 1024) return
      const entry = this.#entry(this.#sent + 1)
      if (entry === undefined) {
        sink({ t: "reset", sid: this.sid, reason: "overflow" })
        this.#restart()
        return
      }
      sink({ t: "ev", sid: this.sid, seq: entry.seq, data: entry.data })
      this.#sent = entry.seq
      this.#inFlightBytes += entry.bytes
    }
  }

  #restart(): void {
    this.#upstream.abort()
    this.#upstream = new AbortController()
    this.#ring = []
    this.#nextSeq = 1
    this.#sent = 0
    this.#acked = 0
    this.#inFlightBytes = 0
    this.#lastEventId = ANONYMOUS_FRAME
    void this.#run(this.#upstream.signal)
  }

  async #run(signal: AbortSignal): Promise<void> {
    let attempt = 0
    while (!signal.aborted) {
      let reconnected = attempt > 0
      try {
        for await (const frame of this.#loopback.events({
          path: this.route.path,
          lastEventId: this.#lastEventId,
          signal
        })) {
          if (signal.aborted) return
          attempt = 0
          if (frame.id.kind === SSE_FRAME_ID.identified) this.#lastEventId = frame.id
          const data = Option.getOrElse(decodeStreamData(frame.data), () => frame.data)
          if (
            this.route.kind === "bus" &&
            typeof data === "object" &&
            data !== null &&
            !Array.isArray(data) &&
            "type" in data &&
            data.type === "session_run_activity"
          )
            continue
          if (
            reconnected &&
            this.#nextSeq > 1 &&
            typeof data === "object" &&
            data !== null &&
            !Array.isArray(data) &&
            "type" in data &&
            data.type === "stream_snapshot"
          ) {
            this.#sink?.({ t: "reset", sid: this.sid, reason: "gap" })
            this.#ring = []
            this.#sent = this.#nextSeq - 1
            this.#acked = this.#sent
            this.#inFlightBytes = 0
          }
          reconnected = false
          this.#ring.push({
            seq: this.#nextSeq++,
            data,
            bytes: Buffer.byteLength(frame.data, "utf8")
          })
          if (this.#ring.length > 2_000) {
            const evicted = this.#ring.shift()
            if (evicted !== undefined && evicted.seq > this.#acked && evicted.seq <= this.#sent) {
              this.#inFlightBytes = Math.max(0, this.#inFlightBytes - evicted.bytes)
            }
          }
          this.#pump()
        }
      } catch (cause) {
        if (signal.aborted) return
        this.#log("warning", "Relay stream lost its server connection", {
          route: this.route.kind,
          cause: errorMessage(cause)
        })
      }
      attempt += 1
      try {
        await sleep(ladderDelayMs(STREAM_RETRY_MS, attempt), signal)
      } catch {
        return
      }
    }
  }
}

type Sink = (message: MacMessage) => void

export class PhoneSession {
  readonly dev: string
  readonly #loopback: Loopback
  readonly #commands: CommandLog
  readonly #log: RelayLog
  readonly #registerPush: (push: PushTarget) => Promise<void>
  readonly #setKeepAwake: (on: boolean) => Promise<void>
  readonly #setMutedSpaces: (spaceIds: ReadonlyArray<string>) => Promise<void>
  readonly #streams = new Map<string, RelayStream>()
  readonly #requests = new Map<string, AbortController>()
  readonly #running = new Set<string>()
  #sink: Sink | undefined
  #grace: Timer | undefined

  constructor(options: {
    readonly dev: string
    readonly loopback: Loopback
    readonly commands: CommandLog
    readonly log: RelayLog
    readonly registerPush: (push: PushTarget) => Promise<void>
    readonly setKeepAwake: (on: boolean) => Promise<void>
    readonly setMutedSpaces: (spaceIds: ReadonlyArray<string>) => Promise<void>
  }) {
    this.dev = options.dev
    this.#loopback = options.loopback
    this.#commands = options.commands
    this.#log = options.log
    this.#registerPush = options.registerPush
    this.#setKeepAwake = options.setKeepAwake
    this.#setMutedSpaces = options.setMutedSpaces
  }

  attach(sink: Sink): void {
    this.#grace?.cancel()
    this.#grace = undefined
    this.#sink = sink
  }

  detach(): void {
    this.#sink = undefined
    for (const stream of this.#streams.values()) stream.detach()
    for (const request of this.#requests.values()) request.abort()
    this.#requests.clear()
    this.#grace?.cancel()
    this.#grace = after(10 * 60_000, () => this.#closeStreams(), { unref: true })
  }

  close(): void {
    this.detach()
    this.#grace?.cancel()
    this.#closeStreams()
  }

  handle(message: PhoneMessage): void {
    switch (message.t) {
      case APP_MESSAGE_TAG.resume:
        for (const [sid, stream] of this.#streams) {
          if (!(sid in message.streams)) {
            stream.close()
            this.#streams.delete(sid)
          }
        }
        for (const cid of message.pending) void this.#reack(cid)
        return
      case APP_MESSAGE_TAG.req:
        void this.#request(message.rid, message.method, message.path)
        return
      case APP_MESSAGE_TAG.cancel:
        this.#requests.get(message.rid)?.abort()
        this.#requests.delete(message.rid)
        return
      case APP_MESSAGE_TAG.sub:
        this.#subscribe(message.sid, message.path, message.from_seq)
        return
      case APP_MESSAGE_TAG.unsub:
        this.#streams.get(message.sid)?.close()
        this.#streams.delete(message.sid)
        return
      case APP_MESSAGE_TAG.ack:
        this.#streams.get(message.sid)?.ack(message.seq)
        return
      case APP_MESSAGE_TAG.cmd:
        void this.command(message)
        return
    }
  }

  async command(message: CommandMessage): Promise<void> {
    if (this.#running.has(message.cid)) return
    if (currentMillis() - message.ts > 24 * 60 * 60_000) {
      this.#ack(message.cid, rejected("This waited too long and was not sent."))
      return
    }
    const command = decodeCommand(message.kind, message.args)
    if (command === undefined) {
      this.#ack(message.cid, rejected("Arden could not read that."))
      return
    }
    if (command.kind === COMMAND_KIND.register_push) {
      await this.#registerPush({
        token: command.args.token.toLowerCase(),
        env: command.args.environment,
        topic: command.args.topic
      })
      this.#ack(message.cid, { state: COMMAND_ACK_STATE.done, result: null })
      return
    }
    if (command.kind === COMMAND_KIND.set_keep_awake) {
      await this.#setKeepAwake(command.args.on)
      this.#ack(message.cid, { state: COMMAND_ACK_STATE.done, result: null })
      return
    }
    if (command.kind === COMMAND_KIND.set_muted_spaces) {
      await this.#setMutedSpaces(command.args.space_ids)
      this.#ack(message.cid, { state: COMMAND_ACK_STATE.done, result: null })
      return
    }
    if (command.kind === COMMAND_KIND.sync_health) {
      const response = await this.#loopback
        .request({
          method: "POST",
          path: "/mobile/health/sync",
          body: { device_id: this.dev, ...command.args }
        })
        .catch((cause: unknown) => {
          this.#log("warning", "Phone health sync failed", { cause: errorMessage(cause) })
          return undefined
        })
      this.#ack(
        message.cid,
        response !== undefined && ok(response)
          ? { state: COMMAND_ACK_STATE.done, result: response.body }
          : rejected(
              response === undefined
                ? FALLBACK_FAILURE
                : failureMessage("/mobile/health/sync", response)
            )
      )
      return
    }
    this.#running.add(message.cid)
    try {
      const known = await this.#commands.begin({ cid: message.cid, kind: message.kind })
      if (known !== undefined && known.state !== RELAY_COMMAND_STATE.running) {
        this.#ack(message.cid, { state: known.state, result: known.result })
        return
      }
      const outcome = await runCommand(this.#loopback, message.cid, command).catch(
        (cause: unknown) => {
          this.#log("warning", "Phone command failed", {
            kind: message.kind,
            cause: errorMessage(cause)
          })
          return rejected(FALLBACK_FAILURE)
        }
      )
      await this.#commands.finish({
        cid: message.cid,
        state: outcome.state,
        result: outcome.result
      })
      const kept = await this.#commands.find(message.cid)
      this.#ack(
        message.cid,
        kept === undefined || kept.state === RELAY_COMMAND_STATE.running
          ? outcome
          : { state: kept.state, result: kept.result }
      )
    } finally {
      this.#running.delete(message.cid)
    }
  }

  async #reack(cid: string): Promise<void> {
    const known = await this.#commands.find(cid)
    if (known !== undefined && known.state !== RELAY_COMMAND_STATE.running)
      this.#ack(cid, { state: known.state, result: known.result })
  }

  #ack(cid: string, outcome: CommandOutcome): void {
    this.#sink?.(
      outcome.result === undefined
        ? { t: "cmd_ack", cid, state: outcome.state }
        : { t: "cmd_ack", cid, state: outcome.state, result: outcome.result }
    )
  }

  async #request(rid: string, method: HttpMethod, path: string): Promise<void> {
    const allowed = allowedRequest(method, path)
    if (allowed === undefined) {
      this.#sink?.({ t: "res", rid, status: 403, body: { message: FALLBACK_FAILURE } })
      return
    }
    const controller = new AbortController()
    this.#requests.set(rid, controller)
    try {
      const response = await this.#loopback.request({ ...allowed, signal: controller.signal })
      if (!controller.signal.aborted)
        this.#sink?.({
          t: "res",
          rid,
          status: response.status,
          body: ok(response)
            ? response.body
            : { message: failureMessage(allowed.path.split("?")[0] ?? allowed.path, response) }
        })
    } catch {
      if (!controller.signal.aborted)
        this.#sink?.({ t: "res", rid, status: 502, body: { message: FALLBACK_FAILURE } })
    } finally {
      if (this.#requests.get(rid) === controller) this.#requests.delete(rid)
    }
  }

  #subscribe(sid: string, path: string, fromSeq: number | undefined): void {
    const sink = this.#sink
    if (sink === undefined) return
    const route = allowedStream(path)
    if (route === undefined) {
      sink({ t: "reset", sid, reason: "forbidden" })
      return
    }
    const existing = this.#streams.get(sid)
    if (existing !== undefined && existing.route.path === route.path) {
      existing.attach(sink, fromSeq)
      return
    }
    existing?.close()
    this.#streams.delete(sid)
    if (this.#streams.size >= 8) {
      sink({ t: "reset", sid, reason: "limit" })
      return
    }
    if (fromSeq !== undefined && fromSeq > 0) sink({ t: "reset", sid, reason: "gap" })
    const stream = new RelayStream(sid, route, this.#loopback, this.#log)
    this.#streams.set(sid, stream)
    stream.attach(sink, undefined)
  }

  #closeStreams(): void {
    for (const stream of this.#streams.values()) stream.close()
    this.#streams.clear()
  }
}
