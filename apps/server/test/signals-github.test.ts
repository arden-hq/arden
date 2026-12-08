import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import { connectionItemEvent } from "../src/automations/producers/connection-item.js"
import { makeGitHubConnection } from "../src/mcp/github-connection.js"
import { fetchGitHubNotifications } from "../src/signals/adapters/github.js"
import { memoryVault } from "./fixtures/memory-vault.js"

const FIXED_NOW = Date.parse("2026-12-08T12:10:00.500Z")

const runAtFixedClock = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* TestClock.setTime(FIXED_NOW)
      return yield* effect
    }).pipe(Effect.provide(TestClock.layer()))
  )

const urlOf = (input: Parameters<typeof globalThis.fetch>[0]): string =>
  typeof input === "string" || input instanceof URL ? String(input) : input.url

const makeSearchPr = (overrides: {
  readonly id?: number
  readonly number?: number
  readonly title?: string
  readonly updated_at: string
  readonly repository_url?: string
  readonly html_url?: string
}) => ({
  id: overrides.id ?? 101,
  number: overrides.number ?? 42,
  title: overrides.title ?? "Fix settings deeplink focus",
  state: "open",
  html_url: overrides.html_url ?? "https://github.com/acme/arden/pull/42",
  repository_url: overrides.repository_url ?? "https://api.github.com/repos/acme/arden",
  updated_at: overrides.updated_at,
  pull_request: {}
})

const makeSearchIssue = (overrides: {
  readonly id?: number
  readonly number?: number
  readonly title?: string
  readonly updated_at: string
  readonly repository_url?: string
  readonly html_url?: string
}) => ({
  id: overrides.id ?? 202,
  number: overrides.number ?? 19,
  title: overrides.title ?? "Track GitHub App signals",
  state: "open",
  html_url: overrides.html_url ?? "https://github.com/acme/arden/issues/19",
  repository_url: overrides.repository_url ?? "https://api.github.com/repos/acme/arden",
  updated_at: overrides.updated_at
})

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

  it("baselines classic notifications with per_page=1, sends ETag and If-Modified-Since, and handles 304", async () => {
    const seenRequests: Array<{ readonly url: string; readonly headers: Headers }> = []
    const fetcher: typeof globalThis.fetch = async (input, init) => {
      seenRequests.push({ url: urlOf(input), headers: new Headers(init?.headers) })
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

    const baseline = await runAtFixedClock(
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
    expect(new URL(seenRequests[0]?.url ?? "").pathname).toBe("/notifications")
    expect(new URL(seenRequests[0]?.url ?? "").searchParams.get("per_page")).toBe("1")

    const polled = await runAtFixedClock(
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

  it("classifies classic notifications 403 permission, secondary rate limits, and 429 Retry-After", async () => {
    const makeResponse =
      (
        status: number,
        body: Record<string, unknown>,
        headers: Record<string, string> = {}
      ): typeof globalThis.fetch =>
      async () =>
        new Response(JSON.stringify(body), { status, headers })

    const oauthPermError = await runAtFixedClock(
      fetchGitHubNotifications({
        token: "gho_test",
        tokenSource: "oauth",
        cursor: undefined,
        since: undefined,
        fetch: makeResponse(403, { message: "Forbidden" })
      }).pipe(Effect.flip)
    )
    expect(oauthPermError.kind).toBe("permission")

    const patPermError = await runAtFixedClock(
      fetchGitHubNotifications({
        token: "ghp_test",
        tokenSource: "token",
        cursor: undefined,
        since: undefined,
        fetch: makeResponse(403, { message: "Forbidden" })
      }).pipe(Effect.flip)
    )
    expect(patPermError.kind).toBe("permission")

    const secondaryLimitError = await runAtFixedClock(
      fetchGitHubNotifications({
        token: "ghp_test",
        tokenSource: "token",
        cursor: undefined,
        since: undefined,
        fetch: makeResponse(
          403,
          { message: "You have exceeded a secondary rate limit." },
          { "x-ratelimit-remaining": "4999" }
        )
      }).pipe(Effect.flip)
    )
    expect(secondaryLimitError.kind).toBe("rate_limit")
    expect(secondaryLimitError.retryAfterMs).toBeGreaterThanOrEqual(60_000)

    const rateLimitError = await runAtFixedClock(
      fetchGitHubNotifications({
        token: "gho_test",
        tokenSource: "oauth",
        cursor: undefined,
        since: undefined,
        fetch: makeResponse(429, { message: "Too Many Requests" }, { "retry-after": "75" })
      }).pipe(Effect.flip)
    )
    expect(rateLimitError.kind).toBe("rate_limit")
    expect(rateLimitError.retryAfterMs).toBe(75_000)
  })

  it("stores detail.url on fetched classic notifications and emits github.received with url", async () => {
    const fetcher: typeof globalThis.fetch = async () =>
      new Response(
        JSON.stringify([
          {
            id: "n-1",
            reason: "review_requested",
            updated_at: "2026-12-08T12:00:00Z",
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

    const fetched = await runAtFixedClock(
      fetchGitHubNotifications({
        token: "gho_test",
        tokenSource: "oauth",
        cursor: undefined,
        since: "2026-12-08T11:00:00Z",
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
          received_at: "2026-12-08T12:00:00Z",
          snippet: "Pull Request, review requested.",
          url: "https://github.com/acme/arden/pull/77"
        }
      }
    })
  })

  it("drains classic PAT notification pages past maxPages without advancing watermark prematurely", async () => {
    const requestedPaths: Array<string> = []
    const pageFetcher: typeof globalThis.fetch = async (input) => {
      const url = urlOf(input)
      requestedPaths.push(new URL(url).pathname)
      if (url.includes("page=2")) {
        return new Response(
          JSON.stringify([
            {
              id: "n-older",
              reason: "mention",
              updated_at: "2026-12-08T11:30:00Z",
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
            updated_at: "2026-12-08T12:00:00Z",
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

    const batch1 = await runAtFixedClock(
      fetchGitHubNotifications({
        token: "ghp_pat",
        tokenSource: "token",
        cursor: undefined,
        since: "2026-12-08T11:00:00Z",
        maxPages: 1,
        fetch: pageFetcher
      })
    )
    expect(requestedPaths).toEqual(["/notifications"])
    expect(batch1.hasMore).toBe(true)
    expect(batch1.since).toBe("2026-12-08T11:00:00Z")
    expect(batch1.items.map((item) => item.externalId)).toEqual(["n-newer@2026-12-08T12:00:00Z"])

    const batch2 = await runAtFixedClock(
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
    expect(batch2.since).toBe("2026-12-08T12:00:00Z")
    expect(batch2.items.map((item) => item.externalId)).toEqual(["n-older@2026-12-08T11:30:00Z"])
  })

  it("baselines GitHub App search with whole-second watermark, falls back to issues only on permission 403, and stops immediately on rate limit", async () => {
    const permQueries: Array<string | null> = []
    const baselineWithPrForbidden = await runAtFixedClock(
      fetchGitHubNotifications({
        token: "ghu_app_tok",
        tokenSource: "app",
        cursor: undefined,
        since: undefined,
        baseline: true,
        fetch: async (input) => {
          const parsed = new URL(urlOf(input))
          const q = parsed.searchParams.get("q")
          permQueries.push(q)
          if (q?.includes("is:pull-request")) {
            return new Response(JSON.stringify({ message: "Resource not accessible" }), {
              status: 403
            })
          }
          return new Response(JSON.stringify({ items: [] }), { status: 200 })
        }
      })
    )
    expect(permQueries).toEqual(["is:pull-request involves:@me", "is:issue involves:@me"])
    expect(baselineWithPrForbidden.items).toEqual([])
    expect(baselineWithPrForbidden.since).toBe("2026-12-08T12:10:00Z")

    const rateQueries: Array<string | null> = []
    const baselineThrottled = await runAtFixedClock(
      fetchGitHubNotifications({
        token: "ghu_app_tok",
        tokenSource: "app",
        cursor: undefined,
        since: undefined,
        baseline: true,
        fetch: async (input) => {
          rateQueries.push(new URL(urlOf(input)).searchParams.get("q"))
          return new Response(JSON.stringify({ message: "Secondary rate limit" }), {
            status: 403,
            headers: { "retry-after": "120", "x-ratelimit-remaining": "29" }
          })
        }
      }).pipe(Effect.flip)
    )
    expect(rateQueries).toEqual(["is:pull-request involves:@me"])
    expect(baselineThrottled.kind).toBe("rate_limit")
    expect(baselineThrottled.retryAfterMs).toBe(120_000)
  })

  it("merges duplicate PR across review and involves queries keeping newest updated_at and review_requested reason", async () => {
    const recordedQueries: Array<string> = []
    const polled = await runAtFixedClock(
      fetchGitHubNotifications({
        token: "ghu_app_tok",
        tokenSource: "app",
        cursor: undefined,
        since: "2026-12-08T12:00:00.500Z",
        fetch: async (input) => {
          const parsed = new URL(urlOf(input))
          const q = parsed.searchParams.get("q") ?? ""
          recordedQueries.push(q)
          if (q.includes("review-requested:@me")) {
            return new Response(
              JSON.stringify({
                items: [makeSearchPr({ id: 101, number: 42, updated_at: "2026-12-08T12:05:08Z" })]
              }),
              { status: 200 }
            )
          }
          if (q.includes("is:pull-request involves:@me")) {
            return new Response(
              JSON.stringify({
                items: [
                  makeSearchPr({
                    id: 101,
                    number: 42,
                    updated_at: "2026-12-08T12:05:09Z",
                    repository_url: "https://github.enterprise.local/api/v3/repos/acme/arden",
                    html_url: "https://github.enterprise.local/acme/arden/pull/42"
                  })
                ]
              }),
              { status: 200 }
            )
          }
          return new Response(
            JSON.stringify({
              items: [makeSearchIssue({ id: 202, number: 19, updated_at: "2026-12-08T12:00:00Z" })]
            }),
            { status: 200 }
          )
        }
      })
    )

    expect(recordedQueries).toEqual([
      "is:pull-request review-requested:@me updated:>=2026-12-08T11:55:00Z",
      "is:pull-request involves:@me updated:>=2026-12-08T11:55:00Z",
      "is:issue involves:@me updated:>=2026-12-08T11:55:00Z"
    ])
    expect(polled.items).toHaveLength(2)
    const pr = polled.items.find((item) => item.detail["subject_type"] === "PullRequest")
    const issue = polled.items.find((item) => item.detail["subject_type"] === "Issue")
    expect(pr).toMatchObject({
      externalId: "activity:101@2026-12-08T12:05:09Z",
      threadKey: "https://github.enterprise.local/acme/arden/pull/42",
      snippet: "Pull Request, review requested.",
      detail: {
        url: "https://github.enterprise.local/acme/arden/pull/42",
        reason: "review_requested",
        subject_type: "PullRequest"
      }
    })
    expect(issue).toMatchObject({
      externalId: "activity:202@2026-12-08T12:00:00Z",
      threadKey: "acme/arden#19"
    })
  })

  it("paginates search results past maxPages and holds watermark on incomplete_results", async () => {
    const fetcher: typeof globalThis.fetch = async (input) => {
      const url = urlOf(input)
      const parsed = new URL(url)
      const q = parsed.searchParams.get("q") ?? ""
      if (q.includes("is:pull-request involves:@me")) {
        if (parsed.searchParams.get("page") === "2") {
          return new Response(
            JSON.stringify({
              items: [makeSearchPr({ id: 302, number: 2, updated_at: "2026-12-08T12:01:00Z" })]
            }),
            { status: 200 }
          )
        }
        return new Response(
          JSON.stringify({
            items: [makeSearchPr({ id: 301, number: 1, updated_at: "2026-12-08T12:05:00Z" })]
          }),
          {
            status: 200,
            headers: {
              link: `<${url}&page=2>; rel="next"`
            }
          }
        )
      }
      if (q.includes("is:issue")) {
        return new Response(
          JSON.stringify({
            incomplete_results: true,
            items: [makeSearchIssue({ id: 401, number: 9, updated_at: "2026-12-08T12:08:00Z" })]
          }),
          { status: 200 }
        )
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 })
    }

    const page1 = await runAtFixedClock(
      fetchGitHubNotifications({
        token: "ghu_app_tok",
        tokenSource: "app",
        cursor: undefined,
        since: "2026-12-08T12:00:00Z",
        maxPages: 1,
        fetch: fetcher
      })
    )
    expect(page1.hasMore).toBe(true)
    expect(page1.since).toBe("2026-12-08T12:00:00Z")
    expect(page1.items.map((i) => i.externalId)).toContain("activity:301@2026-12-08T12:05:00Z")

    const page2 = await runAtFixedClock(
      fetchGitHubNotifications({
        token: "ghu_app_tok",
        tokenSource: "app",
        cursor: page1.cursor,
        since: page1.since,
        maxPages: 1,
        fetch: fetcher
      })
    )
    expect(page2.hasMore).toBe(false)
    expect(page2.items.map((i) => i.externalId)).toContain("activity:302@2026-12-08T12:01:00Z")
    expect(page2.since).toBe("2026-12-08T12:00:00Z")
  })

  it("keeps per-query watermarks independent when issue query fails 403 and recovers older issues later", async () => {
    let issuesAllowed = false
    const fetcher: typeof globalThis.fetch = async (input) => {
      const q = new URL(urlOf(input)).searchParams.get("q") ?? ""
      if (q.includes("is:issue")) {
        if (!issuesAllowed) {
          return new Response(JSON.stringify({ message: "Forbidden" }), { status: 403 })
        }
        return new Response(
          JSON.stringify({
            items: [makeSearchIssue({ id: 501, number: 51, updated_at: "2026-12-08T12:02:00Z" })]
          }),
          { status: 200 }
        )
      }
      if (q.includes("is:pull-request involves:@me")) {
        return new Response(
          JSON.stringify({
            items: [makeSearchPr({ id: 502, number: 52, updated_at: "2026-12-08T12:09:00Z" })]
          }),
          { status: 200 }
        )
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 })
    }

    const first = await runAtFixedClock(
      fetchGitHubNotifications({
        token: "ghu_app_tok",
        tokenSource: "app",
        cursor: undefined,
        since: "2026-12-08T12:00:00Z",
        fetch: fetcher
      })
    )
    expect(first.items.map((i) => i.externalId)).toEqual(["activity:502@2026-12-08T12:09:00Z"])
    expect(first.since).toBe("2026-12-08T12:00:00Z")

    issuesAllowed = true
    const second = await runAtFixedClock(
      fetchGitHubNotifications({
        token: "ghu_app_tok",
        tokenSource: "app",
        cursor: first.cursor,
        since: first.since,
        fetch: fetcher
      })
    )
    expect(second.items.map((i) => i.externalId)).toContain("activity:501@2026-12-08T12:02:00Z")
  })

  it("tracks distinct ETags per query URL, clears ETag when 200 omits it, and resets ETag on watermark advance", async () => {
    const sentIfNoneMatch: Array<{ readonly q: string; readonly etag: string | null }> = []
    let mode: "quiet-with-etags" | "304" | "omit-etag" | "advance" = "quiet-with-etags"
    const fetcher: typeof globalThis.fetch = async (input, init) => {
      const q = new URL(urlOf(input)).searchParams.get("q") ?? ""
      sentIfNoneMatch.push({ q, etag: new Headers(init?.headers).get("if-none-match") })
      if (mode === "quiet-with-etags") {
        let tag = '"etag-issue"'
        if (q.includes("review-requested")) tag = '"etag-rev"'
        else if (q.includes("is:pull-request")) tag = '"etag-pr"'
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { etag: tag } })
      }
      if (mode === "304") {
        return new Response(null, { status: 304 })
      }
      if (mode === "omit-etag") {
        return new Response(JSON.stringify({ items: [] }), { status: 200 })
      }
      if (q.includes("is:issue")) {
        return new Response(
          JSON.stringify({
            items: [makeSearchIssue({ id: 601, number: 61, updated_at: "2026-12-08T12:06:00Z" })]
          }),
          { status: 200, headers: { etag: '"etag-issue-new"' } }
        )
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 })
    }

    const r1 = await runAtFixedClock(
      fetchGitHubNotifications({
        token: "github_pat_fine_grained_123",
        tokenSource: "token",
        cursor: undefined,
        since: "2026-12-08T12:00:00Z",
        fetch: fetcher
      })
    )
    expect(sentIfNoneMatch.map((entry) => entry.etag)).toEqual([null, null, null])

    mode = "304"
    sentIfNoneMatch.length = 0
    const r2 = await runAtFixedClock(
      fetchGitHubNotifications({
        token: "github_pat_fine_grained_123",
        tokenSource: "token",
        cursor: r1.cursor,
        since: r1.since,
        fetch: fetcher
      })
    )
    expect(sentIfNoneMatch.map((entry) => entry.etag)).toEqual([
      '"etag-rev"',
      '"etag-pr"',
      '"etag-issue"'
    ])

    mode = "omit-etag"
    const r3 = await runAtFixedClock(
      fetchGitHubNotifications({
        token: "github_pat_fine_grained_123",
        tokenSource: "token",
        cursor: r2.cursor,
        since: r2.since,
        fetch: fetcher
      })
    )
    sentIfNoneMatch.length = 0
    mode = "advance"
    const r4 = await runAtFixedClock(
      fetchGitHubNotifications({
        token: "github_pat_fine_grained_123",
        tokenSource: "token",
        cursor: r3.cursor,
        since: r3.since,
        fetch: fetcher
      })
    )
    expect(sentIfNoneMatch.map((entry) => entry.etag)).toEqual([null, null, null])

    sentIfNoneMatch.length = 0
    mode = "304"
    await runAtFixedClock(
      fetchGitHubNotifications({
        token: "github_pat_fine_grained_123",
        tokenSource: "token",
        cursor: r4.cursor,
        since: r4.since,
        fetch: fetcher
      })
    )
    expect(sentIfNoneMatch.map((entry) => entry.etag)).toEqual([null, null, null])
  })

  it("classifies search 401/403/422/secondary-limit errors and skips malformed rows without dropping valid siblings", async () => {
    const app401 = await runAtFixedClock(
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

    const app403All = await runAtFixedClock(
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
    expect(app403All.retryAfterMs).toBeUndefined()

    const secondaryLimit = await runAtFixedClock(
      fetchGitHubNotifications({
        token: "ghu_app_tok",
        tokenSource: "app",
        cursor: undefined,
        since: "2026-12-08T12:00:00Z",
        fetch: async () =>
          new Response(JSON.stringify({ message: "You have exceeded a secondary rate limit." }), {
            status: 403,
            headers: { "x-ratelimit-remaining": "28" }
          })
      }).pipe(Effect.flip)
    )
    expect(secondaryLimit.kind).toBe("rate_limit")
    expect(secondaryLimit.retryAfterMs).toBeGreaterThanOrEqual(60_000)

    const validation422 = await runAtFixedClock(
      fetchGitHubNotifications({
        token: "ghu_app_tok",
        tokenSource: "app",
        cursor: undefined,
        since: "2026-12-08T12:00:00Z",
        fetch: async () =>
          new Response(JSON.stringify({ message: "Validation Failed" }), { status: 422 })
      }).pipe(Effect.flip)
    )
    expect(validation422.kind).toBe("network")

    const partialMalformed = await runAtFixedClock(
      fetchGitHubNotifications({
        token: "ghu_app_tok",
        tokenSource: "app",
        cursor: JSON.stringify({ etag: '"old-classic-etag"', nextUrl: "https://old.example" }),
        since: "2026-12-08T12:00:00Z",
        fetch: async (input) => {
          const q = new URL(urlOf(input)).searchParams.get("q") ?? ""
          if (q.includes("is:issue")) {
            return new Response(
              JSON.stringify({
                items: [
                  { id: 999, number: 1, title: "Broken row missing urls" },
                  makeSearchIssue({ id: 701, number: 71, updated_at: "not-a-date" }),
                  makeSearchIssue({ id: 702, number: 72, updated_at: "2026-12-08T12:04:00Z" })
                ]
              }),
              { status: 200 }
            )
          }
          return new Response(JSON.stringify({ items: [] }), { status: 200 })
        }
      })
    )
    expect(partialMalformed.items.map((i) => i.externalId)).toEqual([
      "activity:702@2026-12-08T12:04:00Z"
    ])
    expect(partialMalformed.since).toBe("2026-12-08T12:00:00Z")
  })
})
