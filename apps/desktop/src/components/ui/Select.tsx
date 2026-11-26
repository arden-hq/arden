import { afterFrames } from "@/lib/dom/schedule";
import { useAfterFrames } from "@/lib/react/useFrames";
import { useRef, useState, type KeyboardEvent } from "react";
import { ListRow } from "@/components/ui/ListRow";
import { ChevronDown } from "@/components/icons";
import { ChoiceCheck } from "@/components/ui/ChoiceCheck";
import clsx from "clsx";
import { ICON } from "@/lib/theme/icons";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { FieldGroup } from "@/components/ui/FieldGroup";
import "@/components/layout/field-controls.css";
import { KEY } from "@/lib/dom/keys";

interface SelectOption<T extends string> {
  value: T;
  label: string;
  description?: string;
}

interface SelectProps<T extends string> {
  value: NoInfer<T> | "";
  onChange: (value: T) => void;
  options: ReadonlyArray<SelectOption<T>>;
  "aria-label"?: string;
  label?: string;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  size?: "sm" | "md";
  appearance?: SelectPropsAppearance;
}

const SELECT_PROPS_APPEARANCE = { field: "field", sentenceWord: "sentence-word" } as const;
type SelectPropsAppearance = (typeof SELECT_PROPS_APPEARANCE)[keyof typeof SELECT_PROPS_APPEARANCE];

export function Select<T extends string>({
  value,
  onChange,
  options,
  "aria-label": ariaLabel,
  label,
  placeholder = "Select…",
  className,
  disabled = false,
  size = "md",
  appearance = "field"
}: SelectProps<T>): React.JSX.Element {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const typeahead = useRef<{ query: string; at: number }>({ query: "", at: 0 });

  const selected = options.find((o) => o.value === value);
  const selectedIndex = options.findIndex((o) => o.value === value);

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  const select = (v: T) => {
    onChange(v);
    setOpen(false);
    afterFrames(1, () => triggerRef.current?.focus());
  };

  useAfterFrames(
    () => {
      const items = listRef.current?.querySelectorAll<HTMLElement>('[role="option"]');
      if (!items || items.length === 0) return;
      (items[selectedIndex >= 0 ? selectedIndex : 0] ?? items[0])?.focus();
    },
    open ? 1 : null,
    { restartOn: [selectedIndex] }
  );

  const onTriggerKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (
      !open &&
      (e.key === KEY.arrowDown ||
        e.key === KEY.arrowUp ||
        e.key === KEY.enter ||
        e.key === KEY.space)
    ) {
      e.preventDefault();
      setOpen(true);
    }
  };

  const focusOption = (index: number) => {
    const items = listRef.current?.querySelectorAll<HTMLElement>('[role="option"]');
    items?.[index]?.focus();
  };

  const onListKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const count = options.length;
    if (count === 0) return;
    const current = options.findIndex(
      (o) => o.value === (e.target as HTMLElement).getAttribute("data-value")
    );
    const idx = current === -1 ? 0 : current;

    if (e.key === KEY.arrowDown) {
      e.preventDefault();
      focusOption((idx + 1) % count);
    } else if (e.key === KEY.arrowUp) {
      e.preventDefault();
      focusOption((idx - 1 + count) % count);
    } else if (e.key === KEY.home) {
      e.preventDefault();
      focusOption(0);
    } else if (e.key === KEY.end) {
      e.preventDefault();
      focusOption(count - 1);
    } else if (e.key === KEY.enter || e.key === KEY.space) {
      e.preventDefault();
      const option = options[current];
      if (option !== undefined) select(option.value);
    } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const now = e.timeStamp;
      const ta = typeahead.current;
      ta.query = now - ta.at > 500 ? e.key : ta.query + e.key;
      ta.at = now;
      const q = ta.query.toLowerCase();
      const match = options.findIndex((o) => o.label.toLowerCase().startsWith(q));
      if (match !== -1) focusOption(match);
    }
  };

  const listName = ariaLabel ?? label;
  const trigger = (binding?: { id: string; "aria-describedby": string | undefined }) => (
    <button
      ref={triggerRef}
      type="button"
      role="combobox"
      {...binding}
      data-size={size}
      data-appearance={appearance}
      aria-haspopup="listbox"
      aria-expanded={open}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => setOpen((v) => !v)}
      onKeyDown={onTriggerKeyDown}
      className={clsx("arden-field inline-flex items-center justify-between", className)}
    >
      <span
        className={clsx("min-w-0 flex-1 truncate text-left", selected ? "text-ink" : "text-muted")}
      >
        {selected?.label ?? placeholder}
      </span>
      <ChevronDown
        size={ICON.SM}
        className={clsx(
          "shrink-0 text-muted transition-transform duration-palette ease-out",
          open && "rotate-180"
        )}
      />
    </button>
  );

  return (
    <>
      {label === undefined || appearance !== SELECT_PROPS_APPEARANCE.field ? (
        trigger()
      ) : (
        <FieldGroup kind="input" size={size} appearance="field" label={label}>
          {(binding) => trigger(binding)}
        </FieldGroup>
      )}

      <AnchoredPopover
        open={open}
        onClose={close}
        anchor={triggerRef}
        {...(listName === undefined ? {} : { ariaLabel: listName })}
        cap="min(20rem, 60vh)"
        padding="tight"
        className="min-w-[var(--select-measure)]"
      >
        <div
          ref={listRef}
          role="listbox"
          aria-label={listName}
          onKeyDown={onListKeyDown}
          className="flex flex-col gap-0.5 outline-none"
        >
          {options.map((opt) => (
            <SelectItem
              key={opt.value}
              option={opt}
              selected={opt.value === value}
              tabbable={opt.value === value || (selectedIndex === -1 && opt === options[0])}
              onSelect={() => select(opt.value)}
            />
          ))}
        </div>
      </AnchoredPopover>
    </>
  );
}

function SelectItem<T extends string>({
  option,
  selected,
  tabbable,
  onSelect
}: {
  option: SelectOption<T>;
  selected: boolean;
  tabbable: boolean;
  onSelect: () => void;
}) {
  return (
    <ListRow
      as="button"
      role="option"
      aria-selected={selected}
      data-value={option.value}
      tabIndex={tabbable ? 0 : -1}
      onClick={onSelect}
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{option.label}</span>
        {option.description && (
          <span className="truncate text-xs text-muted">{option.description}</span>
        )}
      </span>
      {selected && <ChoiceCheck />}
    </ListRow>
  );
}
