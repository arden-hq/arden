import { useRef } from "react";
import { useMirror } from "@/lib/react/useMirror";
import { create } from "zustand";
import { PREVIEW_EXIT_DELAY_MS } from "@/lib/shell/previewCard";
import { useStore } from "@/stores";
import { useTimeout } from "@/lib/react/useTimeout";

type EngagementSource = "browser" | "computer";

interface Engagement {
  readonly sessionId: string;
  readonly runId: string;
  readonly keys: ReadonlySet<string>;
}

const useEngagements = create<Record<EngagementSource, Engagement | undefined>>(() => ({
  browser: undefined,
  computer: undefined
}));

const NOTHING: ReadonlySet<string> = new Set();

function engagementLeftIn(
  engagement: Engagement | undefined,
  now: {
    readonly running: boolean;
    readonly currentRunId: string | null;
    readonly currentSessionId: string | null;
  }
): number | null {
  if (engagement === undefined) return null;
  if (engagement.sessionId !== now.currentSessionId) return 0;
  if (now.running && engagement.runId === now.currentRunId) return null;
  return now.running ? 0 : PREVIEW_EXIT_DELAY_MS;
}

interface Observation {
  readonly run: { readonly sessionId: string; readonly runId: string } | undefined;
  readonly sessionBefore: string | null | undefined;
  readonly sessionId: string | null | undefined;
  readonly before: ReadonlyMap<string, number | string>;
  readonly marks: ReadonlyMap<string, number | string>;
  readonly active: readonly string[];
  readonly newSessionIsUse: boolean;
}

function engagedAfter(current: Engagement | undefined, look: Observation): Engagement | undefined {
  const { run } = look;
  if (run === undefined || look.sessionId !== run.sessionId) return current;
  const driven = new Set(look.active);
  if (look.sessionBefore === look.sessionId) {
    for (const [key, mark] of look.marks) if (look.before.get(key) !== mark) driven.add(key);
  } else if (look.newSessionIsUse && look.sessionBefore !== undefined) {
    for (const key of look.marks.keys()) driven.add(key);
  }
  if (driven.size === 0) return current;
  const sameRun = current?.sessionId === run.sessionId && current.runId === run.runId;
  const keys = new Set(sameRun ? current.keys : []);
  const sizeBefore = keys.size;
  for (const key of driven) keys.add(key);
  if (sameRun && keys.size === sizeBefore) return current;
  return { sessionId: run.sessionId, runId: run.runId, keys };
}

export function useTrackRunEngagement(
  source: EngagementSource,
  input: {
    readonly sessionId: string | null | undefined;
    readonly marks: ReadonlyMap<string, number | string>;
    readonly active: readonly string[];
    readonly newSessionIsUse: boolean;
  }
): void {
  const currentSessionId = useStore((s) => s.currentSessionId);
  const running = useStore((s) => s.running);
  const currentRunId = useStore((s) => s.currentRunId);
  const marksRef = useRef<ReadonlyMap<string, number | string>>(new Map());
  const sessionRef = useRef<string | null | undefined>(undefined);
  const { sessionId, marks, active, newSessionIsUse } = input;

  useMirror(
    marks,
    () => {
      const before = marksRef.current;
      const sessionBefore = sessionRef.current;
      marksRef.current = marks;
      sessionRef.current = sessionId;
      useEngagements.setState((all) => {
        const next = engagedAfter(all[source], {
          run:
            running && currentRunId && currentSessionId
              ? { sessionId: currentSessionId, runId: currentRunId }
              : undefined,
          sessionBefore,
          sessionId,
          before,
          marks,
          active,
          newSessionIsUse
        });
        return next === all[source] ? all : { ...all, [source]: next };
      });
    },
    {
      restartOn: [
        source,
        sessionId,
        active,
        newSessionIsUse,
        running,
        currentRunId,
        currentSessionId
      ]
    }
  );

  const engagement = useEngagements((all) => all[source]);
  useTimeout(
    () =>
      useEngagements.setState((all) =>
        all[source] === engagement ? { ...all, [source]: undefined } : all
      ),
    engagementLeftIn(engagement, { running, currentRunId, currentSessionId }),
    { restartOn: [source, engagement, running, currentRunId, currentSessionId] }
  );
}

export function useRunEngaged(source: EngagementSource): ReadonlySet<string> {
  const currentSessionId = useStore((s) => s.currentSessionId);
  const running = useStore((s) => s.running);
  const currentRunId = useStore((s) => s.currentRunId);
  const engagement = useEngagements((all) => all[source]);
  if (engagement === undefined || engagement.sessionId !== currentSessionId) return NOTHING;
  if (running && engagement.runId !== currentRunId) return NOTHING;
  return engagement.keys;
}
