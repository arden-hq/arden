import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { connectionItemEvent } from "../src/automations/producers/connection-item.js"
import { makeGitHubConnection } from "../src/mcp/github-connection.js"
import { fetchGitHubNotifications } from "../src/signals/adapters/github.js"
import { memoryVault } from "./fixtures/memory-vault.js"

describe("GitHub OAuth token reuse and notifications adapter", () => {
  it("returns OAuth token from token() and accessToken() when no PAT is saved", async () => {
    const vault = memoryVault()
    const connection = makeGitHubConnection({
      vault,
      oauth: {
        token: async () => "gho_oauth_access_token_12345",
        hasGrant: async () => true,
        clear: async () => undefined
      }
    })

    expect(await connection.token()).toBe("gho_oauth_access_token_12345")
    expect(await connection.accessToken()).toEqual({
      token: "gho_oauth_access_token_12345",
      source: "app"
    })
  })

  it("baselines with per_page=1 returning no items, sends ETag and If-Modified-Since, and handles 304", async () => {
    const seenRequests: Array<{ readonly url: string; readonly headers: Headers }> = []
    const fetcher: typeof globalThis.fetch = async (input, init) => {
      let url: string
      if (typeof input === "string") url = input
      else if (input instanceof URL) url = input.href
      else url = input.url
      const headers = new Headers(init?.headers)
      seenRequests.push({ url, headers })
      if (seenRequests.length === 1) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: {
            etag: '"etag-1"',
            "last-modified": "Mon, 07 Dec 2026 10:00:00 GMT",
            "x-poll-interval": "90"
          }
        })
      }
      return new Response(null, {
        status: 304,
        headers: {
          etag: '"etag-1"',
          "last-modified": "Mon, 07 Dec 2026 10:00:00 GMT",
          "x-poll-interval": "120"
        }
      })
    }

    const baseline = await Effect.runPromise(
      fetchGitHubNotifications({
        token: "gho_test",
        tokenSource: "oauth",
        cursor: undefined,
        since: undefined,
        baseline: true,
        fetch: fetcher
      })
    )
    expect(baseline.items).toEqual([])
    expect(seenRequests[0]?.url).toContain("per_page=1")

    const polled = await Effect.runPromise(
      fetchGitHubNotifications({
        token: "gho_test",
        tokenSource: "oauth",
        cursor: baseline.cursor,
        since: baseline.since,
        fetch: fetcher
      })
    )
    expect(polled.items).toEqual([])
    expect(seenRequests[1]?.headers.get("if-none-match")).toBe('"etag-1"')
    expect(seenRequests[1]?.headers.get("if-modified-since")).toBe("Mon, 07 Dec 2026 10:00:00 GMT")
  })

  it("classifies 403 missing permission distinctly for OAuth vs PAT and parses 429 Retry-After", async () => {
    const makeResponse =
      (status: number, headers: Record<string, string> = {}): typeof globalThis.fetch =>
      async () =>
        new Response(JSON.stringify({ message: "Forbidden" }), { status, headers })

    const oauthPermError = await Effect.runPromise(
      fetchGitHubNotifications({
        token: "gho_test",
        tokenSource: "oauth",
        cursor: undefined,
        since: undefined,
        fetch: makeResponse(403)
      }).pipe(Effect.flip)
    )
    expect(oauthPermError.kind).toBe("permission")
    expect(oauthPermError.publicMessage).toContain("GitHub sign-in")

    const patPermError = await Effect.runPromise(
      fetchGitHubNotifications({
        token: "ghp_test",
        tokenSource: "token",
        cursor: undefined,
        since: undefined,
        fetch: makeResponse(403)
      }).pipe(Effect.flip)
    )
    expect(patPermError.kind).toBe("permission")
    expect(patPermError.publicMessage).toContain("GitHub token")

    const rateLimitError = await Effect.runPromise(
      fetchGitHubNotifications({
        token: "gho_test",
        tokenSource: "oauth",
        cursor: undefined,
        since: undefined,
        fetch: makeResponse(429, { "retry-after": "75" })
      }).pipe(Effect.flip)
    )
    expect(rateLimitError.kind).toBe("rate_limit")
    expect(rateLimitError.retryAfterMs).toBe(75_000)
  })

  it("stores detail.url on fetched notifications and emits github.received with url", async () => {
    const fetcher: typeof globalThis.fetch = async () =>
      new Response(
        JSON.stringify([
          {
            id: "n-1",
            reason: "review_requested",
            updated_at: "2026-12-07T12:00:00Z",
            subject: {
              title: "Add holistic signals engine",
              url: "https://api.github.com/repos/acme/arden/pulls/77",
              type: "PullRequest"
            },
            repository: { full_name: "acme/arden" }
          }
        ]),
        { status: 200, headers: { "x-poll-interval": "60" } }
      )

    const fetched = await Effect.runPromise(
      fetchGitHubNotifications({
        token: "gho_test",
        tokenSource: "oauth",
        cursor: undefined,
        since: "2026-12-07T11:00:00Z",
        fetch: fetcher
      })
    )
    expect(fetched.items).toHaveLength(1)
    const item = fetched.items[0]
    if (item === undefined) throw new Error("expected item")
    expect(item.detail).toEqual({
      url: "https://github.com/acme/arden/pull/77",
      reason: "review_requested",
      subject_type: "PullRequest"
    })
    const event = connectionItemEvent({
      itemId: "item_1",
      source: item.source,
      threadKey: item.threadKey,
      title: item.title,
      sender: item.sender,
      receivedAt: item.receivedAt,
      snippet: item.snippet,
      detail: item.detail
    })
    expect(event).toEqual({
      eventType: "github.received",
      eventKey: "item_1",
      producedBy: null,
      chainDepth: 0,
      context: {
        item: {
          item_id: "item_1",
          title: "acme/arden: Add holistic signals engine",
          sender: "acme/arden",
          received_at: "2026-12-07T12:00:00Z",
          snippet: "Pull Request, review requested.",
          url: "https://github.com/acme/arden/pull/77"
        }
      }
    })
  })

  it("polls GitHub App and fine-grained PAT activity via split Search API queries with ETag and review_requested deduplication", async () => {
    const seenUrls: Array<string> = []
    const seenIfNoneMatch: Array<string | null> = []
    let phase: "baseline" | "poll1" | "poll2" | "poll3" = "baseline"
    const fetcher: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" || input instanceof URL ? String(input) : input.url
      const headers = new Headers(init?.headers)
      seenUrls.push(url)
      seenIfNoneMatch.push(headers.get("if-none-match"))

      expect(url).toContain("https://api.github.com/search/issues")
      expect(url).not.toContain("/notifications")

      if (phase === "baseline") {
        return new Response(JSON.stringify({ items: [] }), { status: 200 })
      }
      if (phase === "poll1") {
        if (url.includes("review-requested")) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 101,
                  number: 42,
                  title: "Fix settings deeplink focus",
                  state: "open",
                  html_url: "https://github.com/acme/arden/pull/42",
                  repository_url: "https://api.github.com/repos/acme/arden",
                  updated_at: "2026-12-08T12:05:00Z",
                  pull_request: {},
                  user: { login: "alice" }
                }
              ]
            }),
            { status: 200, headers: { etag: '"rev-1"' } }
          )
        }
        if (url.includes("is%3Apull-request")) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 101,
                  number: 42,
                  title: "Fix settings deeplink focus",
                  state: "open",
                  html_url: "https://github.com/acme/arden/pull/42",
                  repository_url: "https://api.github.com/repos/acme/arden",
                  updated_at: "2026-12-08T12:05:00Z",
                  pull_request: {},
                  user: { login: "alice" }
                }
              ]
            }),
            { status: 200, headers: { etag: '"pr-1"' } }
          )
        }
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 202,
                number: 19,
                title: "Track GitHub App signals",
                state: "open",
                html_url: "https://github.com/acme/arden/issues/19",
                repository_url: "https://api.github.com/repos/acme/arden",
                updated_at: "2026-12-08T12:02:00Z",
                user: { login: "bob" }
              }
            ]
          }),
          { status: 200, headers: { etag: '"iss-1"' } }
        )
      }
      if (phase === "poll2") {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { etag: '"quiet-etag"' }
        })
      }
      return new Response(null, { status: 304, headers: { etag: '"quiet-etag"' } })
    }

    const baseline = await Effect.runPromise(
      fetchGitHubNotifications({
        token: "ghu_app_tok",
        tokenSource: "app",
        cursor: undefined,
        since: undefined,
        baseline: true,
        fetch: fetcher
      })
    )
    expect(baseline.items).toEqual([])

    phase = "poll1"
    const polled = await Effect.runPromise(
      fetchGitHubNotifications({
        token: "ghu_app_tok",
        tokenSource: "app",
        cursor: baseline.cursor,
        since: "2026-12-08T12:00:00.500Z",
        fetch: fetcher
      })
    )
    expect(polled.items).toHaveLength(2)
    expect(polled.since).toBe("2026-12-08T12:05:00Z")
    expect(polled.items[0]).toMatchObject({
      externalId: "activity:101@2026-12-08T12:05:00Z",
      threadKey: "acme/arden#42",
      title: "acme/arden: Fix settings deeplink focus",
      snippet: "Pull Request, review requested.",
      detail: {
        url: "https://github.com/acme/arden/pull/42",
        reason: "review_requested",
        subject_type: "PullRequest"
      }
    })
    expect(polled.items[1]).toMatchObject({
      externalId: "activity:202@2026-12-08T12:02:00Z",
      threadKey: "acme/arden#19",
      title: "acme/arden: Track GitHub App signals",
      snippet: "Issue, open.",
      detail: {
        url: "https://github.com/acme/arden/issues/19",
        reason: "issue",
        subject_type: "Issue"
      }
    })
    expect(seenUrls.some((u) => u.includes("updated%3A%3E%3D2026-12-08T12%3A00%3A00Z"))).toBe(true)

    phase = "poll2"
    const quiet = await Effect.runPromise(
      fetchGitHubNotifications({
        token: "github_pat_fine_grained_123",
        tokenSource: "token",
        cursor: polled.cursor,
        since: polled.since,
        fetch: fetcher
      })
    )
    expect(quiet.items).toEqual([])

    phase = "poll3"
    seenIfNoneMatch.length = 0
    const cached = await Effect.runPromise(
      fetchGitHubNotifications({
        token: "github_pat_fine_grained_123",
        tokenSource: "token",
        cursor: quiet.cursor,
        since: quiet.since,
        fetch: fetcher
      })
    )
    expect(cached.items).toEqual([])
    expect(seenIfNoneMatch).toEqual(['"quiet-etag"', '"quiet-etag"', '"quiet-etag"'])
  })

  it("classifies GitHub App search 401/403 and tolerates partial issue/PR permission", async () => {
    const app401 = await Effect.runPromise(
      fetchGitHubNotifications({
        token: "ghu_app_tok",
        tokenSource: "app",
        cursor: undefined,
        since: "2026-12-08T12:00:00Z",
        fetch: async () =>
          new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 })
      }).pipe(Effect.flip)
    )
    expect(app401.kind).toBe("auth")

    const app403All = await Effect.runPromise(
      fetchGitHubNotifications({
        token: "ghu_app_tok",
        tokenSource: "app",
        cursor: undefined,
        since: "2026-12-08T12:00:00Z",
        fetch: async () =>
          new Response(JSON.stringify({ message: "Resource not accessible by integration" }), {
            status: 403
          })
      }).pipe(Effect.flip)
    )
    expect(app403All.kind).toBe("permission")

    const prOnlyResult = await Effect.runPromise(
      fetchGitHubNotifications({
        token: "ghu_app_tok",
        tokenSource: "app",
        cursor: undefined,
        since: "2026-12-08T12:00:00Z",
        fetch: async (input) => {
          const url = typeof input === "string" || input instanceof URL ? String(input) : input.url
          if (url.includes("is%3Aissue")) {
            return new Response(JSON.stringify({ message: "Forbidden" }), { status: 403 })
          }
          return new Response(JSON.stringify({ items: [] }), { status: 200 })
        }
      })
    )
    expect(prOnlyResult.items).toEqual([])
  })

  it("drains classic PAT notification pages past maxPages without advancing watermark prematurely", async () => {
    const pageFetcher: typeof globalThis.fetch = async (input) => {
      const url = typeof input === "string" || input instanceof URL ? String(input) : input.url
      if (url.includes("page=2")) {
        return new Response(
          JSON.stringify([
            {
              id: "n-older",
              reason: "mention",
              updated_at: "2026-12-07T11:30:00Z",
              subject: {
                title: "Older unread item",
                url: "https://api.github.com/repos/acme/arden/issues/1",
                type: "Issue"
              },
              repository: { full_name: "acme/arden" }
            }
          ]),
          { status: 200, headers: { "x-poll-interval": "60" } }
        )
      }
      return new Response(
        JSON.stringify([
          {
            id: "n-newer",
            reason: "mention",
            updated_at: "2026-12-07T12:00:00Z",
            subject: {
              title: "Newer unread item",
              url: "https://api.github.com/repos/acme/arden/issues/2",
              type: "Issue"
            },
            repository: { full_name: "acme/arden" }
          }
        ]),
        {
          status: 200,
          headers: {
            "x-poll-interval": "60",
            etag: '"etag-new"',
            link: '<https://api.github.com/notifications?page=2>; rel="next"'
          }
        }
      )
    }

    const batch1 = await Effect.runPromise(
      fetchGitHubNotifications({
        token: "ghp_pat",
        tokenSource: "token",
        cursor: undefined,
        since: "2026-12-07T11:00:00Z",
        maxPages: 1,
        fetch: pageFetcher
      })
    )
    expect(batch1.hasMore).toBe(true)
    expect(batch1.since).toBe("2026-12-07T11:00:00Z")
    expect(batch1.items.map((item) => item.externalId)).toEqual(["n-newer@2026-12-07T12:00:00Z"])

    const batch2 = await Effect.runPromise(
      fetchGitHubNotifications({
        token: "ghp_pat",
        tokenSource: "token",
        cursor: batch1.cursor,
        since: batch1.since,
        maxPages: 1,
        fetch: pageFetcher
      })
    )
    expect(batch2.hasMore).toBe(false)
    expect(batch2.since).toBe("2026-12-07T12:00:00Z")
    expect(batch2.items.map((item) => item.externalId)).toEqual(["n-older@2026-12-07T11:30:00Z"])
  })
})
