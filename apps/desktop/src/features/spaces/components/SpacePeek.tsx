import { createContext, useContext, useMemo, useRef, useState } from "react";
import {
  SPACE_CHANGE,
  SPACE_EXPECTED,
  SPACE_INSTRUCTIONS,
  SPACE_INSTRUCTIONS_INPUT,
  type SpaceDetail,
  type SpaceInstructions as SpaceInstructionsState
} from "@arden-hq/protocol/spaces";
import { navigateNewChat } from "@/actions/navigation";
import { generateSpaceInstructions, updateSpaceSettings } from "@/actions/spaces/detail";
import { performSpaceAction, runSpaceAction } from "@/actions/spaces/effects";
import { fetchSpaceDetail } from "@/actions/spaces/records";
import { listSpaceRules } from "@/api/permissions";
import { AddRule } from "@/components/domain/rules/AddRule";
import {
  PermissionRuleRow,
  type RuleRowChassis
} from "@/components/domain/rules/PermissionRuleRow";
import { RULE_DECISIONS, rulesDeciding, ruleState } from "@/components/domain/rules/ruleGroups";
import { useRuleList } from "@/components/domain/rules/useRuleList";
import { SpaceStateMark } from "@/components/domain/space-mark/SpaceName";
import { ArrowLeft, Plus, ShieldCheck, X } from "@/components/icons";
import { Stack, SurfaceBody, SurfaceHead } from "@/components/layout/Layout";
import { SpaceEditorialHeader, SpaceListCard } from "@/components/layout/SpacePeekLayout";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { InlineError } from "@/components/ui/InlineError";
import { ListRow } from "@/components/ui/ListRow";
import { NestedViews } from "@/components/ui/NestedViews";
import { NoteTextarea } from "@/components/ui/NoteField";
import { PeekSurface } from "@/components/workspace/PeekSurface";
import { useRetainedPeek } from "@/components/workspace/useRetainedPeek";
import { spaceActionTarget, spaceActionsOffered } from "@/domain/space/spaceActions";
import { useDefaultApprovalMode } from "@/hooks/useDefaultApprovalMode";
import { useMutationState } from "@/hooks/useMutationState";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useMirror } from "@/lib/react/useMirror";
import { ICON } from "@/lib/theme/icons";
import { getState, useStore } from "@/stores";
import { useSessionPageOnOpen } from "@/stores/session-pages";
import { selectSpaceKind, selectSpaceWritable } from "@/stores/session-space";
import { closeSpacePanel, useSpacePanelStore } from "@/stores/space-panel";
import { useTaskPage, useTaskStore } from "@/stores/tasks";
import { useSpaceAutomations } from "@/features/spaces/hooks/useSpaceAutomations";
import { SpaceProactivitySetting } from "./SpaceProactivitySetting";
import { useSpacePanelPlaceMoved } from "@/features/spaces/hooks/useSpacePanelPlaceMoved";
import { SpaceAllChats, SpaceChatsSection } from "./SpacePeekChats";
import { SpaceAutomationsSection, SpaceTasksSection } from "./SpacePeekWork";
import { SpaceLoadState } from "./SpaceRoom";

const CHATS_PREVIEW_CAP = 5;
const CHATS_PREVIEW_WITH_AUTOMATIONS = 4;

const SpaceMutationContext = createContext(true);
const useSpaceMutable = (): boolean => useContext(SpaceMutationContext);
const useSpaceRules = (spaceKey: string) =>
  useRuleList(`space-rules:${spaceKey}`, () => listSpaceRules(spaceKey));

export function SpacePanelHost(): React.JSX.Element | null {
  const spaceKey = useSpacePanelStore((state) => state.spaceKey);
  const placeMoved = useSpacePanelPlaceMoved(spaceKey !== null);
  const { shown: shownKey, onExited } = useRetainedPeek(spaceKey);
  useMirror(placeMoved, (stale) => {
    if (stale) closeSpacePanel();
  });
  useAsyncWork(() => (spaceKey === null ? undefined : fetchSpaceDetail(spaceKey)), [spaceKey]);
  const taskPeekOpen = useTaskStore((state) => state.peekId !== null);
  useMirror(taskPeekOpen, (peeking) => {
    if (peeking) closeSpacePanel();
  });
  const name = useStore((s) =>
    shownKey === null ? undefined : s.spaces.recordsById[shownKey]?.name
  );
  if (shownKey === null) return null;
  return (
    <SpacePeek
      key={shownKey}
      spaceKey={shownKey}
      name={name ?? "Space"}
      open={spaceKey !== null && !placeMoved}
      onClose={closeSpacePanel}
      onExited={onExited}
    />
  );
}

function SpacePeek({
  spaceKey,
  name,
  open,
  onClose,
  onExited
}: {
  spaceKey: string;
  name: string;
  open: boolean;
  onClose: () => void;
  onExited: () => void;
}) {
  useSessionPageOnOpen(`space:${spaceKey}`, open);
  const detail = useStore((s) => s.spaces.detailByKey[spaceKey]);
  const failed = useStore(
    (s) => (s.spaces.detailPhaseByKey[spaceKey] ?? "idle") === LOAD_PHASE.error
  );
  const mutable = useStore((s) => selectSpaceWritable(s, spaceKey));
  const [allChatsOpen, setAllChatsOpen] = useState(false);
  const shownTitle = detail?.title ?? name;
  const RulesHead = useMemo(
    () =>
      function RulesHead({ back }: { readonly back: () => void }) {
        return (
          <SurfaceHead
            back={
              <Button iconOnly data-nested-back="" aria-label="Back" title="Back" onClick={back}>
                <ArrowLeft size={ICON.SM} aria-hidden />
              </Button>
            }
            title="Space rules"
            onClose={onClose}
            closeLabel="Close Space panel"
          />
        );
      },
    [onClose]
  );
  const ChatsHead = useMemo(
    () =>
      function ChatsHead({ back }: { readonly back: () => void }) {
        return (
          <SurfaceHead
            back={
              <Button iconOnly data-nested-back="" aria-label="Back" title="Back" onClick={back}>
                <ArrowLeft size={ICON.SM} aria-hidden />
              </Button>
            }
            title="Chats"
            actions={
              mutable && (
                <Button
                  size="sm"
                  variant="ghost"
                  textRole="add"
                  leadingIcon={<Plus size={ICON.XS} aria-hidden />}
                  onClick={() => {
                    onClose();
                    void navigateNewChat(spaceKey);
                  }}
                >
                  New chat
                </Button>
              )
            }
            onClose={onClose}
            closeLabel="Close Space panel"
          />
        );
      },
    [mutable, onClose, spaceKey]
  );
  return (
    <PeekSurface
      open={open}
      onClose={onClose}
      onExited={onExited}
      focusOnOpen
      ariaLabel={`${shownTitle} Space`}
      className="space-peek work-ticket absolute"
    >
      <SpaceMutationContext value={mutable}>
        <NestedViews
          kind="peek"
          onDepthChange={(depth) => {
            if (depth === 0) setAllChatsOpen(false);
          }}
          views={[
            {
              id: "rules",
              title: "Space rules",
              kind: "peek",
              Head: RulesHead,
              render: () => <SpaceRules key={spaceKey} spaceKey={spaceKey} />
            },
            {
              id: "chats",
              title: "Chats",
              kind: "peek",
              Head: ChatsHead,
              render: () =>
                detail && allChatsOpen ? (
                  <SpaceAllChats
                    key={detail.key}
                    detail={detail}
                    mutable={mutable}
                    onClose={onClose}
                  />
                ) : null
            }
          ]}
        >
          {(openView) => (
            <SurfaceBody kind="peek">
              <Stack gap="md">
                <SpaceEditorialHead
                  spaceKey={spaceKey}
                  detail={detail}
                  title={shownTitle}
                  onClose={onClose}
                  onOpenRules={() => openView("rules")}
                />
                {detail ? (
                  <SpaceSheetSections
                    detail={detail}
                    mutable={mutable}
                    onClose={onClose}
                    onOpenAllChats={() => {
                      setAllChatsOpen(true);
                      openView("chats");
                    }}
                  />
                ) : (
                  <SpaceLoadState spaceKey={spaceKey} failed={failed} frame="inline" />
                )}
              </Stack>
            </SurfaceBody>
          )}
        </NestedViews>
      </SpaceMutationContext>
    </PeekSurface>
  );
}

function SpaceSheetSections({
  detail,
  mutable,
  onClose,
  onOpenAllChats
}: {
  detail: SpaceDetail;
  mutable: boolean;
  onClose: () => void;
  onOpenAllChats: () => void;
}) {
  const { page, phase, retry } = useTaskPage({ spaceId: detail.key });
  const automations = useSpaceAutomations(detail);
  const hasTasks = page
    ? page.items.length > 0
    : phase !== LOAD_PHASE.error && detail.counts.tasks > 0;
  return (
    <>
      <SpaceTasksSection
        key={`tasks:${detail.key}`}
        detail={detail}
        page={page}
        phase={phase}
        retry={retry}
        mutable={mutable}
        onClose={onClose}
      />
      <SpaceAutomationsSection
        key={`automations:${detail.key}`}
        rows={automations}
        hasTasks={hasTasks}
        onClose={onClose}
      />
      <SpaceChatsSection
        detail={detail}
        mutable={mutable}
        divider={automations.length > 0 || !hasTasks}
        previewCap={automations.length > 0 ? CHATS_PREVIEW_WITH_AUTOMATIONS : CHATS_PREVIEW_CAP}
        onClose={onClose}
        onOpenAllChats={onOpenAllChats}
      />
      <SpaceProactivitySetting
        key={`proactivity:${detail.key}`}
        detail={detail}
        mutable={mutable}
      />
    </>
  );
}

function SpaceEditorialHead({
  spaceKey,
  detail,
  title,
  onClose,
  onOpenRules
}: {
  spaceKey: string;
  detail: SpaceDetail | undefined;
  title: string;
  onClose: () => void;
  onOpenRules: () => void;
}) {
  const mutable = useSpaceMutable();
  const kind = useStore((s) => selectSpaceKind(s, spaceKey));
  const space = useStore((state) => state.spaces.recordsById[spaceKey]);
  const stored = instructionsText(space?.instructions);
  const generated = space?.instructions.kind === SPACE_INSTRUCTIONS.generated;
  const [draft, setDraft] = useState(stored);
  const [seen, setSeen] = useState(stored);
  const mutation = useMutationState<"save" | "write">();
  const { busy, error, fail } = mutation;
  const writing = mutation.isBusy("write");
  const saving = useRef(false);
  const queuedSave = useRef<string | undefined>(undefined);

  if (seen !== stored) {
    setSeen(stored);
    if (draft === seen) setDraft(stored);
  }

  const target = useMemo(
    () => (detail ? spaceActionTarget(detail, kind) : undefined),
    [detail, kind]
  );
  const memory = useMemo(
    () =>
      target
        ? spaceActionsOffered({
            space: target,
            reach: "aimed",
            mutable,
            panels: [],
            atSpaceHome: true
          }).find((action) => action.id === "open-memory")
        : undefined,
    [target, mutable]
  );
  const rules = useSpaceRules(spaceKey);
  const rulesCount =
    rules.rules !== undefined && rules.rules.length > 0 ? rules.rules.length : undefined;

  const save = async () => {
    if (!mutable || writing) return;
    queuedSave.current = draft.trim();
    if (saving.current) return;
    saving.current = true;
    await mutation
      .runAs("save", () => drainQueuedSaves(queuedSave, spaceKey, fail))
      .finally(() => {
        saving.current = false;
      });
  };
  const write = async () => {
    if (!mutable || busy) return;
    await mutation.runAs(
      "write",
      async () => {
        await generateSpaceInstructions(spaceKey);
      },
      (cause) =>
        `Couldn’t write the instructions. ${reportActionFailure("write the instructions", cause)}`
    );
  };

  const showBrief =
    detail !== undefined && space !== undefined && (mutable || stored.trim().length > 0);
  const offered =
    detail !== undefined && space !== undefined && (generated || !stored.trim()) && mutable;
  const draftedNote =
    generated && stored.trim()
      ? "Arden drafted these from your Memory. Adjust anything it missed."
      : undefined;
  const note = error || (writing ? "Writing from this Space’s Memory…" : draftedNote);

  return (
    <SpaceEditorialHeader
      orb={<SpaceStateMark spaceKey={spaceKey} size={ICON.HERO} light />}
      title={title}
      close={
        <Button iconOnly aria-label="Close Space panel" title="Close Space panel" onClick={onClose}>
          <X size={ICON.SM} aria-hidden />
        </Button>
      }
      brief={
        showBrief ? (
          <div className="grid gap-1 min-w-0">
            <NoteTextarea
              value={draft}
              rows={1}
              spellCheck={false}
              readOnly={!mutable}
              disabled={writing}
              aria-label="Space instructions"
              placeholder="What is this Space for?"
              className="block min-h-0 max-h-24 type-label leading-[var(--leading-reading)] text-ink-soft [field-sizing:content]"
              onChange={(event) => setDraft(event.target.value)}
              onBlur={() => void save()}
            />
            {note !== undefined && (
              <small className="min-w-0 text-fixed-metadata leading-[var(--leading-metadata)] text-muted">
                <BlurSwap swapKey={note} className="max-w-full">
                  {note}
                </BlurSwap>
              </small>
            )}
          </div>
        ) : undefined
      }
      doors={
        detail !== undefined ? (
          <>
            {memory?.kind === "destination" && target && (
              <Button
                size="sm"
                variant="ghost"
                leadingIcon={<memory.icon size={ICON.SM} aria-hidden />}
                aria-label={memory.label}
                disabled={
                  memory.availability.state === "disabled" &&
                  memory.availability.reason === undefined
                }
                disabledReason={
                  memory.availability.state === "disabled" ? memory.availability.reason : undefined
                }
                onClick={() =>
                  runSpaceAction(memory.label, () => performSpaceAction(memory, target))
                }
              >
                Memory
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              data-nested-opener="rules"
              leadingIcon={<ShieldCheck size={ICON.SM} aria-hidden />}
              onClick={onOpenRules}
            >
              <span>Rules</span>
              {rulesCount !== undefined && (
                <span className="text-muted type-meta tabular-nums">{rulesCount}</span>
              )}
            </Button>
            {offered && (
              <Button
                size="sm"
                variant="ghost"
                textRole="inline"
                push
                disabled={busy}
                onClick={() => void write()}
              >
                {stored.trim() ? "Rewrite" : "Draft instructions"}
              </Button>
            )}
          </>
        ) : undefined
      }
    />
  );
}

const ruleRow: RuleRowChassis = ({ icon, title, state, end, onContextMenu }) => (
  <ListRow lead={icon} label={title} meta={state} end={end} onContextMenu={onContextMenu} />
);

function SpaceRules({ spaceKey }: { spaceKey: string }) {
  const mutable = useSpaceMutable();
  const { mode } = useDefaultApprovalMode();
  const rules = useSpaceRules(spaceKey);
  const all = rules.rules ?? [];
  const ordered = RULE_DECISIONS.flatMap((decision) => rulesDeciding(all, decision));
  return (
    <SurfaceBody kind="peek">
      <Stack gap="sm">
        {ordered.length > 0 && (
          <SpaceListCard label="Space rules">
            {ordered.map((rule) => (
              <PermissionRuleRow
                key={rule.id}
                rule={rule}
                state={mode === undefined ? undefined : ruleState(rule, mode)}
                busy={rules.busy(rule) || !mutable}
                chassis={ruleRow}
                trigger="value"
                onDecide={(next) => {
                  if (mutable) rules.decide(rule, next);
                }}
                onRemove={() => {
                  if (mutable) rules.remove(rule);
                }}
                onSaved={mutable ? rules.saved : undefined}
              />
            ))}
          </SpaceListCard>
        )}
        {rules.readFailed && (
          <InlineError onRetry={() => void rules.refresh()}>Couldn’t read the rules.</InlineError>
        )}
        {rules.failed && <InlineError>Couldn’t change the rule. Try again.</InlineError>}
        {!rules.readFailed && ordered.length === 0 && (
          <EmptyLine>No rules for this Space</EmptyLine>
        )}
        {mutable && (
          <AddRule
            list={{ kind: "space", space_id: spaceKey }}
            rules={all}
            align="start"
            trigger={({ open, expanded, disabled }) => (
              <Button
                size="sm"
                variant="ghost"
                textRole="add"
                leadingIcon={<Plus size={ICON.SM} aria-hidden />}
                aria-haspopup="menu"
                aria-expanded={expanded}
                disabled={disabled || !mutable}
                onClick={open}
              >
                Add rule
              </Button>
            )}
            onSaved={rules.saved}
          />
        )}
      </Stack>
    </SurfaceBody>
  );
}

const instructionsText = (instructions: SpaceInstructionsState | undefined): string =>
  instructions?.kind === SPACE_INSTRUCTIONS.manual ||
  instructions?.kind === SPACE_INSTRUCTIONS.generated
    ? instructions.text
    : "";

async function drainQueuedSaves(
  queued: { current: string | undefined },
  spaceKey: string,
  setError: (message: string | null) => void
): Promise<void> {
  while (queued.current !== undefined) {
    const next = queued.current;
    queued.current = undefined;
    if (next === instructionsText(getState().spaces.recordsById[spaceKey]?.instructions).trim())
      continue;
    setError(null);
    try {
      await updateSpaceSettings(spaceKey, {
        expected: { kind: SPACE_EXPECTED.latest },
        changes: [
          {
            kind: SPACE_CHANGE.instructions,
            instructions:
              next === ""
                ? { kind: SPACE_INSTRUCTIONS_INPUT.cleared }
                : { kind: SPACE_INSTRUCTIONS_INPUT.written, text: next }
          }
        ]
      });
    } catch (cause) {
      setError(
        `Couldn’t save the instructions. ${reportActionFailure("save the instructions", cause)}`
      );
    }
  }
}
