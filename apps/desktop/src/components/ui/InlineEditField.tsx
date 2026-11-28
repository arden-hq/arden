import { afterFrames } from "@/lib/dom/schedule";
import { useAfterFrames } from "@/lib/react/useFrames";
import { useRef, useState } from "react";
import { isImeKey } from "@/lib/dom/keyboard";

export function InlineEditField({
  id,
  value,
  onChange,
  onCommit,
  onCancel,
  label,
  placeholder,
  readOnly,
  tabIndex,
  autoFocus,
  selectOnMount
}: {
  id?: string;
  value: string;
  onChange: (next: string) => void;
  onCommit?: (() => void) | undefined;
  onCancel?: (() => void) | undefined;
  label: string;
  placeholder?: string | undefined;
  readOnly?: boolean | undefined;
  tabIndex?: number | undefined;
  autoFocus?: boolean | undefined;
  selectOnMount?: boolean;
}): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null);
  const settled = useRef(false);
  const original = useRef(value);
  const [opener] = useState(() => document.activeElement);
  const arrivesFocused = autoFocus === true || selectOnMount === true;

  const handBack = () => {
    if (!arrivesFocused) return;
    afterFrames(1, () => {
      if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body)
        opener.focus();
    });
  };

  useAfterFrames(() => inputRef.current?.select(), selectOnMount ? 1 : null);

  const settle = (finish: (() => void) | undefined) => {
    if (settled.current) return;
    settled.current = true;
    finish?.();
  };

  return (
    <input
      ref={inputRef}
      id={id}
      className="inline-edit absolute inset-0 w-full min-w-0 h-full my-0 py-0 ps-[var(--inline-edit-start,0)] pe-[var(--inline-edit-end,0)] border-0 rounded-[inherit] outline-none text-ink bg-transparent shadow-none caret-[var(--accent)] type-[inherit] [letter-spacing:inherit] text-ellipsis transition-[background,box-shadow] duration-[var(--motion-snap)] ease-[var(--smooth-out)] hover:not-read-only:bg-[var(--state-hover-bg)] focus:not-read-only:bg-[var(--inline-edit-fill)] placeholder:text-ink-soft read-only:text-ink-soft"
      aria-label={label}
      value={value}
      placeholder={placeholder}
      readOnly={readOnly}
      tabIndex={tabIndex}
      autoFocus={autoFocus}
      spellCheck={false}
      onFocus={() => {
        settled.current = false;
        original.current = value;
      }}
      onChange={(event) => onChange(event.target.value)}
      onBlur={() => settle(onCommit)}
      onKeyDown={(event) => {
        if (isImeKey(event)) return;
        if (event.key === "Enter") {
          event.preventDefault();
          settle(onCommit);
          event.currentTarget.blur();
          handBack();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          settled.current = true;
          onChange(original.current);
          onCancel?.();
          event.currentTarget.blur();
          handBack();
        }
      }}
    />
  );
}
