import {
  TOOL_CALL_RETURN,
  type TranscriptCodeModeDeliverable,
  type TranscriptCodeModeSubcalls,
  type TranscriptCodeModeTraceTool
} from "@arden-hq/protocol/chat";
import { parseCallArgs } from "@arden-hq/protocol/views";
import { formatBytes } from "@arden-hq/std/count";
import { useState } from "react";
import { navigateToAppDestinationRef } from "@/actions/navigation";
import { getToolCallApi } from "@/api/chat";
import { StepGlyph } from "@/components/domain/ActivityRows";
import { DESTINATION_ICONS } from "@/components/domain/DestinationLink";
import { useLocalFileOpener } from "@/components/domain/localFileOpener";
import {
  Brain01,
  CalendarDays,
  File01,
  FilePlus2,
  FileText,
  Mail,
  type ArdenIcon
} from "@/components/icons";
import { Card, Section, SectionGroup } from "@/components/layout/Layout";
import { ListState } from "@/components/layout/ListState";
import { PermissionRecovery } from "@/components/permissions/PermissionRecovery";
import { CodeWell } from "@/components/ui/CodeWell";
import { InlineError } from "@/components/ui/InlineError";
import { ListRow } from "@/components/ui/ListRow";
import { MotionMark } from "@/components/ui/MotionMark";
import { Skeleton } from "@/components/ui/Skeleton";
import { activityItemStatus, isCodeMode } from "@/domain/activity/agent";
import { callKindWords, callSubject } from "@/domain/activity/callWords";
import { operationLabel } from "@/domain/activity/operationLabel";
import { codeModeSubcallSummary } from "@/stores/code-mode";
import {
  CHANGED_DOMAIN,
  type ChangeOpen,
  type ChangedDomain,
  type PeekChange
} from "@/domain/work/peekChanges";
import { hasStoredResult } from "@/domain/work/workPeek";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { linksBridge } from "@/lib/desktop/bridge";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { ICON } from "@/lib/theme/icons";
import { ACTIVITY_ITEM_STATUS, type ActivityItem } from "@/stores/activity-types";

export interface ResultAddress {
  readonly sessionId: string;
  readonly turnId: string;
}

type ToolResultView =
  | { readonly kind: typeof LOAD_PHASE.ready; readonly retry: number; readonly text: string }
  | { readonly kind: typeof LOAD_PHASE.failed; readonly retry: number };

const CHANGE_ICONS: Readonly<Record<Exclude<ChangedDomain, "file">, ArdenIcon>> = {
  memory: DESTINATION_ICONS.memory,
  automation: DESTINATION_ICONS.automation,
  task: DESTINATION_ICONS.task,
  space: DESTINATION_ICONS.space,
  email: Mail,
  calendar: CalendarDays,
  document: File01,
  other: File01
};

export function StepDetailBody({
  item,
  origin
}: {
  readonly item: ActivityItem;
  readonly origin: ResultAddress | null;
}): React.JSX.Element {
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
  const trace = isCodeMode(item) ? item.codeModeTrace : null;
  const deliverables = trace?.deliverables ?? [];
  const nestedTools = trace?.tools ?? [];
  const subcalls = trace?.subcalls ?? null;
  const subcallText = codeModeSubcallSummary(subcalls, finished ? "done" : "running");
  const scriptSource = isCodeMode(item) ? scriptCodeOf(item.args) : undefined;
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
        {trace?.replReset != null && (
          <p className="text-muted">Session state started fresh ({trace.replReset}).</p>
        )}
      </Card>
      {deliverables.length > 0 && <DeliverableRows deliverables={deliverables} />}
      {(nestedTools.length > 0 || subcallText !== undefined) && (
        <NestedStepRows tools={nestedTools} subcalls={subcalls} subcallText={subcallText} />
      )}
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
      {scriptSource !== undefined && <ScriptSourceSection code={scriptSource} />}
    </SectionGroup>
  );
}

function scriptCodeOf(rawArgs: string | null): string | undefined {
  if (rawArgs === null) return undefined;
  const parsed = parseCallArgs(rawArgs);
  const code = parsed?.["code"];
  return typeof code === "string" && code.trim().length > 0 ? code : undefined;
}

function DeliverableRows({
  deliverables
}: {
  readonly deliverables: readonly TranscriptCodeModeDeliverable[];
}) {
  return (
    <Section label="Saved outputs">
      <Card kind="rows">
        {deliverables.map((item) => (
          <ListRow
            key={item.ref}
            density="tall"
            lead={<FileText size={ICON.XS} />}
            label={item.title}
            detail={item.preview}
            meta={formatBytes(item.bytes)}
            tooltip={item.ref}
          />
        ))}
      </Card>
    </Section>
  );
}

function NestedStepRows({
  tools,
  subcalls,
  subcallText
}: {
  readonly tools: readonly TranscriptCodeModeTraceTool[];
  readonly subcalls: TranscriptCodeModeSubcalls | null;
  readonly subcallText: string | undefined;
}) {
  return (
    <Section label="Steps">
      <Card kind="rows">
        {tools.map((tool) => {
          const input = {
            name: tool.name,
            displayName: null,
            args: tool.args,
            icon: null,
            noun: null
          };
          const { verb, iconKey } = callKindWords(input);
          const subject = callSubject(input, 48);
          const label = subject === null ? verb : `${verb} ${subject.value}`;
          let lead = <StepGlyph iconKey={iconKey} errored={tool.status === "failed"} />;
          if (tool.status === "running")
            lead = <MotionMark motion="relay" size={ICON.XS} className="text-accent" />;
          else if (tool.status === "waiting")
            lead = <MotionMark motion="breathe" size={ICON.XS} className="text-accent" />;
          return (
            <ListRow
              key={tool.toolCallId}
              tone={tool.status === "failed" ? "danger" : undefined}
              lead={lead}
              label={label}
              meta={tool.status === "waiting" ? "Waiting" : (tool.preview ?? undefined)}
            />
          );
        })}
        {subcallText !== undefined && (
          <ListRow
            lead={
              (subcalls?.active ?? 0) > 0 ? (
                <MotionMark motion="relay" size={ICON.XS} className="text-accent" />
              ) : (
                <Brain01 size={ICON.XS} />
              )
            }
            label={subcallText}
          />
        )}
      </Card>
    </Section>
  );
}

function ScriptSourceSection({ code }: { readonly code: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Section label="Script" fold={{ open, onOpenChange: setOpen }}>
      {open && <CodeWell>{code}</CodeWell>}
    </Section>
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
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState(false);
  return (
    <Section
      label="Full result"
      fold={{
        open,
        onOpenChange: (next) => {
          setOpen(next);
          if (next) setAsked(true);
        }
      }}
    >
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
  if (view?.retry !== retry) {
    return (
      <ListState>
        <Skeleton height="4rem" />
      </ListState>
    );
  }
  if (view.kind === LOAD_PHASE.failed) {
    return (
      <ListState>
        <InlineError onRetry={() => setRetry(retry + 1)}>Couldn’t load the result.</InlineError>
      </ListState>
    );
  }
  return <CodeWell>{view.text}</CodeWell>;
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
      tooltip={change.tooltip ?? undefined}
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
