import { modelIdOf, nameText, spaceIdOf } from "@arden-hq/protocol/sessions";
import { sessionById, sessionByRef } from "@/stores/session-sets";
import { BareButton, Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Textarea";
import { Fact, FactList, FactValue } from "@/components/ui/FactList";
import { useState, type ReactNode } from "react";
import { EditableTitle } from "@/components/layout/EditableTitle";
import { shortcutCaps } from "@/lib/shell/shortcuts";
import { DateTime } from "effect";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import { ChevronDown } from "@/components/icons";
import { Disclosure } from "@/components/ui/Disclosure";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import {
  ApprovalFacts,
  ApprovalFrame,
  ApprovalHeading,
  ApprovalSections
} from "@/components/layout/ApprovalCardParts";
import { useStore, type ApprovalState } from "@/stores/index";
import { useTimeTicker } from "@/hooks/useTimeTicker";
import {
  APPROVAL_DECISION,
  respondToApproval,
  respondToApprovalWithEdits,
  standingGrantOf,
  type StandingGrant
} from "@/actions/approvals";
import { APPROVAL_MODES, approvalModeOf } from "@/domain/approval/approvalModes";
import {
  getApprovalEditsDraft,
  setApprovalEditsDraft,
  type CallArguments
} from "@/domain/approval/approvalEdits";
import {
  AUTOMATION_CARD_ROWS,
  LEAD_CHOICES,
  cardFirstRun,
  cardTriggers,
  destinationOf,
  editablePatch,
  eventLead,
  resetRow,
  rowEdited,
  withDestination,
  withLead,
  withMode,
  withModel,
  withTriggers,
  firstRunWords,
  type AutomationCardRow,
  type Destination
} from "@/domain/approval/automationApproval";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import type { MenuEntry } from "@/lib/menu/model";
import { ICON } from "@/lib/theme/icons";
import { StatusMark } from "@/components/ui/StatusMark";
import { countOf } from "@arden-hq/std/count";
import {
  AUTOMATION_ACTIVITY_TRIGGERS,
  AUTOMATION_EVENTS,
  decodeTimeTrigger,
  eventLeadWords,
  type AutomationTriggerSpec
} from "@arden-hq/protocol/automations";
import { ScheduleEditor } from "@/components/domain/ScheduleEditor";
import {
  scheduleFromTrigger,
  scheduleLabel,
  scheduleValid,
  triggerSpecFromSchedule,
  type Schedule
} from "@/domain/automation/triggerSchedule";
import { MenuHeading } from "@/components/ui/MenuItem";
import { serverConfigRemote, serverModelsRemote } from "@/stores/server-lists";
import { pickModelName } from "@/components/domain/modelPickerOptions";
import { isMentionableChat } from "@/domain/chat/sessionPresentation";

type Dismiss = (reason: "approve" | "reject", run: () => void | Promise<void>) => void;

const ROWS = Object.keys(AUTOMATION_CARD_ROWS) as ReadonlyArray<AutomationCardRow>;
const OFFERED_CHATS = 4;

export function AutomationApprovalCard({
  approval,
  automation,
  live,
  onDismissWith
}: {
  approval: ApprovalState;
  automation: { readonly fields: ReadonlyArray<string>; readonly requested: CallArguments };
  live: boolean;
  onDismissWith: Dismiss;
}): React.JSX.Element {
  const { toolId, presentation } = approval;
  const { requested, fields } = automation;
  const [current, setCurrentState] = useState<CallArguments>(() => {
    const saved = getApprovalEditsDraft(toolId);
    return saved === undefined ? requested : { ...requested, ...saved };
  });
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const sessions = useStore((state) => state.sessions);
  const spaces = useStore((state) => state.spaces.recordsById);
  const currentSessionId = useStore((state) => state.currentSessionId);
  const catalog = serverModelsRemote.useValue();
  const config = serverConfigRemote.useValue();
  const ownerSession = sessionById(sessions, approval.sessionId ?? currentSessionId);
  const chatName = ownerSession === undefined ? null : nameText(ownerSession.name);
  const tab = live ? 0 : -1;
  const now = useTimeTicker(60_000);

  const setCurrent = (next: CallArguments) => {
    setCurrentState(next);
    setApprovalEditsDraft(
      toolId,
      ROWS.some((row) => rowEdited(row, requested, next)) ? editablePatch(fields, next) : undefined
    );
  };
  const edited = (row: AutomationCardRow) => rowEdited(row, requested, current);
  const changes = ROWS.filter(edited).length;
  const reset = (row: AutomationCardRow) => setCurrent(resetRow(row, requested, current));
  const field = (label: string) => presentation?.fields.find((f) => f.label === label)?.value;

  const create = (standing: StandingGrant) =>
    onDismissWith("approve", () =>
      changes === 0
        ? respondToApproval(toolId, true, "", standing, approval.runId)
        : respondToApprovalWithEdits(toolId, editablePatch(fields, current), approval.runId, {
            standing
          })
    );
  const name = typeof current["name"] === "string" ? current["name"] : "";
  const prompt = typeof current["prompt"] === "string" ? current["prompt"] : "";
  const destination = destinationOf(current);
  const requestedDestination = destinationOf(requested);
  const lead = eventLead(current);
  const triggers = cardTriggers(current);
  const firstRun = cardFirstRun(current, { afterMs: now, zone: DateTime.zoneMakeLocal() });
  const history = current["history"] === "chat" ? "reads the chat" : "starts fresh each run";
  const model = typeof current["model"] === "string" ? current["model"] : null;
  const requestedModel = typeof requested["model"] === "string" ? requested["model"] : null;

  const here = approval.sessionId ?? null;
  const others = sessions
    .filter((s) => s.session_id !== here && isMentionableChat(s))
    .slice(0, OFFERED_CHATS);
  const destRows = [
    ...(requestedDestination.kind === "chat" &&
    !others.some((s) => s.public_ref === requestedDestination.ref)
      ? [{ ref: requestedDestination.ref, name: requestedDestination.ref, space: undefined }]
      : []),
    ...others.map((s) => {
      const sid = spaceIdOf(s.space);
      return {
        ref: s.public_ref ?? "",
        name: nameText(s.name) ?? "Untitled chat",
        space: sid === null ? undefined : spaces[sid]?.name
      };
    })
  ];
  const destinationEntries: MenuEntry[] = [
    { id: "dest-head", type: "heading", label: "Where each run’s report goes" },
    {
      id: "current",
      label: chatName ? `This chat, ${chatName}` : "This chat",
      hint: "Reports here; shares this chat’s action mode",
      checked: destination.kind === "current",
      run: () => setCurrent(withDestination(current, { kind: "current" }))
    },
    {
      id: "own",
      label: "Its own chat",
      hint: "A chat of its own under Automations",
      checked: destination.kind === "own",
      run: () => setCurrent(withDestination(current, { kind: "own" }))
    },
    ...destRows.map((row) => ({
      id: `chat:${row.ref}`,
      label: row.name,
      suffix: row.space,
      hint: "Reports there; shares that chat’s action mode",
      checked: destination.kind === "chat" && destination.ref === row.ref,
      run: () => setCurrent(withDestination(current, { kind: "chat", ref: row.ref }))
    }))
  ];

  const background = config?.models.roles.background.modelId ?? null;
  const thisChat =
    (ownerSession === undefined ? null : modelIdOf(ownerSession.chat_model)) ??
    config?.models.chat.modelId ??
    null;
  const modelChoices = [...new Set([thisChat, requestedModel].filter((m) => m !== null))];
  const backgroundLabel = background
    ? `${pickModelName(background, catalog)}, Background`
    : "Background model";
  const modelEntries: MenuEntry[] = [
    { id: "model-head", type: "heading", label: "Model for its runs" },
    {
      id: "background",
      label: backgroundLabel,
      hint: "The Background role’s model",
      checked: model === null,
      run: () => setCurrent(withModel(current, null))
    },
    ...modelChoices.map((choice) => ({
      id: choice,
      label: pickModelName(choice, catalog),
      hint: choice === thisChat ? "This chat’s model" : "The model Arden proposed",
      checked: model === choice,
      run: () => setCurrent(withModel(current, choice))
    }))
  ];

  const whenEntries: MenuEntry[] = [];
  if (lead !== undefined) {
    whenEntries.push(
      { id: "lead-head", type: "heading", label: "Calendar event coming up" },
      ...[...new Set([...LEAD_CHOICES, lead])]
        .sort((x, y) => x - y)
        .map((minutes) => ({
          id: String(minutes),
          label: eventLeadWords(minutes),
          checked: minutes === lead,
          run: () => setCurrent(withLead(current, minutes))
        }))
    );
  } else if (triggers !== undefined) {
    whenEntries.push({
      id: "when-editor",
      type: "field",
      node: (
        <WhenEditor
          triggers={triggers}
          onChange={(next) => setCurrent(withTriggers(current, next))}
        />
      )
    });
  }

  let destLabel: string;
  if (destination.kind === "current") destLabel = `This chat${chatName ? `, ${chatName}` : ""}`;
  else if (destination.kind === "own") destLabel = "Its own chat";
  else {
    const target = sessionByRef(sessions, destination.ref);
    destLabel = (target === undefined ? null : nameText(target.name)) ?? destination.ref;
  }

  let modelValue: ReactNode;
  if (model === null && field("Model")?.startsWith("The chat") === true)
    modelValue = field("Model");
  else if (model !== null) modelValue = pickModelName(model, catalog);
  else modelValue = backgroundLabel;

  return (
    <ApprovalFrame
      head={
        <ApprovalHeading source={presentation?.title ?? "Create an automation?"}>
          <div className="approval-edit__name">
            <EditableTitle
              kind="card"
              label="Name"
              value={name}
              tabIndex={tab}
              onChange={(next) => setCurrent({ ...current, name: next })}
              onCommit={() => {
                if (name.trim() === "") reset("name");
              }}
            />
            <EditedMark shown={edited("name")} onReset={() => reset("name")} tab={tab} />
          </div>
        </ApprovalHeading>
      }
    >
      <ApprovalDecisionRow
        approval={approval}
        disabled={!live}
        shortcut={shortcutCaps("approveRequest")}
        context={
          <ApprovalSections kind="automation">
            {field("About") && (
              <p className="mt-1 mb-0 max-w-[60ch] [font:var(--type-chat-detail)] text-ink-soft [text-wrap:pretty]">
                {field("About")}
              </p>
            )}
            <ApprovalFacts>
              <FactList kind="chips">
                <FactRow
                  label="When"
                  edited={edited("when")}
                  onReset={() => reset("when")}
                  tab={tab}
                  locked={lead === undefined && triggers === undefined}
                  value={whenValue(lead, triggers, field("When"))}
                  menuLabel="When it runs"
                  entries={whenEntries}
                />
                {firstRun !== undefined && (
                  <FactRow
                    label="First run"
                    value={firstRunWords(firstRun, now)}
                    tab={tab}
                    locked
                  />
                )}
                <FactRow
                  label="Reports to"
                  edited={edited("reports")}
                  onReset={() => reset("reports")}
                  tab={tab}
                  value={
                    <>
                      {destLabel}
                      <span className="text-muted ml-1.5">{history}</span>
                    </>
                  }
                  menuLabel="Where its reports go"
                  entries={destinationEntries}
                />
                {field("Reads") && (
                  <FactRow label="Reads" value={field("Reads")} tab={tab} locked />
                )}
                {field("Won’t") && (
                  <FactRow label="Won’t" value={field("Won’t")} tab={tab} locked />
                )}
                <FactRow
                  label="Action mode"
                  edited={edited("mode")}
                  onReset={() => reset("mode")}
                  tab={tab}
                  locked={destination.kind !== "own"}
                  lockHint="set in its own chat"
                  value={modeValue(current, destination, requested, field("Action mode"))}
                  menuLabel="Action mode"
                  entries={[
                    { id: "mode-head", type: "heading", label: "What its runs may do without you" },
                    ...APPROVAL_MODES.map((mode) => ({
                      id: mode.key,
                      label: mode.label,
                      hint: mode.detail,
                      checked: mode.key === currentMode(current),
                      run: () => setCurrent(withMode(current, mode.key))
                    }))
                  ]}
                />
                <FactRow
                  label="Model"
                  edited={edited("model")}
                  onReset={() => reset("model")}
                  tab={tab}
                  value={modelValue}
                  menuLabel="Model for its runs"
                  entries={modelEntries}
                />
              </FactList>
            </ApprovalFacts>
            <Disclosure
              label={instructionsOpen ? "Instructions" : "Full instructions"}
              meta={countOf(prompt.length, "character")}
              open={instructionsOpen}
              onOpenChange={setInstructionsOpen}
              tabIndex={tab}
              end={
                edited("prompt")
                  ? {
                      kind: "value",
                      node: <EditedMark shown onReset={() => reset("prompt")} tab={tab} />
                    }
                  : undefined
              }
              lazy
            >
              <div className="approval-instructions-field">
                <Textarea
                  className="approval-edit__instructions"
                  aria-label="Instructions"
                  spellCheck={false}
                  tabIndex={tab}
                  value={prompt}
                  onChange={(event) => setCurrent({ ...current, prompt: event.target.value })}
                  onBlur={() => {
                    if (prompt.trim() === "") reset("prompt");
                  }}
                />
              </div>
            </Disclosure>
          </ApprovalSections>
        }
        onDecision={(decision) => {
          if (decision !== APPROVAL_DECISION.reject) create(standingGrantOf(decision));
          else
            onDismissWith("reject", () =>
              respondToApproval(toolId, false, "", "none", approval.runId)
            );
        }}
      />
    </ApprovalFrame>
  );
}

function FactRow({
  label,
  value,
  edited = false,
  onReset,
  locked = false,
  lockHint,
  tab,
  menuLabel,
  entries
}: {
  label: string;
  value: ReactNode;
  edited?: boolean;
  onReset?: () => void;
  locked?: boolean;
  lockHint?: string;
  tab: number;
  menuLabel?: string;
  entries?: readonly MenuEntry[];
}) {
  const [at, setAt] = useState<MenuAt | null>(null);
  const open = at !== null;
  const menu = !locked && entries !== undefined;
  return (
    <Fact label={label} kind="chips">
      <FactValue>
        {menu ? (
          <Button
            variant="ghost"
            size="xs"
            active={open}
            trailingIcon={<ChevronDown size={ICON.XS} aria-hidden data-reveal />}
            data-reveal-scope
            aria-haspopup="menu"
            aria-expanded={open}
            tabIndex={tab}
            onClick={(event) => setAt(open ? null : menuUnder(event, "start"))}
          >
            {edited && <StatusMark kind="dot" tone="ink" label="edited" />}
            <span className="min-w-0 truncate [&_b]:font-medium [&_b]:text-ink">{value}</span>
          </Button>
        ) : (
          <span className="min-w-0 truncate [&_b]:font-medium [&_b]:text-ink" data-locked="">
            {value}
          </span>
        )}
      </FactValue>
      {menu && (
        <ContextMenu
          state={at}
          onClose={() => setAt(null)}
          ariaLabel={menuLabel ?? label}
          entries={entries}
        />
      )}
      <span className="inline-flex items-center gap-1.5 pr-1 [font:var(--type-meta)] text-muted whitespace-nowrap">
        {edited && onReset ? (
          <EditedMark shown onReset={onReset} tab={tab} />
        ) : (
          locked && lockHint !== undefined && <span>{lockHint}</span>
        )}
      </span>
    </Fact>
  );
}

function currentMode(args: CallArguments): ChatApprovalMode {
  const mode = args["approval_mode"];
  return APPROVAL_MODES.find((entry) => entry.key === mode)?.key ?? "safe";
}

function EditedMark({ shown, onReset, tab }: { shown: boolean; onReset: () => void; tab: number }) {
  if (!shown) return null;
  return (
    <span className="inline-flex items-center gap-1.5 pr-1 [font:var(--type-meta)] text-muted whitespace-nowrap">
      edited.{" "}
      <BareButton
        tabIndex={tab}
        onClick={onReset}
        className="p-0 [font:inherit] font-medium text-muted hover:text-ink hover:underline hover:underline-offset-[3px]"
      >
        Reset
      </BareButton>
    </span>
  );
}

function modeValue(
  current: CallArguments,
  destination: Destination,
  requested: CallArguments,
  stated: string | undefined
): ReactNode {
  if (destination.kind === "own") return approvalModeOf(currentMode(current)).label;
  if (
    JSON.stringify(destinationOf(requested)) === JSON.stringify(destination) &&
    stated !== undefined
  ) {
    const [head, ...rest] = stated.split(/ · |, /);
    return (
      <>
        {head}
        {rest.length > 0 && <span className="text-muted ml-1.5">{rest.join(", ")}</span>}
      </>
    );
  }
  return destination.kind === "current" ? "Same as this chat" : "Same as that chat";
}

function whenValue(
  lead: number | undefined,
  triggers: ReadonlyArray<AutomationTriggerSpec> | undefined,
  stated: string | undefined
): ReactNode {
  if (lead !== undefined) return <b>{eventLeadWords(lead)}</b>;
  if (triggers === undefined) return stated;
  return <b>{triggers.map((t) => scheduleLabel(scheduleFromTrigger(t))).join(" or ")}</b>;
}

function triggerName(row: Schedule): string {
  switch (row.kind) {
    case "at":
    case "every":
      return "Schedule";
    case "idle":
      return AUTOMATION_ACTIVITY_TRIGGERS.idle.name;
    case "count":
      return AUTOMATION_ACTIVITY_TRIGGERS.count.name;
    case "event":
      return AUTOMATION_EVENTS[row.event].name;
  }
}

function WhenEditor({
  triggers,
  onChange
}: {
  triggers: ReadonlyArray<AutomationTriggerSpec>;
  onChange: (triggers: ReadonlyArray<AutomationTriggerSpec>) => void;
}) {
  const [rows, setRows] = useState(() => triggers.map((trigger) => scheduleFromTrigger(trigger)));
  const setRow = (index: number, next: Schedule) => {
    const nextRows = rows.map((row, i) => (i === index ? { ...next, otherTriggers: [] } : row));
    setRows(nextRows);
    if (!nextRows.every(scheduleValid)) return;
    const nextTriggers = nextRows.map(triggerSpecFromSchedule);
    if (
      nextTriggers.every(
        (trigger) => trigger.type !== "time" || decodeTimeTrigger(trigger.schedule) !== undefined
      )
    )
      onChange(nextTriggers);
  };
  return (
    <div className="w-80 grid gap-2">
      {rows.map((row, index) => (
        <section key={index} className="px-[var(--menu-row-inset)] pb-2">
          <div className="[--menu-row-inset:0px]">
            <MenuHeading>{rows.length === 1 ? "When it runs" : triggerName(row)}</MenuHeading>
            <ScheduleEditor schedule={row} onChange={(next) => setRow(index, next)} />
          </div>
        </section>
      ))}
    </div>
  );
}
