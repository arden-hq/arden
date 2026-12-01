import { describe, expect, it } from "vitest"
import {
  collectBareArdenRefs,
  findLeakedArdenIds,
  findNewLeakedArdenIds,
  findLeakedSourceRefs,
  linkBareArdenRefs,
  normalizeLegacySourceRefs,
  parseAppDestinationHref,
  rewriteLegacyArdenProse,
  scanBareArdenRefs
} from "../src/destinations/index.js"

describe("protocol destinations", () => {
  it("never throws on malformed percent-encoding", () => {
    expect(parseAppDestinationHref("arden:session/%ZZ")).toBeNull()
    expect(parseAppDestinationHref("arden:memory/%")).toBeNull()
    expect(collectBareArdenRefs("Bad arden:session/%ZZ and arden:memory/%")).toEqual([])
    expect(linkBareArdenRefs("Bad arden:session/%ZZ and arden:memory/%", () => undefined)).toBe(
      "Bad arden:session/%ZZ and arden:memory/%"
    )
  })

  it("preserves Markdown autolinks, nested-bracket links, definitions, indented and quoted code", () => {
    const md = [
      "Autolink <arden:session/crisp-tiger~48ojbw> stays valid.",
      "Escaped [Chat \\[v2\\]](arden:session/crisp-tiger~48ojbw) stays valid.",
      "",
      "    arden:session/indented~111111",
      "",
      "> ```md",
      "> arden:session/quoted-fence~222222",
      "> ```",
      "",
      "[ref]: arden:session/definition~333333"
    ].join("\n")
    expect(collectBareArdenRefs(md)).toEqual([])
    expect(linkBareArdenRefs(md, () => "Title")).toBe(md)
  })

  it("handles balanced parentheses, comma-separated refs, arden:work, and ignores arden:home-made", () => {
    const text =
      "See (arden:memory/notes/foo_(bar).md.), arden:work, arden:home-made, and arden:session/a~11111,arden:session/b~22222."
    expect(scanBareArdenRefs(text).map((m) => m.href)).toEqual([
      "arden:memory/notes/foo_(bar).md",
      "arden:work",
      "arden:session/a~11111",
      "arden:session/b~22222"
    ])
  })

  it("handles lone surrogates and space-separated message UUIDs safely", () => {
    expect(() => normalizeLegacySourceRefs(["arden:memory/bad-\uD800.md"])).not.toThrow()
    const out = rewriteLegacyArdenProse(
      "Note arden:session/crisp-tiger~48ojbw message 6fdca932-1155-4763-a6c2-a5adb2d4e621 and arrival:9c06ca2d863a87709b377a9f80da94faddccadcfc4b54f1c7dddeec1f0a4943a.",
      () => "Stanford",
      {
        preferMemoryWikilinks: false,
        resolveItemLabel: null,
        stripUnresolvedItemIds: true,
        unwrapInlineCodeRefs: false
      }
    )
    expect(findLeakedArdenIds(out)).toEqual([])
    expect(out).toContain("[Stanford](arden:session/crisp-tiger~48ojbw)")
  })

  it("converts bare memory refs to wikilinks when preferMemoryWikilinks is enabled", () => {
    const out = linkBareArdenRefs(
      "See arden:memory/daily/2026-11-30.md for details.",
      (dest) => (dest.kind === "memory" ? "November 30, 2026" : undefined),
      { preferMemoryWikilinks: true }
    )
    expect(out).toBe("See [[daily/2026-11-30|November 30, 2026]] for details.")
  })

  it("detects leaked IDs in prose and link labels while ignoring code blocks and https URLs", () => {
    expect(
      findLeakedArdenIds(
        "Check [Chat (message 6fdca932-1155-4763-a6c2-a5adb2d4e621)](arden:session/a~12345)"
      )
    ).toContain("message suffix on arden link")
    expect(
      findLeakedArdenIds("Standalone 6fdca932-1155-4763-a6c2-a5adb2d4e621 in prose")
    ).toContain("raw UUID")
    expect(
      findLeakedArdenIds(
        "Safe https://example.com/items/6fdca932-1155-4763-a6c2-a5adb2d4e621 and `6fdca932-1155-4763-a6c2-a5adb2d4e621`"
      )
    ).toEqual([])
  })

  it("only blocks newly introduced leaks on edit via findNewLeakedArdenIds", () => {
    const existing = "Legacy line with 6fdca932-1155-4763-a6c2-a5adb2d4e621.\nSecond line."
    const unrelatedEdit = "Legacy line with 6fdca932-1155-4763-a6c2-a5adb2d4e621.\nUpdated line."
    const newLeak =
      "Legacy line with 6fdca932-1155-4763-a6c2-a5adb2d4e621.\nAdded 7f1a365a-6b1b-4c62-a947-0489d525aafe."
    expect(findNewLeakedArdenIds(existing, unrelatedEdit)).toEqual([])
    expect(findNewLeakedArdenIds(existing, newLeak)).toEqual(["raw UUID"])
  })

  it("rewrites legacy daily citations including after existing links, turn-item IDs, encoded refs, and item UUIDs", () => {
    const input = [
      "Explored grad school. (Chat: arden:session/crisp-tiger%7E48ojbw, messages 6fdca932-1155-4763-a6c2-a5adb2d4e621 and 7f1a365a-6b1b-4c62-a947-0489d525aafe-turn-13-item-1.)",
      "Already linked ([Job Inbox](arden:session/cosmic-lark~a71j6g), messages fab330cc-43f0-4797-929b-2d5a79664a10-turn-5 and arrival:9c06ca2d863a87709b377a9f80da94faddccadcfc4b54f1c7dddeec1f0a4943a.)",
      "Saw item 6fdca932-1155-4763-a6c2-a5adb2d4e621 and `arden:session/crisp-tiger~48ojbw`."
    ].join("\n")
    const out = rewriteLegacyArdenProse(
      input,
      (dest) =>
        dest.kind === "session" && dest.session_ref === "crisp-tiger~48ojbw"
          ? "Stanford and MIT"
          : undefined,
      {
        preferMemoryWikilinks: false,
        resolveItemLabel: (id) =>
          id === "6fdca932-1155-4763-a6c2-a5adb2d4e621" ? "flight-receipt~abc1234567" : undefined,
        stripUnresolvedItemIds: true,
        unwrapInlineCodeRefs: true
      }
    )
    expect(out).toBe(
      [
        "Explored grad school. ([Stanford and MIT](arden:session/crisp-tiger~48ojbw))",
        "Already linked ([Job Inbox](arden:session/cosmic-lark~a71j6g))",
        "Saw flight-receipt~abc1234567 and [Stanford and MIT](arden:session/crisp-tiger~48ojbw)."
      ].join("\n")
    )
    expect(findLeakedArdenIds(out)).toEqual([])
  })

  it("normalizes and deduplicates legacy source_refs", () => {
    const cleaned = normalizeLegacySourceRefs(
      [
        "arden:session/crisp-tiger~48ojbw (message 6fdca932-1155-4763-a6c2-a5adb2d4e621)",
        "arden:session/crisp-tiger~48ojbw (message arrival:9c06ca2d863a87709b377a9f80da94faddccadcfc4b54f1c7dddeec1f0a4943a)",
        "item 6fdca932-1155-4763-a6c2-a5adb2d4e621",
        "item 7f1a365a-6b1b-4c62-a947-0489d525aafe",
        "https://example.com/6fdca932-1155-4763-a6c2-a5adb2d4e621"
      ],
      (id) => (id === "6fdca932-1155-4763-a6c2-a5adb2d4e621" ? "invoice~0123456789" : undefined)
    )
    expect(cleaned).toEqual([
      "arden:session/crisp-tiger~48ojbw",
      "invoice~0123456789",
      "https://example.com/6fdca932-1155-4763-a6c2-a5adb2d4e621"
    ])
    expect(findLeakedSourceRefs(cleaned)).toEqual([])
  })
})
