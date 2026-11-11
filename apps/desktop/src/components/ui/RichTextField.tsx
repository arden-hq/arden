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
import "@/components/ui/rich-text-field.css";
import "@/components/layout/rich-text-field.css";
import { isImeKey } from "@/lib/dom/keyboard";

export function RichTextField({
  ref,
  appearance = "bare",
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
  appearance?: "bare" | "field";
  empty?: boolean;
  placeholder?: string | undefined;
  /** Muted text shown after the last character: the rest of a suggestion. */
  completion?: string | undefined;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  onPaste?: (event: ClipboardEvent<HTMLDivElement>) => void;
}) {
  const editorRef = useRef<HTMLDivElement>(null);
  const setRef = useMergedRef(editorRef, ref);
  useScrollFade(editorRef, true);
  const editor = (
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
        "rich-text-field",
        appearance === "field" && "rich-text-field__body",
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
  return appearance === "field" ? (
    <div
      className="rich-text-field-frame arden-field scroll-frame"
      onPointerDown={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        editorRef.current?.focus();
      }}
    >
      {editor}
    </div>
  ) : (
    editor
  );
}
