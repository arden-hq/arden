import { useMemo, useRef, useState, type RefObject } from "react";
import { Select as BaseSelect } from "@base-ui/react/select";
import clsx from "clsx";
import { ChevronDown } from "@/components/icons";
import { ChoiceCheck } from "@/components/ui/ChoiceCheck";
import { FieldGroup } from "@/components/ui/FieldGroup";
import { ListRow } from "@/components/ui/ListRow";
import { useScrollFade } from "@/components/ui/scrollFade";
import { OverlayLayerScope, useOverlayLayer } from "@/lib/dom/overlayStack";
import { ICON } from "@/lib/theme/icons";
import "@/components/layout/field-controls.css";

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

type SelectPropsAppearance = "field" | "sentence-word";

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
  const [open, setOpen] = useState(false);
  const [popupEl, setPopupEl] = useState<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const overlayRef = useMemo<RefObject<HTMLDivElement | null>>(
    () => ({ current: popupEl }),
    [popupEl]
  );
  const overlayLayer = useOverlayLayer(overlayRef, open && popupEl !== null, () => setOpen(false), {
    blocksInput: false
  });
  useScrollFade(listRef, open);

  const selected = options.find((o) => o.value === value);
  const listName = ariaLabel ?? label;

  const trigger = (binding?: { id: string; "aria-describedby": string | undefined }) => (
    <BaseSelect.Trigger
      {...binding}
      data-size={size}
      data-appearance={appearance}
      aria-label={ariaLabel}
      disabled={disabled}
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
    </BaseSelect.Trigger>
  );

  return (
    <BaseSelect.Root
      value={value || null}
      open={open}
      disabled={disabled}
      onOpenChange={setOpen}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      {label === undefined || appearance !== "field" ? (
        trigger()
      ) : (
        <FieldGroup kind="input" size={size} appearance="field" label={label}>
          {(binding) => trigger(binding)}
        </FieldGroup>
      )}
      <BaseSelect.Portal>
        <OverlayLayerScope layer={overlayLayer}>
          <BaseSelect.Positioner
            align="start"
            side="bottom"
            sideOffset={6}
            collisionPadding={16}
            alignItemWithTrigger={false}
            style={{ zIndex: "var(--z-nested)" }}
          >
            <BaseSelect.Popup
              ref={setPopupEl}
              aria-label={listName}
              data-popover-inset="tight"
              style={{ minWidth: "var(--select-measure)" }}
              className="surface-panel surface-popover scroll-frame max-h-[min(20rem,60vh)]"
            >
              <BaseSelect.List
                ref={listRef}
                aria-label={listName}
                className="scroll-frame__body outline-none"
              >
                {options.map((opt) => (
                  <BaseSelect.Item
                    key={opt.value}
                    value={opt.value}
                    render={(props, state) => (
                      <ListRow
                        {...props}
                        interactive
                        selected={state.selected}
                        highlighted={state.highlighted}
                      >
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate">{opt.label}</span>
                          {opt.description && (
                            <span className="truncate text-xs text-muted">{opt.description}</span>
                          )}
                        </span>
                        <BaseSelect.ItemIndicator>
                          <ChoiceCheck />
                        </BaseSelect.ItemIndicator>
                      </ListRow>
                    )}
                  />
                ))}
              </BaseSelect.List>
            </BaseSelect.Popup>
          </BaseSelect.Positioner>
        </OverlayLayerScope>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
