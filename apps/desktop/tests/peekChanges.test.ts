import { describe, expect, test } from "bun:test";
import type { ChangeEntry, ChangeEvidence } from "@arden-hq/protocol/chat";
import { peekChanges } from "@/domain/work/peekChanges";
import type { ActivityItem } from "@/stores/types";

const DOCS = "/Users/tim/src/interaction/docs";

const entry = (fields: Partial<ChangeEntry> & Pick<ChangeEntry, "resource_ref">): ChangeEntry => ({
  entry_id: fields.resource_ref,
  domain: "file",
  outcome: "applied",
  before: { kind: "version", version: "a" },
  after: { kind: "version", version: "b" },
  comparison: "patch",
  ...fields
});

const evidence = (id: string, entries: readonly ChangeEntry[]): ChangeEvidence => ({
  operation_id: `op-${id}`,
  run_id: "run",
  tool_call_id: id,
  call_outcome: "applied",
  entries,
  omitted_entries: 0,
  child_runs: [],
  child_runs_truncated: false,
  child_evidence: "read_child_work",
  freshness: "snapshot_refresh_on_history_read",
  scope: "originating_call",
  coverage: "linked_only",
  retention: "tool_trace_and_owner_history"
});

const step = (id: string, ...entries: ChangeEntry[]): ActivityItem => ({
  id,
  kind: "file_write",
  target: "",
  changeEvidence: evidence(id, entries)
});

const created = entry({
  resource_ref: `file:${DOCS}/data.md`,
  before: { kind: "absent" }
});
const edited = entry({ resource_ref: "file:/Users/tim/src/interaction/README.md" });

describe("peekChanges", () => {
  test("a file made in the turn is created; one that existed is edited", () => {
    expect(peekChanges([step("a", created), step("b", edited)])).toEqual([
      {
        ref: `file:${DOCS}/data.md`,
        domain: "file",
        made: "created",
        name: "data.md",
        detail: "interaction › docs",
        open: { kind: "file", path: `${DOCS}/data.md` }
      },
      {
        ref: "file:/Users/tim/src/interaction/README.md",
        domain: "file",
        made: "edited",
        name: "README.md",
        detail: "interaction",
        open: { kind: "file", path: "/Users/tim/src/interaction/README.md" }
      }
    ]);
  });

  test("one row per thing: it keeps its first place and how it began, the latest change wins", () => {
    const later = entry({ resource_ref: "memory:plan", domain: "memory", title: "Plan v2" });
    const rows = peekChanges([
      step("a", created),
      step("b", entry({ resource_ref: "memory:plan", domain: "memory", title: "Plan", before: { kind: "absent" } })),
      step("c", entry({ resource_ref: `file:${DOCS}/data.md` })),
      step("d", later)
    ]);
    expect(rows.map((row) => [row.name, row.made])).toEqual([
      ["data.md", "created"],
      ["Plan v2", "created"]
    ]);
  });

  test("plumbing, actions and changes that did not apply are left out", () => {
    const rows = peekChanges([
      step(
        "a",
        ...(["session", "resource", "command", "browser", "app"] as const).map((domain) =>
          entry({ resource_ref: `${domain}:x`, domain, title: "Hidden" })
        ),
        entry({ resource_ref: "file:/tmp/failed.md", outcome: "failed" }),
        entry({ resource_ref: "file:/tmp/same.md", outcome: "no_op" })
      )
    ]);
    expect(rows).toEqual([]);
  });

  test("a thing with no name is left out", () => {
    const rows = peekChanges([
      step("a", entry({ resource_ref: "task:1", domain: "task" })),
      step("b", entry({ resource_ref: "email:1", domain: "email", title: "Rajan", place: "Data plan" }))
    ]);
    expect(rows).toEqual([
      { ref: "email:1", domain: "email", made: "edited", name: "Rajan", detail: "Data plan", open: null }
    ]);
  });

  test("links open in the app or the browser; anything else is not opened", () => {
    const rows = peekChanges([
      step(
        "a",
        entry({ resource_ref: "memory:a", domain: "memory", title: "Notes", href: "arden:memory/notes.md" }),
        entry({ resource_ref: "calendar:b", domain: "calendar", title: "Review", href: "https://calendar.example/e/1" }),
        entry({ resource_ref: "other:c", domain: "other", title: "Thing", href: "ftp://x" })
      )
    ]);
    expect(rows.map((row) => row.open?.kind ?? null)).toEqual(["app", "web", null]);
  });

  test("a workflow's own calls are read", () => {
    const script: ActivityItem = {
      id: "script",
      kind: "code_mode",
      target: "",
      codeModeTrace: {
        phases: [],
        agents: [],
        detached: undefined,
        tools: [
          {
            toolCallId: "inner",
            name: "file_write",
            status: "completed",
            changesState: true,
            args: {},
            preview: null,
            changeEvidence: evidence("inner", [created])
          }
        ]
      }
    };
    expect(peekChanges([script]).map((row) => row.name)).toEqual(["data.md"]);
  });

  test("changes keep the order of the steps given", () => {
    const fromHelper = step("h", entry({ resource_ref: "file:/Users/tim/notes.md", before: { kind: "absent" } }));
    const rows = peekChanges([step("a", edited), fromHelper, step("h2", created)]);
    expect(rows.map((row) => [row.name, row.detail])).toEqual([
      ["README.md", "interaction"],
      ["notes.md", "your home folder"],
      ["data.md", "interaction › docs"]
    ]);
  });
});
