import clsx from "clsx";
import { withCssVars } from "@/lib/dom/cssVars";
import { radioGroupKeyDown } from "@/lib/dom/radioKeyboard";

export interface SwatchOption<T extends string> {
  readonly value: T;
  readonly name: string;
  readonly fill: string;
}

export function Swatches<T extends string>({
  label,
  value,
  options,
  onChange,
  size = "standard",
  appearance = "plain"
}: {
  readonly label: string;
  readonly value: T;
  readonly options: readonly SwatchOption<T>[];
  readonly onChange: (value: T) => void;
  readonly size?: "standard" | "compact";
  readonly appearance?: "plain" | "outlined";
}): React.JSX.Element {
  const byValue = new Map(options.map((option) => [option.value as string, option.value]));
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex flex-wrap items-center gap-2"
      data-size={size}
      data-appearance={appearance}
      onKeyDown={(event) =>
        radioGroupKeyDown(event, value, (next) => {
          const option = byValue.get(next);
          if (option !== undefined) onChange(option);
        })
      }
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          aria-label={option.name}
          title={option.name}
          data-value={option.value}
          tabIndex={option.value === value ? 0 : -1}
          className={clsx(
            "relative flex-none rounded-circle [[data-corners=square]_&]:rounded-square outline-none transition-transform duration-[var(--motion-snap)] ease-[var(--smooth-out)] active:scale-[var(--press-scale)] focus-visible:shadow-[var(--focus-ring)] aria-checked:outline-[1.5px] aria-checked:outline-solid aria-checked:outline-ink aria-checked:outline-offset-[calc(var(--space-1)-1.5px)] before:content-[''] before:absolute before:inset-0 before:rounded-[inherit] before:bg-[var(--swatch-fill)]",
            size === "compact" ? "size-5.5" : "size-6",
            appearance === "outlined"
              ? "before:shadow-[inset_0_0_0_1px_var(--line)]"
              : "before:shadow-[inset_0_0_0_1px_var(--control-edge)]"
          )}
          style={withCssVars({ "--swatch-fill": option.fill })}
          onClick={() => onChange(option.value)}
        />
      ))}
    </div>
  );
}
