import clsx from "clsx";
import {
  useRef,
  type ClipboardEvent,
  type HTMLAttributes,
  type KeyboardEvent,
  type Ref
} from "react";
import { useMergedRef } from "@/hooks/useMergedRef";
import { useScrollFade } from "@/components/ui/scrollFade";
import { isImeKey } from "@/lib/dom/keyboard";

export function RichTextField({
  ref,
  empty = false,
  placeholder,
  completion,
  className,
  onKeyDown,
  onPaste,
  ...rest
}: Omit<
  HTMLAttributes<HTMLDivElement>,
  "role" | "contentEditable" | "suppressContentEditableWarning"
> & {
  ref?: Ref<HTMLDivElement> | undefined;
  empty?: boolean;
  placeholder?: string | undefined;
  completion?: string | undefined;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  onPaste?: (event: ClipboardEvent<HTMLDivElement>) => void;
}): React.JSX.Element {
  const editorRef = useRef<HTMLDivElement>(null);
  const setRef = useMergedRef(editorRef, ref);
  useScrollFade(editorRef, true);
  return (
    <div
      {...rest}
      ref={setRef}
      role="textbox"
      aria-multiline="true"
      contentEditable
      suppressContentEditableWarning
      data-empty={empty ? "true" : undefined}
      data-placeholder={placeholder}
      data-completion={completion}
      className={clsx(
        "relative min-h-[1lh] whitespace-pre-wrap [overflow-wrap:break-word] data-[empty=true]:before:content-[attr(data-placeholder)] data-[empty=true]:before:absolute data-[empty=true]:before:max-w-full data-[empty=true]:before:text-[color:var(--placeholder)] data-[empty=true]:before:pointer-events-none data-[completion]:after:content-[attr(data-completion)] data-[completion]:after:text-[color:var(--placeholder)] data-[completion]:after:pointer-events-none",
        className
      )}
      onKeyDown={(event) => {
        if (isImeKey(event)) return;
        onKeyDown?.(event);
      }}
      onPaste={(event) => {
        onPaste?.(event);
        if (event.defaultPrevented) return;
        event.preventDefault();
        document.execCommand("insertText", false, event.clipboardData.getData("text/plain"));
      }}
    />
  );
}
