import { describe, expect, it } from "vitest"

import {
  findLeakedArdenIds,
  findLeakedSourceRefs,
  linkBareArdenRefs,
  rewriteDailyCitations
} from "../src/wiki/prose-links.js"

describe("findLeakedArdenIds", () => {
  it("flags internal delivery ids, message UUIDs, item UUIDs, and message suffixes in prose", () => {
    expect(
      findLeakedArdenIds(
        "Discussed work (Chat: arden:session/crisp-tiger~48ojbw, messages 6fdca932-1155-4763-a6c2-a5adb2d4e621 and arrival:9c06ca2d863a87709b377a9f80da94faddccadcfc4b54f1c7dddeec1f0a4943a.)"
      )
    ).toEqual(["internal delivery id", "raw message UUID"])
    expect(findLeakedArdenIds("From item 123e4567-e89b-12d3-a456-426614174000.")).toEqual([
      "raw item UUID"
    ])
    expect(findLeakedArdenIds("See arden:session/crisp-tiger~48ojbw (message abcdef12).")).toEqual([
      "message suffix on arden link"
    ])
  })

  it("allows UUIDs inside code blocks, inline code, Git SHAs, and ordinary text", () => {
    const body = [
      "Pinned commit `2c592e81d843df15ad64a1a490ea89a70d47d194`.",
      "Sample tenant id `6fdca932-1155-4763-a6c2-a5adb2d4e621`.",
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
        "https://example.com/post",
        "interview-email~0123456789"
      ])
    ).toEqual([])
    expect(
      findLeakedSourceRefs([
        "arden:session/crisp-tiger~48ojbw (message 6fdca932-1155-4763-a6c2-a5adb2d4e621)"
      ])
    ).toEqual(["raw message id"])
    expect(
      findLeakedSourceRefs([
        "arden:session/cosmic-lark~a71j6g (message arrival:9c06ca2d863a87709b377a9f80da94faddccadcfc4b54f1c7dddeec1f0a4943a)"
      ])
    ).toEqual(["internal delivery id", "raw message id"])
    expect(findLeakedSourceRefs(["item 6fdca932-1155-4763-a6c2-a5adb2d4e621"])).toEqual([
      "raw item UUID"
    ])
  })
})

describe("linkBareArdenRefs", () => {
  it("turns bare arden refs in prose into clickable titled links and preserves existing links and code", () => {
    const input = [
      "See arden:session/crisp-tiger~48ojbw and arden:memory/projects/arden.md.",
      "Already linked [Existing](arden:session/crisp-tiger~48ojbw) and inline `arden:session/crisp-tiger~48ojbw`.",
      "```",
      "arden:session/crisp-tiger~48ojbw",
      "```"
    ].join("\n")
    const output = linkBareArdenRefs(input, (ref) => {
      if (ref.kind === "session") return "Stanford and MIT"
      if (ref.kind === "memory") return "Arden"
      return undefined
    })
    expect(output).toBe(
      [
        "See [Stanford and MIT](arden:session/crisp-tiger~48ojbw) and [Arden](arden:memory/projects/arden.md).",
        "Already linked [Existing](arden:session/crisp-tiger~48ojbw) and inline `arden:session/crisp-tiger~48ojbw`.",
        "```",
        "arden:session/crisp-tiger~48ojbw",
        "```"
      ].join("\n")
    )
  })
})

describe("rewriteDailyCitations", () => {
  it("cleans legacy daily note citations with message UUIDs and arrival hashes into titled links", () => {
    const legacy = [
      "You explored Stanford or MIT. (Chat: arden:session/crisp-tiger~48ojbw, messages 6fdca932-1155-4763-a6c2-a5adb2d4e621 and 7f1a365a-6b1b-4c62-a947-0489d525aafe.)",
      "You improved Job Inbox. ([Task](arden:task/job-inbox~123456); Chat: arden:session/cosmic-lark~a71j6g, messages fab330cc-43f0-4797-929b-2d5a79664a10 and arrival:9c06ca2d863a87709b377a9f80da94faddccadcfc4b54f1c7dddeec1f0a4943a.)"
    ].join("\n\n")
    const titles: Readonly<Record<string, string>> = {
      "crisp-tiger~48ojbw": "Stanford or MIT plans",
      "cosmic-lark~a71j6g": "Job Inbox search automation"
    }
    const cleaned = rewriteDailyCitations(legacy, (ref) => titles[ref])
    expect(cleaned).toBe(
      [
        "You explored Stanford or MIT. ([Stanford or MIT plans](arden:session/crisp-tiger~48ojbw))",
        "You improved Job Inbox. ([Task](arden:task/job-inbox~123456); [Job Inbox search automation](arden:session/cosmic-lark~a71j6g))"
      ].join("\n\n")
    )
    expect(findLeakedArdenIds(cleaned)).toEqual([])
  })
})
