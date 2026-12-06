import { RESOURCE_STATE } from "@arden-hq/revisions/effect"
import { WIKI_PAGE_LIFECYCLE } from "@arden-hq/protocol/wiki"
import { describe, expect, it } from "vitest"
import { searchWikiPages } from "../src/wiki/search.js"
import { snapshotOf, type PageRecord } from "../src/wiki/snapshot.js"

const page = (
  id: string,
  path: string,
  title: string,
  body: string,
  aliases: ReadonlyArray<string> = []
): PageRecord => ({
  resource: {
    resourceId: id,
    path,
    versionId: `v-${id}`,
    state: RESOURCE_STATE.active,
    content: new TextEncoder().encode(`# ${title}\n\n${body}`)
  },
  page: {
    pageId: id,
    title,
    aliases,
    body,
    content: `# ${title}\n\n${body}`,
    lifecycle: WIKI_PAGE_LIFECYCLE.active,
    metadata: {},
    links: []
  }
})

describe("zero-DB wiki search", () => {
  const snapshot = snapshotOf("head-1", [
    page(
      "p1",
      "clients/acme.md",
      "Acme Renewal",
      "Line 1 intro\nContact: Dana Chen\nPricing tier: Enterprise\nStack uses C++ and $API_KEY.\n",
      ["Acme Corp"]
    ),
    page(
      "p2",
      "runbooks/postgres-failover.md",
      "Postgres Failover",
      "## Checklist\nRun pg_rewind before promoting replica.\nVerify WAL replay lag.\n"
    ),
    page(
      "p3",
      "handbook/resume-policy.md",
      "Hiring Résumé Policy",
      "Candidates send PDF résumé files.\nВстреча с командой в четверг.\nUse R for stats scripts.\n"
    ),
    page(
      "p4",
      "logs/2026-04-01.md",
      "Daily Log 2026-04-01",
      "Acme mentioned briefly during standup.\nChecked Postgres metrics.\n"
    ),
    page(
      "p5",
      "handbook/large.md",
      "Large Reference",
      `${"a".repeat(120_000)}\nTarget marker on line two.\n`
    )
  ])

  it("ranks title/path/alias matches above casual body mentions and returns line-anchored snippets", () => {
    const hits = searchWikiPages(snapshot, "Acme Corp")
    expect(hits[0]?.record.resource.path).toBe("clients/acme.md")
    expect(hits[0]?.snippet).toContain("L1:")

    const pricing = searchWikiPages(snapshot, "Acme Enterprise")
    expect(pricing.map((hit) => hit.record.resource.path)).toEqual(["clients/acme.md"])
    expect(pricing[0]?.snippet).toContain("L3: Pricing tier: Enterprise")
  })

  it("scopes matches by optional directory prefix without matching sibling prefixes", () => {
    const logsOnly = searchWikiPages(snapshot, "Acme", { directory: "logs/" })
    expect(logsOnly.map((hit) => hit.record.resource.path)).toEqual(["logs/2026-04-01.md"])

    const clientsOnly = searchWikiPages(snapshot, "Acme", { directory: "clients" })
    expect(clientsOnly.map((hit) => hit.record.resource.path)).toEqual(["clients/acme.md"])

    const nonMatchPrefix = searchWikiPages(snapshot, "Acme", { directory: "log" })
    expect(nonMatchPrefix).toEqual([])
  })

  it("supports safe regex alternation and rejects catastrophic ReDoS patterns without hanging", () => {
    const alt = searchWikiPages(snapshot, "pg_rewind|Dana Chen")
    expect(alt.map((hit) => hit.record.resource.path).sort()).toEqual([
      "clients/acme.md",
      "runbooks/postgres-failover.md"
    ])

    const evilPatterns = [
      "(a+)+b",
      ".*.*.*ZZZZ",
      "a+a+a+Z",
      "[^~]*zzqq",
      "a+Z",
      "a+$",
      ".*bar",
      `${".?".repeat(30)}.{30}`,
      `${"a?".repeat(25)}${"a".repeat(25)}`
    ]
    for (const evil of evilPatterns) {
      const start = performance.now()
      const result = searchWikiPages(snapshot, evil)
      expect(result).toEqual([])
      expect(performance.now() - start).toBeLessThan(50)
    }

    const quotedPipeSnapshot = snapshotOf("quoted-pipe", [
      page("q1", "notes/pipe.md", "Pipe", 'The literal text is "alpha|beta" here.\n'),
      page("q2", "notes/only-alpha.md", "Alpha", "Only alpha appears here.\n")
    ])
    expect(
      searchWikiPages(quotedPipeSnapshot, '"alpha|beta"').map((hit) => hit.record.resource.path)
    ).toEqual(["notes/pipe.md"])
  })

  it("frames line snippets around stem-matched words on long lines", () => {
    const stemSnapshot = snapshotOf("stem-head", [
      page("s1", "ops/deploy.md", "Deployments", `${"x".repeat(200)} we deploy weekly to prod.\n`)
    ])
    const hits = searchWikiPages(stemSnapshot, "deploying")
    expect(hits).toHaveLength(1)
    expect(hits[0]?.snippet).toContain("deploy weekly")
  })

  it("handles symbols, broken regex syntax, NFD accents, Cyrillic, and short word boundaries", () => {
    expect(searchWikiPages(snapshot, "C++").map((hit) => hit.record.resource.path)).toEqual([
      "clients/acme.md"
    ])
    expect(searchWikiPages(snapshot, "$API_KEY").map((hit) => hit.record.resource.path)).toEqual([
      "clients/acme.md"
    ])
    expect(searchWikiPages(snapshot, "[foo")).toEqual([])
    expect(
      searchWikiPages(snapshot, "re\u0301sume\u0301").map((hit) => hit.record.resource.path)
    ).toEqual(["handbook/resume-policy.md"])
    expect(searchWikiPages(snapshot, "встреча").map((hit) => hit.record.resource.path)).toEqual([
      "handbook/resume-policy.md"
    ])
    expect(searchWikiPages(snapshot, "R").map((hit) => hit.record.resource.path)).toEqual([
      "handbook/resume-policy.md"
    ])
  })

  it("returns zero false positives on absent entities and supports multi-term partial fallback only at high coverage", () => {
    expect(searchWikiPages(snapshot, "Zanzibar")).toEqual([])
    expect(searchWikiPages(snapshot, "Zanzibar Quantum")).toEqual([])
    expect(searchWikiPages(snapshot, "Zanzibar Quantum Acme")).toEqual([])

    const partial = searchWikiPages(snapshot, "Acme Dana Enterprise missingword")
    expect(partial.map((hit) => hit.record.resource.path)).toEqual(["clients/acme.md"])
  })

  it("ranks literal word matches above stem-only hits and compound substrings", () => {
    const stemRankSnapshot = snapshotOf("stem-rank", [
      page("r1", "marketing/billboard.md", "Billboard Campaign", "Outdoor billboard ads for Q4.\n"),
      page("r2", "finance/billed.md", "Billed Hours", "Client was billed in October.\n"),
      page(
        "r3",
        "ops/cloud.md",
        "Cloud Operations",
        "EU billing data must stay inside eu-central-1.\n"
      ),
      page("r4", "home/carpet.md", "Carpet Cleaning", "Steam carpet cleaning checklist.\n"),
      page("r5", "travel/trips.md", "Road Trip", "Rent a car at the airport terminal.\n")
    ])
    const billingHits = searchWikiPages(stemRankSnapshot, "billing")
    expect(billingHits.map((hit) => hit.record.resource.path)).toEqual([
      "ops/cloud.md",
      "finance/billed.md"
    ])
    const carHits = searchWikiPages(stemRankSnapshot, "car")
    expect(carHits[0]?.record.resource.path).toBe("travel/trips.md")
  })
})
