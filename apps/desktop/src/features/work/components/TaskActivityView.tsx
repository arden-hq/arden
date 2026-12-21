import { useState } from "react";
import { openAgentChat } from "@/actions/agentChat";
import { cancelAgent } from "@/actions/stop-run";
import { StepGlyph } from "@/components/domain/ActivityRows";
import {
  ChangeRows,
  StepDetailBody,
  type ResultAddress
} from "@/components/domain/work-peek/WorkPeekParts";
import { AlertCircle, CheckCircle2, ChevronDown, ChevronUp } from "@/components/icons";
import { Card, Section, SectionGroup } from "@/components/layout/Layout";
import { ListState } from "@/components/layout/ListState";
import { Button } from "@/components/ui/Button";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { InlineError } from "@/components/ui/InlineError";
import { ListRow } from "@/components/ui/ListRow";
import { MotionMark } from "@/components/ui/MotionMark";
import { Skeleton } from "@/components/ui/Skeleton";
import { liveStepMeta, operationLabel } from "@/domain/activity/operationLabel";
import { isActiveAgentStatus } from "@/domain/run/agentStatus";
import { peekChanges } from "@/domain/work/peekChanges";
import { foldTail, helperRefreshKey, stepState } from "@/domain/work/workPeek";
import { useHelperSteps, useHelpersSteps } from "@/hooks/useHelperSteps";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { ICON } from "@/lib/theme/icons";
import {
  BACKGROUND_AGENT_STATUS,
  type ActivityItem,
  type BackgroundAgent
} from "@/stores/activity-types";
import { backgroundAgentKey } from "@/stores/background-agent-domain";
import { taskStepLabel } from "../lib/taskPeek";

const STEPS_SHOWN = 6;
const ROW_END_RESULT_MAX_CHARS = 28;

export type TaskActivitySubView =
  | { readonly kind: "activity" }
  | { readonly kind: "helper"; readonly childSessionId: string }
  | {
      readonly kind: "step";
      readonly stepId: string;
      readonly childSessionId: string | null;
      readonly title: string;
    };

function stepOrigin(
  sessionId: string,
  childSessionId: string | null,
  mainTurnId: string | null,
  helperTurnId: string | null
): ResultAddress | null {
  if (childSessionId === null) {
    return mainTurnId === null ? null : { sessionId, turnId: mainTurnId };
  }
  return helperTurnId === null ? null : { sessionId: childSessionId, turnId: helperTurnId };
}

export function TaskActivityBody({
  sessionId,
  view,
  liveLine,
  helpers,
  steps,
  onOpenHelper,
  onOpenStep
}: {
  readonly sessionId: string;
  readonly view: TaskActivitySubView;
  readonly liveLine: string | null;
  readonly helpers: readonly BackgroundAgent[];
  readonly steps: ReturnType<typeof useHelperSteps>;
  readonly onOpenHelper: (childSessionId: string) => void;
  readonly onOpenStep: (item: ActivityItem, childSessionId: string | null) => void;
}): React.JSX.Element {
  const [stops, setStops] = useState<ReadonlyMap<string, "pending" | "sent" | "failed">>(new Map());
  const selectedHelper =
    view.kind === "activity"
      ? undefined
      : helpers.find((agent) => agent.childSessionId === view.childSessionId);
  const helperSteps = useHelperSteps({
    childSessionId: view.kind === "activity" ? null : view.childSessionId,
    refreshKey: selectedHelper === undefined ? "" : helperRefreshKey(selectedHelper)
  });
  const allHelperSteps = useHelpersSteps(
    helpers
      .filter(
        (row): row is BackgroundAgent & { readonly childSessionId: string } =>
          row.childSessionId !== null
      )
      .map((row) => ({
        childSessionId: row.childSessionId,
        refreshKey: helperRefreshKey(row)
      }))
  );
  const changes = peekChanges([...steps.steps, ...allHelperSteps]);

  if (view.kind === "step") {
    const sourceSteps = view.childSessionId === null ? steps.steps : helperSteps.steps;
    const found = sourceSteps.find((item) => item.id === view.stepId);
    if (found === undefined) {
      return (
        <ListState>
          <EmptyLine>This step is no longer in the latest activity window.</EmptyLine>
        </ListState>
      );
    }
    const origin = stepOrigin(sessionId, view.childSessionId, steps.turnId, helperSteps.turnId);
    return <StepDetailBody key={found.id} item={found} origin={origin} />;
  }

  if (view.kind === "helper") {
    if (selectedHelper === undefined) {
      return (
        <ListState>
          <EmptyLine>This helper is no longer active.</EmptyLine>
        </ListState>
      );
    }
    return (
      <HelperDetailBody
        agent={selectedHelper}
        steps={helperSteps}
        onOpen={(item) => onOpenStep(item, view.childSessionId)}
      />
    );
  }

  const workingHelpers = helpers.filter((agent) => isActiveAgentStatus(agent.status));
  const finishedHelpers = helpers.filter((agent) => !isActiveAgentStatus(agent.status));

  return (
    <SectionGroup>
      {changes.length > 0 && (
        <Section label="Changed" meta={`${changes.length}`}>
          <ChangeRows changes={changes} />
        </Section>
      )}
      <Section label="Steps">
        {steps.kind === LOAD_PHASE.loading && steps.steps.length === 0 && (
          <ListState>
            <Skeleton height="5rem" />
          </ListState>
        )}
        {steps.kind === LOAD_PHASE.failed && steps.steps.length === 0 && (
          <ListState>
            <InlineError onRetry={steps.retry}>Couldn’t load the steps.</InlineError>
          </ListState>
        )}
        {steps.kind === LOAD_PHASE.ready && steps.steps.length === 0 && liveLine === null && (
          <ListState>
            <EmptyLine>No steps recorded yet.</EmptyLine>
          </ListState>
        )}
        {(steps.steps.length > 0 || liveLine !== null) && (
          <StepListCard
            steps={steps.steps}
            cap={STEPS_SHOWN}
            live={liveLine}
            onOpen={(item) => onOpenStep(item, null)}
            onOpenEarlier={steps.hasEarlier ? steps.loadEarlier : undefined}
          />
        )}
      </Section>
      {helpers.length > 0 && (
        <Section
          label="Helpers"
          meta={workingHelpers.length > 0 ? `${workingHelpers.length} working` : undefined}
        >
          <Card kind="rows">
            {workingHelpers.map((agent) => {
              const key = backgroundAgentKey(agent.sessionId, agent.taskId);
              const stopPhase = stops.get(key);
              const stopping =
                agent.status === BACKGROUND_AGENT_STATUS.cancelRequested ||
                stopPhase === "pending" ||
                stopPhase === "sent";
              const canStop =
                agent.childSessionId !== null && agent.status === BACKGROUND_AGENT_STATUS.running;
              return (
                <WorkingHelperRow
                  key={key}
                  agent={agent}
                  canStop={canStop}
                  stopping={stopping}
                  onStop={() => {
                    setStops((prior) => new Map(prior).set(key, "pending"));
                    void cancelAgent(agent)
                      .then((ok) =>
                        setStops((prior) => new Map(prior).set(key, ok ? "sent" : "failed"))
                      )
                      .catch(() => setStops((prior) => new Map(prior).set(key, "failed")));
                  }}
                  onOpen={() => {
                    if (agent.childSessionId !== null) onOpenHelper(agent.childSessionId);
                  }}
                />
              );
            })}
            {finishedHelpers.map((agent) => {
              const key = backgroundAgentKey(agent.sessionId, agent.taskId);
              return (
                <ListRow
                  key={key}
                  as="button"
                  quiet
                  tone={agent.status === BACKGROUND_AGENT_STATUS.failed ? "danger" : undefined}
                  lead={
                    agent.status === BACKGROUND_AGENT_STATUS.failed ? (
                      <AlertCircle size={ICON.XS} />
                    ) : (
                      <CheckCircle2 size={ICON.XS} className="text-ok" />
                    )
                  }
                  label={agent.command}
                  onClick={() => {
                    if (agent.childSessionId !== null) onOpenHelper(agent.childSessionId);
                    else openAgentChat(agent);
                  }}
                />
              );
            })}
          </Card>
        </Section>
      )}
    </SectionGroup>
  );
}

function WorkingHelperRow({
  agent,
  canStop,
  stopping,
  onStop,
  onOpen
}: {
  readonly agent: BackgroundAgent;
  readonly canStop: boolean;
  readonly stopping: boolean;
  readonly onStop: () => void;
  readonly onOpen: () => void;
}) {
  const status = useSessionLiveStatus({
    sessionId: agent.childSessionId,
    runId: agent.activeRunId ?? null,
    observeProgress: false
  });
  return (
    <ListRow
      as="button"
      density="tall"
      disabled={agent.childSessionId === null}
      lead={
        <MotionMark
          motion={agent.status === BACKGROUND_AGENT_STATUS.waiting ? "breathe" : "relay"}
          size={ICON.XS}
          className="text-accent"
        />
      }
      label={<span className="font-medium text-ink">{agent.command}</span>}
      detail={status.line ?? undefined}
      end={
        canStop || stopping
          ? {
              kind: "text",
              place: "beside",
              node: (
                <Button size="xs" variant="quiet" disabled={stopping || !canStop} onClick={onStop}>
                  {stopping ? "Stopping…" : "Stop"}
                </Button>
              )
            }
          : undefined
      }
      onClick={onOpen}
    />
  );
}

function HelperDetailBody({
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
    sessionId: agent.childSessionId,
    runId: active ? (agent.activeRunId ?? null) : null
  });
  if (steps.kind === LOAD_PHASE.loading && steps.steps.length === 0) {
    return (
      <ListState>
        <Skeleton height="5rem" />
      </ListState>
    );
  }
  if (steps.kind === LOAD_PHASE.failed && steps.steps.length === 0) {
    return (
      <ListState>
        <InlineError onRetry={steps.retry}>Couldn’t load the steps.</InlineError>
      </ListState>
    );
  }
  return (
    <StepListCard
      steps={steps.steps}
      cap={STEPS_SHOWN}
      live={active ? status.line : null}
      onOpen={onOpen}
      onOpenEarlier={steps.hasEarlier ? steps.loadEarlier : undefined}
    />
  );
}

function StepListCard({
  steps,
  cap,
  live,
  onOpen,
  onOpenEarlier
}: {
  readonly steps: readonly ActivityItem[];
  readonly cap: number;
  readonly live: string | null;
  readonly onOpen: (item: ActivityItem) => void;
  readonly onOpenEarlier?: (() => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const { shown } = foldTail(steps, cap, open);
  const toggle = () => {
    if (!open) onOpenEarlier?.();
    setOpen(!open);
  };
  const last = steps.at(-1);
  const extra = live !== null && (last === undefined || taskStepLabel(last) !== live);
  const hasFold = steps.length > cap;
  return (
    <Card kind="rows">
      {!hasFold && onOpenEarlier !== undefined && (
        <ListRow
          as="button"
          quiet
          density="compact"
          lead={<ChevronUp size={ICON.XS} />}
          label="Load earlier"
          onClick={onOpenEarlier}
        />
      )}
      {hasFold && (
        <ListRow
          as="button"
          quiet
          density="compact"
          lead={open ? <ChevronUp size={ICON.XS} /> : <ChevronDown size={ICON.XS} />}
          label={open ? "Show fewer" : `${steps.length - cap} earlier`}
          onClick={toggle}
        />
      )}
      {shown.map((item) => (
        <ActivityStepRow key={item.id} item={item} onOpen={() => onOpen(item)} />
      ))}
      {extra && (
        <ListRow
          lead={<MotionMark motion="relay" size={ICON.XS} className="text-accent" />}
          label={<span className="font-medium text-ink">{live}</span>}
        />
      )}
    </Card>
  );
}

export function ActivityStepRow({
  item,
  onOpen,
  quietMotion = false
}: {
  readonly item: ActivityItem;
  readonly onOpen: () => void;
  readonly quietMotion?: boolean;
}): React.JSX.Element {
  const state = stepState(item);
  const { iconKey } = operationLabel(item);
  const words = taskStepLabel(item);
  const preview = item.preview;
  let meta: string | undefined;
  if (state === "running" || state === "waiting") {
    meta = liveStepMeta(item);
  } else if (
    state === "done" &&
    preview !== null &&
    preview !== "" &&
    preview.length <= ROW_END_RESULT_MAX_CHARS
  ) {
    meta = preview;
  }
  let lead = <StepGlyph iconKey={iconKey} errored={state === "failed"} />;
  if (state === "running" && !quietMotion)
    lead = <MotionMark motion="relay" size={ICON.XS} className="text-accent" />;
  if (state === "waiting" && !quietMotion)
    lead = <MotionMark motion="breathe" size={ICON.XS} className="text-accent" />;
  const active = state === "running" || state === "waiting";
  let activeClass = "font-medium text-ink";
  if (state === "waiting") activeClass = "font-medium text-warn";
  else if (quietMotion) activeClass = "font-medium text-ink dp-running-text";
  return (
    <ListRow
      as="button"
      tone={state === "failed" ? "danger" : undefined}
      lead={lead}
      label={active ? <span className={activeClass}>{words}</span> : words}
      meta={meta}
      onClick={onOpen}
    />
  );
}
