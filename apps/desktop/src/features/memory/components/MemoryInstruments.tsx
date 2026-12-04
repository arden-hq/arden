import clsx from "clsx";
import { useReducedMotionConfig } from "motion/react";
import { useRef, type ReactNode } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Clock,
  Link01,
  MoreHorizontal,
  SquarePen
} from "@/components/icons";
import { CORNER } from "@/components/layout/corners";
import { Button } from "@/components/ui/Button";
import { IconSwap } from "@/components/ui/IconSwap";
import { TabIndicator } from "@/components/ui/TabIndicator";
import { Tooltip } from "@/components/ui/Tooltip";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import { useSelectionIndicator } from "@/components/ui/useSelectionIndicator";
import type { MemoryInspectorPane } from "@/features/memory/hooks/useMemoryInspector";
import type { MemoryArtifactDetail } from "@/features/memory/lib/memoryModel";
import { shortcutCaps } from "@/lib/shell/shortcuts";
import { ICON } from "@/lib/theme/icons";

export type MemoryPageContextMenuState = MenuAt & { page: MemoryArtifactDetail };

export function MemoryInstruments({
  collapsed,
  onToggleCollapsed,
  inspectorOpen,
  inspectorPane,
  setInspectorVisibility,
  openInspectorPane,
  outgoingLinks,
  reviewPending,
  editing,
  reviewing,
  detail,
  pageMutationPending,
  beginEditing,
  closeEditor,
  openPageMenu
}: {
  collapsed: boolean;
  onToggleCollapsed: () => void;
  inspectorOpen: boolean;
  inspectorPane: MemoryInspectorPane;
  setInspectorVisibility: (open: boolean) => void;
  openInspectorPane: (pane: MemoryInspectorPane) => void;
  outgoingLinks: number;
  reviewPending: boolean;
  editing: boolean;
  reviewing: boolean;
  detail: MemoryArtifactDetail | null;
  pageMutationPending: boolean;
  beginEditing: () => void;
  closeEditor: () => void;
  openPageMenu: (menu: MemoryPageContextMenuState) => void;
}): ReactNode {
  const itemsRef = useRef<HTMLDivElement>(null);
  const { geometry, ready } = useSelectionIndicator({
    containerRef: itemsRef,
    value: inspectorOpen ? inspectorPane : undefined,
    kind: "instruments"
  });
  const readOnly =
    !editing && detail !== null && (!detail.editable || detail.editableContent == null);
  const panes = [
    {
      id: "links" as const,
      label: "Links",
      ariaLabel: `Links, ${outgoingLinks}`,
      title: "Links",
      Icon: Link01,
      count: outgoingLinks
    },
    { id: "activity" as const, label: "Activity", ariaLabel: "Activity", Icon: Clock }
  ];

  return (
    <div
      className={clsx("ornament ready mw-instruments", collapsed && "collapsed")}
      aria-label="Page instruments"
      data-selection-track="instruments"
      {...CORNER.control}
    >
      <span className="ornament-surface mw-instrument-surface" aria-hidden />
      <div
        ref={itemsRef}
        className="ornament-items mw-instrument-items"
        data-selection-items=""
        inert={collapsed || undefined}
      >
        <TabIndicator
          variant="instruments"
          geometry={geometry}
          ready={ready}
          reducedMotion={useReducedMotionConfig() ?? false}
        />
        {panes.map(({ id, label, ariaLabel, title, Icon, count }) => {
          const active = inspectorOpen && inspectorPane === id;
          return (
            <Button
              key={id}
              variant="bare"
              className={clsx("oinst mw-instrument", active && "on")}
              disabled={reviewPending}
              data-selection-value={id}
              {...CORNER.fill}
              title={title}
              aria-label={ariaLabel}
              aria-pressed={active}
              onClick={() => (active ? setInspectorVisibility(false) : openInspectorPane(id))}
            >
              <Icon className="mw-instrument-icon" size={ICON.SM} aria-hidden />
              <span>{label}</span>
              {count !== undefined && <span className="oc mw-instrument-count">{count}</span>}
            </Button>
          );
        })}
        <span className="odiv mw-instrument-divider" aria-hidden />
        <Tooltip
          label={readOnly ? "Read-only page" : "Edit source"}
          shortcut={readOnly ? undefined : shortcutCaps("editMemoryPage")}
        >
          <Button
            iconOnly
            size="sm"
            tooltipDisabled
            active={editing && !reviewing}
            className="mw-instrument-edit"
            aria-label="Edit memory note"
            aria-pressed={editing && !reviewing}
            disabled={
              pageMutationPending ||
              (!editing && (!detail?.editable || detail.editableContent == null))
            }
            onClick={editing ? closeEditor : beginEditing}
          >
            <SquarePen aria-hidden />
          </Button>
        </Tooltip>
        <Button
          iconOnly
          size="sm"
          iconFootprint="padded"
          title="Page actions"
          aria-label="Page actions"
          aria-haspopup="menu"
          disabled={
            editing || pageMutationPending || reviewPending || !detail?.editable || !detail.pageId
          }
          onClick={(event) => {
            if (detail) openPageMenu({ ...menuUnder(event, "start"), page: detail });
          }}
        >
          <MoreHorizontal size={ICON.MD} aria-hidden />
        </Button>
      </div>
      <Button
        iconOnly
        size="sm"
        className="mw-instrument-collapse absolute! top-[var(--selection-track-padding)] right-[var(--selection-track-padding)]"
        title={collapsed ? "Expand instruments" : "Compact instruments"}
        aria-label={collapsed ? "Expand instruments" : "Compact instruments"}
        aria-expanded={!collapsed}
        onClick={onToggleCollapsed}
      >
        <IconSwap
          state={collapsed ? "b" : "a"}
          iconA={<ChevronRight size={ICON.MD} aria-hidden />}
          iconB={<ChevronLeft size={ICON.MD} aria-hidden />}
        />
      </Button>
    </div>
  );
}
