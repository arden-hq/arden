import { createToolset, type ToolApprovalContext } from "@arden-hq/loop"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Layer, ManagedRuntime } from "effect"
import { ChatMessage } from "../../src/chat/message.js"
import { mailCards } from "../../src/chat/mail.js"
import { GoogleConnectionError } from "../../src/google/errors.js"
import type { GoogleConnections } from "../../src/google/service.js"
import { ChatWriteStore } from "../../src/persistence/chat/store.js"
import { MailStore } from "../../src/persistence/mail/store.js"
import { ApprovalPolicyStore } from "../../src/persistence/permissions/approval-policy.js"
import { PermissionRules } from "../../src/persistence/permissions/rules.js"
import { RunQueries } from "../../src/persistence/runs/queries.js"
import { SessionStore } from "../../src/persistence/sessions/store.js"
import { ToolExecutionStore } from "../../src/persistence/tools/store.js"
import { PersistenceWriteQueue } from "../../src/persistence/write-queue.js"
import { recoveredSqlitePersistenceLayer } from "../../src/runtime/persistence-layer.js"
import { TerminalSessions } from "../../src/terminals/service.js"
import type { ApprovalReviewVerdict } from "../../src/tools/approval-review.js"
import { makeApprovalGate } from "../../src/tools/approval-gate.js"
import { makeToolApprovalPolicy, reachOf } from "../../src/tools/approval-policy.js"
import { emailComposeTool } from "../../src/tools/email-compose.js"
import { bindRunGoogleAccounts } from "../../src/tools/google-accounts.js"
import { makeGmailTools } from "../../src/tools/google-gmail.js"
import { mailAccessFor } from "../../src/tools/mail-access.js"
import { ServerToolRegistry } from "../../src/tools/registry.js"
import { scopedToolNames } from "../../src/tools/tool-scopes.js"
import { noModelProvider } from "./no-model-provider.js"
import { deferApproval } from "../../src/tools/defer-approval.js"
import { DeferredCalls } from "../../src/tools/deferred-calls.js"
import { DeferredToolCalls } from "../../src/persistence/tools/deferred.js"
import { ServerLifecycle, serverLifecycleLayer } from "../../src/runtime/lifecycle.js"
import { ToolHistoryQueries } from "../../src/persistence/tools/history-queries.js"
import { deferredFollowUpId } from "../../src/persistence/tools/deferred.js"
import { SessionQueries } from "../../src/persistence/sessions/queries.js"
import { SpaceStore } from "../../src/persistence/spaces/store.js"
import { TranscriptQueries } from "../../src/persistence/transcript/queries.js"
import { createSharedFileAccess, type SharedFileServices } from "../../src/tools/shared-files.js"
import { sha256Hex } from "@arden-hq/std/hash"
import { readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { gatePolicy, partialService, present, serverRunContext } from "../kit.js"

const layer = (filename = ":memory:") =>
  ChatMessage.layer({ runner: async function* () {} }).pipe(
    Layer.provide(noModelProvider),
    Layer.provide(TerminalSessions.layer),
    Layer.provideMerge(
      recoveredSqlitePersistenceLayer({ dataDir: null, filename }).pipe(
        Layer.provide(PersistenceWriteQueue.layer)
      )
    )
  )

const account = {
  id: "fake",
  email: "arden@example.org",
  authorizations: [
    {
      service: "gmail" as const,
      status: "ready" as const,
      scopes: [
        "https://www.googleapis.com/auth/gmail.compose",
        "https://www.googleapis.com/auth/gmail.send"
      ]
    }
  ]
}
const text = {
  account: account.email,
  to: "a@example.org",
  cc: "cc@example.org",
  subject: "Today",
  body: "Reviewed text"
}
const originalMail = {
  id: "a71",
  threadId: "thread-1",
  payload: {
    mimeType: "text/plain",
    headers: [
      { name: "From", value: "Jules <jules@example.org>" },
      { name: "Reply-To", value: "Team <team@example.org>" },
      { name: "To", value: "arden@example.org, mira@example.org" },
      { name: "Cc", value: "lee@example.org" },
      { name: "Subject", value: "Agenda" },
      { name: "Message-ID", value: "<agenda@example.org>" },
      { name: "References", value: "<first@example.org>" }
    ],
    body: { data: Buffer.from("On Friday?").toString("base64url") }
  }
}
const reference = `${account.email}:${originalMail.id}`
const setup = Effect.gen(function* () {
  const deferred = yield* DeferredToolCalls
  const drafts = yield* MailStore
  const message = yield* ChatMessage
  const chat = yield* ChatWriteStore
  const sessions = yield* SessionStore
  const executions = yield* ToolExecutionStore
  const runs = yield* RunQueries
  const rules = yield* PermissionRules
  const policy = makeToolApprovalPolicy({ policy: yield* ApprovalPolicyStore, rules })
  const posted: { method: string; url: string; body: string }[] = []
  const incoming = structuredClone(originalMail)
  let review: ApprovalReviewVerdict = { verdict: "ask", why: { kind: "failed" } }
  let connected = [account]
  let revision = 0
  let malformed = false
  let failure: GoogleConnectionError | undefined
  let onRead: (() => Promise<void>) | undefined
  const google = partialService<GoogleConnections["Service"]>("Google", {
    accounts: () => connected,
    request: (request) =>
      Effect.gen(function* () {
        if (request.access !== undefined) {
          const allowed = yield* Effect.promise(
            () => request.access?.allowedAccountIds() ?? Promise.resolve([])
          )
          if (allowed !== null && !allowed.includes(account.id))
            return yield* Effect.die("Gmail account access refused")
        }
        const method = request.init?.method ?? "GET"
        posted.push({ method, url: request.url, body: String(request.init?.body ?? "") })
        if (method === "GET" && onRead) yield* Effect.promise(onRead)
        if (failure) return yield* failure
        if (method === "GET" && request.url.includes("/messages/"))
          return { account, value: incoming }
        if (method === "GET" && request.url.includes("/threads/"))
          return { account, value: { id: originalMail.threadId, messages: [incoming] } }
        if (method !== "GET") revision++
        const draft = { id: "draft-1", message: { id: `m${revision}`, threadId: "thread-1" } }
        const value = request.url.endsWith("/send") ? { id: "sent-1", threadId: "thread-1" } : draft
        return { account, value: malformed ? {} : value }
      })
  })
  const history = yield* ToolHistoryQueries
  const paths = {
    spaces: yield* SpaceStore,
    sessions: yield* SessionQueries,
    dataDir: tmpdir(),
    runs,
    rules
  }
  const files = createSharedFileAccess({
    artifacts: partialService<SharedFileServices["artifacts"]>("artifacts", {}),
    outputs: partialService<SharedFileServices["outputs"]>("outputs", {}),
    ...paths,
    transcript: yield* TranscriptQueries,
    stateRoots: []
  })
  const buildTools = (connection: Parameters<typeof makeGmailTools>[0]["google"]) => {
    const options = {
      google: connection,
      paths,
      files: {
        ...files,
        prepare: async ({ ctx, refs }: Parameters<typeof files.prepare>[0]) =>
          Promise.all(
            refs.map(async (ref) => {
              if (!("path" in ref)) throw new Error("Expected a test file")
              const bytes = await readFile(ref.path)
              return {
                kind: "outside" as const,
                path: ref.path,
                name: "fixture.txt",
                media_type: "text/plain",
                size: bytes.byteLength,
                sha256: sha256Hex(bytes),
                source: ref,
                session_id: ctx.run.sessionId
              }
            })
          )
      },
      drafts
    }
    return [emailComposeTool(drafts), ...makeGmailTools(options)]
  }
  const tools = buildTools(google)
  const scopeNames = scopedToolNames(tools)
  const mailAccess = mailAccessFor({ google, policy, runs, drafts, tools: () => tools })
  const registry = partialService<ServerToolRegistry["Service"]>("tools", {
    mailAccess,
    runToolset: (run) =>
      Effect.succeed(
        createToolset(
          buildTools(
            bindRunGoogleAccounts({
              google,
              runs,
              runId: run.runId,
              grants: run.policy.google_accounts,
              mailDispatchId: run.mailDispatchId
            })
          ),
          {
            toJsonSchema: () => ({ type: "object" }),
            approvalGate: makeApprovalGate({
              review: async () => review,
              policy: {
                ...gatePolicy("ask"),
                defer: deferApproval(deferred),
                live: (current) => Effect.runPromise(policy.live(current)),
                reach: ({ run: current, name, live }) =>
                  reachOf({
                    authority: current.authority,
                    live,
                    tool: present(
                      tools.find((t) => t.definition.name === name),
                      name
                    ),
                    scopeNames
                  })
              }
            })
          }
        )(serverRunContext({ ...run, mailAccess }))
      )
  })
  const cards = yield* mailCards.pipe(Effect.provideService(ServerToolRegistry, registry))
  const start = Effect.fn(function* (name: string, continuing?: string) {
    const sessionId = continuing ?? (yield* sessions.create({ name })).sessionId
    const started = yield* chat.start({
      sessionId,
      clientId: name,
      requestHash: name,
      assistantMessageId: `answer-${name}`,
      message: {
        message_id: name,
        client_id: name,
        role: ROLE.user,
        content: "Draft a note",
        created_at: new Date().toISOString()
      }
    })
    if (started._tag !== "Started") return yield* Effect.die("No run")
    return {
      runId: started.runId,
      sessionId,
      finish: () =>
        chat.finish({
          runId: started.runId,
          messages: [
            ...started.activeMessages,
            {
              message_id: `answer-${name}`,
              role: ROLE.assistant,
              content: "Draft ready.",
              created_at: new Date().toISOString()
            }
          ]
        })
    }
  })
  const bind = Effect.fn(function* (origin: { runId: string; sessionId: string }) {
    const run = yield* message.detachedRun(origin)
    const bound = yield* registry.runToolset(run)
    const compose = (toolCallId: string, args: Record<string, unknown>) =>
      Effect.tryPromise(() =>
        run.executeDetachedTool(
          {
            toolCallId,
            name: "email_compose",
            args,
            changesState: true
          },
          (ctx) =>
            bound.execute({
              toolCallId,
              name: "email_compose",
              args,
              ...(ctx === undefined ? {} : { beforeExecute: ctx.admit })
            })
        )
      )
    const act = (
      toolCallId: string,
      name: "email_draft" | "email_send" | "email_reply" | "email_read" | "email_thread_read",
      args: Record<string, unknown>,
      approval?: ToolApprovalContext
    ) =>
      Effect.tryPromise(() =>
        run.executeDetachedTool(
          {
            toolCallId,
            name,
            args,
            changesState: name !== "email_read" && name !== "email_thread_read"
          },
          (context) =>
            bound.execute({
              toolCallId,
              name,
              args,
              ...(approval ? { approval } : {}),
              ...(context === undefined ? {} : { beforeExecute: context.admit })
            })
        )
      )
    return { compose, run, bound, act }
  })
  const worker = Effect.fn(function* (
    parent: { sessionId: string; runId: string },
    mode: "work" | "research"
  ) {
    const spawn = {
      sessionId: parent.sessionId,
      runId: parent.runId,
      toolCallId: `spawn-${mode}`,
      toolName: "spawn_agent",
      changesState: true,
      arguments: { task: "Prepare a draft", mode }
    }
    yield* executions.begin(spawn)
    const { child } = yield* chat.spawnAgent({ parent: spawn, task: "Prepare a draft", mode })
    return child
  })
  const resume = Effect.fn(function* (
    runId: string,
    toolCallId: string,
    patch: Record<string, string | number[]>,
    save = false
  ) {
    const runtime = ManagedRuntime.make(
      Layer.merge(
        serverLifecycleLayer,
        DeferredCalls.layer.pipe(
          Layer.provide(Layer.succeed(DeferredToolCalls, deferred)),
          Layer.provide(Layer.succeed(ChatMessage, message)),
          Layer.provide(Layer.succeed(ServerToolRegistry, registry)),
          Layer.provide(serverLifecycleLayer)
        )
      )
    )
    try {
      return yield* Effect.promise(() =>
        runtime.runPromise(
          Effect.gen(function* () {
            const service = yield* DeferredCalls
            const lifecycle = yield* ServerLifecycle
            yield* lifecycle.ready
            const result = yield* service.decide({
              runId,
              toolCallId,
              approved: true,
              result: "",
              edits: {
                patch,
                apply: ({ requested, patch: edit, toolName }) =>
                  present(
                    tools.find((tool) => tool.definition.name === toolName)?.approvalEditor,
                    toolName
                  ).apply(requested, edit)
              },
              ...(save
                ? {
                    alternative: {
                      kind: "draft" as const,
                      offeredBy: (name: string) => name === "email_send"
                    }
                  }
                : {})
            })
            yield* lifecycle.quiesce
            yield* lifecycle.acceptedSettled
            return result
          })
        )
      )
    } finally {
      yield* Effect.promise(() => runtime.dispose())
    }
  })
  const settled = (sessionId: string, id: string) =>
    history
      .historyResultMetadata({ sessionId, toolCallIds: [deferredFollowUpId(id)] })
      .pipe(Effect.map((rows) => rows.get(deferredFollowUpId(id))))
  return {
    start,
    bind,
    worker,
    posted,
    settled,
    drafts,
    cards,
    rules,
    chat,
    executions,
    registry,
    resume,
    incoming,
    allowReview: () => {
      review = { verdict: "allow", reason: "Approved for this request" }
    },
    connect: (other: typeof account) => {
      connected.push(other)
    },
    disconnect: () => {
      connected = []
    },
    externalEdit: () => {
      revision++
    },
    onRead: (effect: () => Promise<void>) => {
      onRead = effect
    },
    fail: (error: GoogleConnectionError) => {
      failure = error
    },
    loseResponse: () => {
      malformed = true
    }
  }
})

const approve = { approved: true, feedback: null } as const
const sendCard = (draft_ref: string, body = text.body) => ({
  draft_ref,
  body,
  recipient: text.to,
  cc: [text.cc],
  subject: text.subject,
  account_ref: account.email
})
const saveCard = (draft_ref: string, body = text.body) => ({
  draft_ref,
  body,
  to: [text.to],
  cc: [text.cc],
  subject: text.subject,
  account_ref: account.email
})

export { account, text, originalMail, reference, layer, setup, approve, sendCard, saveCard }
