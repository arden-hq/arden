import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement, useRef } from "react";
import { createRoot } from "react-dom/client";
import { ApiError } from "@/api/core";
import { LOAD_PHASE } from "@/lib/data/loadView";
import type { ContinuityLane } from "@/features/chat/hooks/useContinuityLane";

const continuityApi = { ...(await import("@/api/continuity")) };
const SEEN = {
  state_version: 3,
  seen_through: { arrivals_through: 0, question_changes_through: 10 },
  acknowledgement: { kind: "acknowledged", at: "2026-10-31T11:34:30.221Z" }
} as const;
let currentSeen: typeof SEEN | {
  readonly state_version: number;
  readonly seen_through: {
    readonly arrivals_through: number;
    readonly question_changes_through: number;
  };
  readonly acknowledgement: { readonly kind: "acknowledged"; readonly at: string };
} = SEEN;
let reads = 0;
let saves = 0;
let answer: () => Promise<unknown> = async () => currentSeen;

void mock.module("@/api/continuity", () => ({
  ...continuityApi,
  fetchSpaceContinuity: async () => {
    reads += 1;
    return { seen: currentSeen };
  },
  acknowledgeSpaceContinuity: () => {
    saves += 1;
    return answer();
  }
}));
const { acknowledgeContinuity, refreshSpaceContinuity, useSpaceContinuity } =
  await import("@/stores/continuity");
const { useAcknowledgeContinuity, useContinuityLane } =
  await import("@/features/chat/hooks/useContinuityLane");
const { getState, setState } = await import("@/stores");
const RENDERED = [{ kind: "question", question_id: "q-1", revision: 11 }] as const;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});

afterAll(async () => {
  void mock.module("@/api/continuity", () => continuityApi);
  await GlobalRegistrator.unregister();
});

test("a refused seen save reports failure, so the lane retries instead of going quiet", async () => {
  await refreshSpaceContinuity("space-a");
  answer = () => Promise.reject(new ApiError({ status: 409, text: "visible gap" }));
  expect(await acknowledgeContinuity("space-a", RENDERED)).toBe(false);
  answer = async () => ({ ...SEEN, state_version: 4 });
  expect(await acknowledgeContinuity("space-a", RENDERED)).toBe(true);
  expect(saves).toBe(2);
});

test("reopening a Space reads fresh seen state instead of reusing stale cached continuity", async () => {
  reads = 0;
  currentSeen = SEEN;
  const observed: Array<{ readonly phase: string; readonly through: number | null }> = [];
  function Probe() {
    const entry = useSpaceContinuity("space-reopen");
    if (entry !== null) {
      observed.push({
        phase: entry.phase,
        through: entry.value?.seen.seen_through.question_changes_through ?? null
      });
    }
    return null;
  }

  const flush = async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };

  const first = createRoot(document.createElement("div"));
  try {
    await act(async () => first.render(createElement(Probe)));
    await flush();
    expect(reads).toBe(1);
    expect(observed.at(-1)).toEqual({ phase: LOAD_PHASE.ready, through: 10 });
  } finally {
    await act(async () => first.unmount());
  }

  currentSeen = {
    state_version: 4,
    seen_through: { arrivals_through: 0, question_changes_through: 25 },
    acknowledgement: { kind: "acknowledged", at: "2026-11-01T08:00:00.000Z" }
  };

  const second = createRoot(document.createElement("div"));
  try {
    await act(async () => second.render(createElement(Probe)));
    await flush();
    expect(reads).toBe(2);
    expect(observed.at(-1)).toEqual({ phase: LOAD_PHASE.ready, through: 25 });
  } finally {
    await act(async () => second.unmount());
  }
});

test("useAcknowledgeContinuity flushes a visible question when leaving before the full dwell elapses", async () => {
  saves = 0;
  currentSeen = SEEN;
  answer = async () => ({
    ...SEEN,
    state_version: 4,
    seen_through: { arrivals_through: 0, question_changes_through: 11 }
  });
  await refreshSpaceContinuity("space-flush");

  const lane: ContinuityLane = {
    ready: true,
    newLineBefore: null,
    newLineLabel: "",
    spaceId: "space-flush",
    unseen: [
      {
        place: { kind: "segment", turnKey: "turn-1" },
        messageId: "question:q-1",
        key: "question:q-1:11",
        record: { kind: "question", question_id: "q-1", revision: 11 }
      }
    ]
  };

  function Viewport() {
    const scrollRef = useRef<HTMLDivElement | null>(null);
    useAcknowledgeContinuity(lane, scrollRef, true, 1_000);
    return createElement(
      "div",
      {
        ref: (node: HTMLDivElement | null) => {
          scrollRef.current = node;
          if (node) {
            node.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400);
          }
        }
      },
      createElement("div", {
        "data-continuity-record": "question:q-1:11",
        ref: (node: HTMLDivElement | null) => {
          if (node) {
            node.getBoundingClientRect = () => new DOMRect(0, 50, 400, 80);
          }
        }
      })
    );
  }

  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Viewport)));
  await new Promise((resolve) => setTimeout(resolve, 280));
  expect(saves).toBe(0);
  await act(async () => root.unmount());
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(saves).toBe(1);
});

test("reopening a Space keeps the continuity lane ready on first render while refreshing seen state", async () => {
  reads = 0;
  currentSeen = SEEN;
  const saved = getState();
  const spaceId = "space-instant-reopen";
  const sessionId = "space-session-instant";
  setState({
    sessions: [
      {
        session_id: sessionId,
        public_ref: `ref-${sessionId}`,
        started_at: "2026-11-01T00:00:00.000Z",
        last_activity: "2026-11-01T00:00:00.000Z",
        name: { kind: "named", name: "Main" },
        message_count: 1,
        space: { kind: "space", space_id: spaceId },
        chat_model: { kind: "inherited" },
        service_tier: { kind: "inherited" },
        session_type: "chat",
        origin_automation: { kind: "none" },
        parent: { kind: "none" },
        presentation: { kind: "conversation", role: "space" },
        current_activity: { kind: "idle" },
        has_unread: false,
        run: { kind: "none" },
        checkpoint_seq: 1,
        latest_event_seq: 1,
        pending_approvals_count: 0,
        pending_connections_count: 0,
        triage: { kind: "none" },
        fork: { kind: "none" },
        thread_source: { kind: "none" },
        summary: { kind: "none" },
        agent_workspace: { kind: "none" },
        origin: "ordinary"
      }
    ]
  });

  const readySamples: boolean[] = [];
  function LaneProbe() {
    const lane = useContinuityLane(sessionId);
    readySamples.push(lane.ready);
    return null;
  }

  const flush = async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };

  try {
    const first = createRoot(document.createElement("div"));
    await act(async () => first.render(createElement(LaneProbe)));
    await flush();
    expect(reads).toBe(1);
    expect(readySamples.at(-1)).toBe(true);
    await act(async () => first.unmount());

    readySamples.length = 0;
    const second = createRoot(document.createElement("div"));
    await act(async () => second.render(createElement(LaneProbe)));
    expect(readySamples[0]).toBe(true);
    await flush();
    expect(reads).toBe(2);
    expect(readySamples.every(Boolean)).toBe(true);
    await act(async () => second.unmount());
  } finally {
    setState(saved);
  }
});
