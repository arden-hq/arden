import { afterFrames } from "@/lib/dom/schedule";
import { useAfterFrames } from "@/lib/react/useFrames";
import { useRef, useState } from "react";
import { isImeKey } from "@/lib/dom/keyboard";
import { KEY } from "@/lib/dom/keys";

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
        if (event.key === KEY.enter) {
          event.preventDefault();
          settle(onCommit);
          event.currentTarget.blur();
          handBack();
        } else if (event.key === KEY.escape) {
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
