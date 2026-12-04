import {
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from "react";
import { useLatest } from "@/lib/react/useLatest";
import { useMirror } from "@/lib/react/useMirror";
import { ListRow } from "@/components/ui/ListRow";
import { SearchInput } from "@/components/ui/SearchInput";
import { useScrollFade } from "@/components/ui/scrollFade";

export interface PaletteListRow {
  readonly lead?: ReactNode;
  readonly label: ReactNode;
  readonly detail?: ReactNode;
  readonly meta?: ReactNode;
}

const PaletteListRowItem = memo(function PaletteListRowItem({
  id,
  index,
  active,
  parts,
  onOpenIndex,
  onHighlight
}: {
  readonly id: string;
  readonly index: number;
  readonly active: boolean;
  readonly parts: PaletteListRow;
  readonly onOpenIndex: (index: number) => void;
  readonly onHighlight: (index: number) => void;
}): React.JSX.Element {
  return (
    <ListRow
      id={id}
      as="button"
      density="tall"
      role="option"
      aria-selected={active}
      selected={active}
      data-active={active ? "true" : undefined}
      data-picker-row="true"
      onClick={() => onOpenIndex(index)}
      onMouseEnter={() => onHighlight(index)}
      lead={parts.lead}
      label={parts.label}
      detail={parts.detail}
      meta={parts.meta}
    />
  );
});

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
  readonly empty?: ReactNode;
  readonly foot?: ReactNode;
}): React.JSX.Element {
  const [selection, setSelection] = useState<{ readonly query: string; readonly index: number }>({
    query,
    index: 0
  });
  const listRef = useRef<HTMLDivElement>(null);
  useScrollFade(listRef, true);
  const highlighted = selection.query === query ? selection.index : 0;
  const active = Math.min(highlighted, Math.max(0, items.length - 1));
  const queryRef = useLatest(query);
  const itemsRef = useLatest(items);
  const onOpenRef = useLatest(onOpen);

  const selectIndex = useCallback(
    (index: number) => {
      setSelection({ query: queryRef.current, index });
    },
    [queryRef]
  );

  const openIndex = useCallback(
    (index: number) => {
      const item = itemsRef.current[index];
      if (item !== undefined) onOpenRef.current(item);
    },
    [itemsRef, onOpenRef]
  );

  const rows = useMemo(
    () =>
      items.map((item) => {
        const key = itemKey(item);
        return { key, id: `${listId}-${key}`, parts: row(item) };
      }),
    [items, itemKey, listId, row]
  );
  const currentRow = rows[active];

  useMirror(active, () => {
    const id = currentRow?.id;
    if (id !== undefined) document.getElementById(id)?.scrollIntoView({ block: "nearest" });
  });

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
            "aria-activedescendant": currentRow?.id,
            spellCheck: false,
            onKeyDown: (event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                selectIndex(Math.min(active + 1, Math.max(0, rows.length - 1)));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                selectIndex(Math.max(active - 1, 0));
              } else if (event.key === "Enter") {
                event.preventDefault();
                openIndex(active);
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
        {rows.length === 0
          ? empty
          : rows.map((entry, index) => (
              <PaletteListRowItem
                key={entry.key}
                id={entry.id}
                index={index}
                active={index === active}
                parts={entry.parts}
                onOpenIndex={openIndex}
                onHighlight={selectIndex}
              />
            ))}
        {foot}
      </div>
    </>
  );
}
