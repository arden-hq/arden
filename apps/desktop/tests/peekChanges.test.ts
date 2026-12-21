import { describe, expect, test } from "bun:test";
import type { ChangeEntry, ChangeEvidence } from "@arden-hq/protocol/chat";
import { peekChanges } from "@/domain/work/peekChanges";
import type { ActivityItem } from "@/stores/activity-types";
import { activityItemOf } from "@/stores/activity-item";

const DOCS = "/Users/me/src/interaction/docs";

const entry = (fields: Partial<ChangeEntry> & Pick<ChangeEntry, "resource_ref">): ChangeEntry => ({
  entry_id: fields.resource_ref,
  domain: "file",
  title: { kind: "untitled" },
  link: { kind: "unlinked" },
  place: { kind: "unplaced" },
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

const step = (id: string, ...entries: ChangeEntry[]): ActivityItem =>
  activityItemOf({
    id,
    kind: "file_write",
    target: "",
    semanticKind: null,
    changeEvidence: evidence(id, entries)
  });

const created = entry({
  resource_ref: `file:${DOCS}/data.md`,
  before: { kind: "absent" }
});
const edited = entry({ resource_ref: "file:/Users/me/src/interaction/README.md" });

describe("peekChanges", () => {
  test("a file made in the turn is created; one that existed is edited", () => {
    expect(peekChanges([step("a", created), step("b", edited)])).toEqual([
      {
        ref: `file:${DOCS}/data.md`,
        domain: "file",
        made: "created",
        name: "data.md",
        detail: null,
        tooltip: `${DOCS}/data.md`,
        open: { kind: "file", path: `${DOCS}/data.md` }
      },
      {
        ref: "file:/Users/me/src/interaction/README.md",
        domain: "file",
        made: "edited",
        name: "README.md",
        detail: null,
        tooltip: "/Users/me/src/interaction/README.md",
        open: { kind: "file", path: "/Users/me/src/interaction/README.md" }
      }
    ]);
  });

  test("non-file changes keep their place as detail and omit a file tooltip", () => {
    const note = entry({
      resource_ref: "memory:plan",
      domain: "memory",
      title: { kind: "titled", text: "Plan" },
      place: { kind: "placed", place: "Workspace" }
    });
    expect(peekChanges([step("a", note)])).toEqual([
      {
        ref: "memory:plan",
        domain: "memory",
        made: "edited",
        name: "Plan",
        detail: "Workspace",
        tooltip: null,
        open: null
      }
    ]);
  });

  test("one row per thing: it keeps its first place and how it began, the latest change wins", () => {
    const later = entry({ resource_ref: "memory:plan", domain: "memory", title: { kind: "titled", text: "Plan v2" } });
    const rows = peekChanges([
      step("a", created),
      step("b", entry({ resource_ref: "memory:plan", domain: "memory", title: { kind: "titled", text: "Plan" }, before: { kind: "absent" } })),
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
          entry({ resource_ref: `${domain}:x`, domain, title: { kind: "titled", text: "Hidden" } })
        ),
        entry({ resource_ref: "file:/tmp/failed.md", outcome: "failed" }),
        entry({ resource_ref: "file:/tmp/same.md", outcome: "no_op" }),
        entry({ resource_ref: "task:1", domain: "task" })
      )
    ]);
    expect(rows).toEqual([]);
  });

  test("a workflow's own calls are read", () => {
    const script: ActivityItem = activityItemOf({
      id: "script",
      kind: "code_mode",
      target: "",
      semanticKind: "code",
      codeModeTrace: {
        phases: [],
        agents: [],
        detached: null,
        deliverables: [],
        subcalls: null,
        replReset: null,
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
    });
    expect(peekChanges([script]).map((row) => row.name)).toEqual(["data.md"]);
  });
});
