import { automationState } from "@arden-hq/protocol/automations";
import { forwardRef, useMemo, useRef, useState } from "react";
import { automationMenuEntries } from "@/actions/automationMenu";
import { fetchAutomations } from "@/actions/automations";
import type { Automation } from "@/api/types";
import { Search, TimeSchedule, Zap } from "@/components/icons";
import { Section } from "@/components/layout/Layout";
import { RailList } from "@/components/layout/RailList";
import { RailContent, RailPlaceHead } from "@/components/layout/RailPlace";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { ContextMenu, type ContextMenuPosition } from "@/components/ui/ContextMenu";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { SearchInput } from "@/components/ui/SearchInput";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { Tooltip } from "@/components/ui/Tooltip";
import { isMenuKey, menuAtPointer, menuAtRow } from "@/components/ui/rowMenu";
import { RailRow, RailSearchLabel, RailSearchMeta } from "@/components/workspace/RailRow";
import { lastRunAt, runningSince, waitingOn } from "@/domain/automation/automationFacts";
import { automationChatId, originAutomationId } from "@/domain/automation/automationFilters";
import { automationScheduleLabel } from "@/domain/automation/automationLabels";
import { outcomeLabel } from "@/domain/automation/automationOutcome";
import { groupAutomations } from "@/features/automations/lib/schedule";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { setDragPayload } from "@/lib/dom/drag";
import { activatesRow } from "@/lib/dom/rowButton";
import { afterFrames } from "@/lib/dom/schedule";
import type { MenuEntry } from "@/lib/menu/model";
import { reduceMotion } from "@/lib/motion/reduceMotion";
import { cubicBezierCss, EASE_OUT, EASE_SNAP, MOTION } from "@/lib/motion/tokens";
import { entityHref } from "@/lib/navigation/entityReferences";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useShortcut } from "@/lib/shell/shortcutLayer";
import { shortcutCaps } from "@/lib/shell/shortcuts";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { automationsRemote } from "@/stores/server-lists";

const nameOf = (a: Automation) => a.name?.trim() || "Untitled";
const ms = (s: number) => s * 1000;
const canAnimate = (el: HTMLElement) => typeof el.animate === "function" && !reduceMotion();

type Box = {
  height: string;
  marginBottom: string;
  borderRadius: string;
  backgroundColor: string;
  boxShadow: string;
};
const boxOf = (el: HTMLElement): Box => {
  const s = getComputedStyle(el);
  return {
    height: `${el.getBoundingClientRect().height}px`,
    marginBottom: s.marginBottom,
    borderRadius: s.borderRadius,
    backgroundColor: s.backgroundColor,
    boxShadow: s.boxShadow === "none" ? "inset 0 0 0 1px transparent" : s.boxShadow
  };
};

export const AutomationsPlaceHead = forwardRef<
  HTMLDivElement,
  {
    automations: readonly Automation[] | null;
    atHome: boolean;
    onHome: () => void;
    search: string | undefined;
    onSearch: (next: string | undefined) => void;
  }
>(function AutomationsPlaceHead({ automations, atHome, onHome, search, onSearch }, ref) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const from = useRef<Box | null>(null);
  const closing = useRef(false);
  const open = search !== undefined;

  const all = automations ?? [];
  const running = all.filter((r) => runningSince(r) !== null && waitingOn(r) === null);
  const waiting = all.filter((r) => waitingOn(r) !== null);
  let status: { text: string; tone: "live" | "need" | undefined } = {
    text: "Nothing running",
    tone: undefined
  };
  if (running.length > 0) {
    status = { text: `${running.map(nameOf).join(", ")} running`, tone: "live" };
  } else if (waiting.length > 0) {
    status = {
      text: `${waiting.map(nameOf).join(", ")} ${waiting.length === 1 ? "needs" : "need"} you`,
      tone: "need"
    };
  }

  useAfterLayout(() => {
    const el = box.current;
    const start = from.current;
    if (!el || !start || !canAnimate(el)) return;
    if (open) {
      el.animate([start, boxOf(el)], {
        duration: ms(MOTION.base),
        easing: cubicBezierCss(EASE_SNAP)
      });
      inputRef.current?.focus();
    }
    for (const child of el.children) {
      child.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: ms(MOTION.snap),
        delay: open ? ms(MOTION.fast) : 0,
        easing: cubicBezierCss(EASE_OUT),
        fill: open ? "backwards" : "none"
      });
    }
    from.current = null;
  }, [open]);

  const openSearch = () => {
    if (box.current) from.current = boxOf(box.current);
    onSearch("");
    afterFrames(1, () => inputRef.current?.focus());
  };

  useShortcut("findInAutomations", (event) => {
    event.preventDefault();
    if (open) inputRef.current?.focus();
    else openSearch();
    return true;
  });

  const closeSearch = async () => {
    const el = box.current;
    if (closing.current) return;
    if (el && from.current === null && canAnimate(el)) {
      closing.current = true;
      const pill = {
        height: "3rem",
        marginBottom: "0px",
        borderRadius: getComputedStyle(el).borderRadius,
        backgroundColor: "transparent",
        boxShadow: "inset 0 0 0 1px transparent"
      };
      for (const child of el.children) {
        child.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: ms(MOTION.snap),
          easing: cubicBezierCss(EASE_OUT),
          fill: "forwards"
        });
      }
      await el
        .animate([boxOf(el), pill], {
          duration: ms(MOTION.base),
          easing: cubicBezierCss(EASE_SNAP),
          fill: "forwards"
        })
        .finished.catch(() => undefined);
      closing.current = false;
      from.current = pill;
    }
    onSearch(undefined);
  };

  return (
    <RailPlaceHead
      ref={ref}
      barRef={box}
      content={
        open
          ? {
              kind: "search",
              children: (
                <SearchInput
                  inputRef={inputRef}
                  value={search}
                  onChange={onSearch}
                  placeholder="Find an automation"
                  onClose={() => void closeSearch()}
                />
              )
            }
          : {
              kind: "heading",
              title: "Automations",
              mark: <TimeSchedule size={ICON.MD} />,
              detail: status.text,
              detailTone: status.tone,
              current: atHome,
              hint: "What changed",
              onClick: onHome
            }
      }
      end={
        open
          ? undefined
          : {
              kind: "icon",
              node: (
                <Tooltip label="Find" shortcut={shortcutCaps("findInAutomations")}>
                  <Button iconOnly size="md" aria-label="Find an automation" onClick={openSearch}>
                    <Search size={ICON.SM} />
                  </Button>
                </Tooltip>
              )
            }
      }
    />
  );
});

function outcomeTone(automation: Automation): "live" | "need" | undefined {
  const state = automationState(automation);
  if (
    automation.pending_approvals.kind === "pending" ||
    state === "asking_connection" ||
    state === "asking_approval" ||
    state === "failed" ||
    state === "blocked"
  )
    return "need";
  return state === "running" ? "live" : undefined;
}

function rowHandlers(
  automation: Automation,
  onSelect: () => void,
  onMenu: (position: ContextMenuPosition) => void
) {
  const name = nameOf(automation);
  return {
    role: "button",
    tabIndex: 0,
    draggable: Boolean(automation.automation_ref),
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
      } else if (event.target === event.currentTarget && isMenuKey(event)) {
        event.preventDefault();
        onMenu(menuAtRow(event.currentTarget));
      }
    }
  } as const;
}

function stableOrder(
  cache: Map<string, string[]>,
  label: string,
  items: Automation[]
): Automation[] {
  const byId = new Map(items.map((a) => [a.task_id, a]));
  const cached = cache.get(label) ?? [];
  const kept = cached.flatMap((id) => byId.get(id) ?? []);
  if (cached.length === items.length && kept.length === items.length) return kept;
  const ordered = items.toSorted((a, b) => {
    const la = lastRunAt(a);
    const lb = lastRunAt(b);
    return (lb ? Date.parse(lb) : 0) - (la ? Date.parse(la) : 0);
  });
  cache.set(
    label,
    ordered.map((a) => a.task_id)
  );
  return ordered;
}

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
  const [contextMenu, setContextMenu] = useState<
    (ContextMenuPosition & { automation: Automation }) | null
  >(null);
  const menuAutomationId = contextMenu?.automation.task_id ?? null;
  const channelSessionId = useStore((s) =>
    menuAutomationId === null
      ? null
      : (s.sessions.find((session) => originAutomationId(session) === menuAutomationId)
          ?.session_id ?? null)
  );
  const [orderCache] = useState(() => new Map<string, string[]>());
  const groups = useMemo(() => (automations ? groupAutomations(automations) : null), [automations]);
  const listStatus = automationsRemote.useStatus();
  const loadError =
    listStatus.phase === LOAD_PHASE.error
      ? listStatus.error || "Arden didn’t answer. Try again."
      : null;

  const selectionInSystem =
    Boolean(selectedId) && groups !== null && groups.system.some((a) => a.task_id === selectedId);
  const [systemOpen, setSystemOpen] = useState(selectionInSystem);
  if (useDepsChanged([selectedId, groups]) && selectionInSystem && !systemOpen) setSystemOpen(true);

  const openMenu = (automation: Automation, pos: ContextMenuPosition) =>
    setContextMenu({ automation, ...pos });

  const contextEntries: MenuEntry[] = contextMenu
    ? (() => {
        const { automation } = contextMenu;
        const running = runningSince(automation) !== null;
        return automationMenuEntries({
          automation,
          channelSessionId,
          mutable: true,
          stoppable:
            running && waitingOn(automation) === null && automationChatId(automation) !== null,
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
      })()
    : [];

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
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} height={42} radius={8} />
          ))}
        </SkeletonGroup>
      </RailContent>
    );
  }

  const sections = [
    { label: "Yours" as const, items: stableOrder(orderCache, "Yours", groups.user) },
    { label: "System" as const, items: stableOrder(orderCache, "System", groups.system) }
  ];

  if (search !== undefined) {
    const words = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const found =
      words.length === 0
        ? []
        : sections
            .flatMap((s) => s.items)
            .filter((a) => words.every((w) => nameOf(a).toLocaleLowerCase().includes(w)))
            .slice(0, 30);
    return (
      <RailList as="nav" label="Automation list">
        {words.length === 0 && <RailContent>Type to search automations by name</RailContent>}
        {words.length > 0 && found.length === 0 && (
          <RailContent>Nothing matches “{search.trim()}”</RailContent>
        )}
        {found.map((a) => {
          const name = nameOf(a);
          return (
            <RailRow
              key={a.task_id}
              as="div"
              bind={rowHandlers(
                a,
                () => onSelect(a.task_id),
                (p) => openMenu(a, p)
              )}
              active={a.task_id === selectedId}
              title={name}
              mark={<Zap size={ICON.SM} />}
              label={
                <RailSearchLabel
                  text={name}
                  normalizedText={name.toLocaleLowerCase()}
                  query={words[0] ?? ""}
                />
              }
              trailing={
                <RailSearchMeta format="tabular">
                  <InlineMarkup text={outcomeLabel(a)} />
                </RailSearchMeta>
              }
            />
          );
        })}
        {menu}
      </RailList>
    );
  }

  const visible = sections.filter((s) => s.items.length > 0);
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
          fold={label === "System" ? { open: systemOpen, onOpenChange: setSystemOpen } : undefined}
        >
          <RailList>
            {items.map((a) => {
              const line = outcomeLabel(a);
              return (
                <RailRow
                  key={a.task_id}
                  density="detail"
                  as="div"
                  bind={rowHandlers(
                    a,
                    () => onSelect(a.task_id),
                    (p) => openMenu(a, p)
                  )}
                  active={a.task_id === selectedId}
                  muted={!a.enabled}
                  title={automationScheduleLabel(a)}
                  look="update"
                  mark={<Zap size={ICON.SM} />}
                  markData={{ "data-running": runningSince(a) !== null ? "true" : undefined }}
                  label={nameOf(a)}
                  detail={
                    <BlurSwap swapKey={line} className="max-w-full">
                      <span className="truncate">
                        <InlineMarkup text={line} />
                      </span>
                    </BlurSwap>
                  }
                  detailTone={
                    a.pending_approvals.kind === "pending" || a.enabled ? outcomeTone(a) : undefined
                  }
                  trailing={<span />}
                />
              );
            })}
          </RailList>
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
