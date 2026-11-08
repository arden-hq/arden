import { useEffect, useRef, useState } from "react";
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
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const settled = useRef(false);
  const original = useRef(value);
  const [opener] = useState(() => document.activeElement);
  const arrivesFocused = autoFocus === true || selectOnMount === true;

  const handBack = () => {
    if (!arrivesFocused) return;
    requestAnimationFrame(() => {
      if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body)
        opener.focus();
    });
  };

  useEffect(() => {
    if (!selectOnMount) return;
    const frame = requestAnimationFrame(() => inputRef.current?.select());
    return () => cancelAnimationFrame(frame);
  }, [selectOnMount]);

  const settle = (finish: (() => void) | undefined) => {
    if (settled.current) return;
    settled.current = true;
    finish?.();
  };

  return (
    <input
      ref={inputRef}
      id={id}
      className="inline-edit"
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
