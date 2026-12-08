import type { ToolContext } from "@arden-hq/loop"
import {
  MCP_CONNECTION_STATUS,
  MCP_PRESET_ID,
  type McpPresetId,
  type McpServer
} from "@arden-hq/protocol/mcp"
import { SIGNAL_ERROR_KIND, SIGNAL_SOURCES, SIGNAL_SOURCE_IDS } from "@arden-hq/protocol/signals"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { sleep } from "@arden-hq/std/sleep"
import { Effect, Layer, Predicate, Schema } from "effect"
import { TestClock } from "effect/testing"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { connectionItemEvent } from "../src/automations/producers/connection-item.js"
import { AutomationTriggerProducersRuntime } from "../src/automations/trigger-producers-runtime.js"
import { GoogleConnections } from "../src/google/service.js"
import { McpEvents } from "../src/mcp/events/subscriptions.js"
import { McpConnections } from "../src/mcp/service.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { ConnectionItemStore } from "../src/persistence/connections/store.js"
import { SignalSwitchStore } from "../src/persistence/connections/switches.js"
import { JsonObjectSchema } from "../src/persistence/json.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { ToolExecutionStore } from "../src/persistence/tools/store.js"
import { fetchGitHubNotifications } from "../src/signals/adapters/github.js"
import { fetchGitLabTodos, makeGitLabSignalAdapter } from "../src/signals/adapters/gitlab.js"
import { fetchLinearNotifications } from "../src/signals/adapters/linear.js"
import { fetchSentryIssues, makeSentrySignalAdapter } from "../src/signals/adapters/sentry.js"
import {
  fetchStripeEvents,
  makeStripeSignalAdapter,
  STRIPE_ACTIONABLE_EVENT_TYPES
} from "../src/signals/adapters/stripe.js"
import { fetchVercelDeployments, makeVercelSignalAdapter } from "../src/signals/adapters/vercel.js"
import { signalsControlLayer, SignalsService } from "../src/signals/control.js"
import { SIGNAL_ADAPTERS } from "../src/signals/registry.js"
import { signalRuntimeLayer } from "../src/signals/runtime.js"
import { automationTools } from "../src/tools/automations.js"
import { connectionItemTools } from "../src/tools/connection-items.js"
import type { ServerTool } from "../src/tools/define.js"
import type { ServerRunContext } from "../src/tools/run-context.js"
import { Wiki } from "../src/wiki/service.js"
import {
  GITHUB_POLL_NOTIFICATIONS,
  GITLAB_BASELINE_TODOS,
  GITLAB_POLL_TODOS,
  LINEAR_POLL_RESPONSE,
  SENTRY_BASELINE_ISSUES,
  SENTRY_ORGS,
  SENTRY_POLL_ISSUES,
  STRIPE_BASELINE_RESPONSE,
  STRIPE_POLL_RESPONSE,
  STRIPE_U0,
  STRIPE_U2,
  VERCEL_BASELINE_RESPONSE,
  VERCEL_POLL_RESPONSE,
  VERCEL_T0,
  VERCEL_T2
} from "./fixtures/signals-vendor-payloads.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { partialService } from "./kit.js"

const connectedPresetServer = (presetId: McpPresetId): McpServer => ({
  name: presetId,
  title: presetId,
  enabled: true,
  preset: { kind: "preset", id: presetId },
  transport: { type: "http", url: `https://mcp.${presetId}.test/mcp`, auth: "oauth", headers: [] },
  status: MCP_CONNECTION_STATUS.connected,
  detail: { kind: "quiet" },
  diagnostics: { kind: "clean" },
  account: { kind: "identified", identity: `acct-${presetId}` },
  tools: [],
  events: []
})

const stubGoogle = partialService<GoogleConnections["Service"]>("GoogleConnections", {
  list: () => Effect.succeed({ accounts: [], oauthConfigured: false, pendingOAuth: [] })
})

const stubMcpEvents = partialService<McpEvents["Service"]>("McpEvents", {
  follow: () => Effect.void
})

const stubWiki = partialService<Wiki["Service"]>("Wiki", {
  checkOutsideEdits: () => Effect.void,
  publishChanges: () => Effect.succeed(0)
})

const makeToolContext = (
  sessionId: string,
  runId: string,
  toolCallId: string
): ToolContext<ServerRunContext> => ({
  runId,
  toolCallId,
  signal: new AbortController().signal,
  run: partialService<ServerRunContext>("ServerRunContext", {
    sessionId,
    runId,
    declareEffectTarget: async () => undefined
  })
})

const waitUntil = Effect.fn("SignalsRealApiE2E.waitUntil")(function* (
  label: string,
  check: Effect.Effect<boolean, unknown>
) {
  for (let attempt = 0; attempt < 250; attempt += 1) {
    if (yield* check) return
    yield* Effect.promise(() => sleep(10))
  }
  throw new Error(`Timed out waiting for: ${label}`)
})

const jsonResponse = (body: unknown, init?: ResponseInit): Response =>
  new Response(JSON.stringify(body), { status: 200, ...init })

describe("simulated real-API adapters: GitLab, Sentry, Vercel, Stripe, Linear, GitHub", () => {
  it("GitLab: baseline, incremental poll, cursor advancement, 429 Retry-After, 401 auth, URL and openHint", async () => {
    const requestedUrls: Array<string> = []
    let phase: "baseline" | "poll" | "rate_limit" | "auth_fail" = "baseline"
    const fetcher: typeof globalThis.fetch = async (url) => {
      requestedUrls.push(String(url))
      if (phase === "rate_limit") {
        return jsonResponse(
          { message: "Too many requests" },
          { status: 429, headers: { "Retry-After": "45" } }
        )
      }
      if (phase === "auth_fail")
        return jsonResponse({ message: "401 Unauthorized" }, { status: 401 })
      return jsonResponse(phase === "baseline" ? GITLAB_BASELINE_TODOS : GITLAB_POLL_TODOS)
    }

    const base = await Effect.runPromise(
      fetchGitLabTodos({
        token: "gl_oauth_tok",
        cursor: undefined,
        since: undefined,
        baseline: true,
        baseUrl: "https://gitlab.example.test",
        fetch: fetcher
      })
    )
    expect(base.items).toEqual([])
    expect(base.since).toBe("2026-12-07T09:00:00.000Z")
    expect(requestedUrls[0]).toBe(
      "https://gitlab.example.test/api/v4/todos?state=pending&per_page=1"
    )

    phase = "poll"
    const polled = await Effect.runPromise(
      fetchGitLabTodos({
        token: "gl_oauth_tok",
        cursor: base.cursor,
        since: base.since,
        baseUrl: "https://gitlab.example.test",
        fetch: fetcher
      })
    )
    expect(requestedUrls[1]).toBe(
      "https://gitlab.example.test/api/v4/todos?state=pending&per_page=50"
    )
    expect(polled.items).toHaveLength(2)
    expect(polled.since).toBe("2026-12-07T09:10:00.000Z")
    expect(polled.cursor).toBe(
      JSON.stringify({ createdAt: "2026-12-07T09:10:00.000Z", lastId: 503 })
    )
    const first = polled.items[0]
    if (first === undefined) throw new Error("expected gitlab item")
    expect(first.title).toBe("acme/api: Add Stripe dispute handling")
    expect(first.sender).toBe("acme/api")

    const adapter = makeGitLabSignalAdapter()
    expect(adapter.resolveUrl(first, { gmailAddresses: new Map() })).toBe(
      "https://gitlab.com/acme/api/-/merge_requests/22"
    )
    const hint = adapter.openHint(
      { ...first, itemId: "item_gl_1", fetchedAt: "2026-12-07T09:10:05.000Z" },
      { gmailAddresses: new Map() }
    )
    expect(hint).toContain("https://gitlab.com/acme/api/-/merge_requests/22")
    expect(hint).toContain("connection_item_read")
    expect(hint).toContain("GitLab's MCP tools")

    phase = "rate_limit"
    const rateErr = await Effect.runPromise(
      fetchGitLabTodos({
        token: "gl_oauth_tok",
        cursor: polled.cursor,
        since: polled.since,
        baseUrl: "https://gitlab.example.test",
        fetch: fetcher
      }).pipe(Effect.flip)
    )
    expect(rateErr.kind).toBe(SIGNAL_ERROR_KIND.rateLimit)
    expect(rateErr.retryAfterMs).toBe(45_000)

    phase = "auth_fail"
    const authErr = await Effect.runPromise(
      fetchGitLabTodos({
        token: "gl_oauth_tok",
        cursor: polled.cursor,
        since: polled.since,
        baseUrl: "https://gitlab.example.test",
        fetch: fetcher
      }).pipe(Effect.flip)
    )
    expect(authErr.kind).toBe(SIGNAL_ERROR_KIND.auth)
  })

  it("Sentry: baseline across orgs, incremental poll by lastSeen, X-Sentry-Rate-Limit-Reset 429, 401 auth, permalink and openHint", async () => {
    let phase: "baseline" | "poll" | "rate_limit" | "auth_fail" = "baseline"
    const resetEpochSec = Math.floor(Date.now() / 1_000) + 60
    const fetcher: typeof globalThis.fetch = async (url) => {
      const target = String(url)
      if (phase === "auth_fail") return jsonResponse({ detail: "Invalid token" }, { status: 401 })
      if (phase === "rate_limit" && target.includes("/issues/")) {
        return jsonResponse(
          { detail: "Rate limit" },
          { status: 429, headers: { "X-Sentry-Rate-Limit-Reset": String(resetEpochSec) } }
        )
      }
      if (target.endsWith("/api/0/organizations/")) return jsonResponse(SENTRY_ORGS)
      return jsonResponse(phase === "baseline" ? SENTRY_BASELINE_ISSUES : SENTRY_POLL_ISSUES)
    }

    const base = await Effect.runPromise(
      fetchSentryIssues({
        token: "sntrys_tok",
        cursor: undefined,
        since: undefined,
        baseline: true,
        baseUrl: "https://sentry.example.test",
        fetch: fetcher
      })
    )
    expect(base.items).toEqual([])
    expect(base.since).toBe("2026-12-07T10:00:00.000Z")

    phase = "poll"
    const polled = await Effect.runPromise(
      fetchSentryIssues({
        token: "sntrys_tok",
        cursor: base.cursor,
        since: base.since,
        baseUrl: "https://sentry.example.test",
        fetch: fetcher
      })
    )
    expect(polled.items).toHaveLength(1)
    expect(polled.since).toBe("2026-12-07T10:05:00.000Z")
    const issue = polled.items[0]
    if (issue === undefined) throw new Error("expected sentry issue")
    expect(issue.title).toContain("API-101:")
    expect(issue.sender).toBe("backend-api")
    expect(issue.detail?.["level"]).toBe("fatal")
    expect(issue.detail?.["organization"]).toBe("acme-prod")

    const adapter = makeSentrySignalAdapter()
    expect(adapter.resolveUrl(issue, { gmailAddresses: new Map() })).toBe(
      "https://acme-prod.sentry.io/issues/9002/"
    )
    expect(
      adapter.openHint(
        { ...issue, itemId: "item_s_1", fetchedAt: "2026-12-07T10:05:05.000Z" },
        { gmailAddresses: new Map() }
      )
    ).toContain("Sentry's MCP tools")

    phase = "rate_limit"
    const rateErr = await Effect.runPromise(
      fetchSentryIssues({
        token: "sntrys_tok",
        cursor: polled.cursor,
        since: polled.since,
        baseUrl: "https://sentry.example.test",
        fetch: fetcher
      }).pipe(Effect.flip)
    )
    expect(rateErr.kind).toBe(SIGNAL_ERROR_KIND.rateLimit)
    expect(rateErr.retryAfterMs).toBeGreaterThan(50_000)

    phase = "auth_fail"
    const authErr = await Effect.runPromise(
      fetchSentryIssues({
        token: "sntrys_tok",
        cursor: polled.cursor,
        since: polled.since,
        baseUrl: "https://sentry.example.test",
        fetch: fetcher
      }).pipe(Effect.flip)
    )
    expect(authErr.kind).toBe(SIGNAL_ERROR_KIND.auth)
  })

  it("Vercel: baseline, incremental poll filtering ERROR/READY only, cursor by ms timestamp, URL resolution, 429 and 401", async () => {
    const requestedUrls: Array<string> = []
    let phase: "baseline" | "poll" | "rate_limit" | "auth_fail" = "baseline"
    const fetcher: typeof globalThis.fetch = async (url) => {
      requestedUrls.push(String(url))
      if (phase === "rate_limit") {
        return jsonResponse(
          { error: { code: "rate_limited" } },
          { status: 429, headers: { "Retry-After": "30" } }
        )
      }
      if (phase === "auth_fail")
        return jsonResponse({ error: { code: "forbidden" } }, { status: 401 })
      return jsonResponse(phase === "baseline" ? VERCEL_BASELINE_RESPONSE : VERCEL_POLL_RESPONSE)
    }

    const base = await Effect.runPromise(
      fetchVercelDeployments({
        token: "vcp_tok",
        cursor: undefined,
        since: undefined,
        baseline: true,
        baseUrl: "https://vercel.example.test",
        fetch: fetcher
      })
    )
    expect(base.items).toEqual([])
    expect(base.since).toBe(new Date(VERCEL_T0).toISOString())

    phase = "poll"
    const polled = await Effect.runPromise(
      fetchVercelDeployments({
        token: "vcp_tok",
        cursor: base.cursor,
        since: base.since,
        baseUrl: "https://vercel.example.test",
        fetch: fetcher
      })
    )
    const pollSinceParam = Number(new URL(requestedUrls[1] ?? "").searchParams.get("since"))
    expect(pollSinceParam).toBeLessThanOrEqual(VERCEL_T0)
    expect(polled.items).toHaveLength(2)
    expect(polled.since).toBe(new Date(VERCEL_T2).toISOString())

    const errItem = polled.items.find((item) => item.externalId === "dpl_err@ERROR")
    const readyItem = polled.items.find((item) => item.externalId === "dpl_ready@READY")
    if (errItem === undefined || readyItem === undefined) {
      throw new Error("expected both ERROR and READY vercel items")
    }
    const adapter = makeVercelSignalAdapter()
    expect(adapter.resolveUrl(errItem, { gmailAddresses: new Map() })).toBe(
      "https://vercel.com/acme/arden-web/dpl_err"
    )
    expect(adapter.resolveUrl(readyItem, { gmailAddresses: new Map() })).toBe(
      "https://arden-docs-abc.vercel.app"
    )
    expect(
      adapter.openHint(
        { ...readyItem, itemId: "item_v_1", fetchedAt: "2026-12-07T10:00:00.000Z" },
        { gmailAddresses: new Map() }
      )
    ).toContain("Vercel's MCP tools")

    phase = "rate_limit"
    const rateErr = await Effect.runPromise(
      fetchVercelDeployments({
        token: "vcp_tok",
        cursor: polled.cursor,
        since: polled.since,
        baseUrl: "https://vercel.example.test",
        fetch: fetcher
      }).pipe(Effect.flip)
    )
    expect(rateErr.kind).toBe(SIGNAL_ERROR_KIND.rateLimit)
    expect(rateErr.retryAfterMs).toBe(30_000)

    phase = "auth_fail"
    const authErr = await Effect.runPromise(
      fetchVercelDeployments({
        token: "vcp_tok",
        cursor: polled.cursor,
        since: polled.since,
        baseUrl: "https://vercel.example.test",
        fetch: fetcher
      }).pipe(Effect.flip)
    )
    expect(authErr.kind).toBe(SIGNAL_ERROR_KIND.auth)
  })

  it("Stripe: baseline, incremental poll with types[] and created[gt], cursor by unix timestamp, dashboard URL, 429 and 401", async () => {
    const requestedUrls: Array<URL> = []
    let phase: "baseline" | "poll" | "rate_limit" | "auth_fail" = "baseline"
    const fetcher: typeof globalThis.fetch = async (url) => {
      requestedUrls.push(new URL(String(url)))
      if (phase === "rate_limit") {
        return jsonResponse(
          { error: { message: "Rate limit" } },
          { status: 429, headers: { "Retry-After": "12" } }
        )
      }
      if (phase === "auth_fail") {
        return jsonResponse({ error: { message: "Invalid API Key" } }, { status: 401 })
      }
      return jsonResponse(phase === "baseline" ? STRIPE_BASELINE_RESPONSE : STRIPE_POLL_RESPONSE)
    }

    const base = await Effect.runPromise(
      fetchStripeEvents({
        token: "sk_oauth_tok",
        cursor: undefined,
        since: undefined,
        baseline: true,
        baseUrl: "https://stripe.example.test",
        fetch: fetcher
      })
    )
    expect(base.items).toEqual([])
    expect(base.since).toBe(new Date(STRIPE_U0 * 1_000).toISOString())
    expect(requestedUrls[0]?.searchParams.getAll("types[]")).toEqual([
      ...STRIPE_ACTIONABLE_EVENT_TYPES
    ])

    phase = "poll"
    const polled = await Effect.runPromise(
      fetchStripeEvents({
        token: "sk_oauth_tok",
        cursor: base.cursor,
        since: base.since,
        baseUrl: "https://stripe.example.test",
        fetch: fetcher
      })
    )
    expect(requestedUrls[1]?.searchParams.get("created[gte]")).toBe(String(STRIPE_U0))
    expect(polled.items).toHaveLength(2)
    expect(polled.since).toBe(new Date(STRIPE_U2 * 1_000).toISOString())

    const dispute = polled.items[0]
    if (dispute === undefined) throw new Error("expected stripe dispute item")
    expect(dispute.title).toContain("Dispute opened")
    expect(dispute.title).toContain("USD 199.00")
    expect(dispute.sender).toBe("charge.dispute.created")

    const adapter = makeStripeSignalAdapter()
    expect(adapter.resolveUrl(dispute, { gmailAddresses: new Map() })).toBe(
      "https://dashboard.stripe.com/events/evt_dispute_2"
    )
    expect(
      adapter.openHint(
        { ...dispute, itemId: "item_st_1", fetchedAt: "2026-12-07T10:04:00.000Z" },
        { gmailAddresses: new Map() }
      )
    ).toContain("Stripe's MCP tools")

    phase = "rate_limit"
    const rateErr = await Effect.runPromise(
      fetchStripeEvents({
        token: "sk_oauth_tok",
        cursor: polled.cursor,
        since: polled.since,
        baseUrl: "https://stripe.example.test",
        fetch: fetcher
      }).pipe(Effect.flip)
    )
    expect(rateErr.kind).toBe(SIGNAL_ERROR_KIND.rateLimit)
    expect(rateErr.retryAfterMs).toBe(12_000)

    phase = "auth_fail"
    const authErr = await Effect.runPromise(
      fetchStripeEvents({
        token: "sk_oauth_tok",
        cursor: polled.cursor,
        since: polled.since,
        baseUrl: "https://stripe.example.test",
        fetch: fetcher
      }).pipe(Effect.flip)
    )
    expect(authErr.kind).toBe(SIGNAL_ERROR_KIND.auth)
  })

  it("GitHub and Linear realistic payloads emit unified events alongside the 4 new sources", async () => {
    const githubOutcome = await Effect.runPromise(
      fetchGitHubNotifications({
        token: "gho_tok",
        tokenSource: "oauth",
        cursor: undefined,
        since: "2026-12-07T09:00:00.000Z",
        fetch: async () =>
          jsonResponse(GITHUB_POLL_NOTIFICATIONS, {
            headers: { "x-poll-interval": "60", etag: '"e1"' }
          })
      })
    )
    const linearOutcome = await Effect.runPromise(
      fetchLinearNotifications({
        token: "lin_tok",
        since: "2026-12-07T09:00:00.000Z",
        fetch: async () => jsonResponse(LINEAR_POLL_RESPONSE)
      })
    )

    const ghItem = githubOutcome.items[0]
    const linItem = linearOutcome.items[0]
    if (ghItem === undefined || linItem === undefined) throw new Error("expected items")
    expect(connectionItemEvent({ itemId: "item_gh_99", ...ghItem })?.eventType).toBe(
      "github.received"
    )
    expect(connectionItemEvent({ itemId: "item_lin_99", ...linItem })?.eventType).toBe(
      "linear.received"
    )
  })
})

describe("end-to-end SignalControl + ConnectionItemStore + Runtime + Automation tools flow", () => {
  it("reports switch states in automation_list, warns in automation_create/update when OFF, stays silent while OFF, baselines on OFF->ON without replaying old history, and queues a run for fresh events", async () => {
    let gitlabFetchCount = 0
    let gitlabTodos: Array<Record<string, unknown>> = [
      {
        id: 100,
        action_name: "assigned",
        target_type: "Issue",
        target_url: "https://gitlab.com/acme/web/-/issues/10",
        body: "Pre-existing todo before switch enabled",
        state: "pending",
        created_at: "2026-12-07T08:00:00.000Z",
        project: { path_with_namespace: "acme/web" },
        author: { name: "Sam", username: "sam" },
        target: { iid: 10, title: "Old issue while OFF" }
      }
    ]

    const vendorFetch: typeof globalThis.fetch = async (url) =>
      String(url).startsWith("https://gitlab.sim.test/api/v4/todos")
        ? ((gitlabFetchCount += 1), jsonResponse(gitlabTodos))
        : jsonResponse({}, { status: 404 })

    const mcpServers: ReadonlyArray<McpServer> = [
      connectedPresetServer(MCP_PRESET_ID.gitlab),
      connectedPresetServer(MCP_PRESET_ID.sentry),
      connectedPresetServer(MCP_PRESET_ID.vercel),
      connectedPresetServer(MCP_PRESET_ID.stripe)
    ]

    const mcp = partialService<McpConnections["Service"]>("McpConnections", {
      snapshot: () => Effect.succeed(mcpServers),
      onConnected: () => () => undefined,
      presetAccessToken: (presetId) =>
        Effect.succeed(
          presetId === MCP_PRESET_ID.gitlab ||
            presetId === MCP_PRESET_ID.sentry ||
            presetId === MCP_PRESET_ID.vercel ||
            presetId === MCP_PRESET_ID.stripe
            ? { token: `tok_${presetId}`, source: "oauth", account: `acct-${presetId}` }
            : undefined
        ),
      github: {
        state: () => Effect.succeed({ connection: { kind: "disconnected" } }),
        connect: () => Effect.die("unused"),
        setReadOnly: () => Effect.die("unused"),
        disconnect: () => Effect.die("unused"),
        token: () => Effect.succeed(undefined)
      }
    })

    const adapters = {
      ...SIGNAL_ADAPTERS,
      gitlab: {
        ...makeGitLabSignalAdapter({ baseUrl: "https://gitlab.sim.test", fetch: vendorFetch }),
        policy: { ...SIGNAL_ADAPTERS.gitlab.policy, baseIntervalMs: 30_000, jitter: 0 }
      },
      sentry: makeSentrySignalAdapter({ baseUrl: "https://sentry.sim.test", fetch: vendorFetch }),
      vercel: makeVercelSignalAdapter({ baseUrl: "https://vercel.sim.test", fetch: vendorFetch }),
      stripe: makeStripeSignalAdapter({ baseUrl: "https://stripe.sim.test", fetch: vendorFetch })
    }

    const outcome = await withTempDatabase(
      Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.now() + 60_000)
          const switches = yield* SignalSwitchStore
          const sessions = yield* SessionStore
          const chat = yield* ChatWriteStore
          const toolExecutions = yield* ToolExecutionStore
          const store = yield* ConnectionItemStore
          const sql = yield* SqlClient.SqlClient

          const createdSession = yield* sessions.create({ name: "Main chat" })
          const started = yield* chat.start({
            sessionId: createdSession.sessionId,
            clientId: "req-e2e-1",
            requestHash: "req-e2e-1",
            assistantMessageId: "asst-e2e-1",
            message: {
              message_id: "req-e2e-1",
              client_id: "req-e2e-1",
              role: ROLE.user,
              content: "Set up unified event Automations.",
              created_at: "2026-12-07T08:00:00.000Z"
            }
          })
          if (started._tag !== "Started") return yield* Effect.die("Run did not start")

          const runWriteTool = (toolCallId: string, tool: ServerTool, input: unknown) =>
            Effect.gen(function* () {
              const identity = {
                runId: started.runId,
                sessionId: createdSession.sessionId,
                toolCallId,
                toolName: tool.definition.name,
                arguments: {},
                changesState: true
              }
              yield* toolExecutions.begin(identity)
              const output = yield* Effect.promise(() =>
                tool.definition.execute(
                  input,
                  makeToolContext(createdSession.sessionId, started.runId, toolCallId)
                )
              )
              const text = typeof output === "string" ? output : output.result
              const preview = typeof output === "string" ? "Done" : (output.preview ?? "Done")
              yield* toolExecutions.complete(identity, {
                content: text,
                preview,
                is_error: false,
                retryable: false
              })
              return output
            })

          yield* switches.setEventEnabled({ eventType: "gitlab.received", enabled: false })
          yield* switches.setEventEnabled({ eventType: "sentry.received", enabled: false })
          yield* switches.setEventEnabled({ eventType: "vercel.received", enabled: false })
          yield* switches.setEventEnabled({ eventType: "stripe.received", enabled: false })

          const controlLayer = signalsControlLayer({
            appleMessages: {
              isEnabled: () => Effect.succeed(false),
              head: () => Effect.die("unused"),
              since: () => Effect.die("unused")
            }
          }).pipe(
            Layer.provide(Layer.succeed(GoogleConnections, stubGoogle)),
            Layer.provide(Layer.succeed(McpConnections, mcp))
          )

          const controlCtx = yield* Layer.build(controlLayer)
          const signals = yield* Effect.provide(SignalsService, controlCtx)

          const connTools = yield* connectionItemTools.pipe(
            Effect.provide(Layer.succeed(GoogleConnections, stubGoogle))
          )
          const autoTools = yield* automationTools.pipe(
            Effect.provide(Layer.succeed(McpConnections, mcp)),
            Effect.provide(controlCtx)
          )

          const stateTool = connTools.find((t) => t.definition.name === "connection_items_state")
          const readTool = connTools.find((t) => t.definition.name === "connection_item_read")
          const listTool = autoTools.find((t) => t.definition.name === "automation_list")
          const createTool = autoTools.find((t) => t.definition.name === "automation_create")
          const updateTool = autoTools.find((t) => t.definition.name === "automation_update")
          if (
            stateTool === undefined ||
            readTool === undefined ||
            listTool === undefined ||
            createTool === undefined ||
            updateTool === undefined
          ) {
            throw new Error("missing expected server tools")
          }

          const listBefore = yield* Effect.promise(() =>
            listTool.definition.execute(
              {},
              makeToolContext(createdSession.sessionId, started.runId, "tc_list")
            )
          )
          const listBeforeText = typeof listBefore === "string" ? listBefore : listBefore.result

          const createdGitlab = yield* runWriteTool("tc_create_gitlab", createTool, {
            name: "GitLab MR triage",
            prompt: "Review urgent GitLab to-dos and summarize them.",
            history: "fresh",
            triggers: [{ type: "event", event_type: "gitlab.received" }]
          })
          const createdGitlabText =
            typeof createdGitlab === "string" ? createdGitlab : createdGitlab.result

          const createdSentry = yield* runWriteTool("tc_create_sentry", createTool, {
            name: "Sentry fatal alerts",
            prompt: "Alert on fatal Sentry issues.",
            history: "fresh",
            triggers: [{ type: "event", event_type: "sentry.received" }]
          })

          const createdVercel = yield* runWriteTool("tc_create_vercel", createTool, {
            name: "Vercel deploy watch",
            prompt: "Report failed Vercel deployments.",
            history: "fresh",
            triggers: [{ type: "event", event_type: "vercel.received" }]
          })

          const createdStripe = yield* runWriteTool("tc_create_stripe", createTool, {
            name: "Stripe billing watch",
            prompt: "Report failed payments and disputes.",
            history: "fresh",
            triggers: [{ type: "event", event_type: "stripe.received" }]
          })

          const stripeData = typeof createdStripe === "string" ? undefined : createdStripe.data
          const stripeRef =
            Predicate.isObject(stripeData) && typeof stripeData["automation_ref"] === "string"
              ? stripeData["automation_ref"]
              : ""

          const updatedStripe = yield* runWriteTool("tc_update_stripe", updateTool, {
            automation_ref: stripeRef,
            changes: { triggers: [{ type: "event", event_type: "stripe.received" }] }
          })
          const updatedStripeText =
            typeof updatedStripe === "string" ? updatedStripe : updatedStripe.result

          const runtimeLayers = Layer.merge(
            signalRuntimeLayer({
              power: undefined,
              adapters,
              startupDelayMs: 0,
              random: () => 0.5
            }),
            AutomationTriggerProducersRuntime
          ).pipe(
            Layer.provide(controlLayer),
            Layer.provide(Layer.succeed(GoogleConnections, stubGoogle)),
            Layer.provide(Layer.succeed(McpConnections, mcp)),
            Layer.provide(Layer.succeed(McpEvents, stubMcpEvents)),
            Layer.provide(Layer.succeed(Wiki, stubWiki))
          )
          yield* Layer.build(runtimeLayers)

          yield* Effect.promise(() => sleep(50))
          const fetchesWhileOff = gitlabFetchCount
          const queuedWhileOff = yield* sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count FROM automation_event_queue`

          gitlabTodos = [
            {
              id: 101,
              action_name: "mentioned",
              target_type: "MergeRequest",
              target_url: "https://gitlab.com/acme/web/-/merge_requests/11",
              body: "Arrived while switch was OFF — must not replay",
              state: "pending",
              created_at: "2026-12-07T08:30:00.000Z",
              project: { path_with_namespace: "acme/web" },
              author: { name: "Alex", username: "alex" },
              target: { iid: 11, title: "Change while OFF" }
            },
            ...gitlabTodos
          ]

          yield* signals.setEventEnabled({ eventType: "gitlab.received", enabled: true })

          yield* waitUntil(
            "gitlab baseline after OFF->ON",
            store
              .cursor("gitlab", "gitlab")
              .pipe(Effect.map((cursor) => cursor?.since === "2026-12-07T08:30:00.000Z"))
          )
          yield* Effect.promise(() => sleep(30))

          const queuedAfterReenable = yield* sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count FROM automation_event_queue`

          gitlabTodos = [
            {
              id: 102,
              action_name: "review_requested",
              target_type: "MergeRequest",
              target_url: "https://gitlab.com/acme/web/-/merge_requests/12",
              body: "Fresh MR review request after switch ON",
              state: "pending",
              created_at: "2099-01-01T12:00:00.000Z",
              project: { path_with_namespace: "acme/web" },
              author: { name: "Priya", username: "priya" },
              target: { iid: 12, title: "Launch unified events" }
            },
            ...gitlabTodos
          ]

          yield* TestClock.adjust("35 seconds")
          yield* waitUntil(
            "fresh gitlab event queued",
            sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM automation_event_queue`.pipe(
              Effect.map((rows) => (rows[0]?.count ?? 0) === 1)
            )
          )

          const queuedRows = yield* sql<{
            readonly event_key: string
            readonly context: string
          }>`SELECT event_key, context FROM automation_event_queue`

          const firstRow = queuedRows[0]
          const envelope =
            firstRow === undefined
              ? undefined
              : Schema.decodeUnknownSync(JsonObjectSchema)(JSON.parse(firstRow.context))
          const snapshot = envelope?.["trigger_context_snapshot"]
          const queuedEventType =
            Predicate.isObject(snapshot) && typeof snapshot["event_type"] === "string"
              ? snapshot["event_type"]
              : undefined
          const rendered =
            envelope !== undefined && typeof envelope["trigger_context"] === "string"
              ? envelope["trigger_context"]
              : ""

          return {
            stateDescription: stateTool.definition.description,
            readDescription: readTool.definition.description,
            listBeforeText,
            createdGitlabText,
            createdSentryOk:
              typeof createdSentry !== "string" && createdSentry.result.includes("sentry.received"),
            createdVercelOk:
              typeof createdVercel !== "string" && createdVercel.result.includes("vercel.received"),
            createdStripeOk:
              typeof createdStripe !== "string" && createdStripe.result.includes("stripe.received"),
            updatedStripeText,
            fetchesWhileOff,
            queuedWhileOff: queuedWhileOff[0]?.count ?? 0,
            queuedAfterReenable: queuedAfterReenable[0]?.count ?? 0,
            queuedFinalCount: queuedRows.length,
            queuedEventType,
            rendered
          }
        })
      ).pipe(Effect.provide(TestClock.layer()))
    )

    for (const source of SIGNAL_SOURCE_IDS) {
      const noun = SIGNAL_SOURCES[source].itemNoun
      expect(outcome.stateDescription).toContain(noun)
      expect(outcome.readDescription).toContain(noun)
    }

    expect(outcome.listBeforeText).toContain("Connection events:")
    expect(outcome.listBeforeText).toContain("gitlab.received")
    expect(outcome.listBeforeText).toContain("sentry.received")
    expect(outcome.listBeforeText).toContain("vercel.received")
    expect(outcome.listBeforeText).toContain("stripe.received")
    expect(outcome.listBeforeText).toContain("Switched off:")

    expect(outcome.createdGitlabText).toContain("Created Automation: GitLab MR triage")
    expect(outcome.createdGitlabText).toContain(
      "gitlab.received (GitLab) is currently switched off"
    )
    expect(outcome.createdSentryOk).toBe(true)
    expect(outcome.createdVercelOk).toBe(true)
    expect(outcome.createdStripeOk).toBe(true)
    expect(outcome.updatedStripeText).toContain(
      "stripe.received (Stripe) is currently switched off"
    )

    expect(outcome.fetchesWhileOff).toBe(0)
    expect(outcome.queuedWhileOff).toBe(0)
    expect(outcome.queuedAfterReenable).toBe(0)
    expect(outcome.queuedFinalCount).toBe(1)
    expect(outcome.queuedEventType).toBe("gitlab.received")
    expect(outcome.rendered).toContain("A GitLab to-do arrived")
    expect(outcome.rendered).toContain("https://gitlab.com/acme/web/-/merge_requests/12")
    expect(outcome.rendered).toContain("connection_item_read(")
  })
})
