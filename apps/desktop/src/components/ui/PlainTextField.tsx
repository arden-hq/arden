import { useRef, type ComponentProps } from "react";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { RichTextField } from "@/components/ui/RichTextField";
import { useMergedRef } from "@/hooks/useMergedRef";
import { placeCaretAtEnd } from "@/lib/dom/caret";
import { readPlainText } from "@/lib/dom/plainText";
import { INPUT_EVENT_TYPE } from "@/lib/dom/inputEventType";

export function PlainTextField({
  ref,
  value,
  onValueChange,
  readOnly = false,
  onInput,
  onBeforeInput,
  ...rest
}: Omit<ComponentProps<typeof RichTextField>, "empty" | "children"> & {
  value: string;
  onValueChange: (value: string) => void;
  readOnly?: boolean;
}): React.JSX.Element {
  const own = useRef<HTMLDivElement>(null);
  const setRef = useMergedRef(own, ref);
  useAfterLayout(() => {
    const el = own.current;
    if (!el || readPlainText(el) === value) return;
    el.textContent = value;
    if (document.activeElement === el) placeCaretAtEnd(el);
  }, [value]);
  return (
    <RichTextField
      {...rest}
      ref={setRef}
      empty={value.length === 0}
      aria-readonly={readOnly || undefined}
      onInput={(event) => {
        onInput?.(event);
        onValueChange(readPlainText(event.currentTarget));
      }}
      onBeforeInput={(event) => {
        onBeforeInput?.(event);
        if (event.defaultPrevented) return;
        if (readOnly) {
          event.preventDefault();
          return;
        }
        if (event.nativeEvent.inputType === INPUT_EVENT_TYPE.insertParagraph) {
          event.preventDefault();
          document.execCommand("insertLineBreak");
        }
      }}
    />
  );
}
