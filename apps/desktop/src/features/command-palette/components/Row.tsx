import { ChevronRight } from "@/components/icons";
import { Command } from "cmdk";
import { ICON } from "@/lib/theme/icons";
import { SpaceName, SpaceStateMark } from "@/components/domain/space-mark/SpaceName";
import { ListRow } from "@/components/ui/ListRow";
import type { CommandEntry } from "@/lib/menu/commandEntries/types";

/** One palette entry: the list row (cmdk owns the pointer and the keyboard
 *  cursor, and says which row is current in `data-selected`). */
export function Row({
  entry,
  optionId,
  onClick
}: {
  entry: CommandEntry;
  optionId?: string;
  onClick: () => void;
}): React.JSX.Element {
  const Icon = entry.icon;
  return (
    <Command.Item
      asChild
      value={entry.id}
      keywords={entry.search.split(" ")}
      id={optionId}
      onMouseDown={(e) => e.preventDefault()}
      onSelect={onClick}
    >
      <ListRow
        className="command-palette__row"
        lead={
          entry.space !== undefined && !entry.hint ? (
            <SpaceStateMark spaceKey={entry.space} size={ICON.MD} />
          ) : (
            <Icon size={ICON.MD} />
          )
        }
        label={entry.label}
        shortcut={entry.shortcut}
        end={
          entry.hint || entry.children
            ? {
                kind: entry.children ? "chevron" : "value",
                node: (
                  <>
                    {entry.hint && (
                      <span className="command-palette__row-hint">
                        {entry.space === undefined ? (
                          entry.hint
                        ) : (
                          <SpaceName spaceKey={entry.space}>{entry.hint}</SpaceName>
                        )}
                      </span>
                    )}
                    {entry.children && (
                      <ChevronRight
                        size={ICON.XS}
                        className="command-palette__row-chevron"
                        aria-hidden
                      />
                    )}
                  </>
                )
              }
            : undefined
        }
      />
    </Command.Item>
  );
}
