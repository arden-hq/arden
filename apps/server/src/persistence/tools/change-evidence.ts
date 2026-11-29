import type { ToolResult } from "@arden-hq/loop"
import {
  CHANGE_ENTRY_DOMAIN,
  CHANGE_ENTRY_LINK,
  CHANGE_ENTRY_PLACE,
  CHANGE_ENTRY_TITLE,
  CHANGE_ENTRY_VERSION,
  type ChangeEntry,
  type ChangeEvidence
} from "@arden-hq/protocol/chat"
import type { EffectTargetOrigin } from "../../execution/tool-effect.js"
import {
  MUTATION_RESOURCE,
  boundedLabel,
  boundedPlace,
  mutationOperationId,
  readMutationReceipt,
  receiptResources,
  type ListedResource,
  type MutationOperationIdentity
} from "./mutation-receipt.js"

export type { ChangeEntry, ChangeEvidence } from "@arden-hq/protocol/chat"

export interface CallTarget {
  readonly source: string
  readonly objectId: string
  readonly title?: string
  readonly href?: string
  readonly place?: string
  readonly origin: EffectTargetOrigin
}

const DOM = CHANGE_ENTRY_DOMAIN
const TARGET_DOMAIN: Readonly<Record<string, ChangeEntry["domain"]>> = {
  gmail: DOM.email,
  gmail_draft: DOM.email,
  calendar: DOM.calendar,
  mac_calendar: DOM.calendar,
  google_drive: DOM.document,
  command: DOM.command,
  browser: DOM.browser,
  app: DOM.app
}
const BEFORE_ORIGIN: Readonly<Record<EffectTargetOrigin, ChangeEntry["before"]>> = {
  created: { kind: CHANGE_ENTRY_VERSION.absent },
  named: { kind: CHANGE_ENTRY_VERSION.unrecorded }
}
const UNPLACED: ChangeEntry["place"] = { kind: CHANGE_ENTRY_PLACE.unplaced }
const UNRECORDED: ChangeEntry["after"] = { kind: CHANGE_ENTRY_VERSION.unrecorded }

const side = (version: string): ChangeEntry["before"] =>
  version === CHANGE_ENTRY_VERSION.absent
    ? { kind: CHANGE_ENTRY_VERSION.absent }
    : { kind: CHANGE_ENTRY_VERSION.version, version }

const entryId = (op: string, kind: "resource" | "target", i: number): string =>
  i === 0 ? `${op}:${kind}` : `${op}:${kind}:${i}`

const entryLabel = (label: {
  readonly title?: string
  readonly href?: string
}): Pick<ChangeEntry, "title" | "link"> => {
  const b = boundedLabel(label)
  return {
    title:
      b.title === undefined
        ? { kind: CHANGE_ENTRY_TITLE.untitled }
        : { kind: CHANGE_ENTRY_TITLE.titled, text: b.title },
    link:
      b.href === undefined
        ? { kind: CHANGE_ENTRY_LINK.unlinked }
        : { kind: CHANGE_ENTRY_LINK.linked, href: b.href }
  }
}

const resourceEntry = (
  r: ListedResource,
  outcome: ChangeEntry["outcome"],
  entry_id: string,
  fileComparison: "patch" | "truncated" | "unavailable"
): ChangeEntry => {
  const base = {
    entry_id,
    resource_ref: r.resource_ref,
    ...entryLabel(r),
    place: UNPLACED,
    outcome
  }
  if (r.kind === MUTATION_RESOURCE.target)
    return {
      ...base,
      domain: r.domain,
      before: UNRECORDED,
      after: UNRECORDED,
      comparison: "unavailable"
    }
  const file = r.kind === MUTATION_RESOURCE.file_revision
  return {
    ...base,
    domain: r.domain ?? (file ? "file" : "resource"),
    before: side(r.before_version),
    after: side(r.after_version),
    comparison: file ? fileComparison : "versions"
  }
}

export const projectChangeEvidence = (input: {
  readonly identity: MutationOperationIdentity
  readonly host: unknown
  readonly entries: ReadonlyArray<ChangeEntry>
  readonly omitted: number
  readonly children: { readonly runs: ChangeEvidence["child_runs"]; readonly truncated: boolean }
  readonly fileComparison: "patch" | "truncated" | "unavailable"
  readonly targets: ReadonlyArray<CallTarget>
}): ChangeEvidence => {
  const op = mutationOperationId(input.identity)
  const cand = readMutationReceipt(input.host)
  const receipt = cand?.operation_id === op && cand.receipt_ref === op ? cand : undefined
  const outcome = receipt?.outcome ?? "unknown"
  const entries: Array<ChangeEntry> = [
    ...input.entries,
    ...(receipt === undefined ? [] : receiptResources(receipt)).map((r, i) =>
      resourceEntry(r, outcome, entryId(op, "resource", i), input.fileComparison)
    ),
    ...input.targets.flatMap((t, i): Array<ChangeEntry> => {
      if (boundedLabel(t).title === undefined) return []
      const place = boundedPlace(t.place)
      return [
        {
          entry_id: entryId(op, "target", i),
          domain: TARGET_DOMAIN[t.source] ?? DOM.other,
          resource_ref: `${t.source}:${t.objectId}`,
          ...entryLabel(t),
          place: place === undefined ? UNPLACED : { kind: CHANGE_ENTRY_PLACE.placed, place },
          outcome,
          before: BEFORE_ORIGIN[t.origin],
          after: UNRECORDED,
          comparison: "unavailable"
        }
      ]
    })
  ]
  return {
    operation_id: op,
    run_id: input.identity.runId,
    tool_call_id: input.identity.toolCallId,
    call_outcome: outcome,
    entries: entries.slice(0, 100),
    omitted_entries:
      input.omitted + (receipt?.resources_omitted ?? 0) + Math.max(0, entries.length - 100),
    child_runs: input.children.runs,
    child_runs_truncated: input.children.truncated,
    child_evidence: "read_child_work",
    freshness: "snapshot_refresh_on_history_read",
    scope: "originating_call",
    coverage: "linked_only",
    retention: "tool_trace_and_owner_history"
  }
}

export const stripChangeEvidence = (result: ToolResult): ToolResult => {
  if (result.data == null || !("change_evidence" in result.data)) return result
  const { change_evidence: _evidence, ...data } = result.data
  const { data: _data, ...rest } = result
  return { ...rest, ...(Object.keys(data).length === 0 ? {} : { data }) }
}
