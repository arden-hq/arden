import type { ToolResult } from "@arden-hq/loop"
import {
  CHANGE_ENTRY_LINK,
  CHANGE_ENTRY_PLACE,
  CHANGE_ENTRY_TITLE,
  type ChangeEntry,
  type ChangeEvidence
} from "@arden-hq/protocol/chat"
import { Effect, Option, Predicate, Schema } from "effect"
import { WorkflowStatusSchema } from "@arden-hq/protocol/effect/workflows"
import { type SqlClient, Statement } from "effect/unstable/sql"

import { JsonObjectSchema } from "../json.js"
import { NESTING, type NestingKind } from "../tools/tool-roles.js"
import { RECORDED_HISTORY_ENTRY_KIND } from "../history.js"
import { descendantCalls } from "./run-cause.js"
import { mutationOperationId, type MutationOperationIdentity } from "../tools/mutation-receipt.js"
import { outToolStatusList, resultToolStatusList } from "./status-sets.js"
import { readEffectTargets, readEffectTargetsOf } from "./effect-targets.js"
import { runDescendants } from "./tree-walk.js"
import {
  type ChangeEvidence as ChangeEvidenceChangeEvidence,
  projectChangeEvidence,
  stripChangeEvidence
} from "../tools/change-evidence.js"

const owners = {
  task: { history: "space_task_revisions", links: "space_task_mutation_links", key: "item_id" },
  proposal: {
    history: "task_proposal_revisions",
    links: "task_proposal_mutation_links",
    key: "proposal_id"
  },
  space: { history: "space_revisions", links: "space_mutation_links", key: "space_id" },
  session: { history: "session_revisions", links: "session_mutation_links", key: "session_id" },
  automation: {
    history: "automation_configuration_revisions",
    links: "automation_configuration_mutation_links",
    key: "task_id"
  }
} as const

export const captureMutationVersions = Effect.fn("MutationLinks.capture")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly domain: keyof typeof owners
    readonly id: string
    readonly identity: MutationOperationIdentity | undefined
  }
) {
  if (input.identity === undefined) return Effect.void
  const identity = input.identity
  const calls = yield* sql`SELECT 1 FROM tool_calls
    WHERE run_id = ${identity.runId} AND tool_call_id = ${identity.toolCallId}
      AND changes_state = 1 AND status IN ${outToolStatusList}`
  if (calls.length !== 1) return Effect.void
  const owner = owners[input.domain]
  const table = sql.literal(owner.history)
  const links = sql.literal(owner.links)
  const key = sql.literal(owner.key)
  const [head] = yield* sql<{ readonly version: number }>`
    SELECT COALESCE(MAX(version), 0) AS version FROM ${table} WHERE ${key} = ${input.id}`
  return sql`INSERT INTO ${links} (${key}, version, run_id, tool_call_id)
    SELECT ${key}, version, ${identity.runId}, ${identity.toolCallId} FROM ${table}
    WHERE ${key} = ${input.id} AND version > ${head?.version ?? 0} AND kind <> 'baseline'`.pipe(
    Effect.asVoid
  )
})

type MutationVersions = {
  readonly entries: ReadonlyArray<ChangeEntry>
  readonly omitted: number
}

const VERSIONS_MAX = 100

const readMutationVersions = Effect.fn("MutationLinks.read")(function* (
  sql: SqlClient.SqlClient,
  identity: MutationOperationIdentity
) {
  const read = yield* readMutationVersionsOf(sql, identity.runId, [identity.toolCallId])
  return read.get(identity.toolCallId) ?? { entries: [], omitted: 0 }
})

const readMutationVersionsOf = Effect.fn("MutationLinks.readMany")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  toolCallIds: ReadonlyArray<string>
) {
  const read = new Map<string, MutationVersions>()
  if (toolCallIds.length === 0) return read
  const selects = Object.entries(owners).map(
    ([domain, owner]) => sql`
    SELECT ${domain} AS domain, links.${sql.literal(owner.key)} AS resource_id,
      links.version, history.kind, links.tool_call_id
    FROM ${sql.literal(owner.links)} AS links
    JOIN ${sql.literal(owner.history)} AS history
      ON history.${sql.literal(owner.key)} = links.${sql.literal(owner.key)}
      AND history.version = links.version
    WHERE links.run_id = ${runId} AND links.tool_call_id IN ${sql.in(toolCallIds)}`
  )
  const rows = yield* sql<{
    readonly domain: keyof typeof owners
    readonly resource_id: string
    readonly version: number
    readonly kind: string
    readonly tool_call_id: string
    readonly total: number
  }>`SELECT * FROM (
      SELECT *,
        ROW_NUMBER() OVER (PARTITION BY tool_call_id ORDER BY domain, resource_id, version) AS n,
        COUNT(*) OVER (PARTITION BY tool_call_id) AS total
      FROM (${sql.join(" UNION ALL ")(selects)})
    ) WHERE n <= ${VERSIONS_MAX}
    ORDER BY tool_call_id, domain, resource_id, version`
  for (const row of rows) {
    const identity = { runId, toolCallId: row.tool_call_id }
    const current = read.get(row.tool_call_id) ?? { entries: [], omitted: 0 }
    read.set(row.tool_call_id, {
      entries: [
        ...current.entries,
        {
          entry_id: `${mutationOperationId(identity)}:${row.domain}:${row.resource_id}:${row.version}`,
          domain: row.domain,
          resource_ref: `${row.domain}:${row.resource_id}`,
          title: { kind: CHANGE_ENTRY_TITLE.untitled },
          link: { kind: CHANGE_ENTRY_LINK.unlinked },
          place: { kind: CHANGE_ENTRY_PLACE.unplaced },
          outcome: "applied",
          before:
            row.kind === RECORDED_HISTORY_ENTRY_KIND.created
              ? { kind: "absent" }
              : { kind: "version", version: String(row.version - 1) },
          after: { kind: "version", version: String(row.version) },
          comparison: "versions"
        }
      ],
      omitted: Math.max(0, row.total - VERSIONS_MAX)
    })
  }
  return read
})

type MutationChildren = {
  readonly runs: ChangeEvidence["child_runs"]
  readonly truncated: boolean
}

const spawnedRunSql = Statement.fragment([
  Statement.literal(
    "run.client_id = 'spawn:' || child.parent_run_id || ':' || child.parent_tool_call_id"
  )
])

const readMutationChildren = Effect.fn("MutationLinks.children")(function* (
  sql: SqlClient.SqlClient,
  identity: MutationOperationIdentity
) {
  const rows = yield* sql<{
    readonly run_id: string
    readonly session_id: string
    readonly parent_run_id: string
    readonly parent_tool_call_id: string
    readonly status: string
  }>`WITH RECURSIVE ${runDescendants(sql, {
    name: "admitted",
    from: sql`SELECT run.run_id
      FROM sessions AS child CROSS JOIN chat_runs AS run ON run.session_id = child.session_id
        AND ${spawnedRunSql}
      WHERE child.session_type = 'agent'
        AND child.parent_run_id = ${identity.runId} AND child.parent_tool_call_id = ${identity.toolCallId}`,
    where: sql`child.session_type = 'agent' AND ${spawnedRunSql}`,
    limit: 101
  })}
  SELECT admitted.run_id, child.session_id, child.parent_run_id, child.parent_tool_call_id, run.status
    FROM admitted CROSS JOIN chat_runs AS run USING(run_id)
    CROSS JOIN sessions AS child ON child.session_id = run.session_id
    ORDER BY admitted.run_id`
  return { runs: rows.slice(0, 100), truncated: rows.length > 100 }
})

const readMutationChildrenOf = Effect.fn("MutationLinks.childrenMany")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  toolCallIds: ReadonlyArray<string>
) {
  const read = new Map<string, MutationChildren>()
  for (const toolCallId of toolCallIds) {
    read.set(toolCallId, yield* readMutationChildren(sql, { runId, toolCallId }))
  }
  return read
})

export const refreshChangeEvidence = Effect.fn("ChangeEvidence.refresh")(function* (
  sql: SqlClient.SqlClient,
  identity: MutationOperationIdentity & { readonly changesState: boolean },
  result: ToolResult
) {
  const clean = stripChangeEvidence(result)
  return identity.changesState ? yield* withChangeEvidence(sql, identity, clean) : clean
})

interface NestedCall {
  readonly tool_call_id: string
  readonly name: string
  readonly status: "completed" | "failed"
  readonly source_refs?: Schema.Json
  readonly change_evidence?: ChangeEvidenceChangeEvidence
}

type NestedCalls = ReadonlyMap<string, NestedCall>

export const withNestedCallFacts = Effect.fn("ChangeEvidence.nestedCalls")(function* <
  Data extends Readonly<Record<string, unknown>>
>(
  sql: SqlClient.SqlClient,
  script: MutationOperationIdentity,
  data: Data,
  nesting: NestingKind = NESTING.code
) {
  return withCallFacts(yield* readNestedCallFacts(sql, script, nesting), data)
})

export const withCallFacts = <Data extends Readonly<Record<string, unknown>>>(
  calls: NestedCalls,
  data: Data
): Data => {
  const tools = data["tools"]
  if (Array.isArray(tools)) {
    return {
      ...data,
      tools: tools.map((tool) => {
        if (!Predicate.isObject(tool)) return tool
        const { source_refs: _sources, change_evidence: _changes, ...entry } = tool
        const call = Predicate.isString(tool["tool_call_id"])
          ? calls.get(tool["tool_call_id"])
          : undefined
        return call === undefined ? entry : { ...entry, ...factsOf(call) }
      })
    }
  }
  const listed = [...calls.values()].filter(
    (call) => call.source_refs !== undefined || call.change_evidence !== undefined
  )
  return listed.length === 0 ? data : { ...data, nested_calls: listed }
}

const factsOf = (call: NestedCall) => ({
  ...(call.source_refs === undefined ? {} : { source_refs: call.source_refs }),
  ...(call.change_evidence === undefined ? {} : { change_evidence: call.change_evidence })
})

const decodeSources = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))
const decodeObject = Schema.decodeUnknownOption(Schema.fromJsonString(JsonObjectSchema))

export const readNestedCallFacts = Effect.fn("ChangeEvidence.readNestedCallFacts")(function* (
  sql: SqlClient.SqlClient,
  script: MutationOperationIdentity,
  nesting: NestingKind = NESTING.code
) {
  const rows = yield* sql<{
    readonly tool_call_id: string
    readonly tool_name: string
    readonly changes_state: number
    readonly source_refs: string | null
    readonly is_error: number | null
    readonly host: string | null
    readonly applied_change: string | null
  }>`
    SELECT tool_call_id, tool_name, changes_state,
      json_extract(result_json, '$.data.source_refs') AS source_refs,
      json_extract(result_json, '$.is_error') AS is_error,
      CASE WHEN changes_state = 1 THEN json_extract(result_json, '$.host') END AS host,
      CASE WHEN changes_state = 1
        THEN json_extract(result_json, '$.data.applied_change') END AS applied_change
    FROM tool_calls
    WHERE run_id = ${script.runId}
      AND tool_call_id IN ${descendantCalls(sql, script.runId, script.toolCallId, nesting)}
      AND status IN ${resultToolStatusList}
      AND result_json IS NOT NULL
      -- A row whose result will not parse names nothing; the rest still count.
      AND json_valid(result_json)
    ORDER BY started_at, tool_call_id
  `
  const writes = rows.flatMap((row) => {
    if (row.changes_state !== 1) return []
    const host = row.host === null ? Option.none() : decodeObject(row.host)
    const applied = row.applied_change === null ? Option.none() : decodeObject(row.applied_change)
    const result: ToolResult = {
      content: "",
      preview: "",
      ...(Option.isSome(host) ? { host: host.value } : {}),
      ...(Option.isSome(applied) ? { data: { applied_change: applied.value } } : {})
    }
    return [{ toolCallId: row.tool_call_id, result }]
  })
  const evidence = yield* changeEvidenceOfCalls(sql, script.runId, writes)
  const calls = new Map<string, NestedCall>()
  for (const row of rows) {
    const sources = row.source_refs === null ? Option.none() : decodeSources(row.source_refs)
    const changes = evidence.get(row.tool_call_id)
    calls.set(row.tool_call_id, {
      tool_call_id: row.tool_call_id,
      name: row.tool_name,
      status: row.is_error === 1 ? "failed" : "completed",
      ...(Option.isSome(sources) ? { source_refs: sources.value } : {}),
      ...(changes === undefined ? {} : { change_evidence: changes })
    })
  }
  return calls
})

const decodePatch = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal("file_edit"),
    patch: Schema.String,
    truncated: Schema.Boolean
  })
)

export const withChangeEvidence = Effect.fn("ChangeEvidence.project")(function* (
  sql: SqlClient.SqlClient,
  identity: MutationOperationIdentity,
  result: ToolResult
) {
  const links = yield* readMutationVersions(sql, identity)
  const children = yield* readMutationChildren(sql, identity)
  const targets = yield* readEffectTargets(sql, identity)
  return {
    ...result,
    data: { ...result.data, change_evidence: projected(identity, result, links, children, targets) }
  } satisfies ToolResult
})

const changeEvidenceOfCalls = Effect.fn("ChangeEvidence.projectMany")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  calls: ReadonlyArray<{ readonly toolCallId: string; readonly result: ToolResult }>
) {
  const ids = calls.map((call) => call.toolCallId)
  const links = yield* readMutationVersionsOf(sql, runId, ids)
  const children = yield* readMutationChildrenOf(sql, runId, ids)
  const targets = yield* readEffectTargetsOf(sql, runId, ids)
  return new Map(
    calls.map(({ toolCallId, result }) => [
      toolCallId,
      projected(
        { runId, toolCallId },
        result,
        links.get(toolCallId) ?? { entries: [], omitted: 0 },
        children.get(toolCallId) ?? { runs: [], truncated: false },
        targets.get(toolCallId) ?? []
      )
    ])
  )
})

const projected = (
  identity: MutationOperationIdentity,
  result: ToolResult,
  links: Pick<Parameters<typeof projectChangeEvidence>[0], "entries" | "omitted">,
  children: Parameters<typeof projectChangeEvidence>[0]["children"],
  targets: Parameters<typeof projectChangeEvidence>[0]["targets"]
) => {
  const patch = Option.getOrUndefined(decodePatch(result.data?.applied_change))
  const availableComparison = patch?.truncated === true ? "truncated" : "patch"
  const fileComparison = patch === undefined ? "unavailable" : availableComparison
  return projectChangeEvidence({
    identity,
    host: result.host,
    ...links,
    children,
    fileComparison,
    targets
  })
}

export const withScriptState = Effect.fn("ChangeEvidence.scriptState")(function* <
  Data extends Readonly<Record<string, unknown>>
>(sql: SqlClient.SqlClient, data: Data) {
  const detached = data["detached"]
  if (!Predicate.isObject(detached) || !Predicate.isString(detached["workflow_ref"])) return data
  const rows = yield* sql<{
    readonly status: string
    readonly version: number
    readonly attempt: number
  }>`SELECT status, version, attempt FROM code_mode_scripts
     WHERE script_ref = ${detached["workflow_ref"]} LIMIT 1`
  const row = rows[0]
  if (row === undefined || !Schema.is(WorkflowStatusSchema)(row.status)) return data
  return {
    ...data,
    detached: { ...detached, status: row.status, version: row.version, attempt: row.attempt }
  }
})
