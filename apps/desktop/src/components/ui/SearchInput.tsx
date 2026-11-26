import clsx from "clsx";
import type { InputHTMLAttributes, ReactNode, Ref } from "react";
import { Search } from "@/components/icons";
import { Input } from "@/components/ui/Input";
import { Spinner } from "@/components/ui/Spinner";
import { ICON } from "@/lib/theme/icons";
import { DynamicIconSwap } from "@/components/ui/IconSwap";
import { KEY } from "@/lib/dom/keys";

interface SearchInputProps {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  ariaLabel?: string;
  autoFocus?: boolean;
  busy?: boolean;
  showClear?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  trailing?: ReactNode;
  className?: string;
  fill?: boolean;
  size?: SearchInputPropsSize;
  onClose?: () => void;
  inputProps?: Omit<
    InputHTMLAttributes<HTMLInputElement>,
    "value" | "onChange" | "type" | "size" | "placeholder" | "width"
  >;
}

const SEARCH_INPUT_PROPS_SIZE = {
  default: "default",
  compact: "compact",
  command: "command"
} as const;
type SearchInputPropsSize = (typeof SEARCH_INPUT_PROPS_SIZE)[keyof typeof SEARCH_INPUT_PROPS_SIZE];

export function SearchInput({
  value,
  onChange,
  placeholder,
  ariaLabel = placeholder,
  autoFocus = false,
  busy = false,
  showClear = true,
  inputRef,
  trailing,
  className,
  fill = false,
  size = "default",
  onClose,
  inputProps
}: SearchInputProps): React.JSX.Element {
  const command = size === SEARCH_INPUT_PROPS_SIZE.command;
  return (
    <Input
      {...(inputRef === undefined ? {} : { ref: inputRef })}
      type="text"
      autoComplete="off"
      {...inputProps}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(event) => {
        inputProps?.onKeyDown?.(event);
        if (onClose === undefined || event.key !== KEY.escape) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      placeholder={placeholder}
      aria-label={ariaLabel}
      aria-busy={busy || undefined}
      autoFocus={autoFocus}
      spellCheck={false}
      size={size === SEARCH_INPUT_PROPS_SIZE.default ? "md" : size}
      className={clsx(className, fill && "arden-field-fill")}
      slotStart={
        command ? undefined : (
          <DynamicIconSwap
            swapKey={busy ? "busy" : "idle"}
            className="arden-field-glyph pointer-events-none"
          >
            {busy ? <Spinner size={ICON.MD} delay={false} /> : <Search size={ICON.MD} />}
          </DynamicIconSwap>
        )
      }
      slotEnd={trailing}
      clearable={showClear && !command}
      onClear={() => onChange("")}
      clearLabel="Clear search"
    />
  );
}
