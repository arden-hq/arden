import { INTERACTION_SOURCE } from "@arden-hq/std/message-vocabulary";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { shallow } from "zustand/shallow";
import type { ActivityItem, BackgroundAgent } from "@/stores/activity-types";
import type { UiMessage } from "@/stores/message-types";
import type { State } from "@/stores/types";
import { activityItemOf } from "@/stores/activity-item";
import { activityRow, assistantRow, userRow } from "@/stores/ui-message";
import { turnMeta } from "@/stores/turn-meta";

const STABILITY = { identical: "identical", shallow: "shallow" } as const;
type Stability = (typeof STABILITY)[keyof typeof STABILITY];

type Case = {
  readonly name: string;
  readonly stability: Stability;
  readonly select: (state: State) => unknown;
};

const PEEKS = [
  { turnId: "a", replyId: null },
  { turnId: "a", replyId: "reply-1" },
  { turnId: "c", replyId: "answer" },
  { turnId: "missing", replyId: null },
] as const;

const call = (id: string): ActivityItem =>
  activityItemOf({ id, kind: "read_file", target: "", semanticKind: null });

const agent = (
  taskId: string,
  status: BackgroundAgent["status"],
): BackgroundAgent => ({
  currentActivity: null,
  activeRunId: null,
  latestRunId: null,
  latestEventSequence: null,
  spaceId: null,
  agentRef: null,
  childSessionId: `child-${taskId}`,
  parentToolCallId: null,
  parentStepToolCallId: null,
  parentRunId: null,
  parentTurnId: null,
  sessionId: "chat",
  command: "reader",
  status,
  createdAt: 1_200,
  updatedAt: 1_300,
  taskId,
});

const rows = (): UiMessage[] => [
  userRow({
    id: "a",
    turnId: "a",
    sourceIndex: 10,
    content: "research this",
    turn: turnMeta({ startedAt: 1_000, endedAt: 3_000, durationMs: 2_000 }),
  }),
  activityRow({
    id: "a-work-1",
    turnId: "a",
    sourceIndex: 11,
    content: "",
    activity: { items: [call("step-1")], label: "Called", done: true },
  }),
  assistantRow({
    id: "reply-1",
    turnId: "a",
    sourceIndex: 12,
    content: "reply one",
    turn: turnMeta({ startedAt: 1_500, endedAt: 1_500, durationMs: null }),
  }),
  userRow({
    id: "b",
    turnId: "b",
    sourceIndex: 20,
    sender: {
      from: { source: INTERACTION_SOURCE.harness, id: "notice", name: { kind: "unnamed" } },
      to: { kind: "unaddressed" },
      preview: { kind: "unpreviewed" },
      caused_by: { kind: "untraced" },
      kind: "event",
    },
    content: "",
    turn: turnMeta({ startedAt: 5_000, endedAt: 6_000, durationMs: 1_000 }),
  }),
  userRow({
    id: "c",
    turnId: "c",
    sourceIndex: 30,
    sender: {
      from: { source: INTERACTION_SOURCE.harness, id: "notice", name: { kind: "unnamed" } },
      to: { kind: "unaddressed" },
      preview: { kind: "unpreviewed" },
      caused_by: { kind: "untraced" },
      kind: "event",
    },
    content: "",
    turn: turnMeta({ startedAt: 8_000, endedAt: 9_000, durationMs: 1_000 }),
  }),
  assistantRow({
    id: "answer",
    turnId: "c",
    sourceIndex: 31,
    content: "reply answer",
    turn: turnMeta({ startedAt: 9_000, endedAt: 9_000, durationMs: null }),
  }),
];

describe("selectors read by useStore return the same value for the same state", () => {
  beforeAll(() => {
    GlobalRegistrator.register({ url: "http://localhost" });
  });
  afterAll(async () => {
    await GlobalRegistrator.unregister();
  });

  const cases = async (): Promise<Case[]> => {
    const work = await import("@/stores/work-peek");
    const runLifecycle = await import("@/stores/run-lifecycle");
    const turnWork = await import("@/stores/turn-work");
    const sets = await import("@/stores/session-sets");
    const agents = await import("@/stores/background-agent-domain");
    const drafts = await import("@/stores/composer-draft");
    const replies = await import("@/stores/reply-index");
    const space = await import("@/stores/session-space");
    const route = await import("@/lib/shell/route");
    const activity = await import("@/domain/run/conversationActivity");
    const foreground = await import("@/features/chat/lib/foregroundRunStatus");
    const placement = await import("@/features/chat/hooks/useTranscriptTurnPlacement");
    const empty = await import("@/features/chat/lib/emptyChat");
    const peeks = PEEKS.flatMap((peek) => {
      const label = `${peek.turnId}/${peek.replyId ?? "request"}`;
      return [
        {
          name: `selectTurnSteps ${label}`,
          stability: STABILITY.shallow,
          select: (s: State) => work.selectTurnSteps(s, peek),
        },
        {
          name: `selectPeekTurn ${label}`,
          stability: STABILITY.shallow,
          select: (s: State) => work.selectPeekTurn(s, peek),
        },
        {
          name: `selectTurnSpawnedChildIds ${label}`,
          stability: STABILITY.shallow,
          select: (s: State) => work.selectTurnSpawnedChildIds(s, peek),
        },
        {
          name: `selectPeekLoad ${label}`,
          stability: STABILITY.identical,
          select: (s: State) => work.selectPeekLoad(s, peek),
        },
        {
          name: `selectPeekRunning ${label}`,
          stability: STABILITY.identical,
          select: (s: State) => work.selectPeekRunning(s, peek),
        },
        {
          name: `selectIsLatestRequest ${label}`,
          stability: STABILITY.identical,
          select: (s: State) => work.selectIsLatestRequest(s, peek),
        },
      ];
    });
    const turns = ["a", "b", "c", "missing"].map((turnId) => ({
      name: `selectTurnWork ${turnId}`,
      stability: STABILITY.shallow,
      select: (s: State) => turnWork.selectTurnWork(s, turnId),
    }));
    return [
      ...peeks,
      ...turns,
      {
        name: "selectRunSteps",
        stability: STABILITY.shallow,
        select: (s) => work.selectRunSteps(s, "a"),
      },
      {
        name: "selectReplyHasWork",
        stability: STABILITY.identical,
        select: (s) => work.selectReplyHasWork(s, "reply-1"),
      },
      {
        name: "selectLatestTurnId",
        stability: STABILITY.identical,
        select: work.selectLatestTurnId,
      },
      {
        name: "selectSettledSession",
        stability: STABILITY.identical,
        select: sets.selectSettledSession,
      },
      {
        name: "selectViewedSessionId",
        stability: STABILITY.identical,
        select: sets.selectViewedSessionId,
      },
      {
        name: "selectCurrentSessionRunning",
        stability: STABILITY.identical,
        select: runLifecycle.selectCurrentSessionRunning,
      },
      {
        name: "selectIsSessionRunning",
        stability: STABILITY.identical,
        select: (s) => runLifecycle.selectIsSessionRunning(s, "chat"),
      },
      {
        name: "selectWorkingChatIds",
        stability: STABILITY.identical,
        select: sets.selectWorkingChatIds,
      },
      {
        name: "selectWorkingSessionIds",
        stability: STABILITY.identical,
        select: sets.selectWorkingSessionIds,
      },
      {
        name: "selectUnreadSessionIds",
        stability: STABILITY.identical,
        select: sets.selectUnreadSessionIds,
      },
      {
        name: "selectAgentActivityRows",
        stability: STABILITY.identical,
        select: agents.selectAgentActivityRows,
      },
      {
        name: "agentsWorkingFor",
        stability: STABILITY.shallow,
        select: (s) =>
          agents.agentsWorkingFor(agents.selectAgentActivityRows(s), "chat"),
      },
      {
        name: "conversationActivity",
        stability: STABILITY.shallow,
        select: (s) =>
          activity.conversationActivity({
            state: s,
            sessionId: "chat",
            runId: null,
          }),
      },
      {
        name: "selectPendingImages",
        stability: STABILITY.identical,
        select: drafts.selectPendingImages,
      },
      {
        name: "selectPendingFiles",
        stability: STABILITY.identical,
        select: drafts.selectPendingFiles,
      },
      {
        name: "selectReplyTo",
        stability: STABILITY.identical,
        select: drafts.selectReplyTo,
      },
      {
        name: "selectDraft",
        stability: STABILITY.identical,
        select: drafts.selectDraft,
      },
      {
        name: "selectReplyIndex",
        stability: STABILITY.identical,
        select: replies.selectReplyIndex,
      },
      {
        name: "selectMainSpaceId",
        stability: STABILITY.identical,
        select: space.selectMainSpaceId,
      },
      {
        name: "selectSessionSpaceKey",
        stability: STABILITY.identical,
        select: (s) => space.selectSessionSpaceKey(s, s.currentSessionId),
      },
      {
        name: "selectAtMainChat",
        stability: STABILITY.identical,
        select: space.selectAtMainChat,
      },
      {
        name: "selectRoute",
        stability: STABILITY.shallow,
        select: route.selectRoute,
      },
      {
        name: "selectForegroundThinking",
        stability: STABILITY.identical,
        select: foreground.selectForegroundThinking,
      },
      {
        name: "selectTranscriptTurnPlacement",
        stability: STABILITY.identical,
        select: placement.selectTranscriptTurnPlacement,
      },
      {
        name: "selectChatEmpty",
        stability: STABILITY.identical,
        select: empty.selectChatEmpty,
      },
      {
        name: "selectComposerPlaceholder",
        stability: STABILITY.identical,
        select: empty.selectComposerPlaceholder,
      },
    ];
  };

  const load = async (): Promise<State> => {
    const { useStore } = await import("@/stores");
    const { commitRebuilt } = await import("@/stores/transcript-commit");
    const list = rows();
    useStore.setState({
      ...commitRebuilt(
        useStore.getState(),
        new Map(list.map((row) => [row.id, row] as const)),
        list.map((row) => row.id),
      ),
      currentSessionId: "chat",
      currentTurnId: null,
      currentRunId: "run-1",
      running: true,
      acceptedRunObservation: { sessionId: "chat", runId: "run-1", sequence: 5 },
      turnWork: new Map(),
      backgroundAgents: {
        ...useStore.getState().backgroundAgents,
        rows: {
          running: agent("running", "running"),
          done: agent("done", "completed"),
          self: {
            ...agent("self", "completed"),
            childSessionId: "chat",
            sessionId: "parent",
            latestRunId: "run-0",
            latestEventSequence: 2,
          },
        },
      },
    });
    return useStore.getState();
  };

  test("every selector settles on repeated calls", async () => {
    const state = await load();
    const unstable = (await cases()).flatMap((entry) => {
      const first = entry.select(state);
      const second = entry.select(state);
      const settled =
        entry.stability === STABILITY.identical
          ? first === second
          : shallow(first, second);
      return settled ? [] : [entry.name];
    });
    expect(unstable).toEqual([]);
  });

  test("the transcript placement sees the turn starts", async () => {
    const state = await load();
    const { selectTranscriptTurnPlacement } =
      await import("@/features/chat/hooks/useTranscriptTurnPlacement");
    expect(selectTranscriptTurnPlacement(state).turns.length).toBeGreaterThan(0);
  });

  test("the roster branch is the one under test", async () => {
    const state = await load();
    const { selectAgentActivityRows } = await import("@/stores/background-agent-domain");
    expect(selectAgentActivityRows(state)).not.toBe(state.backgroundAgents.rows);
  });

  test("a peek over a merged span keeps one empty tool-call list", async () => {
    const state = await load();
    const { selectPeekTurn } = await import("@/stores/work-peek");
    const merged = { turnId: "c", replyId: "answer" };
    expect(selectPeekTurn(state, merged)?.toolCalls).toBe(
      selectPeekTurn(state, merged)?.toolCalls,
    );
  });
});
