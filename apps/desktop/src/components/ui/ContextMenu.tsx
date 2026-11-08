import { useId, useRef, useState } from "react";
import { NestedViews } from "@/components/ui/NestedViews";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { HOLD } from "@/lib/motion/tokens";
import {
  ContextMenuRows,
  EntryDivider,
  MenuActionItem,
  SubmenuRow
} from "@/components/ui/ContextMenuRows";
import { contextMenuViews } from "@/components/ui/contextMenuViews";
import { isDivider, type MenuEntry, type MenuSubmenu } from "@/lib/menu/model";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { MENU_TRIGGER_GAP, type MenuAt } from "@/components/ui/menuAt";

export interface ContextMenuPosition {
  x: number;
  y: number;
  trigger: HTMLElement;
  source: "pointer" | "keyboard";
}

function anchorOf(state: MenuAt | null) {
  if (state === null) return { anchor: { x: 0, y: 0 } };
  if ("under" in state) return { anchor: state.under, align: state.align, gap: MENU_TRIGGER_GAP };
  return { anchor: state };
}

export function ContextMenu({
  state,
  onClose,
  entries,
  ariaLabel = "Context actions",
  className,
  dismissGroup: group,
  drill = false
}: {
  state: MenuAt | null;
  onClose: () => void;
  entries: readonly MenuEntry[];
  ariaLabel?: string | undefined;
  className?: string | undefined;
  dismissGroup?: string | undefined;
  drill?: boolean | undefined;
}) {
  const ownGroup = useId();
  const dismissGroup = group ?? ownGroup;
  const [depth, setDepth] = useState(0);
  const [sub, setSub] = useState<{ id: string; row: DOMRect; keyboard: boolean } | null>(null);
  const subCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const rootChanged = useDepsChanged([state]);
  if (rootChanged && !state) setSub(null);

  const cancelSubClose = () => {
    if (subCloseTimer.current !== null) {
      clearTimeout(subCloseTimer.current);
      subCloseTimer.current = null;
    }
  };

  const scheduleSubClose = () => {
    cancelSubClose();
    subCloseTimer.current = setTimeout(() => setSub(null), HOLD.aim * 1000);
  };

  const openSub = (entry: { id: string }, element: HTMLElement, keyboard: boolean) => {
    cancelSubClose();
    const rect = element.getBoundingClientRect();
    setSub({
      id: entry.id,
      row: new DOMRect(rect.left + 4, rect.top - 5, rect.width - 8, rect.height),
      keyboard
    });
  };

  const subEntry =
    sub && !drill
      ? entries.find((entry): entry is MenuSubmenu => "children" in entry && entry.id === sub.id)
      : undefined;

  return (
    <>
      <AnchoredPopover
        dismissGroup={dismissGroup}
        open={!!state}
        onClose={onClose}
        {...anchorOf(state)}
        variant="context-menu"
        {...(className === undefined ? {} : { className })}
        {...(depth > 0 ? { role: "dialog" as const } : {})}
        ariaLabel={ariaLabel}
        focusOnOpen={state?.source === "keyboard"}
        restoreFocusTarget={state?.trigger ?? null}
      >
        {drill ? (
          <NestedViews views={contextMenuViews(entries, { onClose })} onDepthChange={setDepth}>
            {(openView) => (
              <ContextMenuRows entries={entries} onClose={onClose} openView={openView} />
            )}
          </NestedViews>
        ) : (
          entries.map((entry) => {
            if (isDivider(entry)) return <EntryDivider key={entry.id} entry={entry} />;
            if ("children" in entry) {
              return (
                <SubmenuRow
                  key={entry.id}
                  entry={entry}
                  aria-expanded={sub?.id === entry.id}
                  onMouseEnter={(event) => openSub(entry, event.currentTarget, false)}
                  onMouseLeave={scheduleSubClose}
                  onClick={(event) => openSub(entry, event.currentTarget, false)}
                  onKeyDown={(event) => {
                    if (event.key !== "ArrowRight" && event.key !== "Enter") return;
                    event.preventDefault();
                    event.stopPropagation();
                    openSub(entry, event.currentTarget, true);
                  }}
                />
              );
            }
            return (
              <MenuActionItem
                key={entry.id}
                entry={entry}
                onMouseEnter={scheduleSubClose}
                onClick={() => {
                  if (!entry.keepOpen) onClose();
                  entry.run();
                }}
              />
            );
          })
        )}
      </AnchoredPopover>

      <AnchoredPopover
        dismissGroup={dismissGroup}
        open={!!state && !!subEntry}
        onClose={() => setSub(null)}
        anchor={sub?.row ?? { x: 0, y: 0 }}
        side="inline"
        gap={0}
        variant="context-menu"
        ariaLabel={subEntry?.label ?? "Submenu"}
        focusOnOpen={sub?.keyboard ?? false}
      >
        <div onMouseEnter={cancelSubClose} onMouseLeave={scheduleSubClose}>
          {(subEntry?.children ?? []).map((child) => (
            <MenuActionItem
              key={child.id}
              entry={child}
              onClick={() => {
                onClose();
                child.run();
              }}
              onKeyDown={(event) => {
                if (event.key !== "ArrowLeft") return;
                event.preventDefault();
                event.stopPropagation();
                setSub(null);
              }}
            />
          ))}
        </div>
      </AnchoredPopover>
    </>
  );
}
