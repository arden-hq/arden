import { Effect } from "effect"
import { describe, expect, it } from "vitest"

import {
  findLeakedArdenIds,
  findLeakedSourceRefs,
  linkBareArdenRefs,
  rewriteLegacyArdenProse
} from "@arden-hq/protocol/destinations"
import { SOURCE_INPUT } from "@arden-hq/protocol/source-titles"
import { makeSourceReferences } from "../src/tools/source-references.js"
import type { GoogleToolConnections } from "../src/tools/google-accounts.js"
import { sanitizeWikiProse, type WikiProseLookups } from "../src/tools/wiki-prose.js"
import { formatActivePage, parseWikiPage, reviseWikiPage } from "../src/wiki/page.js"

const fakeSpace = { space_id: "sp-1", space_ref: "work~a1b2c3", name: "Engineering" }
const fakeTask = { item_id: "work:1", task_ref: "ship-it~d4e5f6", text: "Ship release" }
const emptyGoogle: GoogleToolConnections = {
  accounts: () => [],
  token: () => {
    throw new Error("unused")
  }
}

describe("findLeakedArdenIds", () => {
  it("flags internal delivery ids, message UUIDs, item UUIDs, and standalone UUIDs in prose", () => {
    expect(
      findLeakedArdenIds(
        "Discussed work (Chat: arden:session/crisp-tiger~48ojbw, messages 6fdca932-1155-4763-a6c2-a5adb2d4e621 and arrival:9c06ca2d863a87709b377a9f80da94faddccadcfc4b54f1c7dddeec1f0a4943a.)"
      )
    ).toEqual(["internal delivery id", "raw message UUID"])
    expect(findLeakedArdenIds("From item 123e4567-e89b-12d3-a456-426614174000.")).toEqual([
      "raw item UUID"
    ])
    expect(
      findLeakedArdenIds(
        "See arden:session/crisp-tiger~48ojbw (message 6fdca932-1155-4763-a6c2-a5adb2d4e621)."
      )
    ).toEqual(["message suffix on arden link"])
  })

  it("allows UUIDs inside code blocks, inline code, external URLs, Git SHAs, and ordinary text", () => {
    const body = [
      "Pinned commit `2c592e81d843df15ad64a1a490ea89a70d47d194`.",
      "Sample tenant id `6fdca932-1155-4763-a6c2-a5adb2d4e621`.",
      "External https://example.com/6fdca932-1155-4763-a6c2-a5adb2d4e621 stays valid.",
      "```json",
      '{"id": "arrival:9c06ca2d863a87709b377a9f80da94faddccadcfc4b54f1c7dddeec1f0a4943a"}',
      "```",
      "Discussed in [Stanford or MIT](arden:session/crisp-tiger~48ojbw)."
    ].join("\n")
    expect(findLeakedArdenIds(body)).toEqual([])
  })
})

describe("findLeakedSourceRefs", () => {
  it("rejects raw message suffixes, arrival ids, and raw item UUIDs while keeping clean refs", () => {
    expect(
      findLeakedSourceRefs([
        "arden:session/crisp-tiger~48ojbw",
        "arden:task/job-inbox~a71j6g",
        "arden:memory/projects/arden.md",
        "https://example.com/post/6fdca932-1155-4763-a6c2-a5adb2d4e621",
        "interview-email~0123456789"
      ])
    ).toEqual([])
    expect(
      findLeakedSourceRefs([
        "arden:session/crisp-tiger~48ojbw (message 6fdca932-1155-4763-a6c2-a5adb2d4e621)"
      ])
    ).toEqual(["raw message id", "raw UUID"])
    expect(
      findLeakedSourceRefs([
        "arden:session/cosmic-lark~a71j6g (message arrival:9c06ca2d863a87709b377a9f80da94faddccadcfc4b54f1c7dddeec1f0a4943a)"
      ])
    ).toEqual(["internal delivery id", "raw message id"])
    expect(findLeakedSourceRefs(["item 6fdca932-1155-4763-a6c2-a5adb2d4e621"])).toEqual([
      "raw item UUID",
      "raw UUID"
    ])
  })
})

describe("linkBareArdenRefs and sanitizeWikiProse", () => {
  it("resolves bare session, task, space, and memory links (memory as wikilinks) and allows unrelated edits on legacy pages", async () => {
    const previousBody = "Legacy note with 6fdca932-1155-4763-a6c2-a5adb2d4e621.\nOld second line."
    const nextBody =
      "Legacy note with 6fdca932-1155-4763-a6c2-a5adb2d4e621.\nUpdated: arden:session/crisp-tiger~48ojbw, arden:task/ship-it~d4e5f6, arden:space/work~a1b2c3, and arden:memory/projects/arden.md."

    const sanitized = await sanitizeWikiProse({
      body: nextBody,
      previousBody,
      sessions: {
        sessionIdForRef: (ref) => Effect.succeed(ref === "crisp-tiger~48ojbw" ? "sess-1" : null),
        loadHistoryHeader: (id) =>
          Effect.succeed(
            id === "sess-1"
              ? {
                  sessionId: "sess-1",
                  publicRef: "crisp-tiger~48ojbw",
                  name: "Stanford and MIT",
                  spaceId: null,
                  parentSessionId: null,
                  archivedAt: null
                }
              : null
          )
      },
      spaces: {
        getByRef: (ref) =>
          Effect.succeed(
            ref === "work~a1b2c3"
              ? (fakeSpace as unknown as Parameters<
                  NonNullable<WikiProseLookups["spaces"]>["getByRef"]
                > extends never
                  ? never
                  : Effect.Success<ReturnType<NonNullable<WikiProseLookups["spaces"]>["getByRef"]>>)
              : null
          ),
        get: () => Effect.succeed(null)
      },
      work: {
        get: (addr) =>
          Effect.succeed(
            (addr.kind === "ref" && addr.taskRef === "ship-it~d4e5f6"
              ? fakeTask
              : null) as unknown as Effect.Success<
              ReturnType<NonNullable<WikiProseLookups["work"]>["get"]>
            >
          )
      }
    })
    expect(sanitized).toBe(
      "Legacy note with 6fdca932-1155-4763-a6c2-a5adb2d4e621.\nUpdated: [Stanford and MIT](arden:session/crisp-tiger~48ojbw), [Ship release](arden:task/ship-it~d4e5f6), [Engineering](arden:space/work~a1b2c3), and [[projects/arden]]."
    )

    await expect(
      sanitizeWikiProse({
        body: `${previousBody}\nNew leak 7f1a365a-6b1b-4c62-a947-0489d525aafe.`,
        previousBody
      })
    ).rejects.toThrow(/raw UUID/i)
  })

  it("cleans legacy daily note citations with message UUIDs and arrival hashes into titled links", () => {
    const legacy = [
      "You explored Stanford or MIT. (Chat: arden:session/crisp-tiger~48ojbw, messages 6fdca932-1155-4763-a6c2-a5adb2d4e621 and 7f1a365a-6b1b-4c62-a947-0489d525aafe.)",
      "You improved Job Inbox. ([Task](arden:task/job-inbox~123456); Chat: arden:session/cosmic-lark~a71j6g, messages fab330cc-43f0-4797-929b-2d5a79664a10 and arrival:9c06ca2d863a87709b377a9f80da94faddccadcfc4b54f1c7dddeec1f0a4943a.)"
    ].join("\n\n")
    const titles: Readonly<Record<string, string>> = {
      "crisp-tiger~48ojbw": "Stanford or MIT plans",
      "cosmic-lark~a71j6g": "Job Inbox search automation"
    }
    const cleaned = rewriteLegacyArdenProse(legacy, (dest) =>
      dest.kind === "session" ? titles[dest.session_ref] : undefined
    )
    expect(cleaned).toBe(
      [
        "You explored Stanford or MIT. ([Stanford or MIT plans](arden:session/crisp-tiger~48ojbw))",
        "You improved Job Inbox. ([Task](arden:task/job-inbox~123456); [Job Inbox search automation](arden:session/cosmic-lark~a71j6g))"
      ].join("\n\n")
    )
    expect(findLeakedArdenIds(cleaned)).toEqual([])
  })

  it("preserves explicit links and code when linking bare arden refs", () => {
    const input = [
      "See arden:session/crisp-tiger~48ojbw and arden:memory/projects/arden.md.",
      "Already linked [Existing](arden:session/crisp-tiger~48ojbw) and inline `arden:session/crisp-tiger~48ojbw`."
    ].join("\n")
    const output = linkBareArdenRefs(input, (ref) => {
      if (ref.kind === "session") return "Stanford and MIT"
      if (ref.kind === "memory") return "Arden"
      return undefined
    })
    expect(output).toBe(
      [
        "See [Stanford and MIT](arden:session/crisp-tiger~48ojbw) and [Arden](arden:memory/projects/arden.md).",
        "Already linked [Existing](arden:session/crisp-tiger~48ojbw) and inline `arden:session/crisp-tiger~48ojbw`."
      ].join("\n")
    )
  })
})

describe("reviseWikiPage source_refs and makeSourceReferences", () => {
  it("rewrites frontmatter source_refs without disturbing other metadata", async () => {
    const original = formatActivePage({
      pageId: "page-1",
      title: "November 30, 2026",
      body: "Hello world.",
      metadata: {
        automation_id: "builtin-daily-summary",
        source_refs: [
          "arden:session/crisp-tiger~48ojbw (message 6fdca932-1155-4763-a6c2-a5adb2d4e621)"
        ]
      }
    })
    const parsed = await Effect.runPromise(parseWikiPage(original, "page-1"))
    const revised = await Effect.runPromise(
      reviseWikiPage(parsed, { source_refs: ["arden:session/crisp-tiger~48ojbw"] })
    )
    const reparsed = await Effect.runPromise(parseWikiPage(revised, "page-1"))
    expect(reparsed.metadata["automation_id"]).toBe("builtin-daily-summary")
    expect(reparsed.metadata["source_refs"]).toEqual(["arden:session/crisp-tiger~48ojbw"])
  })

  it("resolves arden session (including legacy suffix), task, space, memory, and item refs in Properties", async () => {
    const refs = makeSourceReferences({
      google: emptyGoogle,
      sessions: {
        sessionIdForRef: (ref) => Effect.succeed(ref === "crisp-tiger~48ojbw" ? "sess-1" : null),
        loadHistoryHeader: (id) =>
          Effect.succeed(
            id === "sess-1"
              ? {
                  sessionId: "sess-1",
                  publicRef: "crisp-tiger~48ojbw",
                  name: "Stanford and MIT",
                  spaceId: null,
                  parentSessionId: null,
                  archivedAt: null
                }
              : null
          )
      },
      work: {
        get: () =>
          Effect.succeed(
            fakeTask as unknown as Effect.Success<
              ReturnType<NonNullable<WikiProseLookups["work"]>["get"]>
            >
          )
      },
      connectionItems: {
        availability: (given) =>
          Effect.succeed(
            given === "flight-receipt~0123456789"
              ? {
                  kind: "available",
                  item: {
                    itemId: "item-1",
                    source: "gmail",
                    account: "a@b.com",
                    externalId: "ext-1",
                    threadKey: "t-1",
                    title: "Flight receipt",
                    sender: "airline@example.com",
                    receivedAt: "2026-11-30T10:00:00Z",
                    fetchedAt: "2026-11-30T10:01:00Z",
                    snippet: "",
                    detail: undefined
                  }
                }
              : { kind: "unknown" }
          )
      }
    })
    const results = await refs.read([
      {
        type: SOURCE_INPUT.ref,
        ref: "arden:session/crisp-tiger~48ojbw (message 6fdca932-1155-4763-a6c2-a5adb2d4e621)"
      },
      { type: SOURCE_INPUT.ref, ref: "arden:task/ship-it~d4e5f6" },
      { type: SOURCE_INPUT.ref, ref: "flight-receipt~0123456789" }
    ])
    expect(results[0]).toMatchObject({
      status: "resolved",
      title: "Stanford and MIT",
      link: { kind: "linked", href: "arden:session/crisp-tiger~48ojbw" }
    })
    expect(results[1]).toMatchObject({
      status: "resolved",
      title: "Ship release",
      link: { kind: "linked", href: "arden:task/ship-it~d4e5f6" }
    })
    expect(results[2]).toMatchObject({
      status: "resolved",
      provider: "gmail",
      title: "Flight receipt"
    })
  })
})
