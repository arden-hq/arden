import clsx from "clsx";
import type { InputHTMLAttributes, ReactNode, Ref } from "react";
import { Search } from "@/components/icons";
import { Input } from "@/components/ui/Input";
import { Spinner } from "@/components/ui/Spinner";
import { ICON } from "@/lib/theme/icons";
import { DynamicIconSwap } from "@/components/ui/IconSwap";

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

type SearchInputPropsSize = "default" | "compact" | "command";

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
  const command = size === "command";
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
        if (onClose === undefined || event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      placeholder={placeholder}
      aria-label={ariaLabel}
      aria-busy={busy || undefined}
      autoFocus={autoFocus}
      spellCheck={false}
      size={size === "default" ? "md" : size}
      className={clsx(className, fill && "w-full min-w-0 flex-1")}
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
