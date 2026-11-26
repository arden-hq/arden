import { useRef, useState, type ReactNode, type RefObject } from "react";
import { useMirror } from "@/lib/react/useMirror";
import { ListRow } from "@/components/ui/ListRow";
import { SearchInput } from "@/components/ui/SearchInput";
import { useScrollFade } from "@/components/ui/scrollFade";
import { useDepsChanged } from "@/hooks/useDepsChanged";

/** What one result row shows: the shared ListRow parts. */
export interface PaletteListRow {
  readonly lead?: ReactNode;
  readonly label: ReactNode;
  readonly detail?: ReactNode;
  readonly meta?: ReactNode;
}

/** The search line and keyboard-driven result list of a Palette: arrows move the
 * highlight (stopping at the ends), Enter or a click opens the highlighted row, and
 * the input is a combobox over a listbox of options for screen readers. */
export function PaletteList<T>({
  label,
  placeholder,
  query,
  onQueryChange,
  inputRef,
  listId,
  items,
  itemKey,
  row,
  onOpen,
  empty,
  foot
}: {
  readonly label: string;
  readonly placeholder: string;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly listId: string;
  readonly items: readonly T[];
  readonly itemKey: (item: T) => string;
  readonly row: (item: T) => PaletteListRow;
  readonly onOpen: (item: T) => void;
  /** Shown in place of the rows when there are none. */
  readonly empty?: ReactNode;
  /** Shown after the rows. */
  readonly foot?: ReactNode;
}): React.JSX.Element {
  const [highlighted, setHighlighted] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  useScrollFade(listRef, true);
  if (useDepsChanged([query])) setHighlighted(0);
  const active = Math.min(highlighted, Math.max(0, items.length - 1));
  const optionId = (item: T) => `${listId}-${itemKey(item)}`;
  const current = items[active];

  useMirror(active, () =>
    listRef.current
      ?.querySelector('[role="option"][data-active="true"]')
      ?.scrollIntoView({ block: "nearest" })
  );

  return (
    <>
      <div className="picker-layout__search">
        <SearchInput
          size="command"
          inputRef={inputRef}
          value={query}
          onChange={onQueryChange}
          placeholder={placeholder}
          ariaLabel={label}
          inputProps={{
            role: "combobox",
            "aria-expanded": true,
            "aria-controls": listId,
            "aria-activedescendant": current === undefined ? undefined : optionId(current),
            spellCheck: false,
            onKeyDown: (event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setHighlighted(Math.min(active + 1, Math.max(0, items.length - 1)));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setHighlighted(Math.max(active - 1, 0));
              } else if (event.key === "Enter") {
                event.preventDefault();
                if (current !== undefined) onOpen(current);
              }
            }
          }}
        />
      </div>
      <div
        ref={listRef}
        role="listbox"
        id={listId}
        aria-label={label}
        className="picker-layout__results scroll-thin"
      >
        {items.length === 0
          ? empty
          : items.map((item, index) => {
              const parts = row(item);
              return (
                <ListRow
                  key={itemKey(item)}
                  id={optionId(item)}
                  as="button"
                  density="tall"
                  role="option"
                  aria-selected={index === active}
                  selected={index === active}
                  data-active={index === active ? "true" : undefined}
                  onClick={() => onOpen(item)}
                  onMouseEnter={() => setHighlighted(index)}
                  lead={parts.lead}
                  label={parts.label}
                  detail={parts.detail}
                  meta={parts.meta}
                />
              );
            })}
        {foot}
      </div>
    </>
  );
}
