import { SIGNAL_ERROR_KIND } from "@arden-hq/protocol/signals"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { fetchGitLabTodos } from "../src/signals/adapters/gitlab.js"
import { fetchSentryIssues } from "../src/signals/adapters/sentry.js"
import { fetchStripeEvents } from "../src/signals/adapters/stripe.js"
import { fetchVercelDeployments } from "../src/signals/adapters/vercel.js"

const jsonResponse = (body: unknown, init: ResponseInit = {}): Response =>
  new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json", ...init.headers }
  })

describe("signal adapter edge-case regressions (Vercel, Stripe, GitLab, Sentry)", () => {
  it("Vercel tracks in-flight out-of-order deployments and paginates without advancing watermark prematurely", async () => {
    const t0 = Date.parse("2026-12-07T10:00:00.000Z")
    const tSlowCreated = t0 + 1_000
    const tFastCreated = t0 + 5_000
    const tFastReady = t0 + 10_000
    let pollStep = 0

    const fetcher: typeof globalThis.fetch = async (url) => {
      const parsed = new URL(String(url))
      if (pollStep === 0) {
        return jsonResponse({
          deployments: [
            {
              uid: "dpl_base",
              name: "web",
              state: "READY",
              created: t0,
              ready: t0
            }
          ]
        })
      }
      if (pollStep === 1) {
        return jsonResponse({
          deployments: [
            {
              uid: "dpl_fast",
              name: "web",
              state: "READY",
              created: tFastCreated,
              ready: tFastReady
            },
            {
              uid: "dpl_slow",
              name: "web",
              state: "BUILDING",
              created: tSlowCreated,
              ready: null
            }
          ]
        })
      }
      if (pollStep === 2) {
        return jsonResponse({
          deployments: [
            {
              uid: "dpl_fast",
              name: "web",
              state: "READY",
              created: tFastCreated,
              ready: tFastReady
            },
            {
              uid: "dpl_slow",
              name: "web",
              state: "ERROR",
              created: tSlowCreated,
              ready: null
            }
          ]
        })
      }
      if (parsed.searchParams.get("until") === null) {
        return jsonResponse({
          deployments: [
            {
              uid: "dpl_p1",
              name: "web",
              state: "READY",
              created: tFastReady + 20_000,
              ready: tFastReady + 20_000
            }
          ],
          pagination: { next: tFastReady + 15_000 }
        })
      }
      return jsonResponse({
        deployments: [
          {
            uid: "dpl_p2",
            name: "web",
            state: "READY",
            created: tFastReady + 12_000,
            ready: tFastReady + 12_000
          }
        ],
        pagination: { next: null }
      })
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
    pollStep = 1
    const poll1 = await Effect.runPromise(
      fetchVercelDeployments({
        token: "vcp_tok",
        cursor: base.cursor,
        since: base.since,
        baseUrl: "https://vercel.example.test",
        fetch: fetcher
      })
    )
    expect(poll1.items.map((item) => item.externalId)).toEqual(["dpl_fast@READY"])

    pollStep = 2
    const poll2 = await Effect.runPromise(
      fetchVercelDeployments({
        token: "vcp_tok",
        cursor: poll1.cursor,
        since: poll1.since,
        baseUrl: "https://vercel.example.test",
        fetch: fetcher
      })
    )
    expect(poll2.items.map((item) => item.externalId)).toEqual(["dpl_slow@ERROR"])

    pollStep = 3
    const page1 = await Effect.runPromise(
      fetchVercelDeployments({
        token: "vcp_tok",
        cursor: poll2.cursor,
        since: poll2.since,
        maxPages: 1,
        baseUrl: "https://vercel.example.test",
        fetch: fetcher
      })
    )
    expect(page1.hasMore).toBe(true)
    expect(page1.since).toBe(poll2.since)
    expect(page1.items.map((item) => item.externalId)).toEqual(["dpl_p1@READY"])

    const page2 = await Effect.runPromise(
      fetchVercelDeployments({
        token: "vcp_tok",
        cursor: page1.cursor,
        since: page1.since,
        maxPages: 1,
        baseUrl: "https://vercel.example.test",
        fetch: fetcher
      })
    )
    expect(page2.hasMore).toBe(false)
    expect(page2.items.map((item) => item.externalId)).toEqual(["dpl_p2@READY"])
    expect(page2.since).toBe(new Date(tFastReady + 20_000).toISOString())
  })

  it("Stripe deduplicates same-second events with created[gte], paginates with starting_after, and formats zero-decimal currencies", async () => {
    const baseSec = 1_765_100_000
    let call = 0
    const fetcher: typeof globalThis.fetch = async (url) => {
      const parsed = new URL(String(url))
      call += 1
      if (call === 1) {
        return jsonResponse({
          data: [
            {
              id: "evt_same_1",
              type: "payment_intent.payment_failed",
              created: baseSec,
              livemode: true,
              data: { object: { id: "pi_1", amount: 500, currency: "usd" } }
            }
          ],
          has_more: false
        })
      }
      if (parsed.searchParams.get("starting_after") === null) {
        return jsonResponse({
          data: [
            {
              id: "evt_jpy_new",
              type: "checkout.session.completed",
              created: baseSec + 10,
              livemode: true,
              data: { object: { id: "cs_jpy", amount_total: 1500, currency: "jpy" } }
            },
            {
              id: "evt_same_2",
              type: "payment_intent.payment_failed",
              created: baseSec,
              livemode: true,
              data: { object: { id: "pi_2", amount: 25000, currency: "krw" } }
            },
            {
              id: "evt_same_1",
              type: "payment_intent.payment_failed",
              created: baseSec,
              livemode: true,
              data: { object: { id: "pi_1", amount: 500, currency: "usd" } }
            }
          ],
          has_more: true
        })
      }
      return jsonResponse({
        data: [
          {
            id: "evt_page_2",
            type: "charge.dispute.created",
            created: baseSec + 5,
            livemode: true,
            data: { object: { id: "dp_vnd", amount: 50000, currency: "vnd" } }
          }
        ],
        has_more: false
      })
    }

    const base = await Effect.runPromise(
      fetchStripeEvents({
        token: "sk_test",
        cursor: undefined,
        since: undefined,
        baseline: true,
        baseUrl: "https://stripe.example.test",
        fetch: fetcher
      })
    )
    const page1 = await Effect.runPromise(
      fetchStripeEvents({
        token: "sk_test",
        cursor: base.cursor,
        since: base.since,
        maxPages: 1,
        baseUrl: "https://stripe.example.test",
        fetch: fetcher
      })
    )
    expect(page1.hasMore).toBe(true)
    expect(page1.since).toBe(base.since)
    expect(page1.items.map((item) => item.externalId)).toEqual(["evt_jpy_new", "evt_same_2"])
    expect(page1.items[0]?.title).toContain("JPY 1500")
    expect(page1.items[0]?.title).not.toContain("15.00")
    expect(page1.items[0]?.detail?.["amount"]).toBe("JPY 1500")
    expect(page1.items[1]?.detail?.["amount"]).toBe("KRW 25000")

    const page2 = await Effect.runPromise(
      fetchStripeEvents({
        token: "sk_test",
        cursor: page1.cursor,
        since: page1.since,
        maxPages: 1,
        baseUrl: "https://stripe.example.test",
        fetch: fetcher
      })
    )
    expect(page2.hasMore).toBe(false)
    expect(page2.items.map((item) => item.externalId)).toEqual(["evt_page_2"])
    expect(page2.items[0]?.detail?.["amount"]).toBe("VND 50000")
    expect(page2.since).toBe(new Date((baseSec + 10) * 1_000).toISOString())
  })

  it("GitLab and Sentry paginate before advancing watermark and classify MCP-only insufficient_scope 401/403 as unavailable", async () => {
    const gitlabScopeErr = await Effect.runPromise(
      fetchGitLabTodos({
        token: "gl_mcp_only",
        cursor: undefined,
        since: "2026-12-07T09:00:00.000Z",
        baseUrl: "https://gitlab.example.test",
        fetch: async () =>
          jsonResponse(
            { error: "insufficient_scope", error_description: "Requires read_api scope" },
            {
              status: 403,
              headers: { "www-authenticate": 'Bearer error="insufficient_scope"' }
            }
          )
      }).pipe(Effect.flip)
    )
    expect(gitlabScopeErr.kind).toBe(SIGNAL_ERROR_KIND.unavailable)
    expect(gitlabScopeErr.publicMessage).toContain("MCP-only")

    const gitlab401ScopeErr = await Effect.runPromise(
      fetchGitLabTodos({
        token: "gl_mcp_only",
        cursor: undefined,
        since: "2026-12-07T09:00:00.000Z",
        baseUrl: "https://gitlab.example.test",
        fetch: async () =>
          jsonResponse(
            { error: "insufficient_scope" },
            { status: 401, headers: { "www-authenticate": 'Bearer error="insufficient_scope"' } }
          )
      }).pipe(Effect.flip)
    )
    expect(gitlab401ScopeErr.kind).toBe(SIGNAL_ERROR_KIND.unavailable)

    const gitlabPageFetcher: typeof globalThis.fetch = async (url) => {
      const page = new URL(String(url)).searchParams.get("page") ?? "1"
      if (page === "1") {
        return jsonResponse(
          [
            {
              id: 702,
              action_name: "mentioned",
              target_type: "Issue",
              state: "pending",
              created_at: "2026-12-07T09:20:00.000Z"
            }
          ],
          { headers: { "x-next-page": "2" } }
        )
      }
      return jsonResponse([
        {
          id: 701,
          action_name: "mentioned",
          target_type: "Issue",
          state: "pending",
          created_at: "2026-12-07T09:10:00.000Z"
        }
      ])
    }

    const glPage1 = await Effect.runPromise(
      fetchGitLabTodos({
        token: "gl_tok",
        cursor: undefined,
        since: "2026-12-07T09:00:00.000Z",
        maxPages: 1,
        baseUrl: "https://gitlab.example.test",
        fetch: gitlabPageFetcher
      })
    )
    expect(glPage1.hasMore).toBe(true)
    expect(glPage1.since).toBe("2026-12-07T09:00:00.000Z")
    expect(glPage1.items).toHaveLength(1)

    const glPage2 = await Effect.runPromise(
      fetchGitLabTodos({
        token: "gl_tok",
        cursor: glPage1.cursor,
        since: glPage1.since,
        maxPages: 1,
        baseUrl: "https://gitlab.example.test",
        fetch: gitlabPageFetcher
      })
    )
    expect(glPage2.hasMore).toBe(false)
    expect(glPage2.since).toBe("2026-12-07T09:20:00.000Z")
    expect(glPage2.items).toHaveLength(1)

    const sentryScopeErr = await Effect.runPromise(
      fetchSentryIssues({
        token: "sntrys_mcp_only",
        cursor: undefined,
        since: "2026-12-07T10:00:00.000Z",
        baseUrl: "https://sentry.example.test",
        fetch: async () =>
          jsonResponse(
            { detail: "You do not have permission to perform this action." },
            { status: 403 }
          )
      }).pipe(Effect.flip)
    )
    expect(sentryScopeErr.kind).toBe(SIGNAL_ERROR_KIND.unavailable)
    expect(sentryScopeErr.publicMessage).toContain("MCP-only")

    const sentryPageFetcher: typeof globalThis.fetch = async (url) => {
      const target = String(url)
      if (target.endsWith("/api/0/organizations/")) {
        return jsonResponse([{ slug: "acme", name: "Acme" }])
      }
      if (target.includes("cursor=page2")) {
        return jsonResponse(
          [
            {
              id: "iss-2",
              title: "Older unread Sentry issue",
              lastSeen: "2026-12-07T10:10:00.000Z"
            }
          ],
          {
            headers: {
              link: '<https://sentry.example.test/api/0/organizations/acme/issues/?cursor=page3>; rel="next"; results="false"; cursor="page3"'
            }
          }
        )
      }
      return jsonResponse(
        [
          {
            id: "iss-1",
            title: "Newer Sentry issue",
            lastSeen: "2026-12-07T10:20:00.000Z"
          }
        ],
        {
          headers: {
            link: '<https://sentry.example.test/api/0/organizations/acme/issues/?cursor=page2>; rel="next"; results="true"; cursor="page2"'
          }
        }
      )
    }

    const sentryPage1 = await Effect.runPromise(
      fetchSentryIssues({
        token: "sntrys_tok",
        cursor: undefined,
        since: "2026-12-07T10:00:00.000Z",
        maxPagesPerOrg: 1,
        baseUrl: "https://sentry.example.test",
        fetch: sentryPageFetcher
      })
    )
    expect(sentryPage1.hasMore).toBe(true)
    expect(sentryPage1.since).toBe("2026-12-07T10:00:00.000Z")
    expect(sentryPage1.items.map((item) => item.externalId)).toEqual([
      "iss-1@2026-12-07T10:20:00.000Z"
    ])

    const sentryPage2 = await Effect.runPromise(
      fetchSentryIssues({
        token: "sntrys_tok",
        cursor: sentryPage1.cursor,
        since: sentryPage1.since,
        maxPagesPerOrg: 1,
        baseUrl: "https://sentry.example.test",
        fetch: sentryPageFetcher
      })
    )
    expect(sentryPage2.hasMore).toBe(false)
    expect(sentryPage2.since).toBe("2026-12-07T10:20:00.000Z")
    expect(sentryPage2.items.map((item) => item.externalId)).toEqual([
      "iss-2@2026-12-07T10:10:00.000Z"
    ])
  })
})
