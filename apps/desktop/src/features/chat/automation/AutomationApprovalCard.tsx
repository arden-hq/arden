import { sessionById, sessionByRef } from "@/stores/session-sets";
import { standingGrantOf, type StandingGrant } from "@/domain/approval/approvalDecision";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Textarea";
import { Fact, FactList, FactValue } from "@/components/ui/FactList";
import { useState, type ReactNode } from "react";
import { EditableTitle } from "@/components/layout/EditableTitle";
import { shortcutCaps } from "@/lib/shell/shortcuts";
import { serverConfigRemote, serverModelsRemote } from "@/stores/server-lists";
import { DateTime } from "effect";
import {
  AUTOMATION_ACTIVITY_TRIGGERS,
  AUTOMATION_EVENTS,
  decodeTimeTrigger,
  eventLeadWords,
  type AutomationTriggerInput
} from "@arden-hq/protocol/automations";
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
import { ScheduleEditor } from "@/components/domain/ScheduleEditor";
import {
  scheduleFromTrigger,
  scheduleLabel,
  scheduleValid,
  triggerFromSchedule,
  type Schedule
} from "@/domain/automation/triggerSchedule";
import { respondToApproval, respondToApprovalWithEdits } from "@/actions/approvals";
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
  type AutomationApproval,
  type AutomationCardRow,
  type Destination
} from "@/domain/approval/automationApproval";
import { pickModelName } from "@/components/domain/modelPickerOptions";
import { isMentionableChat } from "@/domain/chat/sessionPresentation";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { MenuHeading } from "@/components/ui/MenuItem";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import type { MenuEntry } from "@/lib/menu/model";
import { ICON } from "@/lib/theme/icons";
import { StatusMark } from "@/components/ui/StatusMark";
import { countOf } from "@arden-hq/std/count";

const OFFERED_CHATS = 4;

type Dismiss = (reason: "approve" | "reject", run: () => void | Promise<void>) => void;

export function AutomationApprovalCard({
  approval,
  automation,
  live,
  onDismissWith
}: {
  approval: ApprovalState;
  automation: AutomationApproval;
  live: boolean;
  onDismissWith: Dismiss;
}) {
  const { toolId, presentation } = approval;
  const { requested, fields } = automation;
  const [current, setCurrentState] = useState<CallArguments>(() => {
    const saved = getApprovalEditsDraft(toolId);
    return saved === undefined ? requested : { ...requested, ...saved };
  });
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const chatName = useStore((state) => {
    const id = approval.sessionId ?? state.currentSessionId;
    return sessionById(state.sessions, id)?.name ?? null;
  });
  const tab = live ? 0 : -1;
  const now = useTimeTicker(60_000);

  const setCurrent = (next: CallArguments) => {
    setCurrentState(next);
    const edited = ROWS.some((row) => rowEdited(row, requested, next));
    setApprovalEditsDraft(toolId, edited ? editablePatch(fields, next) : undefined);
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
  const lead = eventLead(current);
  const triggers = cardTriggers(current);
  const firstRun = cardFirstRun(current, { afterMs: now, zone: DateTime.zoneMakeLocal() });
  const history = current["history"] === "chat" ? "reads the chat" : "starts fresh each run";
  const model = typeof current["model"] === "string" ? current["model"] : null;

  const destinationEntries = useDestinationEntries({
    current: destination,
    requested: destinationOf(requested),
    chatName,
    sessionId: approval.sessionId,
    onPick: (next) => setCurrent(withDestination(current, next))
  });
  const modelEntries = useModelEntries({
    current: model,
    requested: typeof requested["model"] === "string" ? requested["model"] : null,
    sessionId: approval.sessionId,
    onPick: (next) => setCurrent(withModel(current, next))
  });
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
            {field("About") && <p className="approval-edit__about">{field("About")}</p>}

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
                      <DestinationName destination={destination} chatName={chatName} />
                      <span className="approval-edit__muted ml-1.5">{history}</span>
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
                  value={
                    model === null && field("Model")?.startsWith("The chat") === true ? (
                      field("Model")
                    ) : (
                      <ModelName model={model} />
                    )
                  }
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
          if (decision !== "reject") create(standingGrantOf(decision));
          else
            onDismissWith("reject", () =>
              respondToApproval(toolId, false, "", "none", approval.runId)
            );
        }}
      />
    </ApprovalFrame>
  );
}

const ROWS = Object.keys(AUTOMATION_CARD_ROWS) as ReadonlyArray<AutomationCardRow>;

function whenValue(
  lead: number | undefined,
  triggers: ReadonlyArray<AutomationTriggerInput> | undefined,
  stated: string | undefined
): ReactNode {
  if (lead !== undefined) return <b>{eventLeadWords(lead)}</b>;
  if (triggers === undefined) return stated;
  return (
    <b>{triggers.map((trigger) => scheduleLabel(scheduleFromTrigger(trigger))).join(" or ")}</b>
  );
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
  triggers: ReadonlyArray<AutomationTriggerInput>;
  onChange: (triggers: ReadonlyArray<AutomationTriggerInput>) => void;
}) {
  const [rows, setRows] = useState(() => triggers.map((trigger) => scheduleFromTrigger(trigger)));
  const setRow = (index: number, next: Schedule) => {
    const nextRows = rows.map((row, i) => (i === index ? { ...next, otherTriggers: [] } : row));
    setRows(nextRows);
    if (!nextRows.every(scheduleValid)) return;
    const nextTriggers = nextRows.map(triggerFromSchedule);
    if (nextTriggers.every(keptByServer)) onChange(nextTriggers);
  };
  return (
    <div className="approval-edit__when">
      {rows.map((row, index) => (
        <section key={index} className="approval-edit__when-trigger">
          <MenuHeading>{rows.length === 1 ? "When it runs" : triggerName(row)}</MenuHeading>
          <ScheduleEditor schedule={row} onChange={(next) => setRow(index, next)} />
        </section>
      ))}
    </div>
  );
}

function keptByServer(trigger: AutomationTriggerInput): boolean {
  return trigger.type !== "time" || decodeTimeTrigger(trigger) !== undefined;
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
            <span className="approval-edit__text">{value}</span>
          </Button>
        ) : (
          <span className="approval-edit__text" data-locked="">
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
      <span className="approval-edit__lane">
        {edited && onReset ? (
          <EditedMark shown onReset={onReset} tab={tab} />
        ) : (
          locked && lockHint !== undefined && <span>{lockHint}</span>
        )}
      </span>
    </Fact>
  );
}

function EditedMark({ shown, onReset, tab }: { shown: boolean; onReset: () => void; tab: number }) {
  if (!shown) return null;
  return (
    <span className="approval-edit__edited">
      edited.{" "}
      <button type="button" tabIndex={tab} onClick={onReset}>
        Reset
      </button>
    </span>
  );
}

function DestinationName({
  destination,
  chatName
}: {
  destination: Destination;
  chatName: string | null;
}) {
  const named = useStore((state) =>
    destination.kind === "chat"
      ? (sessionByRef(state.sessions, destination.ref)?.name ?? destination.ref)
      : null
  );
  switch (destination.kind) {
    case "current":
      return <>This chat{chatName ? `, ${chatName}` : ""}</>;
    case "own":
      return <>Its own chat</>;
    case "chat":
      return <>{named}</>;
  }
}

function useDestinationEntries({
  current,
  requested,
  chatName,
  sessionId,
  onPick
}: {
  current: Destination;
  requested: Destination;
  chatName: string | null;
  sessionId: string | undefined;
  onPick: (destination: Destination) => void;
}): MenuEntry[] {
  const sessions = useStore((state) => state.sessions);
  const spaces = useStore((state) => state.spaces.recordsById);
  const here = sessionId ?? null;
  const others = sessions
    .filter((session) => session.session_id !== here && isMentionableChat(session))
    .slice(0, OFFERED_CHATS);
  const offered =
    requested.kind === "chat" && !others.some((session) => session.public_ref === requested.ref)
      ? [{ ref: requested.ref, name: requested.ref, space: undefined }]
      : [];
  const rows = [
    ...offered,
    ...others.map((session) => ({
      ref: session.public_ref ?? "",
      name: session.name ?? "Untitled chat",
      space: session.space_id ? spaces[session.space_id]?.name : undefined
    }))
  ];
  return [
    { id: "dest-head", type: "heading", label: "Where each run’s report goes" },
    {
      id: "current",
      label: chatName ? `This chat, ${chatName}` : "This chat",
      hint: "Reports here; shares this chat’s action mode",
      checked: current.kind === "current",
      run: () => onPick({ kind: "current" })
    },
    {
      id: "own",
      label: "Its own chat",
      hint: "A chat of its own under Automations",
      checked: current.kind === "own",
      run: () => onPick({ kind: "own" })
    },
    ...rows.map((row) => ({
      id: `chat:${row.ref}`,
      label: row.name,
      suffix: row.space,
      hint: "Reports there; shares that chat’s action mode",
      checked: current.kind === "chat" && current.ref === row.ref,
      run: () => onPick({ kind: "chat", ref: row.ref })
    }))
  ];
}

function useModelEntries({
  current,
  requested,
  sessionId,
  onPick
}: {
  current: string | null;
  requested: string | null;
  sessionId: string | undefined;
  onPick: (model: string | null) => void;
}): MenuEntry[] {
  const catalog = serverModelsRemote.useValue();
  const config = serverConfigRemote.useValue();
  const chatModel = useStore(
    (state) => sessionById(state.sessions, sessionId ?? state.currentSessionId)?.chat_model ?? null
  );
  const background = config?.models.roles.background.modelId ?? null;
  const thisChat = chatModel ?? config?.models.chat.modelId ?? null;
  const choices = [...new Set([thisChat, requested].filter((model) => model !== null))];
  return [
    { id: "model-head", type: "heading", label: "Model for its runs" },
    {
      id: "background",
      label: background ? `${pickModelName(background, catalog)}, Background` : "Background model",
      hint: "The Background role’s model",
      checked: current === null,
      run: () => onPick(null)
    },
    ...choices.map((model) => ({
      id: model,
      label: pickModelName(model, catalog),
      hint: model === thisChat ? "This chat’s model" : "The model Arden proposed",
      checked: current === model,
      run: () => onPick(model)
    }))
  ];
}

function ModelName({ model }: { model: string | null }) {
  const catalog = serverModelsRemote.useValue();
  const background = serverConfigRemote.useValue()?.models.roles.background.modelId;
  if (model !== null) return <>{pickModelName(model, catalog)}</>;
  return (
    <>{background ? `${pickModelName(background, catalog)}, Background` : "Background model"}</>
  );
}

function currentMode(args: CallArguments): ChatApprovalMode {
  const mode = args["approval_mode"];
  return APPROVAL_MODES.find((entry) => entry.key === mode)?.key ?? "safe";
}

function modeValue(
  current: CallArguments,
  destination: Destination,
  requested: CallArguments,
  stated: string | undefined
): ReactNode {
  if (destination.kind === "own") return approvalModeOf(currentMode(current)).label;
  const unmoved = JSON.stringify(destinationOf(requested)) === JSON.stringify(destination);
  if (unmoved && stated !== undefined) return <MutedTail text={stated} />;
  return destination.kind === "current" ? "Same as this chat" : "Same as that chat";
}

function MutedTail({ text }: { text: string }) {
  const [head, ...rest] = text.split(/ · |, /);
  return (
    <>
      {head}
      {rest.length > 0 && <span className="approval-edit__muted ml-1.5">{rest.join(", ")}</span>}
    </>
  );
}
