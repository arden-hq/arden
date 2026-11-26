import clsx from "clsx";
import { shortcutCaps } from "@/lib/shell/shortcuts";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import {
  ChevronLeft,
  ChevronRight,
  Clock,
  Link01,
  MoreHorizontal,
  SquarePen
} from "@/components/icons";
import { IconSwap } from "@/components/ui/IconSwap";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import {
  type MemoryInspectorPane,
  INSPECTOR_PANE
} from "@/features/memory/components/memoryInspectorPane";
import type { MemoryArtifactDetail } from "@/features/memory/lib/notebookTypes";
import { useRef, type ReactNode } from "react";
import { useReducedMotionConfig } from "motion/react";
import { TabIndicator } from "@/components/ui/TabIndicator";
import { useSelectionIndicator } from "@/components/ui/useSelectionIndicator";
import { CORNER } from "@/components/layout/corners";
import { ICON } from "@/lib/theme/icons";

export type MemoryPageContextMenuState = MenuAt & {
  page: MemoryArtifactDetail;
};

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
  const reducedMotion = useReducedMotionConfig() ?? false;
  const { geometry, ready } = useSelectionIndicator({
    containerRef: itemsRef,
    value: inspectorOpen ? inspectorPane : undefined,
    kind: "instruments"
  });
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
          reducedMotion={reducedMotion}
        />
        <Button
          variant="bare"
          className={clsx(
            "oinst mw-instrument",
            inspectorOpen && inspectorPane === INSPECTOR_PANE.links && "on"
          )}
          disabled={reviewPending}
          data-selection-value="links"
          {...CORNER.fill}
          title="Links"
          aria-label={`Links, ${outgoingLinks}`}
          aria-pressed={inspectorOpen && inspectorPane === INSPECTOR_PANE.links}
          onClick={() => {
            if (inspectorOpen && inspectorPane === INSPECTOR_PANE.links)
              setInspectorVisibility(false);
            else openInspectorPane("links");
          }}
        >
          <Link01 className="mw-instrument-icon" size={ICON.SM} aria-hidden />
          <span>Links</span>
          <span className="oc mw-instrument-count">{outgoingLinks}</span>
        </Button>
        <Button
          variant="bare"
          className={clsx(
            "oinst mw-instrument",
            inspectorOpen && inspectorPane === INSPECTOR_PANE.activity && "on"
          )}
          disabled={reviewPending}
          data-selection-value="activity"
          {...CORNER.fill}
          aria-label="Activity"
          aria-pressed={inspectorOpen && inspectorPane === INSPECTOR_PANE.activity}
          onClick={() => {
            if (inspectorOpen && inspectorPane === INSPECTOR_PANE.activity)
              setInspectorVisibility(false);
            else openInspectorPane("activity");
          }}
        >
          <Clock className="mw-instrument-icon" size={ICON.SM} aria-hidden />
          <span>Activity</span>
        </Button>
        <span className="odiv mw-instrument-divider" aria-hidden />
        <Tooltip
          label={
            !editing && detail && (!detail.editable || detail.editableContent == null)
              ? "Read-only page"
              : "Edit source"
          }
          shortcut={
            !editing && detail && (!detail.editable || detail.editableContent == null)
              ? undefined
              : shortcutCaps("editMemoryPage")
          }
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
            onClick={() => {
              if (editing) closeEditor();
              else beginEditing();
            }}
          >
            <SquarePen aria-hidden />
          </Button>
        </Tooltip>
        {!editing && detail?.editable && detail.pageId && (
          <Button
            iconOnly
            size="sm"
            iconFootprint="padded"
            title="Page actions"
            aria-label="Page actions"
            aria-haspopup="menu"
            disabled={pageMutationPending || reviewPending}
            onClick={(event) => openPageMenu({ ...menuUnder(event, "start"), page: detail })}
          >
            <MoreHorizontal size={ICON.MD} aria-hidden />
          </Button>
        )}
      </div>
      <Button
        iconOnly
        size="sm"
        className="mw-instrument-collapse"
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
