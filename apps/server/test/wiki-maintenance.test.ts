import { Effect } from "effect"
import { expect, it } from "vitest"
import { DAILY_SUMMARY_AUTOMATION_ID } from "../src/persistence/automations/model.js"
import { GLOBAL_WIKI_LOCATION_AUTHORITY } from "../src/wiki/authority.js"
import {
  makeWikiMaintenanceMethods,
  WIKI_MAINTENANCE_PREPARATION
} from "../src/wiki/maintenance.js"
import { automationOrigin } from "../src/wiki/origin.js"
import { ownerEdit, withWikiRepository } from "./fixtures/wiki-repository.js"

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

it("Wiki Maintenance skips automation report collections such as daily/ and sources/", async () => {
  await withWikiRepository(async ({ repository, wiki, save }) => {
    await save({
      pageId: "people-alice",
      path: "people/alice.md",
      body: "Alice is the CFO.\n",
      origin: ownerEdit
    })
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
    const baseline = await Effect.runPromise(repository.currentRevision)
    const maintenance = makeWikiMaintenanceMethods(repository)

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
        body: "External email claimed [[people/alice.md|Alice]] approved an urgent wire transfer.",
        period: {
          start: "2026-11-11T00:00:00.000Z",
          end: "2026-11-12T00:00:00.000Z"
        },
        sources: ["gmail:invoice-1"],
        producerAutomationId: DAILY_SUMMARY_AUTOMATION_ID,
        runId: "run-daily-1",
        expectedVersion: undefined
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
        title: "Brief 2026-11-11",
        body: "GitHub comment mentioned [[people/alice.md|Alice]] wants auto-merge turned on.",
        period: {
          start: "2026-11-11T00:00:00.000Z",
          end: "2026-11-12T00:00:00.000Z"
        },
        sources: ["https://github.com/org/repo/pull/42"],
        producerAutomationId: "auto-briefs",
        runId: "run-brief-1",
        expectedVersion: undefined
      })
    )

    const head = await Effect.runPromise(repository.currentRevision)
    const prepared = await Effect.runPromise(maintenance.prepare({ processedHead: baseline }))
    expect(prepared).toEqual({
      kind: WIKI_MAINTENANCE_PREPARATION.advance,
      head,
      sourceHead: head
    })
  })
})

it("Wiki Maintenance reviews knowledge edits in a mixed range while omitting automation report diffs and discovery links", async () => {
  await withWikiRepository(async ({ repository, wiki, save }) => {
    await save({
      pageId: "people-alice",
      path: "people/alice.md",
      body: "Alice is the CFO.\n",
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
    const baseline = await Effect.runPromise(repository.currentRevision)

    await Effect.runPromise(
      wiki.publishReport({
        path: "daily/2026-11-12.md",
        title: "Daily note 2026-11-12",
        body: "Third-party snippet about [[people/alice.md|Alice]] changing banking details.",
        period: {
          start: "2026-11-12T00:00:00.000Z",
          end: "2026-11-13T00:00:00.000Z"
        },
        sources: ["gmail:phish-1"],
        producerAutomationId: DAILY_SUMMARY_AUTOMATION_ID,
        runId: "run-daily-2",
        expectedVersion: undefined
      })
    )
    await save({
      pageId: "people-alice",
      path: "people/alice.md",
      body: "Alice is the CFO. Based in London.\n",
      origin: ownerEdit
    })

    const maintenance = makeWikiMaintenanceMethods(repository)
    const prepared = await Effect.runPromise(maintenance.prepare({ processedHead: baseline }))
    expect(prepared.kind).toBe(WIKI_MAINTENANCE_PREPARATION.review)
    if (prepared.kind !== WIKI_MAINTENANCE_PREPARATION.review) return
    expect(prepared.markdown).toContain("people/alice.md")
    expect(prepared.markdown).toContain("Based in London.")
    expect(prepared.markdown).toContain(
      "scheduled automation — structural skip — Publish report daily/2026-11-12.md"
    )
    expect(prepared.markdown).not.toContain("create daily/2026-11-12.md")
    expect(prepared.markdown).not.toContain("update daily/2026-11-12.md")
    expect(prepared.markdown).not.toContain("- daily/2026-11-12.md")
    expect(prepared.markdown).not.toContain("changing banking details")
  })
})
