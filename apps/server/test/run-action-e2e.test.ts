import { MODEL_PROVIDER_PROTOCOL } from "@arden-hq/loop"
import type { ChatMessage, ModelProvider, ModelProviderRequest } from "@arden-hq/loop"
import { chatDecoders, chatRequests, chatRoutes } from "@arden-hq/protocol/chat"
import { LOCAL_CAPABILITY_HEADER } from "@arden-hq/protocol/daemon"
import { mobileDecoders, mobileRoutes } from "@arden-hq/protocol/mobile"
import { permissionRoutes } from "@arden-hq/protocol/permissions"
import { runDecoders, runRoutes } from "@arden-hq/protocol/runs"
import { spaceDecoders, spaceRequests, spaceRoutes } from "@arden-hq/protocol/spaces"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Schema } from "effect"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { describe, expect, it } from "vitest"
import { startServer, type ServerHandle } from "../src/index.js"
import type { ModelHost } from "../src/models/host.js"
import { RUN_ACTION_TOOL } from "../src/persistence/tools/tool-roles.js"
import { SEND_MESSAGE_TOOL_NAME } from "../src/persistence/transcript/delivered-messages.js"
import { startServerWithLocalAccess } from "../src/server.js"
import { decisionBody, messageInput, receiptRunId } from "./fixtures/chat-requests.js"
import { newChat } from "./fixtures/new-chat.js"

const headers = { "content-type": "application/json" }
const decodeSession = Schema.decodeUnknownSync(Schema.Struct({ session_id: Schema.String }))

const modelHost: ModelHost = {
  models: [
    {
      id: "m",
      name: "m",
      provider: { id: "p", name: "P" },
      reasoningEfforts: [],
      context: { hardLimit: 200_000, compactionTrigger: 160_000 }
    }
  ],
  defaults: {
    chatModelId: "m",
    reasoningEfforts: {},
    roles: {
      background: { modelId: "m", reasoningEffort: null },
      helper: { modelId: null, reasoningEffort: null }
    }
  }
}

const text = (message: ChatMessage): string =>
  typeof message.content === "string" ? message.content : JSON.stringify(message.content ?? "")

const call = (id: string, args: Readonly<Record<string, unknown>>) => ({
  role: ROLE.assistant,
  content: null,
  tool_calls: [
    {
      id,
      type: "function" as const,
      function: { name: RUN_ACTION_TOOL, arguments: JSON.stringify(args) }
    }
  ],
  reasoning_content: null
})

const resultFor = (request: ModelProviderRequest, id: string): string | undefined => {
  const found = request.messages.find(
    (message) => message.role === ROLE.tool && message.tool_call_id === id
  )
  return found === undefined ? undefined : text(found)
}

const scripted = (target: { ref: string }) => {
  const requests: Array<ModelProviderRequest> = []
  const held = Promise.withResolvers<void>()
  const provider: ModelProvider = {
    protocolVersion: MODEL_PROVIDER_PROTOCOL,
    capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
    stream: async function* (request) {
      requests.push(request)
      const send = request.tools.some((tool) => tool.name === SEND_MESSAGE_TOOL_NAME)
      const finish = send
        ? {
            role: ROLE.assistant,
            content: null,
            tool_calls: [
              {
                id: `send-${requests.length}`,
                type: "function" as const,
                function: {
                  name: SEND_MESSAGE_TOOL_NAME,
                  arguments: JSON.stringify({ text: "Done.", end_turn: true })
                }
              }
            ],
            reasoning_content: null
          }
        : { role: ROLE.assistant, content: "Done.", tool_calls: null, reasoning_content: null }
      const first = request.messages.find((message) => message.role === ROLE.user)
      const asked = first === undefined ? "" : text(first)
      if (asked.startsWith("denied")) await held.promise
      const plan: ReadonlyArray<[string, string, Readonly<Record<string, unknown>>]> = [
        ["archive", "call-archive", { action: "space_archive", input: { space_ref: target.ref } }],
        ["describe", "call-describe", { action: "space_archive", mode: "describe" }],
        ["bad", "call-bad", { action: "space_archive", input: {} }],
        [
          "pay",
          "call-pay",
          {
            action: "vault_pay",
            input: {
              card: "Visa ending 4242",
              shop: "https://shop.example",
              tab_ref: "browser-tab-fixture",
              amount: "5",
              currency: "USD",
              reason: "Pay for the book"
            }
          }
        ],
        ["denied", "call-denied", { action: "email_compose", input: { body: "Draft" } }],
        ["denied", "call-denied-describe", { action: "email_compose", mode: "describe" }]
      ]
      const step = plan.find(
        ([word, id]) => asked.startsWith(word) && resultFor(request, id) === undefined
      )
      const message = step === undefined ? finish : call(step[1], step[2])
      yield {
        _tag: "Completed",
        message,
        finish_reason: message.tool_calls === null ? "stop" : "tool_calls",
        usage: { prompt_tokens: 10, completion_tokens: 5 },
        model: request.model
      }
    }
  }
  return { requests, provider, release: held.resolve }
}

describe("run_action", () => {
  it(
    "keeps a direct action's approval and receipt through a coordinator restart",
    { timeout: 120_000 },
    async () => {
      const directory = await mkdtemp(join(tmpdir(), "arden-run-action-"))
      const databasePath = join(directory, "arden.db")
      const target = { ref: "" }
      const model = scripted(target)
      let server: ServerHandle | undefined
      try {
        const boot = () =>
          startServer({
            port: 0,
            databasePath,
            provider: model.provider,
            modelHost,
            sharedSkillRoots: [],
            memory: false
          })
        let running = await boot()
        server = running
        const json = async (path: string, init?: RequestInit): Promise<unknown> =>
          (await running.fetch(path, init)).json()
        const space = spaceDecoders.space(
          await json(spaceRoutes.collection, {
            method: "POST",
            headers,
            body: spaceRequests.create({ name: "Garden", instructions: { kind: "unwritten" } })
          })
        )
        target.ref = space.space_ref
        const archived = async () =>
          spaceDecoders.list(await json(spaceRoutes.archived)).spaces.map((each) => each.space_ref)
        const status = async (runId: string) =>
          runDecoders.detail(await json(runRoutes.detail(runId))).status
        const history = async (sessionId: string) =>
          chatDecoders.history(
            await json(chatRoutes.history({ sessionId, limit: 100, window: { kind: "latest" } }))
          )
        const pending = async (sessionId: string) =>
          (await history(sessionId)).runtime.pending_approvals
        const start = async (words: string) => {
          const session = decodeSession(
            await json("/sessions", { method: "POST", headers, body: JSON.stringify(newChat()) })
          )
          expect(
            (
              await running.fetch(permissionRoutes.session(session.session_id), {
                method: "PATCH",
                headers,
                body: JSON.stringify({ approval_mode: "allow" })
              })
            ).status
          ).toBe(200)
          const receipt = chatDecoders.receipt(
            await json(chatRoutes.message, {
              method: "POST",
              headers,
              body: chatRequests.message(messageInput(session.session_id, words)).body
            })
          )
          return { sessionId: session.session_id, runId: receiptRunId(receipt) }
        }
        const settled = (runId: string) =>
          expect.poll(() => status(runId), { timeout: 60_000 }).toBe("completed")
        const steps = (sessionId: string) =>
          model.requests.filter((request) => request.cacheScope === sessionId)

        const archive = await start("archive the garden")
        await expect
          .poll(async () => (await pending(archive.sessionId)).length, { timeout: 60_000 })
          .toBe(1)
        const [card] = await pending(archive.sessionId)
        expect({ tool: card?.tool_name, id: card?.tool_id, run: card?.run_id }).toEqual({
          tool: "space_archive",
          id: "call-archive:action:space_archive",
          run: archive.runId
        })
        const opening = steps(archive.sessionId)[0]
        const names = (opening?.tools ?? []).map((tool) => tool.name)
        expect([names.includes(RUN_ACTION_TOOL), names.includes("space_archive")]).toEqual([
          true,
          false
        ])
        const directLine = (opening?.messages ?? [])
          .filter((message) => message.role === ROLE.developer)
          .flatMap((message) => text(message).split("\n"))
          .find((line) => line.startsWith("Direct actions (call with run_action"))
        expect(directLine).toContain("space_archive")
        expect(await archived()).toEqual([])

        await running.stop()
        const interrupted = new DatabaseSync(databasePath)
        try {
          expect(
            interrupted
              .prepare(
                "UPDATE tool_calls SET status = 'running' WHERE run_id = ? AND tool_call_id = ? AND status = 'ready'"
              )
              .run(archive.runId, "call-archive").changes
          ).toBe(1)
        } finally {
          interrupted.close()
        }
        running = await boot()
        server = running
        expect(await pending(archive.sessionId)).toEqual([card])

        const decided = await running.fetch(chatRoutes.toolResult, {
          method: "POST",
          headers,
          body: chatRequests.toolResult({
            runId: archive.runId,
            toolId: "call-archive:action:space_archive",
            result: "",
            ...decisionBody(true, { askedAt: undefined, commandId: undefined })
          })
        })
        expect(decided.status).toBe(200)
        await settled(archive.runId)
        expect(await archived()).toEqual([space.space_ref])
        const archivedResult = steps(archive.sessionId)
          .map((request) => resultFor(request, "call-archive"))
          .find((content) => content !== undefined)
        expect(archivedResult).toBe(
          "Archived “Garden”. Nothing is deleted: restore it any time from Settings → Archive."
        )
        const turnId = (await history(archive.sessionId)).transcript.rows.find(
          (row) => row.role === "user"
        )?.turnId
        if (turnId == null) throw new Error("The archive chat has no turn")
        const work = chatDecoders.turnWork(
          await json(
            chatRoutes.turnWork({
              sessionId: archive.sessionId,
              turnId,
              limit: 100,
              view: "full",
              window: { kind: "latest" }
            })
          )
        )
        expect(
          work.transcript.kind === "projected" &&
            work.transcript.rows.flatMap((row) =>
              row.role === "activity" ? row.activity.items : []
            )
        ).toContainEqual(
          expect.objectContaining({
            id: "call-archive",
            toolCallId: "call-archive:action:space_archive",
            kind: "space_archive",
            semanticKind: null,
            approval: expect.objectContaining({ by: "user", decision: "approved" }),
            changeEvidence: expect.objectContaining({
              tool_call_id: "call-archive:action:space_archive"
            })
          })
        )
        const ledger = new DatabaseSync(databasePath, { readOnly: true })
        try {
          expect(
            ledger
              .prepare(`SELECT tool_call_id, tool_name, parent_tool_call_id, nesting, effect, status
            FROM tool_calls WHERE run_id = ? AND (tool_call_id = ? OR parent_tool_call_id = ?)
            ORDER BY tool_call_id`)
              .all(archive.runId, "call-archive", "call-archive")
          ).toEqual([
            {
              tool_call_id: "call-archive",
              tool_name: RUN_ACTION_TOOL,
              parent_tool_call_id: null,
              nesting: null,
              effect: "none",
              status: "completed"
            },
            {
              tool_call_id: "call-archive:action:space_archive",
              tool_name: "space_archive",
              parent_tool_call_id: "call-archive",
              nesting: "task",
              effect: "arden_db",
              status: "completed"
            }
          ])
        } finally {
          ledger.close()
        }

        const describeRun = await start("describe the archive action")
        await settled(describeRun.runId)
        const described = steps(describeRun.sessionId)
          .map((request) => resultFor(request, "call-describe"))
          .find((content) => content !== undefined)
        expect(described).toContain("space_ref")
        expect(await pending(describeRun.sessionId)).toEqual([])

        const badRun = await start("bad archive input")
        await settled(badRun.runId)
        const refused = steps(badRun.sessionId)
          .map((request) => resultFor(request, "call-bad"))
          .find((content) => content !== undefined)
        expect(refused).toMatch(/does not match its schema[\s\S]*space_ref/u)
        expect(await pending(badRun.sessionId)).toEqual([])
        expect(await archived()).toEqual([space.space_ref])

        const denied = await start("denied email action")
        await expect.poll(() => steps(denied.sessionId).length).toBe(1)
        expect(steps(denied.sessionId)[0]?.tools.map((tool) => tool.name)).toContain("file_edit")
        for (const tool of ["email_compose", "file_edit"])
          expect(
            (
              await running.fetch(permissionRoutes.rules, {
                method: "POST",
                headers,
                body: JSON.stringify({
                  list: { kind: "global" },
                  decision: "never",
                  subject: { kind: "tool", tool }
                })
              })
            ).status
          ).toBe(200)
        model.release()
        await settled(denied.runId)
        expect(
          new Set(steps(denied.sessionId).map((step) => JSON.stringify(step.tools))).size
        ).toBe(1)
        for (const id of ["call-denied", "call-denied-describe"])
          expect(
            steps(denied.sessionId)
              .at(-1)
              ?.messages.find(
                (message) => message.role === ROLE.tool && message.tool_call_id === id
              )
          ).toMatchObject({
            content: expect.stringContaining("email_compose is not an action in this run")
          })
        expect(await pending(denied.sessionId)).toEqual([])
      } finally {
        model.release()
        await server?.stop().catch(() => undefined)
        await rm(directory, { recursive: true, force: true })
      }
    }
  )

  it("keeps a nested payment approval on Desktop", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arden-run-action-pay-"))
    const localAccess = {
      host: "app" as const,
      capability: "d3-fixture-desktop-00000000000000",
      rendererOrigin: "http://127.0.0.1",
      cliCapability: "d3-fixture-cli-0000000000000000000",
      phoneCapability: "d3-fixture-phone-00000000000000000"
    }
    const model = scripted({ ref: "" })
    let server: ServerHandle | undefined
    try {
      const running = await startServerWithLocalAccess({
        port: 0,
        databasePath: join(directory, "arden.db"),
        provider: model.provider,
        modelHost,
        localAccess,
        memory: false,
        sharedSkillRoots: [],
        browserBroker: {
          request: async ({ operation }) => {
            expect(operation.type).toBe("tabs")
            return {
              result: "Checkout",
              preview: "Checkout",
              data: {
                tabs: [
                  {
                    tab_ref: "browser-tab-fixture",
                    profile_ref: "default",
                    title: "Checkout",
                    url: "https://shop.example/checkout",
                    loading: false,
                    sleeping: false,
                    favicon_url: null,
                    selected: true,
                    ownership: "agent",
                    revision: 0,
                    session_ref: null
                  }
                ]
              }
            }
          }
        },
        vaultKeys: {
          listVault: async () => ({
            keys: [],
            passwords: [],
            contacts: [],
            cards: [
              {
                id: "0123456789abcdef01234567",
                brand: "Visa",
                last4: "4242",
                expiry: "08/28",
                nameOnCard: "Alex Morgan",
                billingName: "Alex Morgan"
              }
            ]
          }),
          keyEnvironment: async () => {
            throw new Error("Unexpected key request")
          },
          findSecrets: async () => ({ ranges: [] }),
          endKeySession: async () => ({ ended: true })
        }
      })
      server = running
      const appHeaders = { ...headers, [LOCAL_CAPABILITY_HEADER]: localAccess.capability }
      const session = decodeSession(
        await (
          await running.fetch("/sessions", {
            method: "POST",
            headers: appHeaders,
            body: JSON.stringify(newChat())
          })
        ).json()
      )
      const receipt = chatDecoders.receipt(
        await (
          await running.fetch(chatRoutes.message, {
            method: "POST",
            headers: appHeaders,
            body: chatRequests.message(messageInput(session.session_id, "pay for the book")).body
          })
        ).json()
      )
      const runId = receiptRunId(receipt)
      const toolId = "call-pay:action:vault_pay"
      const pending = async () =>
        chatDecoders.history(
          await (
            await running.fetch(
              chatRoutes.history({
                sessionId: session.session_id,
                limit: 100,
                window: { kind: "latest" }
              }),
              { headers: appHeaders }
            )
          ).json()
        ).runtime.pending_approvals
      await expect.poll(pending, { timeout: 10_000 }).toContainEqual(
        expect.objectContaining({
          tool_id: toolId,
          tool_name: "vault_pay",
          actions: expect.objectContaining({
            detail: expect.objectContaining({ kind: "vault_card_pay" })
          })
        })
      )
      const mobileHeaders = { [LOCAL_CAPABILITY_HEADER]: localAccess.phoneCapability }
      const phone = mobileDecoders.home(
        await (await running.fetch(mobileRoutes.home, { headers: mobileHeaders })).json()
      )
      expect(phone.asks).not.toContainEqual(expect.objectContaining({ tool_id: toolId }))
      const [card] = await pending()
      if (card === undefined) throw new Error("The payment card disappeared")
      const decision = chatRequests.toolResult({
        runId,
        toolId,
        result: "",
        ...decisionBody(true, { askedAt: card.requested_at, commandId: undefined })
      })
      const approve = (capability: string) =>
        running.fetch(chatRoutes.toolResult, {
          method: "POST",
          headers: { ...headers, [LOCAL_CAPABILITY_HEADER]: capability },
          body: decision
        })
      expect((await approve(localAccess.phoneCapability)).ok).toBe(false)
      expect((await approve(localAccess.cliCapability)).ok).toBe(false)
      expect(await pending()).toHaveLength(1)
      const granted = await approve(localAccess.capability)
      expect(granted.status, await granted.text()).toBe(200)
      await expect
        .poll(() =>
          model.requests.some(
            (request) =>
              resultFor(request, "call-pay")?.includes("approved the payment with Touch ID") ===
              true
          )
        )
        .toBe(true)
    } finally {
      await server?.stop().catch(() => undefined)
      await rm(directory, { recursive: true, force: true })
    }
  })
})
