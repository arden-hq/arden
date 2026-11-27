import { SectionGroup, Section, Stack, FactSummary } from "@/components/layout/Layout";
import { Disclosure } from "@/components/ui/Disclosure";
import { Fact, FactList } from "@/components/ui/FactList";
import { Text } from "@/components/layout/Text";
import { DataRow, DataTable } from "@/components/layout/DataTable";
import { IdLine } from "@/components/layout/IdLine";
import { LogRow } from "@/components/layout/LogRow";
import { CodeWell } from "@/components/ui/CodeWell";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { InlineError } from "@/components/ui/InlineError";
import { RUN_TRACE, type RunEvent } from "@arden-hq/protocol/runs";
import { fetchRunEvents } from "@/api/runs";
import { getSessionUsageApi } from "@/api/usage";
import { Button } from "@/components/ui/Button";
import { CopyButton } from "@/components/ui/CopyButton";
import type { DeveloperView } from "@/features/inspect/lib/developer";
import {
  runEventRows,
  turnUsage,
  type TurnCall,
  type TurnUsage
} from "@/features/inspect/lib/inspect";
import { useQuery } from "@tanstack/react-query";
import { formatDurationFine } from "@arden-hq/std/time";
import { queryClient } from "@/lib/data/queryClient";
import { useThrottledRun } from "@/lib/react/useTimeout";
import { useMutationState } from "@/hooks/useMutationState";
import { compactCount } from "@arden-hq/std/count";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { selectCurrentSessionRunning } from "@/stores/run-lifecycle";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { useOnMount } from "@/lib/react/useOnMount";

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
  const running = useStore(selectCurrentSessionRunning);
  const usage = useStore((state) => state.usage);
  const tick = useThrottledTick(active && running ? usage : undefined, LIVE_GAP_MS);
  const read = useQuery(
    {
      queryKey: ["session-usage", sessionId ?? null, running, tick],
      queryFn: ({ signal }) => {
        if (sessionId === null) throw new Error("Missing sessionId");
        return getSessionUsageApi(sessionId, RUN_LIMIT, signal);
      },
      enabled: active && sessionId !== null
    },
    queryClient
  );
  const report = read.data?.session_id === sessionId ? read.data : undefined;
  const turns = useMemo(() => (report === undefined ? [] : turnUsage(report.runs)), [report]);
  return (
    <>
      {read.error !== null && <InlineError>{read.error.message}</InlineError>}
      <SectionGroup hidden={view !== "controls"}>{controls}</SectionGroup>
      <SectionGroup hidden={view !== "turns"}>
        <Section
          label="Turns"
          variant="plain"
          end={{
            kind: "value",
            node: (
              <Button
                size="sm"
                variant="ghost"
                disabled={sessionId === null || read.isFetching}
                onClick={() => void read.refetch()}
              >
                Refresh
              </Button>
            )
          }}
        >
          {sessionId === null && (
            <Text size="meta" tone="soft">
              Open a chat to see its turns.
            </Text>
          )}
          {report !== undefined && turns.length === 0 && (
            <Text size="meta" tone="soft">
              This chat has no turns yet.
            </Text>
          )}
          {turns.map((turn, index) => (
            <TurnBlock key={turn.turnId} turn={turn} latest={index === 0} />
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

function TurnBlock({ turn, latest }: { turn: TurnUsage; latest: boolean }) {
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
            <Text size="meta" tone="soft" wrap="clip">
              {turn.effort === undefined
                ? turn.modelId
                : `${turn.modelId} at ${turn.effort} effort`}
            </Text>
          )}
          {turn.toolMs !== undefined && turn.steps !== undefined && (
            <Text size="meta" tone="soft" wrap="clip">
              {`${formatDurationFine(turn.toolMs)} in tools over ${turn.steps} ${turn.steps === 1 ? "step" : "steps"}`}
            </Text>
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
        <Disclosure label="Model calls" defaultOpen>
          <DataTable label="Model calls" head={["Call", "In", "Cached", "Out", "Time"]}>
            {turn.calls.map((call, index) => (
              <CallRow key={index} label={`${index + 1}`} call={call} />
            ))}
            {turn.calls.length > 1 && <TotalRow tokens={turn.tokens} />}
          </DataTable>
          <Text size="meta" tone="soft">
            Call time runs from admission to response.
          </Text>
          <FactList>
            {turn.calls.map((call, index) =>
              call.state === "answered" && call.contextWindow !== undefined ? (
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
  if (call.state !== "answered") {
    return <DataRow label={label} note={call.state === "waiting" ? "Waiting" : "No response"} />;
  }
  return (
    <DataRow
      label={label}
      values={[
        compactCount(call.input),
        compactCount(call.cached),
        compactCount(call.output),
        call.durationMs === undefined ? "" : formatDurationFine(call.durationMs)
      ]}
    />
  );
}

function TotalRow({ tokens }: { tokens: TurnUsage["tokens"] }) {
  return (
    <DataRow
      total
      label="Total"
      values={[
        compactCount(tokens.input),
        compactCount(tokens.cached),
        compactCount(tokens.output),
        ""
      ]}
    />
  );
}

function IdRow({ label, id, copyLabel }: { label: string; id: string; copyLabel: string }) {
  return (
    <IdLine
      label={label}
      id={id}
      action={<CopyButton size="2xs" label={copyLabel} text={id} glyphSize={ICON.XS} />}
    />
  );
}

function RunRow({ runId, startedAt }: { runId: string; startedAt: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <Stack row nowrap>
        <IdRow label="Run" id={runId} copyLabel="Copy run ID" />
        <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Hide events" : "Events"}
        </Button>
      </Stack>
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
  const first = useQuery(
    {
      queryKey: ["run-events", runId],
      queryFn: ({ signal }) => fetchRunEvents(runId, 0, signal)
    },
    queryClient
  );
  const [later, setLater] = useState<EventPages>();
  const more = useMutationState();
  const { busy: loadingMore, error: moreError } = more;
  const [expanded, setExpanded] = useState<number>();
  const flight = useRef<AbortController | null>(null);
  useOnMount(() => () => flight.current?.abort());

  const page = first.data;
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
    <EdgeScroll look="events" role="group" aria-label="Run events">
      {(first.error !== null || moreError !== null) && (
        <InlineError>{moreError ?? first.error?.message}</InlineError>
      )}
      {page !== undefined && page.trace.kind === RUN_TRACE.removed && (
        <Text size="meta" tone="soft">
          This run&apos;s events were removed.
        </Text>
      )}
      {page !== undefined && page.trace.kind === RUN_TRACE.kept && rows.length === 0 && (
        <Text size="meta" tone="soft">
          This run has no events.
        </Text>
      )}
      {rows.map((row) => (
        <div key={row.firstSequence}>
          <LogRow
            ordinal={row.firstSequence}
            name={row.tool === undefined ? row.type : `${row.type} ${row.tool}`}
            count={row.count}
            time={formatDurationFine(row.offsetMs)}
            expanded={expanded === row.firstSequence}
            onToggle={() =>
              setExpanded(expanded === row.firstSequence ? undefined : row.firstSequence)
            }
          />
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
