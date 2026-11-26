import "@/components/ui/swatches.css";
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
      className="arden-swatches"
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
          className="arden-swatch"
          style={withCssVars({ "--swatch-fill": option.fill })}
          onClick={() => onChange(option.value)}
        />
      ))}
    </div>
  );
}
