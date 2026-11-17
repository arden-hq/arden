import { useEffect, useState } from "react";
import { getToolCallApi } from "@/api/chat";
import { StepGlyph } from "@/components/domain/ActivityRows";
import { Card, Section, SectionGroup } from "@/components/layout/Layout";
import { ListState } from "@/components/layout/ListState";
import { CodeWell } from "@/components/ui/CodeWell";
import { InlineError } from "@/components/ui/InlineError";
import { ListRow } from "@/components/ui/ListRow";
import { Skeleton } from "@/components/ui/Skeleton";
import { operationLabel } from "@/domain/activity/operationLabel";
import { activityItemStatus } from "@/domain/activity/agent";
import { isActiveAgentStatus } from "@/domain/run/agentStatus";
import { hasStoredResult } from "@/domain/work/workPeek";
import type { useHelperSteps } from "@/hooks/useHelperSteps";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import type { ActivityItem, BackgroundAgent } from "@/stores/types";
import { StepRows } from "./PeekRows";

/** Steps a helper's list shows before the rest fold. */
const HELPER_STEPS_SHOWN = 8;

export function HelperBody({
  agent,
  steps,
  onOpen
}: {
  readonly agent: BackgroundAgent;
  readonly steps: ReturnType<typeof useHelperSteps>;
  readonly onOpen: (item: ActivityItem) => void;
}) {
  const active = isActiveAgentStatus(agent.status);
  const status = useSessionLiveStatus({
    sessionId: agent.childSessionId ?? null,
    runId: active ? (agent.activeRunId ?? null) : null,
    watch: true
  });
  if (steps.kind === "loading")
    return (
      <ListState>
        <Skeleton height="6rem" />
      </ListState>
    );
  // A failed refresh keeps the list it already has.
  if (steps.kind === "failed" && steps.steps.length === 0)
    return (
      <ListState>
        <InlineError onRetry={steps.retry}>Couldn’t load the steps.</InlineError>
      </ListState>
    );
  return (
    <StepRows
      steps={steps.steps}
      cap={HELPER_STEPS_SHOWN}
      live={active ? status.line : null}
      onOpen={onOpen}
      onOpenEarlier={steps.hasEarlier ? steps.loadEarlier : undefined}
    />
  );
}

/** Where a step's stored result is fetched from when the step does not carry it. */
export interface ResultAddress {
  readonly sessionId: string;
  readonly turnId: string;
}

export function StepBody({
  item,
  origin
}: {
  readonly item: ActivityItem;
  readonly origin: ResultAddress | null;
}) {
  const { verb, subject, iconKey } = operationLabel(item);
  const preview = item.preview !== undefined && item.preview !== "" ? item.preview : undefined;
  const sources = (item.sourceRefs ?? []).filter(
    (source, _index, all) => !(all.length === 1 && source.title === preview)
  );
  const address = item.historyAddress ?? origin;
  // A compact row's result is the short line, so it is not the full text.
  const held =
    item.compact !== true &&
    item.result !== undefined &&
    item.result !== "" &&
    item.result !== item.preview;
  const finished = activityItemStatus(item) !== "ongoing";
  return (
    <SectionGroup>
      <Card kind="text">
        <p>
          {verb}
          {subject !== null && (
            <>
              {" "}
              <span className="text-muted" data-subject={subject.kind}>
                <bdi>{subject.value}</bdi>
              </span>
            </>
          )}
        </p>
        {preview !== undefined && <p className="text-muted">{preview}</p>}
      </Card>
      {sources.length > 0 && (
        <Card kind="rows">
          {sources.map((source, index) => (
            <ListRow
              key={`${source.title}:${index}`}
              lead={<StepGlyph iconKey={iconKey} errored={false} />}
              label={source.title}
            />
          ))}
        </Card>
      )}
      {finished && hasStoredResult(item) && (held || address !== null) && (
        <FullResult
          key={item.id}
          text={held ? item.result : undefined}
          address={address}
          toolCallId={item.toolCallId ?? item.id}
        />
      )}
    </SectionGroup>
  );
}

function FullResult({
  text,
  address,
  toolCallId
}: {
  readonly text: string | undefined;
  readonly address: ResultAddress | null;
  readonly toolCallId: string;
}) {
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState(false);
  const change = (next: boolean) => {
    setOpen(next);
    if (next) setAsked(true);
  };
  return (
    <Section label="Full result" fold={{ open, onOpenChange: change }}>
      {asked &&
        (text !== undefined ? (
          <CodeWell>{text}</CodeWell>
        ) : (
          address !== null && <FetchedResult address={address} toolCallId={toolCallId} />
        ))}
    </Section>
  );
}

function FetchedResult({
  address,
  toolCallId
}: {
  readonly address: ResultAddress;
  readonly toolCallId: string;
}) {
  const [retry, setRetry] = useState(0);
  const [view, setView] = useState<
    | { readonly kind: "ready"; readonly retry: number; readonly text: string }
    | { readonly kind: "failed"; readonly retry: number }
  >();
  const { sessionId, turnId } = address;
  useEffect(() => {
    const controller = new AbortController();
    void getToolCallApi({ sessionId, turnId, toolCallId }, { signal: controller.signal })
      .then((response) => {
        if (!controller.signal.aborted)
          setView({ kind: "ready", retry, text: response.result ?? "" });
      })
      .catch(() => {
        if (!controller.signal.aborted) setView({ kind: "failed", retry });
      });
    return () => controller.abort();
  }, [retry, sessionId, turnId, toolCallId]);
  if (view?.retry !== retry)
    return (
      <ListState>
        <Skeleton height="4rem" />
      </ListState>
    );
  if (view.kind === "failed")
    return (
      <ListState>
        <InlineError onRetry={() => setRetry(retry + 1)}>Couldn’t load the result.</InlineError>
      </ListState>
    );
  return <CodeWell>{view.text}</CodeWell>;
}
