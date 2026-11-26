import { PENDING_APPROVALS_KIND } from "@/domain/automation/automationKinds";
import { isMenuKey, menuAtPointer, menuAtRow } from "@/components/ui/rowMenu";
import { RailContent } from "@/components/layout/RailPlace";
import type { MenuEntry } from "@/lib/menu/model";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { useCallback, useMemo, useState } from "react";
import { Zap } from "@/components/icons";
import type { Automation } from "@/api/types";
import { automationScheduleLabel } from "@/domain/automation/automationLabels";
import { ICON } from "@/lib/theme/icons";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { activatesRow } from "@/lib/dom/rowButton";
import { setDragPayload } from "@/lib/dom/drag";
import { entityHref } from "@/lib/navigation/entityReferences";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { fetchAutomations } from "@/actions/automations";
import { ContextMenu, type ContextMenuPosition } from "@/components/ui/ContextMenu";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { automationMenuEntries } from "@/actions/automationMenu";
import { useStore } from "@/stores";
import { automationsRemote } from "@/stores/server-lists";
import { automationState } from "@arden-hq/protocol/automations";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { groupAutomations } from "@/features/automations/components/automationGroups";
import { lastRunAt, runningSince, waitingOn } from "@/domain/automation/automationFacts";
import { automationChatId, originAutomationId } from "@/domain/automation/automationFilters";
import { outcomeLabel } from "@/domain/automation/automationOutcome";
import { RailRow, RailSearchLabel, RailSearchMeta } from "@/components/workspace/RailRow";
import { RailList } from "@/components/layout/RailList";
import { Section } from "@/components/layout/Layout";
import { AUTOMATION_STATE } from "@/lib/protocolValues/automations";
import { LOAD_PHASE } from "@/lib/data/loadView";

interface AutomationContextMenuState extends ContextMenuPosition {
  automation: Automation;
}

function byRecency(a: Automation, b: Automation): number {
  const leftAt = lastRunAt(a);
  const rightAt = lastRunAt(b);
  const left = leftAt === null ? 0 : Date.parse(leftAt);
  const right = rightAt === null ? 0 : Date.parse(rightAt);
  return right - left;
}

function outcomeTone(automation: Automation): "live" | "need" | undefined {
  const state = automationState(automation);
  if (
    automation.pending_approvals.kind === PENDING_APPROVALS_KIND.pending ||
    state === AUTOMATION_STATE.askingConnection ||
    state === AUTOMATION_STATE.askingApproval ||
    state === AUTOMATION_STATE.failed ||
    state === AUTOMATION_STATE.blocked
  )
    return "need";
  if (state === AUTOMATION_STATE.running) return "live";
  return undefined;
}

const nameOf = (automation: Automation) => automation.name?.trim() || "Untitled";

function rowHandlers(
  automation: Automation,
  onSelect: () => void,
  onMenu: (position: ContextMenuPosition) => void
) {
  const name = nameOf(automation);
  return {
    role: "button",
    tabIndex: 0,
    draggable: automation.automation_ref !== null && automation.automation_ref !== undefined,
    onDragStart: (event: React.DragEvent<HTMLElement>) => {
      if (!automation.automation_ref) return;
      setDragPayload(
        event.dataTransfer,
        [{ kind: "ref", label: name, href: entityHref("automation", automation.automation_ref) }],
        name
      );
    },
    onClick: onSelect,
    onContextMenu: (event: React.MouseEvent<HTMLElement>) => {
      event.preventDefault();
      onMenu(menuAtPointer(event));
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      if (activatesRow(event)) {
        event.preventDefault();
        onSelect();
        return;
      }
      if (event.target !== event.currentTarget) return;
      if (!isMenuKey(event)) return;
      event.preventDefault();
      onMenu(menuAtRow(event.currentTarget));
    }
  } as const;
}

function AutomationRow({
  automation,
  selected,
  onSelect,
  onMenu
}: {
  automation: Automation;
  selected: boolean;
  onSelect: () => void;
  onMenu: (position: ContextMenuPosition) => void;
}) {
  const line = outcomeLabel(automation);
  return (
    <RailRow
      density="detail"
      as="div"
      bind={rowHandlers(automation, onSelect, onMenu)}
      active={selected}
      muted={!automation.enabled}
      title={automationScheduleLabel(automation)}
      look="update"
      mark={<Zap size={ICON.SM} />}
      markData={{ "data-running": runningSince(automation) !== null ? "true" : undefined }}
      label={nameOf(automation)}
      detail={
        <BlurSwap swapKey={line} className="max-w-full">
          <span className="truncate">
            <InlineMarkup text={line} />
          </span>
        </BlurSwap>
      }
      detailTone={
        automation.pending_approvals.kind === PENDING_APPROVALS_KIND.pending || automation.enabled
          ? outcomeTone(automation)
          : undefined
      }
      trailing={<span />}
    />
  );
}

function ResultRow({
  automation,
  word,
  selected,
  onSelect,
  onMenu
}: {
  automation: Automation;
  word: string;
  selected: boolean;
  onSelect: () => void;
  onMenu: (position: ContextMenuPosition) => void;
}) {
  const name = nameOf(automation);
  return (
    <RailRow
      as="div"
      bind={rowHandlers(automation, onSelect, onMenu)}
      active={selected}
      title={name}
      mark={<Zap size={ICON.SM} />}
      label={<RailSearchLabel text={name} normalizedText={name.toLocaleLowerCase()} query={word} />}
      trailing={
        <RailSearchMeta format="tabular">
          <InlineMarkup text={outcomeLabel(automation)} />
        </RailSearchMeta>
      }
    />
  );
}

const RESULTS_SHOWN = 30;

function stableOrder(
  cache: Map<string, string[]>,
  label: string,
  items: Automation[]
): Automation[] {
  const byId = new Map(items.map((a) => [a.task_id, a]));
  const cached = cache.get(label) ?? [];
  const kept = cached.flatMap((id) => byId.get(id) ?? []);
  if (cached.length === items.length && kept.length === items.length) return kept;
  const ordered = items.toSorted(byRecency);
  cache.set(
    label,
    ordered.map((a) => a.task_id)
  );
  return ordered;
}

type Section = { label: SectionLabel; items: Automation[] };

const SECTION_LABEL = { yours: "Yours", system: "System" } as const;
type SectionLabel = (typeof SECTION_LABEL)[keyof typeof SECTION_LABEL];

export function AutomationRail({
  automations,
  selectedId,
  onSelect,
  onRunNow,
  onDuplicate,
  onToggle,
  onStop,
  onOpenChannel,
  onDelete,
  search
}: {
  automations: Automation[] | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onRunNow: (automation: Automation) => void;
  onDuplicate: (automation: Automation) => void;
  onToggle: (automation: Automation) => void;
  onStop: (automation: Automation) => void;
  onOpenChannel: (sessionId: string) => void;
  onDelete: (automation: Automation) => void;
  search?: string | undefined;
}): React.JSX.Element {
  const [contextMenu, setContextMenu] = useState<AutomationContextMenuState | null>(null);
  const sessions = useStore((state) => state.sessions);
  const [orderCache] = useState(() => new Map<string, string[]>());
  const orderSections = (grouped: ReturnType<typeof groupAutomations>): Section[] => [
    { label: "Yours", items: stableOrder(orderCache, "Yours", grouped.user) },
    { label: "System", items: stableOrder(orderCache, "System", grouped.system) }
  ];
  const groups = useMemo(() => (automations ? groupAutomations(automations) : null), [automations]);
  const listStatus = automationsRemote.useStatus();
  const loadError =
    listStatus.phase === LOAD_PHASE.error
      ? listStatus.error || "Arden didn’t answer. Try again."
      : null;

  const selectionInSystem =
    Boolean(selectedId) && groups !== null && groups.system.some((a) => a.task_id === selectedId);
  const [systemOpen, setSystemOpen] = useState(selectionInSystem);
  const selectionMoved = useDepsChanged([selectedId, groups]);
  if (selectionMoved && selectionInSystem && !systemOpen) setSystemOpen(true);

  const openContextMenu = useCallback((automation: Automation, position: ContextMenuPosition) => {
    setContextMenu({ automation, ...position });
  }, []);

  const contextEntries = useMemo<MenuEntry[]>(() => {
    if (!contextMenu) return [];
    const { automation } = contextMenu;
    const running = runningSince(automation) !== null;
    return automationMenuEntries({
      automation,
      channelSessionId:
        sessions.find((session) => originAutomationId(session) === automation.task_id)
          ?.session_id ?? null,
      mutable: true,
      stoppable: running && waitingOn(automation) === null && automationChatId(automation) !== null,
      runBlocked: !automation.enabled || running,
      handlers: {
        open: () => onSelect(automation.task_id),
        openChannel: onOpenChannel,
        runNow: () => onRunNow(automation),
        stop: () => onStop(automation),
        duplicate: () => onDuplicate(automation),
        toggle: () => onToggle(automation),
        delete: () => onDelete(automation)
      }
    });
  }, [
    contextMenu,
    onDelete,
    onDuplicate,
    onOpenChannel,
    onRunNow,
    onSelect,
    onStop,
    onToggle,
    sessions
  ]);

  const menu = (
    <ContextMenu
      state={contextMenu}
      onClose={() => setContextMenu(null)}
      entries={contextEntries}
      ariaLabel="Automation actions"
    />
  );

  if (!groups && loadError !== null) {
    return (
      <RailContent kind="state">
        <Callout
          tone="bad"
          title="Couldn’t load automations"
          action={
            <Button variant="quiet" size="sm" onClick={() => void fetchAutomations()}>
              Retry
            </Button>
          }
        >
          {loadError}
        </Callout>
      </RailContent>
    );
  }

  if (!groups) {
    return (
      <RailContent kind="loading">
        <SkeletonGroup label="Loading automations">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} height={42} radius={8} />
          ))}
        </SkeletonGroup>
      </RailContent>
    );
  }

  const sections = orderSections(groups);

  if (search !== undefined) {
    const words = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const found =
      words.length === 0
        ? []
        : sections
            .flatMap((section) => section.items)
            .filter((automation) =>
              words.every((word) => nameOf(automation).toLocaleLowerCase().includes(word))
            )
            .slice(0, RESULTS_SHOWN);
    return (
      <RailList as="nav" label="Automation list">
        {words.length === 0 && <RailContent>Type to search automations by name</RailContent>}
        {words.length > 0 && found.length === 0 && (
          <RailContent>Nothing matches “{search.trim()}”</RailContent>
        )}
        {found.map((automation) => (
          <ResultRow
            key={automation.task_id}
            automation={automation}
            word={words[0] ?? ""}
            selected={automation.task_id === selectedId}
            onSelect={() => onSelect(automation.task_id)}
            onMenu={(position) => openContextMenu(automation, position)}
          />
        ))}
        {menu}
      </RailList>
    );
  }

  const rows = (items: Automation[]) => (
    <RailList>
      {items.map((automation) => (
        <AutomationRow
          key={automation.task_id}
          automation={automation}
          selected={automation.task_id === selectedId}
          onSelect={() => onSelect(automation.task_id)}
          onMenu={(position) => openContextMenu(automation, position)}
        />
      ))}
    </RailList>
  );
  const visible = sections.filter((section) => section.items.length > 0);

  return (
    <RailList as="nav" label="Automation list" kind="sections">
      {groups.user.length === 0 && groups.system.length > 0 && (
        <RailContent>
          <EmptyLine>You haven’t made an automation yet.</EmptyLine>
        </RailContent>
      )}
      {visible.map(({ label, items }) => (
        <Section
          key={label}
          label={label}
          meta={items.length}
          variant="rail"
          fold={
            label === SECTION_LABEL.system
              ? { open: systemOpen, onOpenChange: setSystemOpen }
              : undefined
          }
        >
          {rows(items)}
        </Section>
      ))}
      {visible.length === 0 && (
        <RailContent>
          <EmptyLine>No automations yet</EmptyLine>
        </RailContent>
      )}
      {menu}
    </RailList>
  );
}
