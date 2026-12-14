import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  ACTIVE_WORK,
  ACTOR_NAME,
  AGENT_RESULT_ROW,
  AUTOMATION_ROW,
  CANONICAL_TURN_WORK,
  CanonicalTranscriptSchema,
  CanonicalTurnWorkSchema,
  COMMUNICATION_ROW,
  CONNECTION_ROW,
  CONTEXT_LIMIT,
  CONTEXT_MODEL,
  chatDecoders,
  FORWARDED_FROM,
  FROM_CHAT,
  GMAIL_SEND,
  INTERACTION_PREVIEW,
  MESSAGE_CLIENT,
  PAGE_BOUNDS,
  REASONING_ROW,
  RUNTIME_RUN,
  SENDER_CAUSE,
  SENT_FROM,
  STEER_STAMP,
  TOOL_CALL_RESULT,
  TOOL_COUNT_NAME,
  TOOL_CALL_STARTED,
  TOOL_CALL_STATUS,
  TOOL_DATA,
  TOOL_DURATION,
  TOOL_EXECUTION,
  TOOL_ICON,
  TOOL_KIND,
  TOOL_NOUN,
  TOOL_PARENT,
  TOOL_PRESENTATION,
  TOOL_RETRY,
  TOOL_SOURCE,
  TOOL_TITLE,
  TRANSCRIPT_ROLE,
  TURN_ENDING,
  UPDATE_ROW,
  QUESTION_ANSWER_ROW,
  type HistoryAssistantMessage,
  type HistoryMessage,
  type HistoryResponse,
  type HistoryToolCall
} from "@arden-hq/protocol/chat"
import {
  INTERACTION_KIND,
  INTERACTION_OUTCOME,
  INTERACTION_SOURCE,
  ROLE
} from "@arden-hq/std/message-vocabulary"
import { projectHistoryTranscript } from "../src/chat/transcript-history.js"
import {
  projectTurnBoundaryPositions,
  projectTurnWorkTranscript
} from "../src/chat/transcript-projection.js"
import { conversationPage } from "../src/mobile/conversation.js"

const baseRuntime: HistoryResponse["runtime"] = {
  session_id: "s-1",
  latest_event_seq: 10,
  checkpoint_seq: 10,
  active_run: { kind: RUNTIME_RUN.idle },
  blocking_work: false,
  pending_approvals: [],
  pending_connections: []
}
const emptyPage: HistoryResponse["page"] = {
  has_more_before: false,
  has_more_after: false,
  bounds: { kind: PAGE_BOUNDS.empty }
}

const userMsg = (id: string, seq: number, content: string): HistoryMessage => ({
  message_id: id,
  turn_id: id,
  role: ROLE.user,
  content,
  seq,
  created_at: "2026-01-01T00:00:01.000Z",
  client: { kind: MESSAGE_CLIENT.untracked },
  applied: { kind: STEER_STAMP.unstamped },
  context: [],
  reply_to: [],
  compact: false,
  images: [],
  question_answer: { kind: QUESTION_ANSWER_ROW.none },
  sent_from: { kind: SENT_FROM.typed },
  forwarded_from: { kind: FORWARDED_FROM.original },
  reactions: []
})

const asstMsg = (
  patch: Partial<HistoryAssistantMessage> &
    Pick<HistoryAssistantMessage, "message_id" | "turn_id" | "seq">
): HistoryAssistantMessage => ({
  content: "",
  role: ROLE.assistant,
  created_at: `2026-01-01T00:00:0${patch.seq}.000Z`,
  client: { kind: MESSAGE_CLIENT.untracked },
  applied: { kind: STEER_STAMP.unstamped },
  context: [],
  reply_to: [],
  compact: false,
  reasoning: { kind: REASONING_ROW.none },
  automation: { kind: AUTOMATION_ROW.none },
  reactions: [],
  tool_calls: [],
  output_parts: [],
  single_bubble: false,
  ...patch
})

const makeCall = (
  id: string,
  name: string,
  patch: Partial<HistoryToolCall> = {}
): HistoryToolCall => ({
  id,
  name,
  arguments: "{}",
  display_name: name,
  parent: { kind: TOOL_PARENT.root },
  title: { kind: TOOL_TITLE.untitled },
  kind: TOOL_KIND.tool,
  icon: { kind: TOOL_ICON.plain },
  noun: { kind: TOOL_NOUN.unnamed },
  source: { kind: TOOL_SOURCE.unsourced },
  presentation: TOOL_PRESENTATION.work,
  execution: TOOL_EXECUTION.runtime,
  started: { kind: TOOL_CALL_STARTED.unrecorded },
  status: { kind: TOOL_CALL_STATUS.open },
  result: { kind: TOOL_CALL_RESULT.unshown },
  data: { kind: TOOL_DATA.none },
  gmail_send: { kind: GMAIL_SEND.unconfirmed },
  ...patch
})

describe("Canonical server transcript projection", () => {
  it("projects user turns, output_parts activity/text, shell metadata, and failed turn errors", () => {
    const turnId = "turn-1"
    const call = makeCall("call-1", "file_read", {
      arguments: '{"path":"src/index.ts"}',
      display_name: "Read",
      title: { kind: TOOL_TITLE.titled, text: "Read index" },
      kind: TOOL_KIND.filesystem,
      started: { kind: TOOL_CALL_STARTED.at, at: 1_767_225_602_000 },
      status: {
        kind: TOOL_CALL_STATUS.settled,
        is_error: false,
        retry: TOOL_RETRY.unstated,
        duration: { kind: TOOL_DURATION.timed, ms: 25 }
      },
      result: { kind: TOOL_CALL_RESULT.shown, text: "contents" },
      data: {
        kind: TOOL_DATA.attached,
        value: {
          source_refs: [
            { provider: "web", kind: "url", ref: "https://example.com", title: "Example" }
          ]
        }
      }
    })
    const canonical = projectHistoryTranscript({
      messages: [
        userMsg(turnId, 1, "Check file"),
        asstMsg({
          message_id: "asst-1",
          turn_id: turnId,
          seq: 2,
          content: "Done checking.",
          created_at: "2026-01-01T00:00:05.000Z",
          tool_calls: [call],
          output_parts: [
            { type: "reasoning", text: "Thinking...", source_index: 0 },
            {
              type: "tool_call",
              tool_call_id: "call-1",
              execution: TOOL_EXECUTION.runtime,
              source_index: 1
            },
            { type: "text", text: "Done checking.", phase: "final_answer", source_index: 2 }
          ]
        })
      ],
      active_work_tail: { kind: ACTIVE_WORK.idle },
      runtime: baseRuntime,
      page: emptyPage,
      turn_shells: [
        {
          turn_id: turnId,
          message_start_seq: 1,
          message_end_seq: 3,
          started_at: "2026-01-01T00:00:01.000Z",
          ended_at: "2026-01-01T00:00:06.000Z",
          has_work: true,
          has_tool_work: true,
          tool_calls: [
            {
              name: "file_read",
              display_name: { kind: TOOL_COUNT_NAME.unnamed },
              count: 1,
              rejected: 0,
              seqs: [2]
            }
          ],
          ending: { kind: TURN_ENDING.failed, code: "model_error", message: "boom" }
        }
      ]
    })

    expect(Schema.decodeUnknownSync(CanonicalTranscriptSchema)(canonical)).toEqual(canonical)
    expect(canonical.active_activity_id).toBeNull()
    expect(canonical.rows.map((row) => row.role)).toEqual([
      TRANSCRIPT_ROLE.user,
      TRANSCRIPT_ROLE.reasoning,
      TRANSCRIPT_ROLE.activity,
      TRANSCRIPT_ROLE.assistant,
      TRANSCRIPT_ROLE.error
    ])
    expect(canonical.rows[0]?.turn?.durationMs).toBe(5000)
    expect(canonical.rows[0]?.turn?.hasWork).toBe(true)
    const activity = canonical.rows[2]
    expect(activity?.role).toBe(TRANSCRIPT_ROLE.activity)
    if (activity?.role === TRANSCRIPT_ROLE.activity) {
      expect(activity.activity.done).toBe(true)
      expect(activity.activity.items[0]?.status).toBe("executed")
      expect(activity.activity.items[0]?.sourceRefs).toHaveLength(1)
    }
    expect(canonical.rows[4]?.role).toBe(TRANSCRIPT_ROLE.error)
    expect(canonical.rows[4]?.id).toBe(`error:${turnId}`)
  })

  it("keeps each text bubble's own source id and points reactions at the parent message", () => {
    const turnId = "turn-split"
    const reaction = { actor: "user" as const, emoji: "👍", updated_at: "2026-01-01T00:00:06.000Z" }
    const canonical = projectHistoryTranscript({
      messages: [
        userMsg(turnId, 1, "Check file"),
        asstMsg({
          message_id: "a1",
          turn_id: turnId,
          seq: 2,
          content: "First part.\nSecond part.",
          tool_calls: [makeCall("call-1", "file_read")],
          reactions: [reaction],
          output_parts: [
            { type: "text", text: "First part.", phase: "commentary", source_index: 0 },
            {
              type: "tool_call",
              tool_call_id: "call-1",
              execution: TOOL_EXECUTION.runtime,
              source_index: 1
            },
            { type: "text", text: "Second part.", phase: "final_answer", source_index: 2 }
          ]
        })
      ],
      active_work_tail: { kind: ACTIVE_WORK.idle },
      runtime: baseRuntime,
      page: emptyPage,
      turn_shells: []
    })

    const bubbles = canonical.rows.flatMap((row) =>
      row.role === TRANSCRIPT_ROLE.assistant
        ? [[row.id, row.sourceMessageId, row.reactionMessageId, row.reactions] as const]
        : []
    )
    expect(bubbles).toEqual([
      ["a1", "a1", "a1", []],
      ["a1-text-2", "a1-text-2", "a1", [reaction]]
    ])
  })

  it("splits turn-work activity groups at conversation boundaries and sets historyAddress", () => {
    const turnId = "turn-2"
    const conversation: ReadonlyArray<HistoryMessage> = [
      userMsg(turnId, 1, "Run steps"),
      asstMsg({
        message_id: "asst-mid",
        turn_id: turnId,
        seq: 3,
        content: "Halfway there",
        output_parts: [
          { type: "text", text: "Halfway there", phase: "commentary", source_index: 0 }
        ]
      })
    ]
    const workMessages: ReadonlyArray<HistoryMessage> = [
      asstMsg({
        message_id: "work-1",
        turn_id: turnId,
        seq: 2,
        compact: true,
        tool_calls: [makeCall("c1", "web_search")],
        output_parts: [
          {
            type: "tool_call",
            tool_call_id: "c1",
            execution: TOOL_EXECUTION.runtime,
            source_index: 0
          }
        ]
      }),
      asstMsg({
        message_id: "work-2",
        turn_id: turnId,
        seq: 4,
        tool_calls: [makeCall("c2", "file_read")],
        output_parts: [
          {
            type: "tool_call",
            tool_call_id: "c2",
            execution: TOOL_EXECUTION.runtime,
            source_index: 0
          }
        ]
      })
    ]
    const rows = projectTurnWorkTranscript({
      sessionId: "s-1",
      turnId,
      messages: workMessages,
      boundaries: projectTurnBoundaryPositions(conversation, turnId)
    })
    const turnWork = { kind: CANONICAL_TURN_WORK.projected, rows } as const
    expect(Schema.decodeUnknownSync(CanonicalTurnWorkSchema)(turnWork)).toEqual(turnWork)
    expect(rows).toHaveLength(2)
    expect(rows[0]?.role).toBe(TRANSCRIPT_ROLE.activity)
    expect(rows[1]?.role).toBe(TRANSCRIPT_ROLE.activity)
    if (rows[0]?.role === TRANSCRIPT_ROLE.activity && rows[1]?.role === TRANSCRIPT_ROLE.activity) {
      expect(rows[0].activity.items[0]?.id).toBe("c1")
      expect(rows[0].activity.items[0]?.compact).toBe(true)
      expect(rows[0].activity.items[0]?.historyAddress).toEqual({
        sessionId: "s-1",
        turnId,
        toolCallId: "c1"
      })
      expect(rows[1].activity.items[0]?.id).toBe("c2")
    }
  })

  it("treats detached tool completions as internal work in desktop and mobile transcripts", () => {
    const turnId = "turn-tool"
    const notice: HistoryMessage = {
      message_id: turnId,
      turn_id: turnId,
      role: ROLE.interaction,
      kind: INTERACTION_KIND.completion,
      outcome: INTERACTION_OUTCOME.completed,
      from: {
        source: INTERACTION_SOURCE.tool,
        id: "exec_command:7",
        name: { kind: ACTOR_NAME.named, text: "python3 shadow.py --limit 5000" }
      },
      to: { kind: "unaddressed" },
      preview: { kind: INTERACTION_PREVIEW.unpreviewed },
      caused_by: { kind: SENDER_CAUSE.traced, reference: { type: "tool_call", id: "tc-1" } },
      content: "The command you left running exited with code 0.",
      seq: 1,
      created_at: "2026-01-01T00:00:01.000Z",
      client: { kind: MESSAGE_CLIENT.untracked },
      applied: { kind: STEER_STAMP.unstamped },
      context: [],
      reply_to: [],
      compact: false,
      forwarded_from: { kind: FORWARDED_FROM.original },
      from_chat: { kind: FROM_CHAT.none },
      agent_result: { kind: AGENT_RESULT_ROW.none },
      connection: { kind: CONNECTION_ROW.none },
      automation: { kind: AUTOMATION_ROW.none },
      communication: { kind: COMMUNICATION_ROW.none },
      update: { kind: UPDATE_ROW.none }
    }
    const reply = asstMsg({
      message_id: "asst-tool",
      turn_id: turnId,
      seq: 2,
      content: "YC update: checked all 33 postings."
    })

    const canonical = projectHistoryTranscript({
      messages: [notice, reply],
      active_work_tail: { kind: ACTIVE_WORK.idle },
      runtime: baseRuntime,
      page: emptyPage,
      turn_shells: []
    })
    expect(canonical.rows[0]?.role).toBe(TRANSCRIPT_ROLE.user)
    if (canonical.rows[0]?.role === TRANSCRIPT_ROLE.user) {
      expect(canonical.rows[0].continuesWork).toBe(true)
    }
    expect(projectTurnBoundaryPositions([notice, reply], turnId)).toEqual([
      { sourceIndex: 2, sourcePartIndex: null }
    ])

    const mobile = conversationPage({
      history: {
        messages: [notice, reply],
        active_work_tail: { kind: ACTIVE_WORK.idle },
        runtime: baseRuntime,
        page: emptyPage,
        context_budget: {
          kind: CONTEXT_LIMIT.unresolved,
          model: { kind: CONTEXT_MODEL.unselected },
          input_tokens: 0,
          message_count: 2
        },
        turn_shells: [],
        transcript: canonical
      },
      progress: undefined
    })
    expect(mobile.items.map((item) => item.kind)).toEqual(["reply"])
  })

  it("rejects a malformed transcript in a history response and in turn work", () => {
    const history = {
      messages: [],
      active_work_tail: { kind: ACTIVE_WORK.idle },
      runtime: baseRuntime,
      page: emptyPage,
      context_budget: {
        kind: CONTEXT_LIMIT.unresolved,
        model: { kind: CONTEXT_MODEL.unselected },
        input_tokens: 0,
        message_count: 0
      },
      turn_shells: [],
      transcript: { rows: [], active_activity_id: null }
    }
    const turnWork = {
      turn_id: "turn-1",
      messages: [],
      page: emptyPage,
      transcript: { kind: CANONICAL_TURN_WORK.none }
    }
    expect(() => chatDecoders.history(history)).not.toThrow()
    expect(() => chatDecoders.turnWork(turnWork)).not.toThrow()
    expect(() =>
      chatDecoders.history({ ...history, transcript: { rows: [{ role: "activity" }] } })
    ).toThrow()
    expect(() => chatDecoders.history({ ...history, transcript: undefined })).toThrow()
    expect(() =>
      chatDecoders.turnWork({ ...turnWork, transcript: { kind: "projected" } })
    ).toThrow()
  })
})
