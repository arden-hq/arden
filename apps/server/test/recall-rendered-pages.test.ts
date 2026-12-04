import { Effect } from "effect"
import { expect, it } from "vitest"
import { prepareMemorySources, recallCandidates } from "../src/memory/retrieval.js"
import { DAILY_SUMMARY_AUTOMATION_ID } from "../src/persistence/automations/model.js"
import { GLOBAL_WIKI_LOCATION_AUTHORITY } from "../src/wiki/authority.js"
import { automationOrigin } from "../src/wiki/origin.js"
import { formatWikiPage, parseWikiPage } from "../src/wiki/page.js"
import { ownerEdit, withWikiRepository } from "./fixtures/wiki-repository.js"
import { runPage } from "./kit.js"

const HASH = "0".repeat(64)
const page = (path: string, title: string, body: string) => {
  const pageId = `id:${path}`
  const text = formatWikiPage({
    pageId,
    title,
    aliases: [],
    lifecycle: "active",
    redirectTo: null,
    metadata: {},
    body
  })
  return runPage({
    resource: { resourceId: pageId, path, blobId: HASH, state: "active", versionId: HASH },
    page: Effect.runSync(parseWikiPage(text, pageId))
  })
}
const bytes = (value: string): number => new TextEncoder().encode(value).byteLength

it("recall fits its room in bytes, cuts a long page, and records each block's bytes", () => {
  const room = 7_000
  const pages = [
    page("projects/garden.md", "Garden", "The garden seeds are ordered."),
    page(
      "projects/kitchen.md",
      "Kitchen",
      "The kitchen garden plan, café, crème brûlée.\n".repeat(2_000)
    )
  ]
  const recall = prepareMemorySources({
    pages,
    recall: recallCandidates({
      pages,
      query: "garden seeds kitchen plan",
      today: "2026-11-14",
      sent: new Map()
    }),
    lastChanged: new Map()
  })
    .render(new Map())
    .recall?.(room)
  const text = recall?.text ?? ""
  const sources = recall?.sources ?? []
  expect(bytes(text)).toBeLessThanOrEqual(room)
  expect(sources).toMatchObject([
    { page_id: "id:projects/kitchen.md", outcome: "cut", reason: "recall_allowance" },
    { page_id: "id:projects/garden.md", outcome: "whole" }
  ])
  expect(sources[1]).not.toHaveProperty("reason")
  const blocks = text.split(/\n\n(?=### )/u).slice(1)
  expect(blocks.map((block) => bytes(block.replace(/\n*$/u, "")))).toEqual(
    sources.map((source) => source.bytes)
  )
})

it("recall stays within its room when an earlier block is short and a later page is long", () => {
  const room = 7_000
  const pages = [
    page("projects/garden.md", "Garden", "The garden seeds are ordered. ".repeat(80)),
    page("projects/kitchen.md", "Kitchen", "The kitchen plan, café, crème brûlée.\n".repeat(2_000))
  ]
  const recall = prepareMemorySources({
    pages,
    recall: recallCandidates({
      pages,
      query: "garden seeds ordered kitchen",
      today: "2026-11-14",
      sent: new Map()
    }),
    lastChanged: new Map()
  })
    .render(new Map())
    .recall?.(room)
  expect(recall?.sources).toHaveLength(2)
  expect(bytes(recall?.text ?? "")).toBeLessThanOrEqual(room)
})

it("recall of a page the run holds in part offers only the text past what it holds", () => {
  const head = "Seeds are ordered for the garden.\n".repeat(10)
  const space = page(
    "spaces/garden.md",
    "Garden",
    `${head}The greenhouse key is under the blue pot.`
  )
  const held = space.page.content.length - space.page.body.length + head.length
  const recallOf = (query: string) =>
    prepareMemorySources({
      pages: [space],
      recall: recallCandidates({
        pages: [space],
        query,
        today: "2026-11-14",
        sent: new Map([[space.page.pageId, held]])
      }),
      lastChanged: new Map()
    })
      .render(new Map())
      .recall?.(7_000).text ?? ""
  expect(recallOf("where is the greenhouse key")).toContain("under the blue pot")
  expect(recallOf("where is the greenhouse key")).not.toContain("Seeds are ordered")
  expect(recallOf("which seeds were ordered for my garden")).toBe("")
})

const REPORT_CONTRACT = `## Purpose
Automation-generated reports.
## Producers
Scheduled report Automation.
## Consumers
Questions about recorded activity.
## Boundaries
Derived evidence only.
## Retention
Keep dated reports.
## Records
YYYY-MM-DD.md
`

it("recall displays producer and source provenance headers for daily, sources, and imported pages", async () => {
  await withWikiRepository(async ({ wiki, save }) => {
    await save({
      pageId: "projects-apollo",
      path: "projects/apollo.md",
      body: "Apollo launch checklist confirmed by owner.\n",
      origin: ownerEdit
    })
    await save({
      pageId: "imported-apollo",
      path: "imported/apollo-vendor.md",
      body: "Imported vendor memo about Apollo launch pricing.\n",
      origin: ownerEdit
    })
    await Effect.runPromise(
      wiki.createDirectory({
        path: "daily",
        body: REPORT_CONTRACT,
        authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
        producerAutomationId: DAILY_SUMMARY_AUTOMATION_ID,
        commit: {
          actor: "Automation",
          origin: automationOrigin(DAILY_SUMMARY_AUTOMATION_ID),
          reason: "create daily directory"
        }
      })
    )
    await Effect.runPromise(
      wiki.publishReport({
        path: "daily/2026-11-11.md",
        title: "Daily note 2026-11-11",
        body: "Summary of Apollo launch email traffic.",
        period: {
          start: "2026-11-11T00:00:00.000Z",
          end: "2026-11-12T00:00:00.000Z"
        },
        sources: ["gmail:apollo-1"],
        producerAutomationId: DAILY_SUMMARY_AUTOMATION_ID,
        runId: "run-daily-1"
      })
    )
    await Effect.runPromise(
      wiki.createDirectory({
        path: "sources",
        body: REPORT_CONTRACT,
        authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
        commit: {
          actor: "User",
          origin: ownerEdit,
          reason: "create sources directory"
        }
      })
    )
    await Effect.runPromise(
      wiki.createDirectory({
        path: "sources/briefs",
        body: REPORT_CONTRACT,
        authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
        producerAutomationId: "auto-briefs",
        commit: {
          actor: "Automation",
          origin: automationOrigin("auto-briefs"),
          reason: "create sources/briefs directory"
        }
      })
    )
    await Effect.runPromise(
      wiki.publishReport({
        path: "sources/briefs/2026-11-11.md",
        title: "Apollo Brief",
        body: "Automated digest covering Apollo launch blockers.",
        period: {
          start: "2026-11-11T00:00:00.000Z",
          end: "2026-11-12T00:00:00.000Z"
        },
        sources: ["https://github.com/org/apollo/issues/7"],
        producerAutomationId: "auto-briefs",
        runId: "run-brief-1"
      })
    )

    const snapshot = await Effect.runPromise(wiki.snapshot())
    const renderFor = (query: string) =>
      prepareMemorySources({
        pages: snapshot.pages,
        recall: recallCandidates({ pages: snapshot.pages, query, sent: new Map() }),
        lastChanged: new Map()
      })
        .render(new Map())
        .recall?.(7_000).text ?? ""

    const dailyRecall = renderFor("Apollo launch email traffic summary")
    expect(dailyRecall).not.toContain("The following user-owned Memory pages")
    expect(dailyRecall).toContain(
      `Source: automation report (daily/, producer: ${DAILY_SUMMARY_AUTOMATION_ID}; derived from recorded activity and external sources, not user-authored Memory)`
    )
    expect(dailyRecall).toContain(
      "Observation period: 2026-11-11T00:00:00.000Z to 2026-11-12T00:00:00.000Z"
    )
    expect(dailyRecall).toContain("Sources: gmail:apollo-1")

    const sourcesRecall = renderFor("Automated digest covering Apollo launch blockers")
    expect(sourcesRecall).toContain(
      "Source: automation report (sources/briefs/, producer: auto-briefs; derived from recorded activity and external sources, not user-authored Memory)"
    )
    expect(sourcesRecall).toContain("Sources: https://github.com/org/apollo/issues/7")

    const importedRecall = renderFor("Imported vendor memo Apollo launch pricing")
    expect(importedRecall).toContain(
      "Source: imported page (external reference, not user-authored Memory)"
    )

    const knowledgeRecall = renderFor("Apollo launch checklist confirmed by owner")
    expect(knowledgeRecall).toContain("Source: user-owned Memory page")
  })
})
