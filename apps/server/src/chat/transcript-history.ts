import {
  ACTIVE_WORK,
  PAGE_BOUNDS,
  RUN_FAILURE_TEXT,
  RUNTIME_RUN,
  TRANSCRIPT_ROLE,
  TURN_ENDING,
  isRetryableRunFailure,
  runFailureText,
  type CanonicalTranscript,
  type HistoryMessage,
  type HistoryResponse,
  type TranscriptRow,
  type TurnWorkResponse
} from "@arden-hq/protocol/chat"
import { isForegroundRunStatus } from "@arden-hq/protocol/runs"
import { mergeSourceRefs } from "./transcript-extensions.js"
import {
  UNKNOWN_AUTHORITY,
  compareProjectedItems,
  epochMs,
  isActivityContinuationRow,
  newestHistoryActivity,
  projectMessagesToRows,
  rowMeta,
  turnBoundariesFromRows,
  userTranscriptRow
} from "./transcript-projection.js"

function dedupeAndMergeActivityRows(
  items: ReadonlyArray<TranscriptRow>,
  rawActiveId: string | null
): CanonicalTranscript {
  const rowsById = new Map<string, TranscriptRow>()
  const order: Array<string> = []
  const redirects = new Map<string, string>()
  let openId: string | null = null
  for (const row of items) {
    if (row.role === TRANSCRIPT_ROLE.activity) {
      if (rowsById.has(row.id)) continue
      const open = openId === null ? undefined : rowsById.get(openId)
      if (open?.role === TRANSCRIPT_ROLE.activity) {
        const done = open.activity.done && row.activity.done
        const merged = open.activity.items.slice()
        const byId = new Map(merged.map((it, i) => [it.id, i] as const))
        for (const it of row.activity.items) {
          const at = byId.get(it.id)
          if (at === undefined) {
            byId.set(it.id, merged.length)
            merged.push(it)
          } else if (merged[at]) {
            merged[at] = {
              ...merged[at],
              sourceRefs: mergeSourceRefs(merged[at].sourceRefs, it.sourceRefs)
            }
          }
        }
        rowsById.set(open.id, {
          ...open,
          activity: { items: merged, done, label: done ? row.activity.label : "Calling" }
        })
        redirects.set(row.id, open.id)
        continue
      }
      openId = row.id
    } else if (!isActivityContinuationRow(row)) openId = null
    if (rowsById.has(row.id)) continue
    rowsById.set(row.id, row)
    order.push(row.id)
  }
  return {
    rows: order.flatMap((id) => {
      const r = rowsById.get(id)
      return r ? [r] : []
    }),
    active_activity_id: rawActiveId ? (redirects.get(rawActiveId) ?? rawActiveId) : null
  }
}

export type RawActiveWork =
  | { readonly kind: typeof ACTIVE_WORK.idle }
  | { readonly kind: typeof ACTIVE_WORK.running; readonly work: TurnWorkResponse }

export type HistoryTranscriptInput = Pick<HistoryResponse, "runtime" | "page" | "turn_shells"> & {
  readonly messages: ReadonlyArray<HistoryMessage>
  readonly active_work_tail: RawActiveWork
}

export function projectHistoryTranscript(history: HistoryTranscriptInput): CanonicalTranscript {
  const isNewestPage = !history.page.has_more_after
  const activeRun =
    history.runtime.active_run.kind === RUNTIME_RUN.active
      ? history.runtime.active_run.run
      : undefined
  const fg = activeRun !== undefined && isForegroundRunStatus(activeRun.status)
  const activeRunId = fg ? activeRun.run_id : null
  const activeTurnId = fg ? activeRun.turn_id : null
  const waitingToolCallIds = new Set(fg ? activeRun.waiting_tool_call_ids : [])

  const conversationItems = projectMessagesToRows(history.messages, {
    activeRunId,
    activeTurnId,
    isNewestPage,
    turnShells: history.turn_shells,
    waitingToolCallIds
  })
  const activeWork =
    isNewestPage &&
    history.active_work_tail.kind === "running" &&
    activeRunId !== null &&
    activeTurnId !== null &&
    history.active_work_tail.work.turn_id === activeTurnId
      ? history.active_work_tail.work
      : null
  const activeWorkMessages = activeWork ? activeWork.messages : []
  const workItems = activeWork
    ? projectMessagesToRows(activeWorkMessages, {
        activeRunId,
        activeTurnId,
        isNewestPage,
        boundaries: turnBoundariesFromRows(conversationItems, activeWork.turn_id),
        waitingToolCallIds
      })
    : []
  const errorRows = history.turn_shells.flatMap((shell): ReadonlyArray<TranscriptRow> => {
    if (shell.ending.kind !== TURN_ENDING.failed) return []
    const failed = runFailureText(shell.ending.code, shell.ending.message)
    return [
      {
        ...rowMeta(`error:${shell.turn_id}`, failed.text, {
          turnId: shell.turn_id,
          sourceIndex: shell.message_end_seq,
          sourcePartIndex: Number.MAX_SAFE_INTEGER,
          sourceMessageId: null,
          turn: null
        }),
        role: TRANSCRIPT_ROLE.error,
        detail: failed.kind === RUN_FAILURE_TEXT.explained ? failed.detail : null,
        retryable: isRetryableRunFailure(shell.ending.code)
      }
    ]
  })
  const items = [...conversationItems, ...workItems, ...errorRows].sort(compareProjectedItems)

  const allMessages = [...history.messages, ...activeWorkMessages]
  const firstPos = new Map<string, number>()
  allMessages.forEach((m, index) => {
    const pos = m.seq ?? index
    const prev = firstPos.get(m.turn_id)
    if (prev === undefined || pos < prev) firstPos.set(m.turn_id, pos)
  })
  const turnOrder = [...firstPos.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id)
  const rank = new Map(turnOrder.map((id, i) => [id, i] as const))
  const rooted = new Set(
    allMessages.filter((m) => m.message_id === m.turn_id).map((m) => m.turn_id)
  )
  const missingShells = new Map(
    history.turn_shells
      .filter((s) => rank.has(s.turn_id) && !rooted.has(s.turn_id))
      .map((s) => [s.turn_id, s] as const)
  )
  for (const turnId of turnOrder) {
    const shell = missingShells.get(turnId)
    if (!shell) continue
    const targetRank = rank.get(turnId) ?? 0
    const at = items.findIndex(
      (row) =>
        row.turnId === turnId || (row.turnId !== null && (rank.get(row.turnId) ?? -1) > targetRank)
    )
    const [startedAt, endedAt] = [epochMs(shell.started_at), epochMs(shell.ended_at)]
    const isActive = (isNewestPage ? activeTurnId : null) === shell.turn_id
    items.splice(
      at < 0 ? items.length : at,
      0,
      userTranscriptRow(
        shell.turn_id,
        "",
        {
          turnId: shell.turn_id,
          sourceIndex: shell.message_start_seq,
          sourcePartIndex: null,
          sourceMessageId: shell.turn_id,
          turn: {
            startedAt,
            endedAt: isActive ? null : endedAt,
            durationMs: isActive ? null : endedAt - startedAt,
            hasWork: shell.has_work,
            hasToolWork: shell.has_tool_work,
            toolCalls: shell.tool_calls,
            workBefore: UNKNOWN_AUTHORITY
          }
        },
        { turnShell: true }
      )
    )
  }

  if (activeWork !== null) {
    const idx = items.findIndex((item) => item.turnId === activeWork.turn_id && item.turn !== null)
    const owner = idx >= 0 ? items[idx] : undefined
    if (idx >= 0 && owner?.turn) {
      items[idx] = {
        ...owner,
        turn: {
          ...owner.turn,
          hasWork: activeWorkMessages.length > 0 || owner.turn.hasWork,
          workBefore: {
            known: true,
            before:
              activeWork.page.bounds.kind === PAGE_BOUNDS.bounded
                ? activeWork.page.bounds.before
                : null
          }
        }
      }
    }
  }

  const rawActiveId =
    activeRunId !== null && isNewestPage
      ? (newestHistoryActivity(items, activeTurnId)?.row.id ?? null)
      : null
  return dedupeAndMergeActivityRows(items, rawActiveId)
}
