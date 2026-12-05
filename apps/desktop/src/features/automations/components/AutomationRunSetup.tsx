import {
  SYSTEM_TRIGGER_SCOPE,
  TRIGGER_STATE,
  type AutomationChatChoice,
  type AutomationHistory,
  type AutomationTriggerSpec,
  type SystemAutomationSetting
} from "@arden-hq/protocol/automations";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import type { SessionPermission } from "@arden-hq/protocol/permissions";
import { modelIdOf, spaceIdOf } from "@arden-hq/protocol/sessions";
import {
  effectiveBackgroundLimitWire,
  LIMIT_SETTINGS_CHANGE,
  TOKEN_CAP
} from "@arden-hq/protocol/settings";
import { compactCount } from "@arden-hq/std/count";
import { useMemo, useState, type JSX } from "react";
import type { Automation, SessionListItem } from "@/api/types";
import {
  Activity01,
  ChevronRight,
  Clock,
  History,
  MessageCircle,
  MessageSquare,
  PauseCircle,
  RotateCcw,
  Shield,
  Sparkles,
  Target,
  Zap
} from "@/components/icons";
import {
  SetupChildren,
  SetupReset,
  SetupRow,
  SetupRowContent,
  SetupRows
} from "@/components/layout/SetupRows";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { APPROVAL_MODES } from "@/domain/approval/approvalModes";
import { nextRunAt } from "@/domain/automation/automationFacts";
import { automationChatId } from "@/domain/automation/automationFilters";
import {
  listedTriggerOf,
  scheduleFromTrigger,
  scheduleValid,
  triggerKind,
  triggerSummary,
  type Schedule
} from "@/domain/automation/triggerSchedule";
import { chatSpaceName } from "@/domain/chat/chatPlace";
import { chatName, isConversationSession } from "@/domain/chat/sessionPresentation";
import { TOKEN_CAP_CHOICES } from "@/domain/run/tokenCaps";
import {
  afterTriggerRemoved,
  ALL_CLOSED,
  followsChatModel,
  limitsSummary,
  toggleGroup,
  toggleTrigger,
  type FormState,
  type RunSetupGroup,
  type RunSetupOpen
} from "@/features/automations/lib/schedule";
import { SEPARATOR } from "@/lib/menu/model";
import { planStop, stopPercent } from "@/lib/planLimits";
import { useLatest } from "@/lib/react/useLatest";
import { useOnMount } from "@/lib/react/useOnMount";
import { updatePlanLimits, usePlanLimitsStore } from "@/stores/plan-limits";
import { sessionById } from "@/stores/session-sets";
import { AutomationModelPicker } from "./AutomationModelPicker";
import { SetupGroup, SetupMenuRow } from "./AutomationSetupRows";
import { AutomationTriggerRows } from "./AutomationTriggerRows";
import { pickModelName } from "@/components/domain/modelPickerOptions";
import { modelTail } from "@/lib/models/modelNames";
import { serverConfigRemote, serverModelsRemote } from "@/stores/server-lists";

const PAUSE_CHOICES = [30, 40, 50, 60] as const;
const HISTORY_CHOICES = [
  { value: "fresh", label: "Starts fresh", hint: "Each run starts with no history" },
  { value: "chat", label: "Reads the chat", hint: "Each run reads the chat first" }
] as const;
type TriggerRows = readonly [Schedule, ...Schedule[]];

function chatRowLabel(choice: AutomationChatChoice, chosen: SessionListItem | null): string {
  if (choice.kind === "own") return "Its own chat";
  return chosen === null ? "One of your chats" : chatName(chosen);
}
const actionModeLabel = (mode: ChatApprovalMode) =>
  APPROVAL_MODES.find((e) => e.key === mode)?.label ?? mode;
const defaultTriggerSummary = (system: Extract<Automation, { kind: "system" }>["settings"]) => {
  const [first, ...rest] = system.default_triggers;
  return first ? triggerSummary({ ...scheduleFromTrigger(first), otherTriggers: rest }) : "None";
};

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
  const [edit, setEdit] = useState<TriggerRows | null>(null);
  const [chatQuery, setChatQuery] = useState("");
  const system = automation?.kind === "system" ? automation.settings : null;
  const setup = form.setup;
  const savedChatId = automation ? automationChatId(automation) : null;
  const dueAt = automation ? nextRunAt(automation) : null;
  const draft = automation === null;
  const sharedChat = followsChatModel(setup);
  const yourChat =
    setup?.chat.kind === "yours" ? (sessionById(sessions, setup.chat.session_id) ?? null) : null;
  const fixedModel = system !== null && !system.settable.includes("model");
  let chatModel: string | null | undefined;
  if (sharedChat) chatModel = yourChat ? modelIdOf(yourChat.chat_model) : null;
  const catalog = serverModelsRemote.useValue();
  const config = serverConfigRemote.useValue();
  const inherited =
    chatModel === undefined ? undefined : (chatModel ?? config?.models.chat.modelId);
  const effectiveModel = form.model ?? inherited ?? config?.models.roles.background?.modelId ?? "";
  let modelLabel = "Background model";
  if (form.model) modelLabel = modelTail(form.model);
  else if (chatModel !== undefined) modelLabel = pickModelName(effectiveModel, catalog);
  const limitSettings = usePlanLimitsStore((s) => s.settings);
  const limits = useMemo(() => {
    if (!limitSettings) return null;
    const own = limitSettings.automation_limits[automation?.task_id ?? ""];
    return {
      background: stopPercent(effectiveBackgroundLimitWire(limitSettings)),
      pauseAt: own === undefined ? null : stopPercent(own.pause),
      cap: own?.cap.kind === TOKEN_CAP.capped ? own.cap.tokens : null
    };
  }, [automation?.task_id, limitSettings]);

  const triggersChanged = system?.changed.includes("triggers") ?? false;
  const modelChanged = system?.changed.includes("model") ?? false;
  const showMode = !automation?.builtin && (draft || permission?.kind === "chat");
  const modeValue = permission?.kind === "chat" ? permission.approval_mode : draftMode;
  const rows: TriggerRows = edit ?? [
    { ...form.schedule, otherTriggers: [] },
    ...form.schedule.otherTriggers.map(scheduleFromTrigger)
  ];
  const scheduleOfRows = ([head, ...rest]: TriggerRows): Schedule => ({
    ...head,
    otherTriggers: rest.map(listedTriggerOf)
  });

  const flush = (next: TriggerRows | null = edit) => {
    if (!next) return;
    if (!next.every(scheduleValid)) return setEdit(next);
    setEdit(null);
    onSave({ schedule: scheduleOfRows(next) });
  };
  const latestFlush = useLatest(flush);
  useOnMount(() => () => latestFlush.current());

  const commitRows = (next: readonly Schedule[], immediate: boolean) => {
    const [head, ...rest] = next;
    if (!head) return;
    if (immediate) flush([head, ...rest]);
    else setEdit([head, ...rest]);
  };
  const toggle = (group: RunSetupGroup) => {
    flush();
    const next = toggleGroup(open, group);
    if (next.group === "when") onOpenTriggers?.();
    setOpen(next);
  };

  const dueDate = dueAt ? new Date(dueAt) : null;
  const anchorMinute =
    dueDate &&
    !Number.isNaN(dueDate.getTime()) &&
    rows.filter((r) => triggerKind(r) === "time").length === 1
      ? dueDate.getHours() * 60 + dueDate.getMinutes()
      : undefined;

  const saveSetup = (
    patch: Partial<{ chat: AutomationChatChoice; history: AutomationHistory }>
  ) => {
    if (!setup) return;
    const next = { ...setup, ...patch };
    onSave({ setup: next, ...(followsChatModel(next) ? { model: null } : {}) });
  };

  const saveLimit = (pauseAtPercent: number | null, maxTokensPerRun: number | null) => {
    if (!automation) return;
    void updatePlanLimits([
      {
        kind: LIMIT_SETTINGS_CHANGE.automationLimit,
        automation: automation.task_id,
        value: {
          pause: planStop(pauseAtPercent),
          cap:
            maxTokensPerRun === null
              ? { kind: TOKEN_CAP.uncapped }
              : { kind: TOKEN_CAP.capped, tokens: maxTokensPerRun }
        }
      }
    ]);
  };

  const spaceOf = (s: SessionListItem) => {
    const id = spaceIdOf(s.space);
    return chatSpaceName(chatName(s), id === null ? undefined : spaceNames[id]) ?? undefined;
  };
  const needle = chatQuery.trim().toLocaleLowerCase();
  const filteredChats = sessions
    .filter(
      (s) =>
        isConversationSession(s) &&
        (needle === "" || chatName(s).toLocaleLowerCase().includes(needle))
    )
    .slice(0, 8);
  const chosenSpace = yourChat ? spaceOf(yourChat) : undefined;
  const modelNode = (
    <AutomationModelPicker
      mutable={mutable && !sharedChat}
      changed={modelChanged}
      model={form.model}
      chatModel={chatModel}
      onChange={(next) => onSave({ model: next })}
    />
  );

  return (
    <SetupRows>
      <SetupGroup
        icon={Clock}
        label="When"
        changed={triggersChanged}
        summary={[
          { text: triggerSummary(edit ? scheduleOfRows(edit) : form.schedule, dueAt), set: false }
        ]}
        note={rows.length > 1 ? "Runs when any trigger fires" : undefined}
        open={open.group === "when"}
        onToggle={() => toggle("when")}
      >
        <SetupChildren
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) flush();
          }}
        >
          <AutomationTriggerRows
            rows={rows}
            openIndex={open.group === "when" ? open.trigger : undefined}
            oldCondition={(row) =>
              row.id === null
                ? undefined
                : automation?.old_conditions.find((c) => c.trigger_id === row.id)
            }
            runOnlyIf={
              system === null ||
              system.default_triggers.some(
                (t) => t.type === "event" && t.run_only_if.kind === TRIGGER_STATE.sentence
              )
            }
            triggerScope={system?.trigger_scope ?? SYSTEM_TRIGGER_SCOPE.any}
            anchor={anchorMinute}
            disabled={!mutable}
            onToggle={(index) => {
              flush();
              setOpen(toggleTrigger(open, index));
            }}
            onChange={(index, next) =>
              commitRows(
                rows.map((row, i) => (i === index ? { ...next, otherTriggers: [] } : row)),
                false
              )
            }
            onRemove={(index) => {
              commitRows(
                rows.filter((_, i) => i !== index),
                true
              );
              setOpen(afterTriggerRemoved(open, index, rows.length - 1));
            }}
            onAdd={(trigger: AutomationTriggerSpec) => {
              commitRows([...rows, scheduleFromTrigger(trigger)], true);
              setOpen({ group: "when", trigger: rows.length });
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

      {setup !== null && (
        <SetupGroup
          icon={MessageCircle}
          label="Where"
          summary={[
            { text: chatRowLabel(setup.chat, yourChat), set: setup.chat.kind !== "own" },
            setup.history === "fresh"
              ? { text: "Starts fresh", set: false }
              : { text: "Reads the chat", set: true }
          ]}
          open={open.group === "where"}
          onToggle={() => toggle("where")}
        >
          <SetupMenuRow
            icon={MessageSquare}
            label="Chat"
            set={setup.chat.kind === "yours"}
            value={
              <>
                {chatRowLabel(setup.chat, yourChat)}
                {chosenSpace && <em> in {chosenSpace}</em>}
              </>
            }
            title={
              chosenSpace
                ? `${chatRowLabel(setup.chat, yourChat)} in ${chosenSpace}`
                : chatRowLabel(setup.chat, yourChat)
            }
            menuLabel="Automation chat"
            disabled={!mutable}
            entries={[
              {
                id: "own",
                label: "Its own chat",
                hint: "Just for this automation",
                checked: setup.chat.kind === "own",
                run: () => {
                  setChatQuery("");
                  if (setup.chat.kind !== "own") saveSetup({ chat: { kind: "own" } });
                }
              },
              SEPARATOR,
              { id: "yours", type: "heading", label: "Or one of your chats" },
              {
                id: "search",
                type: "field",
                node: (
                  <Input
                    size="sm"
                    aria-label="Search chats"
                    placeholder="Search chats"
                    value={chatQuery}
                    onChange={(e) => setChatQuery(e.target.value)}
                  />
                )
              },
              ...filteredChats.map((s) => ({
                id: s.session_id,
                label: chatName(s),
                suffix: spaceOf(s),
                checked: setup.chat.kind === "yours" && setup.chat.session_id === s.session_id,
                run: () => {
                  setChatQuery("");
                  if (setup.chat.kind !== "yours" || yourChat?.session_id !== s.session_id)
                    saveSetup({ chat: { kind: "yours", session_id: s.session_id } });
                }
              })),
              ...(filteredChats.length === 0
                ? [{ id: "none", type: "heading" as const, label: "No matching chats" }]
                : []),
              ...(savedChatId !== null && onOpenChannel
                ? [
                    { id: "open-sep", type: "separator" as const },
                    {
                      id: "open",
                      label: "Open chat",
                      icon: ChevronRight,
                      run: () => onOpenChannel(savedChatId)
                    }
                  ]
                : [])
            ]}
          />
          <SetupMenuRow
            icon={History}
            label="History"
            value={HISTORY_CHOICES.find((c) => c.value === setup.history)?.label ?? ""}
            title={HISTORY_CHOICES.find((c) => c.value === setup.history)?.label ?? ""}
            set={setup.history !== "fresh"}
            menuLabel="Automation history"
            disabled={!mutable}
            entries={HISTORY_CHOICES.map((c) => ({
              id: c.value,
              label: c.label,
              hint: c.hint,
              checked: setup.history === c.value,
              run: () => {
                if (setup.history !== c.value) saveSetup({ history: c.value });
              }
            }))}
          />
        </SetupGroup>
      )}

      <SetupGroup
        icon={Shield}
        label="How"
        summary={[
          {
            text: fixedModel ? "Same as each chat" : modelLabel,
            set: !fixedModel && form.model !== null
          },
          ...(showMode ? [{ text: actionModeLabel(modeValue), set: false }] : [])
        ]}
        open={open.group === "how"}
        onToggle={() => toggle("how")}
      >
        {(() => {
          if (fixedModel) {
            return (
              <SetupRow static>
                <SetupRowContent icon={Sparkles} label="Model" value="Same as each chat" />
              </SetupRow>
            );
          }
          if (modelChanged) {
            return (
              <SetupReset
                action={
                  <Button
                    size="sm"
                    variant="quiet"
                    disabled={!mutable || locked}
                    onClick={() => onReset("model")}
                  >
                    Reset
                  </Button>
                }
              >
                {modelNode}
              </SetupReset>
            );
          }
          return modelNode;
        })()}
        {showMode && (
          <SetupMenuRow
            icon={Zap}
            label="Action mode"
            value={actionModeLabel(modeValue)}
            title={
              sharedChat
                ? `${actionModeLabel(modeValue)}, shared with the chat`
                : actionModeLabel(modeValue)
            }
            menuLabel="Automation action mode"
            disabled={!mutable || permissionSaving || (draft && sharedChat)}
            entries={APPROVAL_MODES.map((m) => ({
              id: m.key,
              label: m.label,
              hint: m.detail,
              checked: m.key === modeValue,
              run: () => {
                if (m.key !== modeValue) (draft ? onDraftMode : onChangeMode)(m.key);
              }
            }))}
          />
        )}
      </SetupGroup>

      {automation && limits !== null && (
        <SetupGroup
          icon={PauseCircle}
          label="Limits"
          summary={limitsSummary(limits)}
          open={open.group === "limits"}
          onToggle={() => toggle("limits")}
        >
          {(() => {
            const { background, pauseAt, cap } = limits;
            const ownPause = pauseAt !== null && (background === null || pauseAt < background);
            const bgLabel = background === null ? "Never" : `${background}%`;
            const pauseValue = ownPause ? `${pauseAt}%` : `With background (${bgLabel})`;
            const capValue = cap === null ? "No cap" : compactCount(cap);
            return (
              <>
                <SetupMenuRow
                  icon={Activity01}
                  label="Plan limit"
                  value={pauseValue}
                  title={pauseValue}
                  set={ownPause}
                  menuLabel="Automation plan limit"
                  disabled={!mutable}
                  entries={[
                    {
                      id: "same",
                      label: `Same as background (${bgLabel})`,
                      checked: pauseAt === null,
                      run: () => pauseAt !== null && saveLimit(null, cap)
                    },
                    ...PAUSE_CHOICES.map((pct) => ({
                      id: String(pct),
                      label: `${pct}%`,
                      checked: pauseAt === pct,
                      disabled: background !== null && pct >= background,
                      run: () => pauseAt !== pct && saveLimit(pct, cap)
                    }))
                  ]}
                />
                <SetupMenuRow
                  icon={Target}
                  label="Most per run"
                  value={capValue}
                  title={capValue}
                  set={cap !== null}
                  menuLabel="Most tokens per run"
                  disabled={!mutable}
                  entries={[
                    {
                      id: "none",
                      label: "No cap",
                      checked: cap === null,
                      run: () => cap !== null && saveLimit(pauseAt, null)
                    },
                    ...TOKEN_CAP_CHOICES.map((count) => ({
                      id: String(count),
                      label: compactCount(count),
                      hint: "A run that reaches it stops",
                      checked: cap === count,
                      run: () => cap !== count && saveLimit(pauseAt, count)
                    }))
                  ]}
                />
              </>
            );
          })()}
        </SetupGroup>
      )}
    </SetupRows>
  );
}
