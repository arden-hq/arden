import { AUTOMATION_KIND } from "@/domain/automation/automationKinds";
import { sessionById } from "@/stores/session-sets";
import { useState, type JSX, type ReactNode } from "react";
import { useOnMount } from "@/lib/react/useOnMount";
import { useLatest } from "@/lib/react/useLatest";
import type { Automation, SessionListItem } from "@/api/types";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import type { SessionPermission } from "@arden-hq/protocol/permissions";
import {
  TRIGGER_STATE,
  type AutomationTriggerSpec,
  type SystemAutomationSetting
} from "@arden-hq/protocol/automations";
import { modelIdOf } from "@arden-hq/protocol/sessions";
import {
  Clock,
  MessageCircle,
  PauseCircle,
  RotateCcw,
  Shield,
  Sparkles,
  type ArdenIcon
} from "@/components/icons";
import {
  listedTriggerOf,
  scheduleFromTrigger,
  scheduleValid,
  triggerKind,
  triggerSummary,
  type Schedule
} from "@/domain/automation/triggerSchedule";
import {
  afterTriggerAdded,
  afterTriggerRemoved,
  ALL_CLOSED,
  howSummary,
  limitsSummary,
  toggleGroup,
  toggleTrigger,
  whenOpenNote,
  whereSummary,
  type RunSetupGroup,
  type RunSetupOpen,
  type SummaryPart,
  RUN_SETUP_GROUP
} from "@/features/automations/lib/runSetup";
import { followsChatModel, type FormState } from "@/features/automations/lib/schedule";
import { defaultTriggerSummary } from "./automationDetailModel";
import { HistoryRow } from "./AutomationDetailParts";
import {
  chatRowLabel,
  useAutomationModel,
  useAutomationPlanLimits
} from "@/features/automations/hooks/useRunSetupReads";
import { automationChatId } from "@/domain/automation/automationFilters";
import { nextRunAt } from "@/domain/automation/automationFacts";
import { AutomationChatRow } from "./AutomationFutureSetup";
import { AutomationModelPicker } from "./AutomationModelPicker";
import { AutomationPlanLimitRows } from "./AutomationPlanLimitRows";
import { ResettableSetupRow } from "./AutomationSetupRows";
import {
  SetupRows,
  SetupGroupFrame,
  SetupChildren,
  SetupLabel,
  SetupValue,
  SetupRow,
  SetupRowContent
} from "@/components/layout/SetupRows";
import { AutomationTriggerRows } from "./AutomationTriggerRows";
import { actionModeLabel, actionModeRow } from "./automationModeRows";
import {
  AUTOMATION_CHAT_CHOICE_KIND,
  AUTOMATION_TRIGGER_TYPE
} from "@/lib/protocolValues/automations";
import { SESSION_PERMISSION_KIND } from "@/lib/protocolValues/permissions";

export function AutomationRunSetup({
  automation,
  form,
  mutable,
  locked,
  sessions,
  spaceNames,
  permission,
  permissionSaving,
  draftMode,
  onDraftMode,
  onChangeMode,
  onSave,
  onReset,
  onOpenChannel,
  onOpenTriggers
}: {
  automation: Automation | null;
  form: FormState;
  mutable: boolean;
  locked: boolean;
  sessions: ReadonlyArray<SessionListItem>;
  spaceNames: Readonly<Record<string, string>>;
  permission: SessionPermission | null;
  permissionSaving: boolean;
  draftMode: ChatApprovalMode;
  onDraftMode: (mode: ChatApprovalMode) => void;
  onChangeMode: (mode: ChatApprovalMode) => void;
  onSave: (patch: Partial<FormState>) => void;
  onReset: (setting: SystemAutomationSetting) => void;
  onOpenChannel?: ((sessionId: string) => void) | undefined;
  onOpenTriggers?: (() => void) | undefined;
}): JSX.Element {
  const [open, setOpen] = useState<RunSetupOpen>(ALL_CLOSED);
  const system = automation?.kind === AUTOMATION_KIND.system ? automation.settings : null;
  const builtin = Boolean(automation?.builtin);
  const setup = form.setup;
  const savedChatId = automation === null ? null : automationChatId(automation);
  const dueAt = automation === null ? null : nextRunAt(automation);
  const draft = automation === null;
  const sharedChat = followsChatModel(setup);
  const yourChatId =
    setup?.chat.kind === AUTOMATION_CHAT_CHOICE_KIND.yours ? setup.chat.session_id : null;
  const yourChat = yourChatId === null ? null : (sessionById(sessions, yourChatId) ?? null);
  const fixedModel = system !== null && !system.settable.includes("model");
  const yourChatModel = yourChat === null ? null : modelIdOf(yourChat.chat_model);
  const chatModel = sharedChat ? yourChatModel : undefined;
  const model = useAutomationModel({ model: form.model, chatModel });
  const limits = useAutomationPlanLimits(automation?.task_id ?? "");
  const triggersChanged = system?.changed.includes("triggers") ?? false;
  const modelChanged = system?.changed.includes("model") ?? false;
  const showMode = !builtin && (draft || permission?.kind === SESSION_PERMISSION_KIND.chat);
  const modeValue =
    permission?.kind === SESSION_PERMISSION_KIND.chat ? permission.approval_mode : draftMode;

  const [edit, setEdit] = useState<TriggerRows | null>(null);
  const rows = edit ?? rowsOf(form.schedule);
  const schedule = edit ? scheduleOfRows(edit) : form.schedule;
  const flush = (next: TriggerRows | null = edit) => {
    if (next === null) return;
    if (!next.every((row) => scheduleValid(row))) {
      setEdit(next);
      return;
    }
    setEdit(null);
    onSave({ schedule: scheduleOfRows(next) });
  };
  const latestFlush = useLatest(flush);
  useOnMount(() => () => latestFlush.current());

  const setRows = (next: readonly Schedule[]) => {
    const [head, ...rest] = next;
    if (head !== undefined) setEdit([head, ...rest]);
  };
  const commitRows = (next: readonly Schedule[]) => {
    const [head, ...rest] = next;
    if (head !== undefined) flush([head, ...rest]);
  };
  const toggle = (group: RunSetupGroup) => {
    flush();
    const next = toggleGroup(open, group);
    if (next.group === RUN_SETUP_GROUP.when) onOpenTriggers?.();
    setOpen(next);
  };

  const oldCondition = (row: Schedule) =>
    row.id === null
      ? undefined
      : automation?.old_conditions.find((condition) => condition.trigger_id === row.id);
  const anchorMinute =
    dueAt !== null &&
    rows.filter((row) => triggerKind(row) === AUTOMATION_TRIGGER_TYPE.time).length === 1
      ? minuteOfDay(dueAt)
      : undefined;

  const where =
    setup === null
      ? undefined
      : whereSummary({
          chat: chatRowLabel(setup.chat, yourChat),
          ownChat: setup.chat.kind === AUTOMATION_CHAT_CHOICE_KIND.own,
          history: setup.history
        });
  const how = howSummary({
    model: fixedModel ? "Same as each chat" : model.label,
    modelSet: !fixedModel && form.model !== null,
    actionMode: showMode ? actionModeLabel(modeValue) : undefined
  });

  return (
    <SetupRows>
      <SetupGroup
        icon={Clock}
        label="When"
        changed={triggersChanged}
        summary={[{ text: triggerSummary(schedule, dueAt), set: false }]}
        note={whenOpenNote(rows.length)}
        open={open.group === RUN_SETUP_GROUP.when}
        onToggle={() => toggle("when")}
      >
        <SetupChildren
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) flush();
          }}
        >
          <AutomationTriggerRows
            rows={rows}
            openIndex={open.group === RUN_SETUP_GROUP.when ? open.trigger : undefined}
            oldCondition={oldCondition}
            runOnlyIf={
              system === null ||
              system.default_triggers.some(
                (trigger) =>
                  trigger.type === AUTOMATION_TRIGGER_TYPE.event &&
                  trigger.run_only_if.kind === TRIGGER_STATE.sentence
              )
            }
            anchor={anchorMinute}
            disabled={!mutable}
            onToggle={(index) => {
              flush();
              setOpen(toggleTrigger(open, index));
            }}
            onChange={(index, next) =>
              setRows(rows.map((row, i) => (i === index ? { ...next, otherTriggers: [] } : row)))
            }
            onRemove={(index) => {
              commitRows(rows.filter((_, i) => i !== index));
              setOpen(afterTriggerRemoved(open, index, rows.length - 1));
            }}
            onAdd={(trigger: AutomationTriggerSpec) => {
              commitRows([...rows, scheduleFromTrigger(trigger)]);
              setOpen(afterTriggerAdded(rows.length + 1));
            }}
          />
          {system !== null && triggersChanged && (
            <SetupRow
              as="button"
              title={`Default: ${defaultTriggerSummary(system)}`}
              disabled={!mutable || locked}
              onClick={() => {
                setEdit(null);
                onReset("triggers");
              }}
            >
              <SetupRowContent
                icon={RotateCcw}
                label="Reset triggers"
                value={defaultTriggerSummary(system)}
              />
            </SetupRow>
          )}
        </SetupChildren>
      </SetupGroup>

      {setup !== null && where !== undefined && (
        <SetupGroup
          icon={MessageCircle}
          label="Where"
          summary={where}
          open={open.group === RUN_SETUP_GROUP.where}
          onToggle={() => toggle("where")}
        >
          <AutomationChatRow
            choice={setup.chat}
            sessions={sessions}
            spaceNames={spaceNames}
            disabled={!mutable}
            onChange={(chat) =>
              onSave({
                setup: { ...setup, chat },
                ...(followsChatModel({ ...setup, chat }) ? { model: null } : {})
              })
            }
            onOpenChat={
              savedChatId !== null && onOpenChannel ? () => onOpenChannel(savedChatId) : undefined
            }
          />
          <HistoryRow
            value={setup.history}
            disabled={!mutable}
            onChange={(history) =>
              onSave({
                setup: { ...setup, history },
                ...(followsChatModel({ ...setup, history }) ? { model: null } : {})
              })
            }
          />
        </SetupGroup>
      )}

      <SetupGroup
        icon={Shield}
        label="How"
        summary={how}
        open={open.group === RUN_SETUP_GROUP.how}
        onToggle={() => toggle("how")}
      >
        {fixedModel ? (
          <SetupRow static>
            <SetupRowContent icon={Sparkles} label="Model" value="Same as each chat" />
          </SetupRow>
        ) : (
          <ResettableSetupRow
            changed={modelChanged}
            disabled={!mutable || locked}
            onReset={() => onReset("model")}
          >
            <AutomationModelPicker
              mutable={mutable && !sharedChat}
              changed={modelChanged}
              model={form.model}
              chatModel={chatModel}
              onChange={(next) => onSave({ model: next })}
            />
          </ResettableSetupRow>
        )}
        {showMode &&
          actionModeRow({
            sharedChat,
            value: modeValue,
            disabled: !mutable || permissionSaving || (draft && sharedChat),
            onChange: (next) => {
              if (draft) onDraftMode(next);
              else onChangeMode(next);
            }
          })}
      </SetupGroup>

      {automation && limits !== null && (
        <SetupGroup
          icon={PauseCircle}
          label="Limits"
          summary={limitsSummary(limits)}
          open={open.group === RUN_SETUP_GROUP.limits}
          onToggle={() => toggle("limits")}
        >
          <AutomationPlanLimitRows
            automationId={automation.task_id}
            limits={limits}
            mutable={mutable}
          />
        </SetupGroup>
      )}
    </SetupRows>
  );
}

function SetupGroup({
  icon: Icon,
  label,
  summary,
  note,
  changed = false,
  open,
  disabled = false,
  onToggle,
  children
}: {
  icon: ArdenIcon;
  label: string;
  summary: readonly SummaryPart[];
  note?: string | undefined;
  changed?: boolean;
  open: boolean;
  disabled?: boolean;
  onToggle: () => void;
  children: ReactNode;
}): JSX.Element {
  const text = summary.map((part) => part.text).join(" ");
  return (
    <SetupGroupFrame
      open={open}
      head={
        <SetupRow
          as="button"
          role="group"
          aria-expanded={open}
          title={text}
          disabled={disabled}
          onClick={onToggle}
        >
          <SetupLabel icon={Icon} label={label} changed={changed} depth="group" />
          <SetupValue summary note={note}>
            {summary.map((part, index) => (
              <span key={`${index}:${part.text}`} data-set={part.set || undefined}>
                {part.text}
              </span>
            ))}
          </SetupValue>
        </SetupRow>
      }
    >
      {children}
    </SetupGroupFrame>
  );
}

type TriggerRows = readonly [Schedule, ...Schedule[]];

function rowsOf(schedule: Schedule): [Schedule, ...Schedule[]] {
  return [{ ...schedule, otherTriggers: [] }, ...schedule.otherTriggers.map(scheduleFromTrigger)];
}

function scheduleOfRows([head, ...rest]: TriggerRows): Schedule {
  return { ...head, otherTriggers: rest.map(listedTriggerOf) };
}

function minuteOfDay(iso: string): number | undefined {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? undefined : date.getHours() * 60 + date.getMinutes();
}
