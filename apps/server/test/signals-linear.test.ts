import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { connectionItemEvent } from "../src/automations/producers/connection-item.js"
import { readPresetOAuthToken } from "../src/mcp/preset-token.js"
import { KeyedSerialQueue } from "../src/mcp/serial.js"
import { writeMcpOAuthCredentials } from "../src/mcp/vault.js"
import { renderEvent } from "../src/persistence/automations/event-text.js"
import type { McpStoredServer } from "../src/persistence/mcp/store.js"
import { fetchLinearNotifications } from "../src/signals/adapters/linear.js"
import { memoryServerVault } from "./fixtures/memory-vault.js"

const linearConfig: McpStoredServer = {
  name: "linear",
  presetId: "linear",
  enabled: true,
  transport: {
    type: "http",
    url: "https://mcp.linear.app/mcp",
    auth: "oauth",
    headerKeys: []
  }
}

describe("Linear GraphQL notifications adapter and preset OAuth token reuse", () => {
  it("reads an active Linear OAuth token via readPresetOAuthToken without network calls", async () => {
    const oauthStore = new Map<string, unknown>()
    const vault = {
      ...memoryServerVault(),
      read: async (target: { readonly credentialKey: string }) =>
        oauthStore.get(target.credentialKey) ?? null,
      write: async (target: { readonly credentialKey: string }, value: unknown) => {
        oauthStore.set(target.credentialKey, structuredClone(value))
      },
      clear: async (target: { readonly credentialKey: string }) => {
        oauthStore.delete(target.credentialKey)
      }
    }
    const credentials = new KeyedSerialQueue()
    await writeMcpOAuthCredentials(
      vault,
      { credentialKey: "preset:linear", binding: "preset:linear" },
      {
        tokens: {
          access_token: "lin_oauth_active_123",
          token_type: "Bearer",
          expires_in: 3600
        }
      }
    )

    const token = await readPresetOAuthToken({
      config: linearConfig,
      vault,
      credentials,
      fetchFn: async () => {
        throw new Error("should not refresh active token")
      }
    })
    expect(token).toBe("lin_oauth_active_123")
  })

  it("baselines without items, paginates incrementally stopping at since, and renders linear.received", async () => {
    const calls: Array<{ readonly query: string; readonly variables: unknown }> = []
    const fetcher: typeof globalThis.fetch = async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as {
        readonly query: string
        readonly variables?: unknown
      }
      calls.push({ query: payload.query, variables: payload.variables })
      if (payload.query.includes("ArdenLinearBaseline")) {
        return new Response(
          JSON.stringify({
            data: {
              viewer: { id: "u1", name: "Alex" },
              notifications: { nodes: [{ updatedAt: "2026-12-07T10:00:00.000Z" }] }
            }
          }),
          { status: 200 }
        )
      }
      return new Response(
        JSON.stringify({
          data: {
            notifications: {
              pageInfo: { hasNextPage: true, endCursor: "cursor-page-2" },
              nodes: [
                {
                  id: "ln-2",
                  type: "issueMention",
                  updatedAt: "2026-12-07T10:05:00.000Z",
                  actor: { name: "Sam", displayName: "Sam Lee" },
                  issue: {
                    identifier: "ENG-42",
                    title: "Ship signal switches",
                    url: "https://linear.app/acme/issue/ENG-42",
                    team: { name: "Engineering" },
                    state: { name: "In Progress" }
                  },
                  comment: { body: "Can you review the schema?" }
                },
                {
                  id: "ln-1",
                  type: "issueAssignedToYou",
                  updatedAt: "2026-12-07T10:00:00.000Z",
                  actor: { name: "Old", displayName: "Old" },
                  issue: {
                    identifier: "ENG-1",
                    title: "Old item",
                    url: "https://linear.app/acme/issue/ENG-1",
                    team: { name: "Engineering" },
                    state: { name: "Done" }
                  }
                }
              ]
            }
          }
        }),
        { status: 200 }
      )
    }

    const baseline = await Effect.runPromise(
      fetchLinearNotifications({
        token: "lin_token",
        since: undefined,
        baseline: true,
        fetch: fetcher
      })
    )
    expect(baseline.items).toEqual([])
    expect(baseline.since).toBeDefined()

    const polled = await Effect.runPromise(
      fetchLinearNotifications({
        token: "lin_token",
        since: "2026-12-07T10:00:00.000Z",
        fetch: fetcher
      })
    )
    expect(calls).toHaveLength(2)
    expect(polled.items).toHaveLength(1)
    expect(polled.since).toBe("2026-12-07T10:05:00.000Z")
    const item = polled.items[0]
    if (item === undefined) throw new Error("expected linear item")
    expect(item).toEqual({
      source: "linear",
      account: "linear",
      externalId: "ln-2",
      threadKey: "ENG-42",
      title: "ENG-42: Ship signal switches",
      sender: "Sam Lee",
      receivedAt: "2026-12-07T10:05:00.000Z",
      snippet: "Can you review the schema?",
      detail: {
        type: "issueMention",
        url: "https://linear.app/acme/issue/ENG-42",
        identifier: "ENG-42",
        team: "Engineering",
        state: "In Progress"
      }
    })

    const event = connectionItemEvent({
      itemId: "item_lin_1",
      source: item.source,
      threadKey: item.threadKey,
      title: item.title,
      sender: item.sender,
      receivedAt: item.receivedAt,
      snippet: item.snippet,
      detail: item.detail
    })
    expect(event).toMatchObject({
      eventType: "linear.received",
      context: {
        item: {
          title: "ENG-42: Ship signal switches",
          sender: "Sam Lee",
          team: "Engineering",
          type: "issueMention",
          url: "https://linear.app/acme/issue/ENG-42"
        }
      }
    })
    const rendered = renderEvent(
      {
        event_type: "linear.received",
        event_key: "item_lin_1",
        queued_at: "2026-12-07T10:05:00.000Z",
        produced_by: null,
        context: event?.context ?? {}
      },
      Date.parse("2026-12-07T10:06:00.000Z")
    )
    expect(rendered).toContain("A Linear notification arrived")
    expect(rendered).toContain("https://linear.app/acme/issue/ENG-42")
    expect(rendered).toContain("connection_item_read(")
  })

  it("detects HTTP 200 GraphQL RATELIMITED errors and parses epoch-ms X-RateLimit-Reset", async () => {
    const resetAtMs = Date.now() + 90_000
    const fetcher: typeof globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          data: null,
          errors: [
            {
              message: "Rate limit exceeded",
              extensions: { code: "RATELIMITED" }
            }
          ]
        }),
        {
          status: 200,
          headers: {
            "x-ratelimit-reset": String(resetAtMs)
          }
        }
      )

    const error = await Effect.runPromise(
      fetchLinearNotifications({
        token: "lin_token",
        since: "2026-12-07T10:00:00.000Z",
        fetch: fetcher
      }).pipe(Effect.flip)
    )
    expect(error.kind).toBe("rate_limit")
    expect(error.retryAfterMs).toBeGreaterThan(80_000)
    expect(error.retryAfterMs).toBeLessThanOrEqual(95_000)
  })

  it("classifies HTTP 400 RATELIMITED with x-ratelimit-requests-reset as rate_limit and drains pages before advancing watermark", async () => {
    const resetAtMs = Date.now() + 65_000
    const rateErr = await Effect.runPromise(
      fetchLinearNotifications({
        token: "lin_token",
        since: "2026-12-07T10:00:00.000Z",
        fetch: async () =>
          new Response(
            JSON.stringify({
              errors: [
                {
                  message: "Too many requests",
                  extensions: { code: "RATELIMITED" }
                }
              ]
            }),
            {
              status: 400,
              headers: {
                "x-ratelimit-requests-remaining": "0",
                "x-ratelimit-requests-reset": String(resetAtMs)
              }
            }
          )
      }).pipe(Effect.flip)
    )
    expect(rateErr.kind).toBe("rate_limit")
    expect(rateErr.retryAfterMs).toBeGreaterThan(55_000)
    expect(rateErr.retryAfterMs).toBeLessThanOrEqual(70_000)

    const pageFetcher: typeof globalThis.fetch = async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as {
        readonly variables?: { readonly after?: string }
      }
      if (payload.variables?.after === undefined) {
        return new Response(
          JSON.stringify({
            data: {
              notifications: {
                pageInfo: { hasNextPage: true, endCursor: "c-page-2" },
                nodes: [
                  {
                    id: "ln-new",
                    type: "issueMention",
                    updatedAt: "2026-12-07T10:20:00.000Z"
                  }
                ]
              }
            }
          }),
          { status: 200 }
        )
      }
      return new Response(
        JSON.stringify({
          data: {
            notifications: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  id: "ln-older-unread",
                  type: "issueMention",
                  updatedAt: "2026-12-07T10:10:00.000Z"
                }
              ]
            }
          }
        }),
        { status: 200 }
      )
    }

    const batch1 = await Effect.runPromise(
      fetchLinearNotifications({
        token: "lin_token",
        since: "2026-12-07T10:00:00.000Z",
        maxPages: 1,
        fetch: pageFetcher
      })
    )
    expect(batch1.hasMore).toBe(true)
    expect(batch1.since).toBe("2026-12-07T10:00:00.000Z")
    expect(batch1.items.map((item) => item.externalId)).toEqual(["ln-new"])

    const batch2 = await Effect.runPromise(
      fetchLinearNotifications({
        token: "lin_token",
        cursor: batch1.cursor,
        since: batch1.since,
        maxPages: 1,
        fetch: pageFetcher
      })
    )
    expect(batch2.hasMore).toBe(false)
    expect(batch2.cursor).toBeUndefined()
    expect(batch2.since).toBe("2026-12-07T10:20:00.000Z")
    expect(batch2.items.map((item) => item.externalId)).toEqual(["ln-older-unread"])
  })
})
