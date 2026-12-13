import { MailContentSchema } from "@arden-hq/protocol/effect/sessions/mail"
import type { MailChange, MailState } from "@arden-hq/protocol/sessions/mail"
import { DateTime, Effect, Schema } from "effect"
import type { SqlError } from "effect/unstable/sql"
import {
  GmailDraftSchema,
  MailReplySchema,
  mailOperation,
  MailStore,
  MailStoreError,
  type Composition,
  type MailOutcome
} from "../mail/store.js"
import { automationOwnerSql, decisionLineageSql } from "../schema/decision-visibility.js"
import { mintFreeRef, REF_OWNER } from "./ref-mint.js"
import { nextId, type PersistenceDeps } from "./deps.js"
import { decodeJsonWith } from "./json.js"

interface MailRow {
  readonly id: number
  readonly ref: string
  readonly run_id: string
  readonly session_id: string
  readonly tool_call_id: string
  readonly revision: number
  readonly state: MailState
  readonly content_json: string
  readonly gmail_json: string | null
  readonly reply_json: string | null
  readonly saved_revision: number | null
  readonly dispatch_id: string | null
  readonly problem: string | null
}

const failed =
  (operation: MailStoreError["operation"]) => (cause: SqlError.SqlError | MailStoreError) =>
    cause._tag === "MailStoreError"
      ? cause
      : new MailStoreError({
          operation,
          reason: "storage",
          message: "Arden couldn't access your drafts.",
          cause
        })

const changed = () =>
  new MailStoreError({
    operation: "change",
    reason: "conflict",
    message: "This draft changed. Review the latest version before continuing."
  })
const corrupt = (cause: unknown) =>
  new MailStoreError({
    operation: "get",
    reason: "corrupt",
    message: "Arden couldn't read this draft.",
    cause
  })

const decode = Effect.fn("MailStore.decode")(function* (
  row: MailRow
): Effect.fn.Return<Composition, MailStoreError> {
  return {
    ref: row.ref,
    sessionId: row.session_id,
    runId: row.run_id,
    toolCallId: row.tool_call_id,
    content: yield* decodeJsonWith(MailContentSchema, row.content_json, corrupt),
    reply:
      row.reply_json === null
        ? null
        : yield* decodeJsonWith(MailReplySchema, row.reply_json, corrupt),
    gmail:
      row.gmail_json === null
        ? null
        : yield* decodeJsonWith(GmailDraftSchema, row.gmail_json, corrupt),
    revision: row.revision,
    state: row.state,
    savedRevision: row.saved_revision,
    dispatchId: row.dispatch_id,
    problem: row.problem
  }
})

const now = DateTime.now.pipe(Effect.map(DateTime.formatIso))

export const makeMailStore = ({
  writer,
  reader
}: Pick<PersistenceDeps, "writer" | "reader">): MailStore["Service"] => {
  const sql = writer.sql
  const matchesThread = ({ reply, content }: Pick<Composition, "reply" | "content">) =>
    reply === null ||
    (content.to === reply.to.join(", ") &&
      content.cc === reply.cc.join(", ") &&
      content.account === reply.account &&
      content.subject === reply.subject)
  const create: MailStore["Service"]["create"] = (input) =>
    writer
      .transactInteractive(
        Effect.gen(function* () {
          const lineage = yield* sql.unsafe<{
            session_id: string
            session_type: string
            edge_valid: number
          }>(decisionLineageSql("?"), [input.sessionId])
          const root = lineage.find((node) => node.session_type !== "agent")
          if (root === undefined || lineage.some((node) => node.edge_valid !== 1))
            return yield* new MailStoreError({
              operation: "create",
              reason: "invalid",
              message: "This chat can't receive drafts."
            })
          const [creator] = yield* sql.unsafe<{ session_id: string }>(automationOwnerSql("?"), [
            input.runId
          ])
          if (!Schema.is(MailContentSchema)(input.content) || !matchesThread(input))
            return yield* new MailStoreError({
              operation: "create",
              reason: "invalid",
              message: "Check your email fields."
            })
          const ref = yield* mintFreeRef(sql, REF_OWNER.mail, "mail", yield* nextId)
          const viewers = new Set(lineage.map((node) => node.session_id))
          if (creator !== undefined) viewers.add(creator.session_id)
          const [row] = yield* sql<MailRow>`
        INSERT INTO mail_compositions(ref,run_id,session_id,tool_call_id,content_json,reply_json,updated_at)
        SELECT ${ref},run_id,session_id,tool_call_id,${JSON.stringify(input.content)},${input.reply === null ? null : JSON.stringify(input.reply)},${yield* now}
        FROM tool_calls WHERE run_id=${input.runId} AND session_id=${input.sessionId}
          AND tool_call_id=${input.toolCallId} AND tool_name='email_compose'
        ON CONFLICT(run_id,tool_call_id) DO UPDATE SET id=mail_compositions.id
        RETURNING *`
          if (row === undefined)
            return yield* new MailStoreError({
              operation: "create",
              reason: "not_found",
              message: "This draft has no matching request."
            })
          for (const viewer of viewers)
            yield* sql`INSERT INTO mail_composition_viewers(viewer_session_id,composition_id)
        VALUES (${viewer},${row.id}) ON CONFLICT DO NOTHING`
          return yield* decode(row)
        })
      )
      .pipe(Effect.mapError(failed("create")))

  const get = Effect.fn("MailStore.get")(function* (sessionId: string, ref: string) {
    const [row] = yield* reader<MailRow>`SELECT * FROM mail_compositions
      WHERE ref=${ref} AND state!='discarded'
      AND id IN (SELECT composition_id FROM mail_composition_viewers WHERE viewer_session_id=${sessionId})`.pipe(
      Effect.mapError(failed("get"))
    )
    if (row === undefined)
      return yield* new MailStoreError({
        operation: "get",
        reason: "not_found",
        message: "No matching email draft in this chat."
      })
    return yield* decode(row)
  })

  const change = (sessionId: string, input: MailChange) =>
    writer
      .transactInteractive(
        Effect.gen(function* () {
          const draft = yield* sql<MailRow>`SELECT * FROM mail_compositions
         WHERE ref=${input.ref} AND revision=${input.revision}
         AND (state='draft' OR (state='uncertain' AND ${input.action}='discard'))
         AND id IN (SELECT composition_id FROM mail_composition_viewers WHERE viewer_session_id=${sessionId})`
          const row = draft[0]
          if (row === undefined) return yield* changed()
          const before = yield* decode(row)
          const action = input.action
          const content = action === "discard" ? before.content : input.content
          if (
            !Schema.is(MailContentSchema)(content) ||
            !matchesThread({ content, reply: before.reply }) ||
            (before.gmail !== null && content.account !== before.gmail.account)
          )
            return yield* new MailStoreError({
              operation: "change",
              reason: "invalid",
              message: "Check your draft and its Gmail account."
            })
          const state = (
            { save: "saving", send: "sending", edit: "draft", discard: "discarded" } as const
          )[action]
          const tool =
            action === "edit" || action === "discard" ? null : mailOperation(action, before.reply)
          const dispatch = tool === null ? null : yield* nextId
          const [written] = yield* sql<MailRow>`UPDATE mail_compositions SET
        state=${state}, revision=revision+1,content_json=${JSON.stringify(content)},updated_at=${yield* now},
        dispatch_id=${dispatch},dispatch_tool=${tool},problem=NULL
        WHERE id=${row.id} AND revision=${input.revision} AND state=${before.state} RETURNING *`
          if (written === undefined) return yield* changed()
          return yield* decode(written)
        })
      )
      .pipe(Effect.mapError(failed("change")))

  const finish = (draft: Composition, outcome: MailOutcome) =>
    writer
      .transactInteractive(
        Effect.gen(function* () {
          const state = (
            { saved: "draft", sent: "sent", uncertain: "uncertain", failed: "draft" } as const
          )[outcome.state]
          const saved = outcome.state === "saved"
          const uncertain = outcome.state === "uncertain"
          const [row] = yield* sql<MailRow>`UPDATE mail_compositions SET
        state=${state}, revision=revision+1, updated_at=${yield* now},
        dispatch_id=CASE WHEN ${uncertain ? 1 : 0} THEN dispatch_id ELSE NULL END,
        dispatch_tool=CASE WHEN ${uncertain ? 1 : 0} THEN dispatch_tool ELSE NULL END,
        gmail_json=COALESCE(${saved ? JSON.stringify(outcome.gmail) : null},gmail_json),
        saved_revision=CASE WHEN ${saved ? 1 : 0} THEN revision+1 ELSE saved_revision END,
        problem=${"problem" in outcome ? outcome.problem : null}
        WHERE run_id=${draft.runId} AND tool_call_id=${draft.toolCallId}
          AND revision=${draft.revision} AND dispatch_id=${draft.dispatchId}
          AND state IN ('saving','sending','uncertain') RETURNING *`
          if (row === undefined) return yield* changed()
          return yield* decode(row)
        })
      )
      .pipe(Effect.mapError(failed("finish")))

  return MailStore.of({
    create,
    get,
    change,
    finish,
    list: (sessionId) =>
      reader<MailRow>`SELECT * FROM mail_compositions
      WHERE state!='discarded' AND state!='sent' AND id IN (SELECT composition_id FROM mail_composition_viewers WHERE viewer_session_id=${sessionId})
      ORDER BY id DESC`.pipe(
        Effect.mapError(failed("list")),
        Effect.flatMap((rows) => Effect.forEach(rows, decode))
      ),
    interrupted: () =>
      reader<MailRow>`SELECT * FROM mail_compositions WHERE state IN ('sending','saving')`.pipe(
        Effect.mapError(failed("recover")),
        Effect.flatMap((rows) => Effect.forEach(rows, decode))
      )
  })
}
