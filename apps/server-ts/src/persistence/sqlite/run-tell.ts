import { UPDATE_WEIGHT } from "@arden-hq/protocol/chat"
import { ENDING_PURPOSE, PLACE_KIND } from "../runs/ending.js"
import { ATTENTION_VERDICT, type AttentionVerdict } from "../runs/outcome-verdict.js"
import { DateTime, Effect } from "effect"
import type { SqlClient } from "effect/unstable/sql"
import { TELL_LIMIT, TELL_TEXT_LIMIT, type TellOutcome } from "../work/store.js"
import { purposeOf } from "./run-ending.js"
import { doorOf, workerNames } from "./run-ending-delivery.js"
import { addressOfRun } from "./run-destination.js"
import { deliverAttention } from "./owner-update.js"
import { enqueueRunDelivery } from "./work-delivery-routing.js"

const NOWHERE = "No one can hear this run right now, so there is nowhere to tell. Carry on."
const OWN_CHAT = "This run's reply goes to this same chat. Write it there instead."

export const recordTell = Effect.fn("RunTell.record")(function* (
  sql: SqlClient.SqlClient,
  input: { readonly runId: string; readonly toolCallId: string; readonly text: string }
) {
  const text = input.text.trim()
  if (text === "")
    return {
      kind: "refused",
      reason: "There is nothing to tell. Say it in a sentence."
    } satisfies TellOutcome
  if (text.length > TELL_TEXT_LIMIT)
    return {
      kind: "refused",
      reason: `That is too long to tell (over ${TELL_TEXT_LIMIT} characters). Say it in one or two sentences.`
    } satisfies TellOutcome
  const known = yield* sql<{ readonly n: number; readonly place: string | null }>`
    SELECT json_extract(payload, '$.tell.n') AS n,
           COALESCE(json_extract(payload, '$.sessionId'), json_extract(payload, '$.destinationSessionId')) AS place
    FROM automation_deliveries
    WHERE json_extract(payload, '$.tell.runId') = ${input.runId}
      AND json_extract(payload, '$.tell.toolCallId') = ${input.toolCallId}
    LIMIT 1`
  if (known[0] !== undefined)
    return {
      kind: "again",
      n: known[0].n,
      chatId: known[0].place ?? undefined
    } satisfies TellOutcome
  const address = yield* addressOfRun(sql, input.runId)
  if (address === undefined) return { kind: "refused", reason: NOWHERE } satisfies TellOutcome
  const { place, agent, source } = address
  const { context, owner } = address.reply
  if (place.kind === PLACE_KIND.own)
    return { kind: "refused", reason: OWN_CHAT } satisfies TellOutcome
  if (place.kind !== PLACE_KIND.chat && place.kind !== PLACE_KIND.parent)
    return { kind: "refused", reason: NOWHERE } satisfies TellOutcome
  const count =
    (yield* sql<{ readonly count: number }>`
      SELECT count(*) AS count FROM automation_deliveries
      WHERE json_extract(payload, '$.tell.runId') = ${input.runId}`)[0]?.count ?? 0
  if (count >= TELL_LIMIT)
    return {
      kind: "refused",
      reason: `You have already told ${TELL_LIMIT} things in this run. Put the rest in your final reply.`
    } satisfies TellOutcome
  const n = count + 1
  const now = DateTime.formatIso(yield* DateTime.now)
  const key = `tell:${input.runId}:${n}`
  const tell = { runId: input.runId, toolCallId: input.toolCallId, n }
  if (place.kind === PLACE_KIND.parent) {
    if (context === undefined || agent === undefined)
      return { kind: "refused", reason: NOWHERE } satisfies TellOutcome
    yield* enqueueRunDelivery({
      sql,
      eventId: key,
      subject: `${workerNames[agent.mode]} update`,
      body: text,
      payload: {
        kind: "result",
        sessionId: place.sessionId,
        context,
        runIds: [input.runId],
        questionId: null,
        progress: true,
        tell
      },
      now
    })
    return { kind: "told", n, left: TELL_LIMIT - n, chatId: place.sessionId } satisfies TellOutcome
  }
  if (context === undefined || owner === undefined)
    return { kind: "refused", reason: NOWHERE } satisfies TellOutcome
  const purpose = yield* purposeOf(sql, address.owner)
  const verdict: AttentionVerdict =
    purpose === ENDING_PURPOSE.system
      ? { kind: ATTENTION_VERDICT.digest }
      : { kind: ATTENTION_VERDICT.interrupt, urgency: UPDATE_WEIGHT.news }
  yield* deliverAttention({
    sql,
    verdict,
    occurrenceKey: key,
    source: { kind: "tell", runId: input.runId, n },
    sourceRunId: input.runId,
    sourceSessionRef: source.source_ref,
    destination: place.row,
    line: text,
    door: yield* doorOf(sql, owner, source, context),
    event: "told",
    occurredAt: now,
    tell
  })
  return { kind: "told", n, left: TELL_LIMIT - n, chatId: place.sessionId } satisfies TellOutcome
})
