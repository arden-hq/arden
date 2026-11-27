import { TOOL_CALL_RETURN } from "@arden-hq/protocol/chat";
import { RUN_QUESTION_STATUS } from "@arden-hq/protocol/runs";
import { formatDuration } from "@arden-hq/std/time";
import { useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { openAgentChat } from "@/actions/agentChat";
import { navigateToAppDestinationRef } from "@/actions/navigation";
import { closeWorkPeek, retryWorkPeek } from "@/actions/workPeek";
import { getToolCallApi } from "@/api/chat";
import { StepGlyph } from "@/components/domain/ActivityRows";
import { DESTINATION_ICONS } from "@/components/domain/DestinationLink";
import { useLocalFileOpener } from "@/components/domain/localFileOpener";
import {
  AlertCircle,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  File01,
  FilePlus2,
  FileText,
  Mail,
  Sparkles,
  type ArdenIcon
} from "@/components/icons";
import { Card, Section, SectionGroup, SurfaceBody, SurfaceHead } from "@/components/layout/Layout";
import { ListState } from "@/components/layout/ListState";
import { PermissionRecovery } from "@/components/permissions/PermissionRecovery";
import { Button } from "@/components/ui/Button";
import { CodeWell } from "@/components/ui/CodeWell";
import { InlineError } from "@/components/ui/InlineError";
import { ListRow } from "@/components/ui/ListRow";
import { MotionMark } from "@/components/ui/MotionMark";
import { Skeleton } from "@/components/ui/Skeleton";
import { PeekSurface } from "@/components/workspace/PeekSurface";
import { useRetainedPeek } from "@/components/workspace/useRetainedPeek";
import { activityItemStatus } from "@/domain/activity/agent";
import { operationLabel } from "@/domain/activity/operationLabel";
import { isActiveAgentStatus } from "@/domain/run/agentStatus";
import {
  peekChanges,
  type ChangeOpen,
  type ChangedDomain,
  type PeekChange,
  CHANGED_DOMAIN
} from "@/domain/work/peekChanges";
import {
  WORK_PEEK_SHOWN,
  foldTail,
  hasStoredResult,
  helperRefreshKey,
  peekHelpers,
  stepState
} from "@/domain/work/workPeek";
import { useHelperSteps, useHelpersSteps } from "@/hooks/useHelperSteps";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import { elapsedSince, useTimeTicker } from "@/hooks/useTimeTicker";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { linksBridge } from "@/lib/desktop/bridge";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import {
  ACTIVITY_ITEM_STATUS,
  BACKGROUND_AGENT_STATUS,
  type ActivityItem,
  type BackgroundAgent
} from "@/stores/activity-types";
import { selectAgentActivityRows } from "@/stores/background-agent-domain";
import { type TurnMeta } from "@/stores/message-types";
import type { WorkPeekState } from "@/stores/peek-types";
import { useQuestionStore } from "@/stores/questions";
import {
  selectIsLatestRequest,
  selectPeekLoad,
  selectPeekRunning,
  selectPeekTurn,
  selectStepTurnId,
  selectTurnSpawnedChildIds,
  selectTurnSteps
} from "@/stores/work-peek";
import { useWorkingStripText } from "@/stores/working-strip-text";

type View =
  | { readonly kind: "first" }
  | { readonly kind: "helper"; readonly child: string }
  | { readonly kind: "step"; readonly id: string; readonly child: string | null };

interface ResultAddress {
  readonly sessionId: string;
  readonly turnId: string;
}

type ToolResultView =
  | { readonly kind: typeof LOAD_PHASE.ready; readonly retry: number; readonly text: string }
  | { readonly kind: typeof LOAD_PHASE.failed; readonly retry: number };

const FIRST: View = { kind: "first" };
const HELPER_STEPS_SHOWN = 8;
const ROW_END_RESULT_MAX_CHARS = 28;

const CHANGE_ICONS: Readonly<Record<Exclude<ChangedDomain, "file">, ArdenIcon>> = {
  memory: DESTINATION_ICONS.memory,
  automation: DESTINATION_ICONS.automation,
  task: DESTINATION_ICONS.task,
  space: DESTINATION_ICONS.space,
  email: Mail,
  calendar: CalendarDays,
  document: File01,
  proposal: Sparkles,
  other: File01
};

function stepLabel(item: ActivityItem): string {
  const state = stepState(item);
  const title = item.displayTitle?.trim();
  if ((state === "running" || state === "waiting") && title !== undefined && title !== "")
    return title;
  const { verb, subject } = operationLabel(item);
  return subject === null ? verb : `${verb} ${subject.value}`;
}

export function WorkPeek(): React.JSX.Element | null {
  const peek = useStore((state) => state.workPeek);
  const currentSessionId = useStore((state) => state.currentSessionId);
  const { shown, onExited } = useRetainedPeek(peek);
  return shown && shown.sessionId === currentSessionId ? (
    <PeekTurn
      key={[shown.sessionId, shown.turnId, shown.replyId].join(":")}
      peek={shown}
      open={peek !== null}
      onExited={onExited}
    />
  ) : null;
}

function PeekTurn({
  peek,
  open,
  onExited
}: {
  readonly peek: WorkPeekState;
  readonly open: boolean;
  readonly onExited: () => void;
}) {
  const { sessionId, turnId } = peek;
  const [view, setView] = useState<View>(FIRST);
  const steps = useStore(useShallow((state) => selectTurnSteps(state, peek)));
  const turn = useStore(useShallow((state) => selectPeekTurn(state, peek)));
  const load = useStore((state) => selectPeekLoad(state, peek));
  const rows = useStore(selectAgentActivityRows);
  const spawned = useStore(useShallow((state) => selectTurnSpawnedChildIds(state, peek)));
  const latest = useStore((state) => selectIsLatestRequest(state, peek));
  const helpers = peekHelpers({
    rows,
    sessionId,
    spawnedChildIds: spawned,
    latestTurn: latest
  });
  const running = useStore((state) => selectPeekRunning(state, peek));
  const runId = useStore((state) => state.currentRunId);
  const said = useWorkingStripText({ sessionId, runId });
  const stepLive = steps.some((item) => {
    const state = stepState(item);
    return state === "running" || state === "waiting";
  });
  const live = running && !stepLive && helpers.working.length === 0 ? (said ?? null) : null;
  const child = view.kind === "first" ? null : view.child;
  const ownStep = view.kind === "step" && view.child === null ? view.id : null;
  const stepTurnId = useStore((state) =>
    ownStep === null ? undefined : selectStepTurnId(state, ownStep)
  );
  const agent = Object.values(rows).find((row) => child !== null && row.childSessionId === child);
  const helper = useHelperSteps({
    childSessionId: child,
    refreshKey: agent === undefined ? "" : helperRefreshKey(agent)
  });
  const helperSteps = useHelpersSteps(
    [...helpers.working, ...helpers.finished].map((row) => ({
      childSessionId: row.childSessionId,
      refreshKey: helperRefreshKey(row)
    }))
  );
  const changes = peekChanges([...steps, ...helperSteps]);

  const found =
    view.kind === "step"
      ? (view.child === null ? steps : helper.steps).find((item) => item.id === view.id)
      : undefined;
  let shown: View = view;
  if (view.kind === "step" && found === undefined)
    shown = view.child === null ? FIRST : { kind: "helper", child: view.child };
  const toFirst = () => setView(FIRST);
  const openStep = (item: ActivityItem, from: string | null) =>
    setView({ kind: "step", id: item.id, child: from });

  let head: ReactNode;
  let body: ReactNode;
  if (shown.kind === "step" && found !== undefined) {
    const from = shown.child;
    head = (
      <SurfaceHead
        back={
          <BackButton
            onBack={from === null ? toFirst : () => setView({ kind: "helper", child: from })}
          />
        }
        title={stepLabel(found)}
        onClose={closeWorkPeek}
      />
    );
    let origin: ResultAddress | null = { sessionId, turnId: stepTurnId ?? turnId };
    if (from !== null)
      origin = helper.turnId === null ? null : { sessionId: from, turnId: helper.turnId };
    body = <StepBody key={found.id} item={found} origin={origin} />;
  } else if (shown.kind === "helper") {
    const from = shown.child;
    head = (
      <SurfaceHead
        back={<BackButton onBack={toFirst} />}
        title={agent?.command ?? ""}
        actions={
          agent !== undefined && (
            <Button size="xs" variant="ghost" onClick={() => openAgentChat(agent)}>
              Open chat
            </Button>
          )
        }
        onClose={closeWorkPeek}
      />
    );
    body =
      agent === undefined ? null : (
        <HelperBody agent={agent} steps={helper} onOpen={(item) => openStep(item, from)} />
      );
  } else {
    head = (
      <FirstHead
        turn={turn}
        waiting={steps.some((item) => stepState(item) === "waiting")}
        active={running || stepLive || helpers.working.length > 0}
      />
    );
    const work = (
      <>
        {steps.length === 0 && load === LOAD_PHASE.loading && <LoadingSkeleton height="6rem" />}
        {steps.length === 0 && load === LOAD_PHASE.failed && (
          <LoadFailedError onRetry={retryWorkPeek} message="Couldn’t load the steps." />
        )}
        {(steps.length > 0 || live !== null) && (
          <StepRows
            steps={steps}
            cap={WORK_PEEK_SHOWN}
            live={live}
            onOpen={(item) => openStep(item, null)}
          />
        )}
        <HelperRows
          working={helpers.working}
          finished={helpers.finished}
          onOpen={(row) => {
            setView({ kind: "helper", child: row.childSessionId });
          }}
        />
      </>
    );
    body = (
      <SectionGroup>
        {changes.length > 0 ? (
          <>
            <Section label="Changed">
              <ChangeRows changes={changes} />
            </Section>
            <Section label="Steps">{work}</Section>
          </>
        ) : (
          work
        )}
      </SectionGroup>
    );
  }
  return (
    <div className="task-peek-host">
      <PeekSurface
        open={open}
        onClose={closeWorkPeek}
        onExited={onExited}
        layer="work-peek"
        ariaLabel="Steps"
        className="peek-ticket work-ticket absolute"
      >
        {head}
        <SurfaceBody kind="peek">{body}</SurfaceBody>
      </PeekSurface>
    </div>
  );
}

function LoadingSkeleton({ height }: { readonly height: string }) {
  return (
    <ListState>
      <Skeleton height={height} />
    </ListState>
  );
}

function LoadFailedError({
  onRetry,
  message
}: {
  readonly onRetry: () => void;
  readonly message: string;
}) {
  return (
    <ListState>
      <InlineError onRetry={onRetry}>{message}</InlineError>
    </ListState>
  );
}

function BackButton({ onBack }: { readonly onBack: () => void }) {
  return (
    <Button iconOnly variant="ghost" aria-label="Back" title="Back" onClick={onBack}>
      <ChevronLeft size={ICON.SM} />
    </Button>
  );
}

function FirstHead({
  turn,
  waiting,
  active
}: {
  readonly turn: TurnMeta | undefined;
  readonly waiting: boolean;
  readonly active: boolean;
}) {
  const endedAt = turn?.endedAt ?? null;
  const finished = turn !== undefined && endedAt !== null && !active;
  const now = useTimeTicker(finished ? null : 1_000);
  let time: string | undefined;
  if (turn !== undefined) {
    const ms = finished
      ? (turn.durationMs ?? endedAt - turn.startedAt)
      : elapsedSince(turn.startedAt, now);
    time = formatDuration(ms, { units: 2 });
  }
  let title = waiting ? "Waiting" : "Working";
  if (finished) title = `Worked for ${time}`;
  return <SurfaceHead title={title} meta={finished ? undefined : time} onClose={closeWorkPeek} />;
}

function HelperBody({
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
  if (steps.kind === LOAD_PHASE.loading) return <LoadingSkeleton height="6rem" />;
  if (steps.kind === LOAD_PHASE.failed && steps.steps.length === 0)
    return <LoadFailedError onRetry={steps.retry} message="Couldn’t load the steps." />;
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

function StepBody({
  item,
  origin
}: {
  readonly item: ActivityItem;
  readonly origin: ResultAddress | null;
}) {
  const { verb, subject, iconKey } = operationLabel(item);
  const preview = item.preview !== null && item.preview !== "" ? item.preview : undefined;
  const sources = item.sourceRefs.filter(
    (source, _index, all) => !(all.length === 1 && source.title === preview)
  );
  const address = item.historyAddress ?? origin;
  const held =
    item.compact !== true &&
    item.result !== null &&
    item.result !== "" &&
    item.result !== item.preview;
  const finished = activityItemStatus(item) !== ACTIVITY_ITEM_STATUS.ongoing;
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
          text={held ? (item.result ?? undefined) : undefined}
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
  const [view, setView] = useState<ToolResultView>();
  const { sessionId, turnId } = address;
  useAsyncWork(
    (signal) =>
      getToolCallApi({ sessionId, turnId, toolCallId }, { signal })
        .then((response) => {
          if (!signal.aborted)
            setView({
              kind: LOAD_PHASE.ready,
              retry,
              text: response.result.kind === TOOL_CALL_RETURN.returned ? response.result.text : ""
            });
        })
        .catch(() => {
          if (!signal.aborted) setView({ kind: LOAD_PHASE.failed, retry });
        }),
    [retry, sessionId, turnId, toolCallId]
  );
  if (view?.retry !== retry) return <LoadingSkeleton height="4rem" />;
  if (view.kind === LOAD_PHASE.failed)
    return (
      <LoadFailedError onRetry={() => setRetry(retry + 1)} message="Couldn’t load the result." />
    );
  return <CodeWell>{view.text}</CodeWell>;
}

function FoldRow({
  open,
  count,
  word,
  onToggle
}: {
  readonly open: boolean;
  readonly count: number;
  readonly word: "earlier" | "more";
  readonly onToggle: () => void;
}) {
  return (
    <ListRow
      as="button"
      quiet
      density="compact"
      lead={open ? <ChevronUp size={ICON.XS} /> : <ChevronDown size={ICON.XS} />}
      label={open ? "Show fewer" : `${count} ${word}`}
      onClick={onToggle}
    />
  );
}

function StepRow({ item, onOpen }: { item: ActivityItem; onOpen: () => void }) {
  const state = stepState(item);
  const { iconKey } = operationLabel(item);
  const runId = item.runId;
  const prompt = useQuestionStore((store) => {
    if (state !== "waiting" || runId === null) return null;
    for (const record of store.records.values()) {
      if (record.status === RUN_QUESTION_STATUS.open && record.run_id === runId)
        return record.content.prompt;
    }
    return null;
  });
  const words = state === "waiting" ? (prompt ?? stepLabel(item)) : stepLabel(item);
  const preview = item.preview;
  const meta =
    state === "done" &&
    preview !== null &&
    preview !== "" &&
    preview.length <= ROW_END_RESULT_MAX_CHARS
      ? preview
      : undefined;
  let lead = <StepGlyph iconKey={iconKey} errored={state === "failed"} />;
  if (state === "running")
    lead = <MotionMark motion="relay" size={ICON.XS} className="text-accent" />;
  if (state === "waiting")
    lead = <MotionMark motion="breathe" size={ICON.XS} className="text-accent" />;
  const live = state === "running" || state === "waiting";
  return (
    <ListRow
      as="button"
      tone={state === "failed" ? "danger" : undefined}
      lead={lead}
      label={
        live ? (
          <span className={state === "waiting" ? "font-medium text-warn" : "font-medium text-ink"}>
            {words}
          </span>
        ) : (
          words
        )
      }
      meta={meta}
      onClick={onOpen}
    />
  );
}

function StepRows({
  steps,
  cap,
  live,
  onOpen,
  onOpenEarlier
}: {
  readonly steps: readonly ActivityItem[];
  readonly cap: number;
  readonly live?: string | null | undefined;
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
  const extra =
    live !== null && live !== undefined && (last === undefined || stepLabel(last) !== live);
  return (
    <Card kind="rows">
      {steps.length > cap && (
        <FoldRow open={open} count={steps.length - cap} word="earlier" onToggle={toggle} />
      )}
      {shown.map((item) => (
        <StepRow key={item.id} item={item} onOpen={() => onOpen(item)} />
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

function WorkingHelper({ agent, onOpen }: { agent: BackgroundAgent; onOpen: () => void }) {
  const child = agent.childSessionId;
  const status = useSessionLiveStatus({
    sessionId: child,
    runId: agent.activeRunId ?? null,
    observeProgress: false
  });
  return (
    <ListRow
      as="button"
      density="tall"
      disabled={child === null}
      lead={
        <MotionMark
          motion={agent.status === BACKGROUND_AGENT_STATUS.waiting ? "breathe" : "relay"}
          size={ICON.XS}
          className="text-accent"
        />
      }
      label={<span className="font-medium text-ink">{agent.command}</span>}
      detail={status.line ?? undefined}
      onClick={onOpen}
    />
  );
}

function HelperRows({
  working,
  finished,
  onOpen
}: {
  readonly working: readonly BackgroundAgent[];
  readonly finished: readonly BackgroundAgent[];
  readonly onOpen: (agent: BackgroundAgent) => void;
}) {
  const [open, setOpen] = useState(false);
  const { shown } = foldTail(finished, WORK_PEEK_SHOWN, open);
  if (working.length + finished.length === 0) return null;
  return (
    <Card kind="rows">
      {working.map((agent) => (
        <WorkingHelper key={agent.taskId} agent={agent} onOpen={() => onOpen(agent)} />
      ))}
      {shown.map((agent) => (
        <ListRow
          key={agent.taskId}
          as="button"
          quiet
          tone={agent.status === BACKGROUND_AGENT_STATUS.failed ? "danger" : undefined}
          lead={
            agent.status === BACKGROUND_AGENT_STATUS.failed ? (
              <AlertCircle size={ICON.XS} />
            ) : (
              <CheckCircle2 size={ICON.XS} />
            )
          }
          label={agent.command}
          onClick={() => onOpen(agent)}
        />
      ))}
      {finished.length > WORK_PEEK_SHOWN && (
        <FoldRow
          open={open}
          count={finished.length - WORK_PEEK_SHOWN}
          word="more"
          onToggle={() => setOpen(!open)}
        />
      )}
    </Card>
  );
}

function openChange(open: Exclude<ChangeOpen, { readonly kind: "file" }>): void {
  if (open.kind === "app") void navigateToAppDestinationRef(open.destination);
  else void linksBridge().openExternal(open.url);
}

function FileChangeRow({ change, path }: { readonly change: PeekChange; readonly path: string }) {
  const { recovering, retry, open, dismiss } = useLocalFileOpener(path, change.name);
  return (
    <>
      <ChangeRow change={change} onOpen={open} />
      {recovering && <PermissionRecovery onRetry={retry} onDismiss={dismiss} />}
    </>
  );
}

function ChangeRow({
  change,
  onOpen
}: {
  readonly change: PeekChange;
  readonly onOpen: (() => void) | undefined;
}) {
  let Icon = change.made === "created" ? FilePlus2 : FileText;
  if (change.domain !== CHANGED_DOMAIN.file) Icon = CHANGE_ICONS[change.domain];
  return (
    <ListRow
      as={onOpen === undefined ? "div" : "button"}
      lead={<Icon size={ICON.XS} />}
      label={change.name}
      tag={change.detail === null ? undefined : <span className="text-muted">{change.detail}</span>}
      onClick={onOpen}
    />
  );
}

function ChangeRows({ changes }: { readonly changes: readonly PeekChange[] }) {
  return (
    <Card kind="rows">
      {changes.map((change) => {
        const { open } = change;
        if (open?.kind === "file")
          return <FileChangeRow key={change.ref} change={change} path={open.path} />;
        return (
          <ChangeRow
            key={change.ref}
            change={change}
            onOpen={open === null ? undefined : () => openChange(open)}
          />
        );
      })}
    </Card>
  );
}
