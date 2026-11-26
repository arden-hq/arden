import { useState } from "react";
import { Card } from "@/components/layout/Layout";
import { StepGlyph } from "@/components/domain/ActivityRows";
import {
  AlertCircle,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  File01,
  FilePlus2,
  FileText,
  Mail,
  Sparkles,
  type ArdenIcon
} from "@/components/icons";
import { navigateToAppDestinationRef } from "@/actions/navigation";
import { DESTINATION_ICONS } from "@/components/domain/DestinationLink";
import { useLocalFileOpener } from "@/components/domain/localFileOpener";
import { PermissionRecovery } from "@/components/permissions/PermissionRecovery";
import {
  type ChangeOpen,
  type ChangedDomain,
  type PeekChange,
  CHANGED_DOMAIN,
  CHANGE_MADE,
  CHANGE_OPEN_KIND
} from "@/domain/work/peekChanges";
import { linksBridge } from "@/lib/desktop/bridge";
import { ListRow } from "@/components/ui/ListRow";
import { MotionMark } from "@/components/ui/MotionMark";
import { operationLabel } from "@/domain/activity/operationLabel";
import { stepLabel } from "./stepLabel";
import { WORK_PEEK_SHOWN, foldTail, stepState, STEP_STATE } from "@/domain/work/workPeek";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import { ICON } from "@/lib/theme/icons";
import { useQuestionStore } from "@/stores/questions";
import { RUN_QUESTION_STATUS } from "@/lib/protocolValues/runs";
import {
  type ActivityItem,
  type BackgroundAgent,
  BACKGROUND_AGENT_STATUS
} from "@/stores/activity-types";

const ROW_END_RESULT_MAX_CHARS = 28;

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
    if (state !== STEP_STATE.waiting || runId === null) return null;
    for (const record of store.records.values()) {
      if (record.status === RUN_QUESTION_STATUS.open && record.run_id === runId)
        return record.content.prompt;
    }
    return null;
  });
  const words = state === STEP_STATE.waiting ? (prompt ?? stepLabel(item)) : stepLabel(item);
  const preview = item.preview;
  const meta =
    state === STEP_STATE.done &&
    preview !== null &&
    preview !== "" &&
    preview.length <= ROW_END_RESULT_MAX_CHARS
      ? preview
      : undefined;
  let lead = <StepGlyph iconKey={iconKey} errored={state === STEP_STATE.failed} />;
  if (state === STEP_STATE.running)
    lead = <MotionMark motion="relay" size={ICON.XS} className="text-accent" />;
  if (state === STEP_STATE.waiting)
    lead = <MotionMark motion="breathe" size={ICON.XS} className="text-accent" />;
  const live = state === STEP_STATE.running || state === STEP_STATE.waiting;
  return (
    <ListRow
      as="button"
      tone={state === STEP_STATE.failed ? "danger" : undefined}
      lead={lead}
      label={
        live ? (
          <span
            className={
              state === STEP_STATE.waiting ? "font-medium text-warn" : "font-medium text-ink"
            }
          >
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

export function StepRows({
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
}): React.JSX.Element {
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

export function HelperRows({
  working,
  finished,
  onOpen
}: {
  readonly working: readonly BackgroundAgent[];
  readonly finished: readonly BackgroundAgent[];
  readonly onOpen: (agent: BackgroundAgent) => void;
}): React.JSX.Element | null {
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

function ChangeGlyph({ change }: { readonly change: PeekChange }) {
  let Icon = change.made === CHANGE_MADE.created ? FilePlus2 : FileText;
  if (change.domain !== CHANGED_DOMAIN.file) Icon = CHANGE_ICONS[change.domain];
  return <Icon size={ICON.XS} />;
}

function openChange(open: Exclude<ChangeOpen, { readonly kind: "file" }>): void {
  if (open.kind === CHANGE_OPEN_KIND.app) void navigateToAppDestinationRef(open.destination);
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
  return (
    <ListRow
      as={onOpen === undefined ? "div" : "button"}
      lead={<ChangeGlyph change={change} />}
      label={change.name}
      tag={change.detail === null ? undefined : <span className="text-muted">{change.detail}</span>}
      onClick={onOpen}
    />
  );
}

export function ChangeRows({
  changes
}: {
  readonly changes: readonly PeekChange[];
}): React.JSX.Element {
  return (
    <Card kind="rows">
      {changes.map((change) => {
        const { open } = change;
        if (open?.kind === CHANGE_OPEN_KIND.file)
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
