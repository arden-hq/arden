import type { ComponentProps } from "react";
import { ContextMenuItem, MenuHeading } from "@/components/ui/MenuItem";
import { ariaShortcut } from "@/lib/format/shortcut";
import { nestedOpener } from "@/components/ui/nestedOpener";
import {
  isDivider,
  type MenuAction,
  type MenuDivider,
  type MenuEntry,
  type MenuSubmenu,
  MENU_DIVIDER_TYPE
} from "@/lib/menu/model";
import { ICON } from "@/lib/theme/icons";

export function ContextMenuRows({
  entries,
  onClose,
  openView
}: {
  entries: readonly MenuEntry[];
  onClose: () => void;
  openView: (id: string) => void;
}): React.JSX.Element[] {
  return entries.map((entry, index) => {
    if (isDivider(entry)) return <EntryDivider key={`${entry.id}:${index}`} entry={entry} />;
    if ("children" in entry) {
      return (
        <SubmenuRow
          key={entry.id}
          entry={entry}
          {...nestedOpener(entry.id)}
          onClick={() => openView(entry.id)}
        />
      );
    }
    return (
      <MenuActionItem
        key={entry.id}
        entry={entry}
        sub={entry.keepOpen}
        {...(entry.keepOpen ? nestedOpener(entry.id) : {})}
        onClick={() => {
          if (!entry.keepOpen) onClose();
          entry.run();
          if (entry.keepOpen) openView(entry.id);
        }}
      />
    );
  });
}

export function EntryDivider({ entry }: { entry: MenuDivider }): React.JSX.Element {
  switch (entry.type) {
    case MENU_DIVIDER_TYPE.separator:
      return <div className="arden-context-menu__separator" role="separator" />;
    case MENU_DIVIDER_TYPE.heading:
      return <MenuHeading>{entry.label}</MenuHeading>;
    case MENU_DIVIDER_TYPE.field:
      return <>{entry.node}</>;
  }
}

export function SubmenuRow({
  entry,
  ...props
}: { entry: MenuSubmenu } & Omit<
  ComponentProps<typeof ContextMenuItem>,
  "children"
>): React.JSX.Element {
  const Icon = entry.icon;
  return (
    <ContextMenuItem
      role="menuitem"
      tabIndex={-1}
      aria-haspopup="menu"
      sub
      leading={Icon ? <Icon size={ICON.SM} aria-hidden /> : undefined}
      trailing={entry.tag === undefined ? undefined : <MenuValue>{entry.tag}</MenuValue>}
      {...props}
    >
      {entry.label}
    </ContextMenuItem>
  );
}

function MenuValue({ children }: { children: string }) {
  return <span className="arden-context-menu__value">{children}</span>;
}

export function MenuActionItem({
  entry,
  ...props
}: { entry: MenuAction } & Omit<
  ComponentProps<typeof ContextMenuItem>,
  "children"
>): React.JSX.Element {
  const Icon = entry.icon;
  const leading = Icon ? <Icon size={ICON.SM} aria-hidden /> : entry.mark;
  const twoLines = entry.hint !== undefined || entry.suffix !== undefined;
  return (
    <ContextMenuItem
      role={entry.checked === undefined ? "menuitem" : "menuitemradio"}
      checked={entry.checked}
      tabIndex={-1}
      data-tone={entry.tone}
      disabled={entry.disabled}
      aria-keyshortcuts={ariaShortcut(entry.shortcut)}
      shortcut={entry.shortcut || undefined}
      leading={leading}
      trailing={entry.tag === undefined ? undefined : <MenuValue>{entry.tag}</MenuValue>}
      rich={twoLines}
      tall={entry.hint !== undefined}
      {...props}
    >
      {twoLines ? (
        <span className="arden-context-menu__text">
          <span>
            {entry.label}
            {entry.suffix !== undefined && <small data-suffix>{` ${entry.suffix}`}</small>}
          </span>
          {entry.hint !== undefined && <small>{entry.hint}</small>}
        </span>
      ) : (
        entry.label
      )}
    </ContextMenuItem>
  );
}
