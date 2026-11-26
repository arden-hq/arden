import { type ContextRun } from "@arden-hq/protocol/context";
import { getContextExperiments } from "@/api/contextExperiments";
import { SectionGroup, Section, Stack, FactSummary } from "@/components/layout/Layout";
import { Disclosure } from "@/components/ui/Disclosure";
import { Fact, FactList } from "@/components/ui/FactList";
import { CodeWell } from "@/components/ui/CodeWell";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { InlineError } from "@/components/ui/InlineError";
import type { RunEvent } from "@arden-hq/protocol/runs";
import { fetchRunEvents } from "@/api/runs";
import { getSessionUsageApi } from "@/api/usage";
import { Button } from "@/components/ui/Button";
import { CopyButton } from "@/components/ui/CopyButton";
import { runEventRows } from "@/features/inspect/lib/runEvents";
import {
  turnUsage,
  type TurnCall,
  type TurnUsage,
  TURN_CALL_STATE
} from "@/features/inspect/lib/turnUsage";
import { formatDurationFine } from "@arden-hq/std/time";
import { useCachedRead } from "@/hooks/useCachedRead";
import { useThrottledRun } from "@/lib/react/useTimeout";
import { useMutationState } from "@/hooks/useMutationState";
import { compactCount } from "@arden-hq/std/count";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { type DeveloperView, DEVELOPER_VIEW } from "@/features/inspect/lib/developer";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { EDGE_SCROLL_LOOK } from "@/components/ui/EdgeScrollValues";
import { useOnMount } from "@/lib/react/useOnMount";
import { ContextControls, ContextTiming } from "@/features/inspect/components/ContextControls";

const RUN_LIMIT = 10;
const LIVE_GAP_MS = 2000;

export function TurnUsageSection({
  active,
  view,
  controls
}: {
  active: boolean;
  view: DeveloperView;
  controls: ReactNode;
}): React.JSX.Element {
  const sessionId = useStore((state) => state.currentSessionId);
  const running = useStore((state) => state.running);
  const usage = useStore((state) => state.usage);
  const tick = useThrottledTick(active && running ? usage : undefined, LIVE_GAP_MS);
  const read = useCachedRead(
    active ? sessionId : null,
    async (id, signal) => {
      const [usage, experiments] = await Promise.all([
        getSessionUsageApi(id, RUN_LIMIT, signal),
        getContextExperiments(id, signal)
      ]);
      return { usage, experiments };
    },
    { epoch: `${running}:${tick}` }
  );
  const report = read.value?.usage.session_id === sessionId ? read.value.usage : undefined;
  const experiments =
    read.value?.experiments.sessionId === sessionId ? read.value.experiments : undefined;
  const turns = useMemo(() => (report === undefined ? [] : turnUsage(report.runs)), [report]);
  return (
    <>
      {read.error !== null && <InlineError>{read.error.message}</InlineError>}
      <SectionGroup hidden={view !== DEVELOPER_VIEW.controls}>
        {controls}
        {sessionId === null && <p className="developer-hint">Open a chat for context controls.</p>}
        {experiments && (
          <ContextControls
            key={experiments.sessionId}
            report={experiments}
            onSaved={read.refresh}
          />
        )}
      </SectionGroup>
      <SectionGroup hidden={view !== DEVELOPER_VIEW.turns}>
        <Section
          label="Turns"
          variant="plain"
          end={{
            kind: "value",
            node: (
              <Button
                size="sm"
                variant="ghost"
                disabled={sessionId === null || read.loading}
                onClick={() => void read.refresh()}
              >
                Refresh
              </Button>
            )
          }}
        >
          {sessionId === null && <p className="developer-hint">Open a chat to see its turns.</p>}
          {report !== undefined && turns.length === 0 && (
            <p className="developer-hint">This chat has no turns yet.</p>
          )}
          {turns.map((turn, index) => (
            <TurnBlock
              key={turn.turnId}
              turn={turn}
              latest={index === 0}
              diagnostics={experiments?.runs ?? []}
            />
          ))}
          {sessionId !== null && (
            <Disclosure label="Chat ID">
              <IdRow label="Chat" id={sessionId} copyLabel="Copy chat ID" />
            </Disclosure>
          )}
        </Section>
      </SectionGroup>
    </>
  );
}

function useThrottledTick(value: unknown, gapMs: number): number {
  const [tick, setTick] = useState(0);
  const [seen, setSeen] = useState<{ value: unknown; armed: number | null }>({
    value,
    armed: null
  });
  if (seen.value !== value) {
    const carried = seen.value === undefined || value === undefined;
    setSeen({ value, armed: carried ? null : (seen.armed ?? 0) + 1 });
  }
  const gap = seen.armed === null ? null : gapMs;
  useThrottledRun(() => setTick((current) => current + 1), gap, [seen.armed]);
  return tick;
}

function TurnBlock({
  turn,
  latest,
  diagnostics
}: {
  turn: TurnUsage;
  latest: boolean;
  diagnostics: readonly ContextRun[];
}) {
  const duration = turn.wallMs === undefined ? "Running" : formatDurationFine(turn.wallMs);
  return (
    <Disclosure
      label={turn.turnIndex === undefined ? "Turn" : `Turn ${turn.turnIndex + 1}`}
      meta={latest ? undefined : duration}
      defaultOpen={latest}
    >
      <SectionGroup>
        <Stack gap="xs">
          <FactSummary kind="headline">
            <Fact label="Elapsed">{duration}</Fact>
          </FactSummary>
          {turn.modelId !== undefined && (
            <p className="developer-hint developer-line">
              {turn.effort === undefined
                ? turn.modelId
                : `${turn.modelId} at ${turn.effort} effort`}
            </p>
          )}
          {turn.toolMs !== undefined && turn.steps !== undefined && (
            <p className="developer-hint developer-line">
              {`${formatDurationFine(turn.toolMs)} in tools over ${turn.steps} ${turn.steps === 1 ? "step" : "steps"}`}
            </p>
          )}
        </Stack>
        <FactSummary kind="summary">
          <Fact label="Input">{compactCount(turn.tokens.input)}</Fact>
          <Fact label="Cache hit">
            {turn.tokens.input === 0
              ? "—"
              : `${Math.round((100 * turn.tokens.cached) / turn.tokens.input)}%`}
          </Fact>
          <Fact label="Output">{compactCount(turn.tokens.output)}</Fact>
        </FactSummary>
        {turn.runs.map((run) => (
          <ContextTiming
            key={run.runId}
            run={diagnostics.find((item) => item.runId === run.runId)}
          />
        ))}
        <Disclosure label="Model calls" defaultOpen>
          <table className="developer-calls" aria-label="Model calls">
            <thead>
              <tr>
                <th>Call</th>
                <th className="developer-num">In</th>
                <th className="developer-num">Cached</th>
                <th className="developer-num">Out</th>
                <th className="developer-num">Time</th>
              </tr>
            </thead>
            <tbody>
              {turn.calls.map((call, index) => (
                <CallRow key={index} label={`${index + 1}`} call={call} />
              ))}
              {turn.calls.length > 1 && <TotalRow tokens={turn.tokens} />}
            </tbody>
          </table>
          <p className="developer-hint">Call time runs from admission to response.</p>
          <FactList>
            {turn.calls.map((call, index) =>
              call.state === TURN_CALL_STATE.answered && call.contextWindow !== undefined ? (
                <Fact key={index} label={`Call ${index + 1} context`}>
                  {compactCount(call.input)}/{compactCount(call.contextWindow)}
                </Fact>
              ) : null
            )}
          </FactList>
        </Disclosure>
        {turn.runs.map((run) => (
          <Stack key={run.runId}>
            <Disclosure label="Run ID and events">
              <RunRow runId={run.runId} startedAt={run.startedAt} />
            </Disclosure>
          </Stack>
        ))}
      </SectionGroup>
    </Disclosure>
  );
}

function CallRow({ label, call }: { label: string; call: TurnCall }) {
  if (call.state !== TURN_CALL_STATE.answered) {
    return (
      <tr>
        <td>{label}</td>
        <td className="developer-num" colSpan={4}>
          {call.state === TURN_CALL_STATE.waiting ? "Waiting" : "No response"}
        </td>
      </tr>
    );
  }
  return (
    <tr>
      <td>{label}</td>
      <td className="developer-num">{compactCount(call.input)}</td>
      <td className="developer-num">{compactCount(call.cached)}</td>
      <td className="developer-num">{compactCount(call.output)}</td>
      <td className="developer-num">
        {call.durationMs === undefined ? "" : formatDurationFine(call.durationMs)}
      </td>
    </tr>
  );
}

function TotalRow({ tokens }: { tokens: TurnUsage["tokens"] }) {
  return (
    <tr className="developer-calls-total">
      <td>Total</td>
      <td className="developer-num">{compactCount(tokens.input)}</td>
      <td className="developer-num">{compactCount(tokens.cached)}</td>
      <td className="developer-num">{compactCount(tokens.output)}</td>
      <td />
    </tr>
  );
}

function IdRow({ label, id, copyLabel }: { label: string; id: string; copyLabel: string }) {
  return (
    <div className="developer-id">
      <span>{label}</span>
      <code title={id}>{id}</code>
      <CopyButton size="2xs" label={copyLabel} text={id} glyphSize={ICON.XS} />
    </div>
  );
}

function RunRow({ runId, startedAt }: { runId: string; startedAt: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="developer-run">
      <div className="developer-run-head">
        <IdRow label="Run" id={runId} copyLabel="Copy run ID" />
        <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Hide events" : "Events"}
        </Button>
      </div>
      {open && <RunEvents runId={runId} startedAt={startedAt} />}
    </div>
  );
}

interface EventPages {
  readonly events: ReadonlyArray<RunEvent>;
  readonly next: number;
  readonly hasMore: boolean;
}

function RunEvents({ runId, startedAt }: { runId: string; startedAt: string }) {
  const first = useCachedRead(runId, (id, signal) => fetchRunEvents(id, 0, signal));
  const [later, setLater] = useState<EventPages>();
  const more = useMutationState();
  const { busy: loadingMore, error: moreError } = more;
  const [expanded, setExpanded] = useState<number>();
  const flight = useRef<AbortController | null>(null);
  useOnMount(() => () => flight.current?.abort());

  const page = first.value;
  const pages: EventPages | undefined =
    page === undefined
      ? undefined
      : (later ?? {
          events: page.events,
          next: page.next_after_sequence,
          hasMore: page.has_more
        });

  const loadMore = async (current: EventPages) => {
    flight.current?.abort();
    const controller = new AbortController();
    flight.current = controller;
    await more.run(async () => {
      try {
        const next = await fetchRunEvents(runId, current.next, controller.signal);
        if (controller.signal.aborted) return;
        setLater({
          events: [...current.events, ...next.events],
          next: next.next_after_sequence,
          hasMore: next.has_more
        });
      } catch (cause) {
        if (!controller.signal.aborted) throw cause;
      }
    });
  };

  const rows = pages === undefined ? [] : runEventRows(pages.events, startedAt);
  return (
    <EdgeScroll look={EDGE_SCROLL_LOOK.events} role="group" aria-label="Run events">
      {(first.error !== null || moreError !== null) && (
        <InlineError>{moreError ?? first.error?.message}</InlineError>
      )}
      {page !== undefined && page.trace_removed_at !== null && (
        <p className="developer-hint">This run&apos;s events were removed.</p>
      )}
      {page !== undefined && page.trace_removed_at === null && rows.length === 0 && (
        <p className="developer-hint">This run has no events.</p>
      )}
      {rows.map((row) => (
        <div key={row.firstSequence}>
          <Button
            variant="bare"
            className="developer-event"
            aria-expanded={expanded === row.firstSequence}
            onClick={() =>
              setExpanded(expanded === row.firstSequence ? undefined : row.firstSequence)
            }
          >
            <span className="developer-num">{row.firstSequence}</span>
            <span className="developer-event-type">
              {row.tool === undefined ? row.type : `${row.type} ${row.tool}`}
            </span>
            {row.count > 1 && <span className="developer-num">{`×${row.count}`}</span>}
            <span className="developer-num">{formatDurationFine(row.offsetMs)}</span>
          </Button>
          {expanded === row.firstSequence && (
            <CodeWell padded={false}>{JSON.stringify(row.first, null, 2)}</CodeWell>
          )}
        </div>
      ))}
      {pages?.hasMore === true && (
        <Button
          size="sm"
          variant="ghost"
          disabled={loadingMore}
          onClick={() => void loadMore(pages)}
        >
          Load more
        </Button>
      )}
    </EdgeScroll>
  );
}
