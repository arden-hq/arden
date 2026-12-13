import { PauseRequested } from "@arden-hq/loop"
import { Effect, Option, Schema } from "effect"
import type { CallEffects } from "../execution/tool-effect.js"
import {
  GOOGLE_API_ERROR_REASON,
  GOOGLE_CONNECTION_REASON,
  GOOGLE_DIAGNOSTIC
} from "../google/errors.js"
import { GmailDraftSchema, type GmailDraft } from "../persistence/mail/store.js"
import { TOOL_OUTCOME_UNCERTAIN } from "../persistence/tools/store.js"
import type { GoogleToolConnections } from "./google-accounts.js"
import { GMAIL_API } from "./google-gmail-mime.js"
import { googleCall, googleToolFailure, jsonInit, recordGoogleAnswer } from "./google-request.js"
import type { ServerRunContext } from "./run-context.js"
import { toolRefusal } from "./tool-failure.js"
import { runEffect } from "./tool-kit.js"

const draftUrl = (id: string) => `${GMAIL_API}/drafts/${encodeURIComponent(id)}`

const currentDraft = Schema.decodeUnknownOption(
  Schema.Struct({
    id: Schema.NonEmptyString,
    message: Schema.Struct({ id: Schema.NonEmptyString })
  })
)

export const linkedDraft = (value: unknown): GmailDraft | undefined => {
  if (value === undefined) return undefined
  const draft = Schema.decodeUnknownOption(GmailDraftSchema)(value)
  if (Option.isNone(draft))
    throw toolRefusal("This Gmail draft is no longer linked.", "Check the draft")
  return draft.value
}

const uncertainGmailError = (error: Parameters<typeof googleToolFailure>[0]) =>
  (error.reason === GOOGLE_CONNECTION_REASON.invalidResponse &&
    error.diagnostic.kind === GOOGLE_DIAGNOSTIC.http) ||
  (error.reason === GOOGLE_CONNECTION_REASON.provider &&
    (error.diagnostic.kind === GOOGLE_DIAGNOSTIC.transport ||
      (error.diagnostic.kind === GOOGLE_DIAGNOSTIC.http &&
        error.diagnostic.reason === GOOGLE_API_ERROR_REASON.provider)))

export const gmailWrite = async ({
  google,
  account,
  action,
  message,
  draft,
  signal,
  effects,
  revalidateAction
}: {
  readonly google: GoogleToolConnections
  readonly account: string
  readonly action: "save" | "send"
  readonly message: { readonly raw: string; readonly threadId?: string }
  readonly draft: GmailDraft | undefined
  readonly signal: AbortSignal
  readonly effects: CallEffects
  readonly revalidateAction: ServerRunContext["revalidateAction"]
}): Promise<unknown> => {
  let url = action === "send" ? `${GMAIL_API}/messages/send` : `${GMAIL_API}/drafts`
  let init = jsonInit("POST", action === "send" ? message : { message })
  if (draft !== undefined) {
    if (draft.account !== account)
      throw toolRefusal("This draft belongs to another account.", "Check the account")
    const original = await googleCall({
      google,
      accountRef: account,
      service: "gmail",
      url: `${draftUrl(draft.draft_id)}?format=minimal`,
      signal
    })
    const current = currentDraft(original.value)
    if (
      Option.isNone(current) ||
      current.value.id !== draft.draft_id ||
      current.value.message.id !== draft.message_id
    ) {
      throw toolRefusal(
        "This draft changed in Gmail. Review it there before continuing.",
        "Draft changed in Gmail"
      )
    }
    if (action === "save") {
      url = draftUrl(draft.draft_id)
      init = jsonInit("PUT", { message })
    } else {
      url = `${GMAIL_API}/drafts/send`
      init = jsonInit("POST", { id: draft.draft_id, message })
    }
  }
  await revalidateAction?.()
  const response = await runEffect(
    google
      .request({
        service: "gmail",
        url,
        init: { ...init, signal },
        accountRef: account
      })
      .pipe(
        Effect.mapError((error) => {
          if (uncertainGmailError(error)) {
            effects.sent()
            return new PauseRequested(TOOL_OUTCOME_UNCERTAIN)
          }
          recordGoogleAnswer(effects, error)
          return googleToolFailure(error, "gmail", account)
        })
      ),
    signal
  )
  return response.value
}
