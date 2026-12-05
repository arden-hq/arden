import {
  CHAT_SEARCH_MATCH,
  FIRST_LINE,
  SESSION_NAME,
  SESSION_PARENT,
  SESSION_SPACE,
  type ArchivedSession,
  type ChatSearchChat
} from "@arden-hq/protocol/sessions";
import {
  SPACE_INSTRUCTIONS,
  SPACE_KIND,
  SPACE_MARK,
  SPACE_PAGE,
  SPACE_STATE
} from "@arden-hq/protocol/spaces";
import { WIKI_EXCERPT, WIKI_MOMENT, WIKI_PAGE_LIFECYCLE } from "@arden-hq/protocol/wiki";
import { describe, expect, it } from "vitest";
import type { Space } from "@/api/types";
import type { WikiPageSummary } from "@/api/wiki";
import {
  ARCHIVE_CLEANUP_PRESET,
  ARCHIVE_SORT,
  INITIAL_ARCHIVE_FILTER,
  cleanupChatIds,
  filterAndSortChats,
  filterAndSortMemory,
  filterAndSortSpaces,
  rangeIds,
  spaceNameMap
} from "@/features/settings/components/archive/archiveModel";

const NOW = new Date("2026-12-01T12:00:00.000Z").getTime();

function makeChat(overrides: Partial<ArchivedSession> & { session_id: string }): ArchivedSession {
  return {
    public_ref: overrides.session_id,
    started_at: "2026-10-01T10:00:00.000Z",
    last_activity: "2026-10-01T10:00:00.000Z",
    name: { kind: SESSION_NAME.named, name: "Chat" },
    archived_at: "2026-11-28T10:00:00.000Z",
    first_line: { kind: FIRST_LINE.none },
    message_count: 5,
    space: { kind: SESSION_SPACE.none },
    chat_model: { kind: "inherited" },
    session_type: "chat",
    origin_automation: { kind: "none" },
    parent: { kind: SESSION_PARENT.none },
    ...overrides
  };
}

function makeSpace(id: string, name: string, archivedAt: string): Space {
  return {
    space_id: id,
    space_ref: id,
    kind: SPACE_KIND.ordinary,
    name,
    instructions: { kind: SPACE_INSTRUCTIONS.unwritten },
    page: { kind: SPACE_PAGE.unbound },
    mark: { kind: SPACE_MARK.automatic },
    inference: { enabled: true },
    proactivity: "prepare",
    created_at: "2026-09-01T10:00:00.000Z",
    updated_at: archivedAt,
    state: { kind: SPACE_STATE.archived, archived_at: archivedAt }
  };
}

describe("archiveModel", () => {
  it("computes empty, older-than-30d, and all cleanup presets", () => {
    const chats = [
      makeChat({ session_id: "c1", message_count: 0, archived_at: "2026-11-30T10:00:00.000Z" }),
      makeChat({ session_id: "c2", message_count: 12, archived_at: "2026-10-15T10:00:00.000Z" }),
      makeChat({ session_id: "c3", message_count: 3, archived_at: "2026-11-25T10:00:00.000Z" })
    ];
    expect(cleanupChatIds(chats, ARCHIVE_CLEANUP_PRESET.empty, NOW)).toEqual(["c1"]);
    expect(cleanupChatIds(chats, ARCHIVE_CLEANUP_PRESET.older30d, NOW)).toEqual(["c2"]);
    expect(cleanupChatIds(chats, ARCHIVE_CLEANUP_PRESET.allChats, NOW)).toEqual(["c1", "c2", "c3"]);
  });

  it("filters chats by empty, age, space, FTS message match, and sorts by messages", () => {
    const product = makeSpace("sp-1", "Product", "2026-11-01T10:00:00.000Z");
    const names = spaceNameMap({}, [product]);
    const chats = [
      makeChat({
        session_id: "a",
        name: { kind: SESSION_NAME.named, name: "Monday notes" },
        first_line: { kind: FIRST_LINE.line, text: "Check roadmap items" },
        message_count: 4,
        space: { kind: SESSION_SPACE.space, space_id: "sp-1" }
      }),
      makeChat({
        session_id: "b",
        name: { kind: SESSION_NAME.named, name: "Kitchen quotes" },
        message_count: 20,
        archived_at: "2026-10-01T10:00:00.000Z"
      })
    ];
    const ftsHits = new Map<string, ChatSearchChat>([
      [
        "a",
        {
          session_id: "a",
          session_name: { kind: SESSION_NAME.named, name: "Monday notes" },
          name_ranges: [],
          last_activity: "2026-10-01T10:00:00.000Z",
          match: CHAT_SEARCH_MATCH.message,
          hit: {
            message_id: "m1",
            snippet: "...move the design tokens...",
            ranges: [[12, 18]],
            created_at: "2026-10-01T10:00:00.000Z"
          }
        }
      ]
    ]);

    const byFts = filterAndSortChats({
      chats,
      query: "design",
      filter: INITIAL_ARCHIVE_FILTER,
      spaceNames: names,
      ftsHits,
      now: NOW
    });
    expect(byFts.map((r) => r.id)).toEqual(["a"]);
    expect(byFts[0]?.tag).toBe("Product");
    expect(byFts[0]?.messageMatch?.text).toBe("...move the design tokens...");

    const byMessages = filterAndSortChats({
      chats,
      query: "",
      filter: { ...INITIAL_ARCHIVE_FILTER, sort: ARCHIVE_SORT.messages },
      spaceNames: names,
      ftsHits: new Map(),
      now: NOW
    });
    expect(byMessages.map((r) => r.id)).toEqual(["b", "a"]);
  });

  it("filters archived Spaces with chat counts and archived Memory pages by path/excerpt", () => {
    const space = makeSpace("sp-1", "Kitchen renovation", "2026-11-01T10:00:00.000Z");
    const chats = [
      makeChat({ session_id: "c1", space: { kind: SESSION_SPACE.space, space_id: "sp-1" } }),
      makeChat({ session_id: "c2", space: { kind: SESSION_SPACE.space, space_id: "sp-1" } })
    ];
    const spaceRows = filterAndSortSpaces({
      spaces: [space],
      chats,
      query: "kitchen",
      sort: ARCHIVE_SORT.newest,
      now: NOW
    });
    expect(spaceRows).toHaveLength(1);
    expect(spaceRows[0]?.line).toContain("2 chats");

    const page: WikiPageSummary = {
      pageId: "p1",
      path: "notes/roadmap.md",
      resourceState: "archived",
      title: "Roadmap",
      excerpt: { kind: WIKI_EXCERPT.text, text: "Ship archive search" },
      aliases: [],
      lifecycle: { kind: WIKI_PAGE_LIFECYCLE.active },
      metadata: {},
      version: "v1",
      repositoryHead: "h1",
      created: { kind: WIKI_MOMENT.at, at: "2026-10-01T10:00:00.000Z" },
      updated: { kind: WIKI_MOMENT.at, at: "2026-11-10T10:00:00.000Z" }
    };
    const memoryRows = filterAndSortMemory({
      pages: [page],
      query: "roadmap.md",
      sort: ARCHIVE_SORT.newest,
      now: NOW
    });
    expect(memoryRows).toHaveLength(1);
    expect(memoryRows[0]?.tag).toBe("notes/roadmap.md");
    expect(memoryRows[0]?.tagMono).toBe(true);
  });

  it("computes inclusive Shift-click selection ranges in either direction", () => {
    const ids = ["a", "b", "c", "d", "e"];
    expect(rangeIds(ids, "b", "d")).toEqual(["b", "c", "d"]);
    expect(rangeIds(ids, "d", "b")).toEqual(["b", "c", "d"]);
    expect(rangeIds(ids, null, "c")).toEqual(["c"]);
  });
});
