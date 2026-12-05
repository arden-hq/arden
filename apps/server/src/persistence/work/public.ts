import { TOKEN_CAP } from "@arden-hq/protocol/settings"
import {
  CONTRACT_LINE,
  CRITERION_MET,
  DECISION_REJECTED,
  EVENT_ITEM,
  EVENT_RUN,
  EVIDENCE_KIND,
  HOME_CHAT,
  JOB_HANDLE,
  PAGE_NEXT,
  RESULT_SOURCE,
  RESULT_SUMMARY,
  RUN_REF,
  RUN_RESULT,
  SOURCE_ITEM,
  SOURCE_KIND,
  SOURCE_LINK,
  SOURCE_REVISION,
  SOURCE_SENDER,
  SOURCE_TURN,
  TASK_ACTIVITY,
  TASK_BLOCK,
  TASK_BODY,
  TASK_CREATOR,
  TASK_DUE,
  TASK_HISTORY,
  TASK_HOLD,
  TASK_NEXT_ATTEMPT,
  TASK_RUN,
  TASK_SEQ,
  TASK_SPACE,
  TASK_STATE,
  TASK_STATUS,
  TASK_STOP,
  TOOL_EXIT,
  taskActivityWords,
  type RunRef,
  type SourceRevision,
  type SpaceSnapshot,
  type SpaceTask,
  type SpaceTaskAttachment,
  type SpaceTaskComment,
  type SpaceTaskContractLine,
  type SpaceTaskEvent,
  type SpaceTaskResult,
  type SpaceTaskRun,
  type SpaceTaskSource,
  type SpaceWorkPage,
  type StopSpaceTaskResponse,
  type TaskSpace
} from "@arden-hq/protocol/spaces/work"
import type {
  SnapshotRecord,
  StopTaskRecord,
  TaskAttachmentRecord,
  TaskCommentRecord,
  TaskContractLineRecord,
  TaskEventRecord,
  TaskRecord,
  TaskResultRecord,
  TaskRunRecord,
  TaskSourceRecord,
  WorkPageRecord
} from "./task-record.js"

const tag = <V, N extends string, S extends string, R extends object>(
  v: V | null | undefined,
  n: N,
  s: S,
  f: (v: V) => R
): { readonly kind: N } | ({ readonly kind: S } & R) =>
  v == null ? { kind: n } : { kind: s, ...f(v) }

const taskSpace = (id: string | null): TaskSpace =>
  tag(id, TASK_SPACE.loose, TASK_SPACE.space, (space_id) => ({ space_id }))

const sourceRevision = (rev: string | null): SourceRevision =>
  tag(rev, SOURCE_REVISION.unrecorded, SOURCE_REVISION.recorded, (revision) => ({ revision }))

const runRef = (id: string | null): RunRef =>
  tag(id, RUN_REF.none, RUN_REF.run, (run_id) => ({ run_id }))

const publicSource = (s: TaskSourceRecord): SpaceTaskSource => {
  switch (s.kind) {
    case SOURCE_KIND.chat:
      return {
        kind: s.kind,
        session_id: s.session_id,
        turn: tag(s.turn_id, SOURCE_TURN.whole_chat, SOURCE_TURN.turn, (turn_id) => ({ turn_id })),
        revision: sourceRevision(s.revision)
      }
    case SOURCE_KIND.task:
    case SOURCE_KIND.space:
      return { ...s, revision: sourceRevision(s.revision) }
    case SOURCE_KIND.memory:
      return s
    case SOURCE_KIND.connection_item:
      return {
        kind: s.kind,
        item_id: s.item_id,
        revision: s.revision,
        item:
          s.item === undefined
            ? { kind: SOURCE_ITEM.unrecorded }
            : {
                kind: SOURCE_ITEM.recorded,
                source: s.item.source,
                title: s.item.title,
                sender: tag(s.item.sender, SOURCE_SENDER.none, SOURCE_SENDER.named, (name) => ({
                  name
                })),
                link: tag(s.item.url, SOURCE_LINK.unlinked, SOURCE_LINK.linked, (url) => ({ url }))
              }
      }
  }
}

const activityFacts = (
  t: Pick<TaskRecord, "activity" | "stop_kind" | "stop_reason" | "blocked" | "waiting_on">
): Pick<SpaceTask, "activity" | "block"> => ({
  activity:
    t.activity === TASK_ACTIVITY.stopped
      ? {
          kind: t.activity,
          stop:
            t.stop_kind === null || t.stop_reason === null
              ? { kind: TASK_STOP.unrecorded }
              : { kind: TASK_STOP.recorded, stop_kind: t.stop_kind, reason: t.stop_reason }
        }
      : { kind: t.activity },
  block:
    t.blocked && t.waiting_on !== null
      ? { kind: TASK_BLOCK.blocked, waiting_on: t.waiting_on }
      : { kind: TASK_BLOCK.unblocked }
})

export const activityWords = (
  task: Parameters<typeof activityFacts>[0],
  clipReason?: (reason: string) => string
): string | undefined => taskActivityWords(activityFacts(task), clipReason)

const publicLine = (line: TaskContractLineRecord): SpaceTaskContractLine => {
  switch (line.kind) {
    case CONTRACT_LINE.rule:
      return line
    case CONTRACT_LINE.criterion:
      return {
        ...line,
        met: tag(line.met, CRITERION_MET.unmet, CRITERION_MET.met, ({ evidence, recorded_at }) => {
          if (evidence.kind !== EVIDENCE_KIND.tool_call) return { evidence, recorded_at }
          const { exit_code, ...rest } = evidence
          return {
            evidence: {
              ...rest,
              exit: tag(exit_code, TOOL_EXIT.unknown, TOOL_EXIT.exited, (code) => ({ code }))
            },
            recorded_at
          }
        })
      }
    case CONTRACT_LINE.decision:
      return {
        ...line,
        rejected: tag(
          line.rejected,
          DECISION_REJECTED.none,
          DECISION_REJECTED.rejected,
          (option) => ({ option })
        )
      }
  }
}

export const publicTask = (t: TaskRecord): SpaceTask => {
  const fields = {
    history: tag(
      t.history_revision,
      TASK_HISTORY.unrecorded,
      TASK_HISTORY.recorded,
      (revision) => ({ revision })
    ),
    item_id: t.item_id,
    task_ref: t.task_ref,
    space: taskSpace(t.space_id),
    home_chat: tag(t.home_session_id, HOME_CHAT.none, HOME_CHAT.chat, (session_id) => ({
      session_id
    })),
    stable_key: t.stable_key,
    text: t.text,
    body: tag(t.body, TASK_BODY.plain, TASK_BODY.detailed, (text) => ({ text })),
    ...activityFacts(t),
    hold: tag(t.hold, TASK_HOLD.none, TASK_HOLD.held, (h) => h),
    owner: t.owner,
    runs_in: t.runs_in,
    work_mode: t.work_mode,
    token_budget: tag(t.token_budget, TOKEN_CAP.uncapped, TOKEN_CAP.capped, (tokens) => ({
      tokens
    })),
    due: tag(t.due_at, TASK_DUE.none, TASK_DUE.due, (at) => ({ at })),
    next_attempt: tag(t.next_attempt_at, TASK_NEXT_ATTEMPT.none, TASK_NEXT_ATTEMPT.at, (at) => ({
      at
    })),
    created_at: t.created_at,
    updated_at: t.updated_at,
    created_by: tag(t.created_by, TASK_CREATOR.unrecorded, TASK_CREATOR.recorded, (by) => ({ by })),
    seq: tag(t.seq, TASK_SEQ.unnumbered, TASK_SEQ.numbered, (seq) => ({ seq })),
    block_count: t.block_count,
    sources: t.sources.map(publicSource),
    capture: t.capture,
    contract: t.contract.map(publicLine),
    state: tag(t.state, TASK_STATE.unwritten, TASK_STATE.written, (st) => ({
      ...st,
      in_progress: st.in_progress.map((j) => ({
        what: j.what,
        handle: tag(j.handle, JOB_HANDLE.untracked, JOB_HANDLE.tracked, (handle) => ({ handle }))
      }))
    }))
  }
  return t.status === TASK_STATUS.done || t.status === TASK_STATUS.cancelled
    ? { ...fields, status: t.status, completed_at: t.completed_at ?? t.updated_at }
    : { ...fields, status: t.status }
}

export const publicComment = ({ space_id, ...c }: TaskCommentRecord): SpaceTaskComment => ({
  ...c,
  space: taskSpace(space_id)
})

export const publicAttachment = ({
  space_id,
  ...a
}: TaskAttachmentRecord): SpaceTaskAttachment => ({
  ...a,
  space: taskSpace(space_id)
})

const publicEvent = ({ space_id, item_id, run_ref, ...e }: TaskEventRecord): SpaceTaskEvent => ({
  ...e,
  space: taskSpace(space_id),
  item: tag(item_id, EVENT_ITEM.space_wide, EVENT_ITEM.item, (id) => ({ item_id: id })),
  run: tag(run_ref, EVENT_RUN.none, EVENT_RUN.run, (ref) => ({ run_ref: ref }))
})

const publicResult = ({ summary, source, ...r }: TaskResultRecord): SpaceTaskResult => ({
  ...r,
  summary: tag(summary, RESULT_SUMMARY.none, RESULT_SUMMARY.summary, (text) => ({ text })),
  source:
    source.kind === RESULT_SOURCE.event
      ? source
      : { kind: source.kind, attempt_id: source.attempt_id, run: runRef(source.run_id) }
})

const publicRun = (r: TaskRunRecord): SpaceTaskRun => {
  let run: SpaceTaskRun["run"] = { kind: TASK_RUN.none }
  if (r.run_id !== null && r.started_at !== null) {
    const started = { run_id: r.run_id, chat_run: runRef(r.chat_run_id), started_at: r.started_at }
    run =
      r.running || r.ended_at === null
        ? { kind: TASK_RUN.running, ...started }
        : {
            kind: TASK_RUN.ended,
            ...started,
            ended_at: r.ended_at,
            result: tag(r.result, RUN_RESULT.none, RUN_RESULT.result, (text) => ({ text }))
          }
  }
  return { attempt_count: r.attempt_count, item_id: r.item_id, session_id: r.session_id, run }
}

export const publicSnapshot = (s: SnapshotRecord): SpaceSnapshot => ({
  results: s.results.map(publicResult),
  work_items: s.work_items.map(publicTask),
  events: s.events.map(publicEvent),
  comments: s.comments.map(publicComment),
  attachments: s.attachments.map(publicAttachment)
})

export const publicPage = (p: WorkPageRecord): SpaceWorkPage => ({
  items: p.items.map(publicTask),
  events: p.events.map(publicEvent),
  comments: p.comments.map(publicComment),
  attachments: p.attachments.map(publicAttachment),
  runs: p.runs.map(publicRun),
  results: p.results.map(publicResult),
  approvals: p.approvals,
  next: tag(p.next_cursor, PAGE_NEXT.end, PAGE_NEXT.more, (cursor) => ({ cursor }))
})

export const publicStop = (stop: StopTaskRecord): StopSpaceTaskResponse => ({
  ...stop,
  task: publicTask(stop.task)
})
