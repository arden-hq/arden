import { RECORD_TOLD_STATUS } from "@arden-hq/protocol"
import { previewLine } from "@arden-hq/protocol/chat"
import { MobileFilingSchema } from "@arden-hq/protocol/effect/mobile"
import { MOBILE_ASK, MOBILE_FILING } from "@arden-hq/protocol/mobile"
import {
  NOTICE_RECORD,
  NOTICE_TIER,
  NOTIFICATION_LEVEL,
  noticeTier,
  notifyOwner,
  type NoticeRecord
} from "@arden-hq/protocol/notifications"
import { bodyAad, fromB64url, sealQueued, toB64url, utf8 } from "@arden-hq/relay-protocol"
import { sha256Hex } from "@arden-hq/std/hash"
import { cutText } from "@arden-hq/std/text"
import { Duration, Effect, Queue, Schedule, Schema } from "effect"
import { isUserAutomationPurpose } from "../persistence/job-classification.js"
import type { PairedDevice, RelayStoreError } from "../persistence/relay/store.js"
import { ENDING_PURPOSE } from "../persistence/runs/ending.js"
import type { Notice } from "../persistence/sqlite/notices.js"
import { iso } from "../runtime/clock.js"
import type { Loopback, MacIdentity } from "./ports.js"

type PushNoticeKind = typeof MOBILE_ASK.approval | typeof MOBILE_ASK.question | "finished"
type PushNews = "finished" | "stopped" | "posted"

const fallbackPushBody = (news: PushNews): string => {
  switch (news) {
    case "stopped":
      return "Work stopped"
    case "posted":
      return "New message"
    case "finished":
      return "Finished"
  }
}

export interface PushNotice {
  readonly key: string
  readonly kind: PushNoticeKind
  readonly title: string
  readonly body: string
  readonly sessionId: string
  readonly spaceId?: string | undefined
  readonly collapseId: string
  readonly askId: string | undefined
  readonly runId?: string
  readonly askedAt?: string
  readonly news?: PushNews
}

const HomeAsks = Schema.Struct({
  asks: Schema.Array(
    Schema.Union([
      Schema.Struct({
        kind: Schema.Literal(MOBILE_ASK.question),
        question_id: Schema.String,
        session_id: Schema.String,
        space: Schema.optionalKey(MobileFilingSchema),
        place: Schema.String,
        prompt: Schema.String
      }),
      Schema.Struct({
        kind: Schema.Literal(MOBILE_ASK.approval),
        tool_id: Schema.String,
        run_id: Schema.String,
        session_id: Schema.String,
        space: Schema.optionalKey(MobileFilingSchema),
        place: Schema.String,
        title: Schema.String,
        asked_at: Schema.String
      })
    ])
  )
})

const FINISHED_ALERT: Record<PushNews, string> = {
  posted: "A new message",
  stopped: "A run stopped",
  finished: "A chat finished"
}

const CATEGORY: Record<PushNoticeKind, string | undefined> = {
  approval: "arden.approval",
  question: "arden.question",
  finished: undefined
}

const fallbackAlert = (notice: PushNotice): string => {
  if (notice.kind === MOBILE_ASK.approval) return "An approval request"
  if (notice.kind === MOBILE_ASK.question) return "A question from Arden"
  return FINISHED_ALERT[notice.news ?? "finished"]
}

export const pushPayload = (input: {
  readonly identity: MacIdentity
  readonly device: PairedDevice
  readonly notice: PushNotice
}): { readonly payload: Uint8Array; readonly category: string | undefined } => {
  const { notice } = input
  const sealed = sealQueued({
    phoneStatic: input.identity.x,
    macStaticPublic: fromB64url(input.device.xPub),
    plaintext: utf8(
      JSON.stringify({
        kind: notice.kind,
        title: cutText(notice.title, 120),
        body: cutText(notice.body, 600),
        session_id: notice.sessionId,
        ask_id: notice.askId ?? null,
        run_id: notice.runId ?? null,
        ...(notice.askedAt === undefined ? {} : { asked_at: notice.askedAt })
      })
    ),
    aad: bodyAad({ sender: input.identity.macId, receiver: input.device.dev })
  })
  const kind = CATEGORY[notice.kind]
  const aps = {
    alert: { title: "Arden", body: fallbackAlert(notice) },
    "mutable-content": 1,
    sound: "default",
    ...(kind === undefined ? {} : { category: kind }),
    "thread-id": notice.sessionId
  }
  return { payload: utf8(JSON.stringify({ aps, e: toB64url(sealed) })), category: kind }
}

class PushReadError extends Schema.TaggedError<PushReadError>()("PushReadError", {
  message: Schema.String,
  cause: Schema.Defect()
}) {}

export interface PushState {
  readonly loopback: Loopback
  readonly notices: (query: {
    readonly since: string
    readonly limit: number
  }) => Effect.Effect<ReadonlyArray<Notice>, RelayStoreError>
  readonly notified: (
    keys: ReadonlyArray<string>
  ) => Effect.Effect<ReadonlySet<string>, RelayStoreError>
}

const phoneTells = (notice: Notice): notice is Notice & { readonly chatSessionId: string } =>
  notice.chatSessionId !== null &&
  (notice.status === RECORD_TOLD_STATUS.failed ||
    notice.status === RECORD_TOLD_STATUS.posted ||
    (notice.record === NOTICE_RECORD.ending &&
      notice.status === RECORD_TOLD_STATUS.finished &&
      (notice.purpose === ENDING_PURPOSE.chat || isUserAutomationPurpose(notice.purpose))))

const readHomeAsks = (loopback: Loopback) =>
  Effect.tryPromise({
    try: () => loopback.request({ method: "GET", path: "/mobile/home" }),
    catch: (cause) => new PushReadError({ message: "Could not read /mobile/home", cause })
  }).pipe(
    Effect.flatMap((response) =>
      response.status >= 200 && response.status < 300
        ? Schema.decodeUnknownEffect(HomeAsks)(response.body, {
            onExcessProperty: "ignore"
          }).pipe(
            Effect.mapError(
              (cause) => new PushReadError({ message: "/mobile/home did not decode", cause })
            )
          )
        : Effect.fail(
            new PushReadError({
              message: `/mobile/home answered ${response.status}`,
              cause: response.body
            })
          )
    )
  )

const unnotified = Effect.fn("Push.unnotified")(function* (state: PushState, now: number) {
  const home = yield* readHomeAsks(state.loopback)
  const recorded = yield* state.notices({ since: iso(now - 60 * 60_000), limit: 50 })
  const candidates: PushNotice[] = [
    ...home.asks.map((ask): PushNotice => {
      const spaceId = ask.space?.kind === MOBILE_FILING.space ? ask.space.space_id : undefined
      return ask.kind === MOBILE_ASK.question
        ? {
            key: `ask:question:${ask.question_id}`,
            kind: MOBILE_ASK.question,
            title: ask.place,
            body: ask.prompt,
            sessionId: ask.session_id,
            spaceId,
            collapseId: ask.question_id,
            askId: ask.question_id
          }
        : {
            key: `ask:approval:${sha256Hex(JSON.stringify([ask.run_id, ask.tool_id, ask.asked_at]))}`,
            kind: MOBILE_ASK.approval,
            title: ask.place,
            body: ask.title,
            sessionId: ask.session_id,
            spaceId,
            collapseId: sha256Hex(JSON.stringify([ask.run_id, ask.tool_id])),
            askId: ask.tool_id,
            runId: ask.run_id,
            askedAt: ask.asked_at
          }
    }),
    ...recorded.flatMap((notice): ReadonlyArray<PushNotice> => {
      const record: NoticeRecord = {
        kind: notice.record,
        key: notice.key,
        status: notice.status,
        shown: notice.shown,
        unread: notice.unread
      }
      if (
        !notifyOwner({ record, level: NOTIFICATION_LEVEL.everything, inFront: false }) ||
        !phoneTells(notice)
      )
        return []
      const tier = noticeTier(record)
      const news: PushNews = (() => {
        if (notice.status === RECORD_TOLD_STATUS.posted) return "posted"
        return tier === NOTICE_TIER.needs_you ? "stopped" : "finished"
      })()
      return [
        {
          key: notice.key,
          kind: "finished",
          title: notice.title === "" ? "Arden" : notice.title,
          body: previewLine(notice.text) ?? fallbackPushBody(news),
          sessionId: notice.chatSessionId,
          spaceId: notice.spaceId ?? undefined,
          collapseId:
            notice.status === RECORD_TOLD_STATUS.posted ? notice.key : notice.chatSessionId,
          askId: undefined,
          news
        }
      ]
    })
  ]
  const done = yield* state.notified(candidates.map((notice) => notice.key))
  return candidates.filter((notice) => !done.has(notice.key))
})

export interface PushRoute {
  readonly devices: ReadonlyArray<string>
  readonly isMuted: (dev: string, spaceId: string) => boolean
  readonly send: (notice: PushNotice, dev: string) => boolean
}

export interface PushDelivery {
  readonly state: PushState
  readonly seeded: () => Effect.Effect<boolean, RelayStoreError>
  readonly seed: (keys: ReadonlyArray<string>) => Effect.Effect<void, RelayStoreError>
  readonly claim: (key: string) => Effect.Effect<boolean, RelayStoreError>
  readonly release: (key: string) => Effect.Effect<void, RelayStoreError>
  readonly present: () => Effect.Effect<boolean, RelayStoreError>
  readonly route: () => Effect.Effect<PushRoute | undefined, RelayStoreError>
}

export const deliverPushes = Effect.fn("Push.deliver")(function* (
  delivery: PushDelivery,
  now: number
) {
  const route = yield* delivery.route()
  if (route === undefined) return
  if (!(yield* delivery.seeded())) {
    const waiting = yield* unnotified(delivery.state, now)
    yield* delivery.seed(waiting.map((notice) => notice.key))
    return
  }
  const notices = yield* unnotified(delivery.state, now)
  if (notices.length === 0 || (yield* delivery.present())) return
  for (const notice of notices) {
    let everyPhone = true
    for (const dev of route.devices) {
      const key = `${notice.key}|${dev}`
      if (notice.spaceId !== undefined && route.isMuted(dev, notice.spaceId)) {
        yield* delivery.claim(key)
        continue
      }
      if (!(yield* delivery.claim(key))) continue
      const accepted = yield* Effect.try({
        try: () => route.send(notice, dev),
        catch: (cause) => cause
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Relay push failed", { key: notice.key, cause }).pipe(Effect.as(false))
        )
      )
      if (!accepted) {
        everyPhone = false
        yield* delivery.release(key)
      }
    }
    if (everyPhone) yield* delivery.claim(notice.key)
  }
})

export const PUSH_RETRY = Schedule.exponential("1 second").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.minutes(5)))
  )
)

export const runPushes = <E>(input: {
  readonly wakes: Queue.Dequeue<void>
  readonly reconcile: Effect.Effect<void, E>
}): Effect.Effect<never, E, never> =>
  Queue.take(input.wakes).pipe(
    Effect.andThen(input.reconcile.pipe(Effect.retry(PUSH_RETRY))),
    Effect.forever
  )
