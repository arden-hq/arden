import { expect, test } from "bun:test";
import {
  ACTOR_NAME,
  INTERACTION_PREVIEW,
  SENDER_CAUSE,
  type InteractionSender
} from "@arden-hq/protocol/chat";
import {
  INTERACTION_KIND,
  INTERACTION_OUTCOME,
  INTERACTION_SOURCE
} from "@arden-hq/std/message-vocabulary";
import { continuesArdenWork } from "@/domain/chat/chatGroups";
import {
  createMessageSegmentsSelector,
  messageSegmentHasContent
} from "@/domain/chat/messageSegments";
import { visibleMessageIds } from "@/domain/chat/messageVisibility";
import {
  hasSenderRow,
  isInternalWork,
  senderDrawsRow,
  senderRowModel
} from "@/domain/chat/senders";
import { agentChatTranscript } from "@/features/chat/lib/agentChatTranscript";
import { computeChatEntryGeometry, type ChatRowEdges } from "@/features/chat/lib/chatVirtualizer";
import { activityItemOf } from "@/stores/activity-item";
import type { UiMessage } from "@/stores/message-types";
import { buildTranscriptDisplay, isHiddenUserRow } from "@/stores/transcript-display";
import { activityRow, assistantRow, userRow } from "@/stores/ui-message";
import { idleHistory } from "./chatEventFixtures";

const toolCompletionSender: InteractionSender = {
  kind: INTERACTION_KIND.completion,
  from: {
    source: INTERACTION_SOURCE.tool,
    id: "exec_command:42",
    name: { kind: ACTOR_NAME.named, text: "python3 shadow.py --limit 5000 --state verified" }
  },
  to: { kind: "unaddressed" },
  preview: { kind: INTERACTION_PREVIEW.unpreviewed },
  caused_by: { kind: SENDER_CAUSE.traced, reference: { type: "tool_call", id: "tc-1" } },
  outcome: INTERACTION_OUTCOME.completed
};

test("detached tool command completions are hidden as internal work and continue Arden work", () => {
  const notice = userRow({
    id: "turn-cmd",
    turnId: "turn-cmd",
    content: "The command you left running exited with code 0: `python3 shadow.py`",
    sender: toolCompletionSender
  });
  const reply = assistantRow({
    id: "asst-cmd",
    turnId: "turn-cmd",
    content: "YC update: the runner checked all 33 visible postings."
  });

  expect(isInternalWork(notice)).toBe(true);
  expect(isHiddenUserRow(notice)).toBe(true);
  expect(senderDrawsRow(toolCompletionSender)).toBe(false);
  expect(hasSenderRow(notice)).toBe(false);
  expect(senderRowModel(notice)).toBeNull();
  expect(
    continuesArdenWork({
      question_answer: undefined,
      agent_result: undefined,
      sender: toolCompletionSender
    })
  ).toBe(true);

  const messages = new Map<string, UiMessage>([
    [notice.id, notice],
    [reply.id, reply]
  ]);
  const order = [notice.id, reply.id];
  const display = buildTranscriptDisplay(messages);
  const visible = visibleMessageIds(order, display);
  const segments = createMessageSegmentsSelector()({
    ids: order,
    visibleIds: visible,
    display,
    activeTurnId: null,
    hosts: null
  });

  expect(visible).toEqual([reply.id]);
  expect(segments).toEqual([{ turnId: "turn-cmd", userId: null, childIds: [reply.id] }]);

  const peek = agentChatTranscript({
    sessionId: "chat-1",
    history: idleHistory({ sessionId: "chat-1" }),
    items: [notice, reply],
    activeActivityId: null,
    answerRetry: undefined,
    run: { kind: "idle" },
    semanticEvents: [],
    compacting: false,
    readingMessage: false,
    throughSequence: 0
  });
  expect(peek.replies.map((entry) => entry.id)).toEqual([reply.id]);
});

test("silent tool-only turns are excluded from displaySegments while inline cards stay visible", () => {
  const silentNotice = userRow({
    id: "turn-silent",
    turnId: "turn-silent",
    content: "Command finished",
    sender: toolCompletionSender
  });
  const silentWork = activityRow({
    id: "act-silent",
    turnId: "turn-silent",
    content: "",
    activity: {
      done: true,
      label: "Called",
      items: [
        activityItemOf({
          id: "tc-read",
          kind: "file_read",
          target: "file_read()",
          semanticKind: null,
          status: "executed",
          result: "ok"
        })
      ]
    }
  });
  const cardNotice = userRow({
    id: "turn-card",
    turnId: "turn-card",
    content: "Command finished",
    sender: toolCompletionSender
  });
  const cardWork = activityRow({
    id: "act-card",
    turnId: "turn-card",
    content: "",
    activity: {
      done: true,
      label: "Called",
      items: [
        activityItemOf({
          id: "tc-nav",
          kind: "navigate",
          target: "navigate()",
          semanticKind: null,
          status: "executed",
          result: "ok",
          navigationRequest: {
            label: "Open settings",
            destination: { kind: "settings", tab: "integrations" }
          }
        })
      ]
    }
  });

  const messages = new Map<string, UiMessage>([
    [silentNotice.id, silentNotice],
    [silentWork.id, silentWork],
    [cardNotice.id, cardNotice],
    [cardWork.id, cardWork]
  ]);
  const order = [silentNotice.id, silentWork.id, cardNotice.id, cardWork.id];
  const display = buildTranscriptDisplay(messages);
  const visible = visibleMessageIds(order, display);
  const segments = createMessageSegmentsSelector()({
    ids: order,
    visibleIds: visible,
    display,
    activeTurnId: null,
    hosts: null
  });
  const displayed = segments.filter((segment) => messageSegmentHasContent(segment, display, null));

  expect(display.get(silentWork.id)?.hasConversationContent).toBe(false);
  expect(display.get(cardWork.id)?.hasConversationContent).toBe(true);
  expect(displayed).toEqual([{ turnId: "turn-card", userId: null, childIds: [cardWork.id] }]);
});

test("empty virtual rows take no gap and preserve stacking between surrounding bubbles", () => {
  const entries = [
    { key: "lead-empty", gapBefore: "turn" as const },
    { key: "reply-1", gapBefore: "turn" as const },
    { key: "mid-empty", gapBefore: "block" as const },
    { key: "reply-2", gapBefore: "turn" as const }
  ];
  const mark1 = { runId: null, turnId: "t1", at: 1_000, until: 2_000, continues: false };
  const mark2 = { runId: null, turnId: "t2", at: 3_000, until: 4_000, continues: true };
  const edges = new Map<string, ChatRowEdges>([
    ["lead-empty", { top: null, bottom: null, empty: true }],
    ["reply-1", { top: "bubble", bottom: "bubble", topMark: mark1, bottomMark: mark1 }],
    ["mid-empty", { top: null, bottom: null, empty: true }],
    ["reply-2", { top: "bubble", bottom: "bubble", topMark: mark2, bottomMark: mark2 }]
  ]);

  const geometry = computeChatEntryGeometry(entries, edges);

  expect(geometry.gapsBefore).toEqual(["none", "none", "none", "stack"]);
  expect(geometry.joinsBefore).toEqual([false, false, false, true]);
  expect(geometry.joinsAfter).toEqual([false, true, false, false]);
});

test("hidden turn-opening rows preserve turn spacing before the next visible non-stacking row", () => {
  const entries = [
    { key: "status-1", gapBefore: "turn" as const },
    { key: "hidden-turn", gapBefore: "turn" as const },
    { key: "status-2", gapBefore: "block" as const }
  ];
  const edges = new Map<string, ChatRowEdges>([
    ["status-1", { top: null, bottom: null }],
    ["hidden-turn", { top: null, bottom: null, empty: true }],
    ["status-2", { top: null, bottom: null }]
  ]);

  const geometry = computeChatEntryGeometry(entries, edges);

  expect(geometry.gapsBefore).toEqual(["none", "none", "turn"]);
});
