import { useState, type ReactNode } from "react";
import {
  MARK_COLOUR_CHOICE,
  type SpaceMarkColour,
  type SpaceMarkLook
} from "@arden-hq/protocol/spaces";
import type { SpaceMarkState } from "@/components/domain/space-mark/causticRenderer";
import { DEFAULT_LOOK } from "@/components/domain/space-mark/spaceLook";
import { SpaceMark } from "@/components/domain/space-mark/SpaceMark";
import { TaskStateGlyph } from "@/components/domain/TaskStateGlyph";
import {
  ArrowLeft,
  BookOpen01,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Plus,
  ShieldCheck,
  X
} from "@/components/icons";
import { CORNER } from "@/components/layout/corners";
import { Stack, SurfaceBody, SurfaceHead } from "@/components/layout/Layout";
import {
  SpaceEditorialHeader,
  SpaceFocalCard,
  SpaceListCard,
  SpaceOpenSection
} from "@/components/layout/SpacePeekLayout";
import { SurfaceKindContext } from "@/components/layout/surfaceKindContext";
import { Button } from "@/components/ui/Button";
import { ListRow } from "@/components/ui/ListRow";
import { NestedViews } from "@/components/ui/NestedViews";
import { NoteTextarea } from "@/components/ui/NoteField";
import { StatusMark } from "@/components/ui/StatusMark";
import { railDot } from "@/components/workspace/RailDot";
import { ICON } from "@/lib/theme/icons";
import type { PlaygroundScene } from "./scenes";
import {
  ALL_DEMO_CHATS,
  CASE_PRESETS,
  DEFAULT_BRIEF,
  DEMO_AUTOMATIONS,
  DEMO_CASES,
  DEMO_CHATS,
  DEMO_COLOURS,
  DEMO_RULES,
  DEMO_STATES,
  FINISHED_TASKS,
  LAUNCH_OPEN_TASKS,
  MAIN_OPEN_TASKS,
  type DemoAutomation,
  type DemoCaseId,
  type DemoChat,
  type DemoTask
} from "./spacePanelFixtures";

const TASKS_PREVIEW_CAP = 5;
const AUTOMATIONS_PREVIEW_CAP = 4;

function chatEndMark(chat: DemoChat): { kind: "value"; node: ReactNode } | undefined {
  if (chat.working) return { kind: "value", node: railDot("working").mark };
  if (chat.unread) return { kind: "value", node: railDot("unread").mark };
  return undefined;
}

function automationEndMark(
  automation: DemoAutomation
): { kind: "value"; node: ReactNode } | undefined {
  if (automation.running) return { kind: "value", node: railDot("working").mark };
  return undefined;
}

function lookFor(colour: SpaceMarkColour): SpaceMarkLook {
  return {
    ...DEFAULT_LOOK,
    colour: { kind: MARK_COLOUR_CHOICE.chosen, colour }
  };
}

function allChatsFor(chats: readonly DemoChat[], totalChats: number): readonly DemoChat[] {
  const count = Math.max(chats.length, totalChats);
  if (count <= chats.length) return chats;
  const pool = [...chats, ...ALL_DEMO_CHATS.filter((c) => !chats.some((k) => k.id === c.id))];
  const out: DemoChat[] = pool.slice(0, count);
  while (out.length < count) {
    const index = out.length + 1;
    const seed = ALL_DEMO_CHATS[(index - 1) % ALL_DEMO_CHATS.length];
    out.push({ id: `gen-${index}`, title: `${seed?.title ?? "Chat"} #${index}` });
  }
  return out;
}

function EditorialSpaceCard({
  spaceKey,
  title,
  colour,
  state,
  initialBrief,
  memoryCount,
  rulesCount,
  openTasks,
  finishedTasks,
  automations,
  chats,
  totalChats,
  mutable = true,
  maxHeight
}: {
  readonly spaceKey: string;
  readonly title: string;
  readonly colour: SpaceMarkColour;
  readonly state: SpaceMarkState;
  readonly initialBrief: string;
  readonly memoryCount: number;
  readonly rulesCount: number;
  readonly openTasks: readonly DemoTask[];
  readonly finishedTasks: readonly DemoTask[];
  readonly automations: readonly DemoAutomation[];
  readonly chats: readonly DemoChat[];
  readonly totalChats: number;
  readonly mutable?: boolean;
  readonly maxHeight?: number | undefined;
}) {
  const [brief, setBrief] = useState(initialBrief);
  const [showAllOpen, setShowAllOpen] = useState(false);
  const [showAllAutomations, setShowAllAutomations] = useState(false);
  const [showFinished, setShowFinished] = useState(false);
  const look = lookFor(colour);
  const hasTasks = openTasks.length > 0 || finishedTasks.length > 0;
  const visibleOpen = showAllOpen ? openTasks : openTasks.slice(0, TASKS_PREVIEW_CAP);
  const hiddenOpen = openTasks.length - visibleOpen.length;
  const visibleAutomations = showAllAutomations
    ? automations
    : automations.slice(0, AUTOMATIONS_PREVIEW_CAP);
  const hiddenAutomations = automations.length - visibleAutomations.length;
  const showBrief = mutable || brief.trim().length > 0;
  const addTaskButton = mutable ? (
    <Button
      size="sm"
      variant="ghost"
      textRole="add"
      leadingIcon={<Plus size={ICON.XS} aria-hidden />}
    >
      Add
    </Button>
  ) : undefined;
  const newChatButton = mutable ? (
    <Button
      size="sm"
      variant="ghost"
      textRole="add"
      leadingIcon={<Plus size={ICON.XS} aria-hidden />}
    >
      New chat
    </Button>
  ) : undefined;

  return (
    <SurfaceKindContext value="peek">
      <div
        className="surface-peek peek-ticket relative flex flex-col overflow-hidden"
        style={maxHeight !== undefined ? { width: 416, maxHeight } : { width: 416 }}
        {...CORNER.shell}
      >
        <NestedViews
          kind="peek"
          views={[
            {
              id: "rules",
              title: "Space rules",
              kind: "peek",
              Head: ({ back }) => (
                <SurfaceHead
                  back={
                    <Button
                      iconOnly
                      data-nested-back=""
                      aria-label="Back"
                      title="Back"
                      onClick={back}
                    >
                      <ArrowLeft size={ICON.SM} aria-hidden />
                    </Button>
                  }
                  title="Space rules"
                  onClose={() => undefined}
                  closeLabel="Close Space panel"
                />
              ),
              render: () => (
                <SurfaceBody kind="peek">
                  <Stack gap="sm">
                    {rulesCount > 0 ? (
                      <SpaceListCard label="Space rules">
                        {DEMO_RULES.slice(0, rulesCount).map((rule) => (
                          <ListRow
                            key={rule.id}
                            as="button"
                            lead={<rule.icon size={ICON.SM} aria-hidden />}
                            label={rule.label}
                            meta={
                              rule.warn ? (
                                <StatusMark kind="word" tone="warn">
                                  {rule.decision}
                                </StatusMark>
                              ) : (
                                rule.decision
                              )
                            }
                          />
                        ))}
                      </SpaceListCard>
                    ) : (
                      <ListRow quiet label="No rules for this Space" />
                    )}
                    {mutable && (
                      <Button
                        size="sm"
                        variant="ghost"
                        textRole="add"
                        leadingIcon={<Plus size={ICON.SM} aria-hidden />}
                      >
                        Add rule
                      </Button>
                    )}
                  </Stack>
                </SurfaceBody>
              )
            },
            {
              id: "chats",
              title: "Chats",
              kind: "peek",
              Head: ({ back }) => (
                <SurfaceHead
                  back={
                    <Button
                      iconOnly
                      data-nested-back=""
                      aria-label="Back"
                      title="Back"
                      onClick={back}
                    >
                      <ArrowLeft size={ICON.SM} aria-hidden />
                    </Button>
                  }
                  title="Chats"
                  actions={newChatButton}
                  onClose={() => undefined}
                  closeLabel="Close Space panel"
                />
              ),
              render: () => (
                <SurfaceBody kind="peek">
                  <SpaceListCard label="All chats">
                    {allChatsFor(chats, totalChats).map((chat) => (
                      <ListRow
                        key={chat.id}
                        as="button"
                        label={chat.title}
                        end={chatEndMark(chat)}
                      />
                    ))}
                  </SpaceListCard>
                </SurfaceBody>
              )
            }
          ]}
        >
          {(openView) => (
            <SurfaceBody kind="peek">
              <Stack gap="md">
                <SpaceEditorialHeader
                  orb={
                    <SpaceMark
                      spaceKey={spaceKey}
                      state={state}
                      size={ICON.HERO}
                      look={look}
                      light
                    />
                  }
                  title={title}
                  close={
                    <Button iconOnly aria-label="Close Space panel" title="Close Space panel">
                      <X size={ICON.SM} aria-hidden />
                    </Button>
                  }
                  brief={
                    showBrief ? (
                      <div className="grid gap-1 min-w-0">
                        <NoteTextarea
                          value={brief}
                          rows={1}
                          readOnly={!mutable}
                          spellCheck={false}
                          aria-label="Space instructions"
                          placeholder="What is this Space for?"
                          className="block min-h-0 max-h-24 type-label leading-[var(--leading-reading)] text-ink-soft [field-sizing:content]"
                          onChange={(event) => setBrief(event.target.value)}
                        />
                      </div>
                    ) : undefined
                  }
                  doors={
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        leadingIcon={<BookOpen01 size={ICON.SM} aria-hidden />}
                      >
                        <span>Memory</span>
                        {memoryCount > 0 && (
                          <span className="text-muted type-meta tabular-nums">{memoryCount}</span>
                        )}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        data-nested-opener="rules"
                        leadingIcon={<ShieldCheck size={ICON.SM} aria-hidden />}
                        onClick={() => openView("rules")}
                      >
                        <span>Rules</span>
                        {rulesCount > 0 && (
                          <span className="text-muted type-meta tabular-nums">{rulesCount}</span>
                        )}
                      </Button>
                      {mutable && (
                        <Button size="sm" variant="ghost" textRole="inline" push>
                          {brief.trim().length > 0 ? "Rewrite" : "Draft instructions"}
                        </Button>
                      )}
                    </>
                  }
                />

                {hasTasks ? (
                  <SpaceFocalCard label="Tasks" count={openTasks.length} action={addTaskButton}>
                    {visibleOpen.map((task) => (
                      <ListRow
                        key={task.id}
                        as="button"
                        lead={<TaskStateGlyph state={task.state} />}
                        label={task.title}
                        detail={task.detail}
                        meta={task.meta}
                      />
                    ))}
                    {openTasks.length > TASKS_PREVIEW_CAP && (
                      <ListRow
                        as="button"
                        quiet
                        density="compact"
                        lead={
                          showAllOpen ? (
                            <ChevronUp size={ICON.XS} aria-hidden />
                          ) : (
                            <ChevronDown size={ICON.XS} aria-hidden />
                          )
                        }
                        label={showAllOpen ? "Show fewer" : `${hiddenOpen} more`}
                        onClick={() => setShowAllOpen((current) => !current)}
                      />
                    )}
                    {finishedTasks.length > 0 && (
                      <ListRow
                        as="button"
                        quiet
                        density="compact"
                        lead={
                          showFinished ? (
                            <ChevronDown size={ICON.XS} aria-hidden />
                          ) : (
                            <ChevronRight size={ICON.XS} aria-hidden />
                          )
                        }
                        label={`${finishedTasks.length} finished`}
                        onClick={() => setShowFinished((current) => !current)}
                      />
                    )}
                    {showFinished &&
                      finishedTasks.map((task) => (
                        <ListRow
                          key={task.id}
                          as="button"
                          lead={<TaskStateGlyph state={task.state} />}
                          label={task.title}
                        />
                      ))}
                  </SpaceFocalCard>
                ) : (
                  <SpaceOpenSection label="Tasks" divider action={addTaskButton}>
                    <ListRow quiet label="No Tasks in this Space" />
                  </SpaceOpenSection>
                )}

                {automations.length > 0 && (
                  <SpaceOpenSection
                    label="Automations"
                    count={automations.length}
                    divider={!hasTasks}
                  >
                    {visibleAutomations.map((automation) => (
                      <ListRow
                        key={automation.id}
                        as="button"
                        lead={<automation.icon size={ICON.XS} aria-hidden className="text-muted" />}
                        label={automation.title}
                        meta={automation.running ? undefined : automation.meta}
                        end={automationEndMark(automation)}
                      />
                    ))}
                    {automations.length > AUTOMATIONS_PREVIEW_CAP && (
                      <ListRow
                        as="button"
                        quiet
                        density="compact"
                        lead={
                          showAllAutomations ? (
                            <ChevronUp size={ICON.XS} aria-hidden />
                          ) : (
                            <ChevronDown size={ICON.XS} aria-hidden />
                          )
                        }
                        label={showAllAutomations ? "Show fewer" : `${hiddenAutomations} more`}
                        onClick={() => setShowAllAutomations((current) => !current)}
                      />
                    )}
                  </SpaceOpenSection>
                )}

                <SpaceOpenSection
                  label="Chats"
                  count={totalChats}
                  divider={automations.length > 0 || !hasTasks}
                  action={newChatButton}
                >
                  {chats.length === 0 && <ListRow quiet label="No chats in this Space" />}
                  {chats.map((chat) => (
                    <ListRow key={chat.id} as="button" label={chat.title} end={chatEndMark(chat)} />
                  ))}
                  {totalChats > chats.length && (
                    <ListRow
                      as="button"
                      quiet
                      density="compact"
                      data-nested-opener="chats"
                      label={`All ${totalChats} chats`}
                      end={{ kind: "chevron", node: <ChevronRight size={ICON.XS} aria-hidden /> }}
                      onClick={() => openView("chats")}
                    />
                  )}
                </SpaceOpenSection>
              </Stack>
            </SurfaceBody>
          )}
        </NestedViews>
      </div>
    </SurfaceKindContext>
  );
}

function InteractiveEditorialDemo() {
  const [state, setState] = useState<SpaceMarkState>("idle");
  const [colour, setColour] = useState<SpaceMarkColour>("sky");
  const [caseId, setCaseId] = useState<DemoCaseId>("typical");
  const preset = CASE_PRESETS[caseId];
  const openTasks =
    caseId === "typical" && state === "working" ? LAUNCH_OPEN_TASKS : preset.openTasks;

  return (
    <div className="grid gap-4 justify-items-start">
      <div className="grid gap-2">
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-metadata text-muted mr-1">State</span>
          {DEMO_STATES.map((entry) => (
            <Button
              key={entry.id}
              size="xs"
              variant="ghost"
              active={state === entry.id}
              onClick={() => setState(entry.id)}
            >
              {entry.label}
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-metadata text-muted mr-1">Colour</span>
          {DEMO_COLOURS.map((entry) => (
            <Button
              key={entry.id}
              size="xs"
              variant="ghost"
              active={colour === entry.id}
              onClick={() => setColour(entry.id)}
            >
              {entry.label}
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-metadata text-muted mr-1">Case</span>
          {DEMO_CASES.map((entry) => (
            <Button
              key={entry.id}
              size="xs"
              variant="ghost"
              active={caseId === entry.id}
              onClick={() => setCaseId(entry.id)}
            >
              {entry.label}
            </Button>
          ))}
        </div>
      </div>
      <EditorialSpaceCard
        key={caseId}
        spaceKey={`pg-interactive-${caseId}`}
        title={preset.title}
        colour={colour}
        state={state}
        initialBrief={preset.initialBrief}
        memoryCount={preset.memoryCount}
        rulesCount={preset.rulesCount}
        openTasks={openTasks}
        finishedTasks={preset.finishedTasks}
        automations={preset.automations}
        chats={preset.chats}
        totalChats={preset.totalChats}
        mutable={preset.mutable ?? true}
        maxHeight={preset.maxHeight}
      />
    </div>
  );
}

export const SPACE_PANEL_SCENE: PlaygroundScene = {
  id: "space-panel",
  label: "Space Panel",
  frames: [
    {
      id: "interactive",
      label: "Editorial Sheet (Interactive)",
      caption: "Switch State, Colour, and Case to inspect every glow state and content edge case",
      render: () => <InteractiveEditorialDemo />
    },
    {
      id: "working",
      label: "Working (Lavender)",
      caption: "Soft living halo while a Space Task is actively running",
      render: () => (
        <EditorialSpaceCard
          spaceKey="pg-working"
          title="Launch 2.0"
          colour="lavender"
          state="working"
          initialBrief="Ship Launch 2.0 across desktop and docs. Keep changelog copy crisp and flag legal blockers early."
          memoryCount={9}
          rulesCount={2}
          openTasks={LAUNCH_OPEN_TASKS}
          finishedTasks={FINISHED_TASKS}
          automations={DEMO_AUTOMATIONS}
          chats={[
            { id: "lc-1", title: "Publish the changelog", working: true },
            { id: "lc-2", title: "Pick a release date", unread: true },
            { id: "lc-3", title: "Continue the launch email" }
          ]}
          totalChats={3}
        />
      )
    },
    {
      id: "asking",
      label: "Asking (Amber)",
      caption: "Warm amber sheen-driven light synced with the asking orb state",
      render: () => (
        <EditorialSpaceCard
          spaceKey="pg-asking"
          title="Main"
          colour="mono"
          state="asking"
          initialBrief={DEFAULT_BRIEF}
          memoryCount={14}
          rulesCount={4}
          openTasks={MAIN_OPEN_TASKS}
          finishedTasks={FINISHED_TASKS}
          automations={DEMO_AUTOMATIONS}
          chats={DEMO_CHATS}
          totalChats={18}
        />
      )
    },
    {
      id: "empty",
      label: "Empty Space",
      caption: "No instructions, no tasks, no automations, no chats",
      render: () => (
        <EditorialSpaceCard
          spaceKey="pg-empty"
          colour="mono"
          state="idle"
          {...CASE_PRESETS.empty}
        />
      )
    },
    {
      id: "no-tasks",
      label: "No Tasks",
      caption:
        "Open section for empty Tasks instead of an elevated card, with Automations and Chats",
      render: () => (
        <EditorialSpaceCard
          spaceKey="pg-no-tasks"
          colour="mint"
          state="idle"
          {...CASE_PRESETS["no-tasks"]}
        />
      )
    },
    {
      id: "no-automations",
      label: "No Automations",
      caption: "Automations section omitted cleanly when none exist; Chats shows 5 rows",
      render: () => (
        <EditorialSpaceCard
          spaceKey="pg-no-automations"
          colour="peach"
          state="idle"
          {...CASE_PRESETS["no-automations"]}
        />
      )
    },
    {
      id: "no-chats",
      label: "No Chats",
      caption: "Tasks and Automations active with quiet empty Chats state",
      render: () => (
        <EditorialSpaceCard
          spaceKey="pg-no-chats"
          colour="aqua"
          state="working"
          {...CASE_PRESETS["no-chats"]}
        />
      )
    },
    {
      id: "too-many",
      label: "Too Many (Scrollable)",
      caption:
        "Long brief, 10 open tasks folded to 5, 8 automations folded to 4, 42 chats, and 620px scroll cap",
      render: () => (
        <EditorialSpaceCard
          spaceKey="pg-too-many"
          colour="orchid"
          state="working"
          {...CASE_PRESETS["too-many"]}
        />
      )
    },
    {
      id: "read-only",
      label: "Read-only Space",
      caption: "Immutable Space hides Add, New chat, and Rewrite controls",
      render: () => (
        <EditorialSpaceCard
          spaceKey="pg-read-only"
          colour="butter"
          state="idle"
          {...CASE_PRESETS["read-only"]}
        />
      )
    }
  ]
};
