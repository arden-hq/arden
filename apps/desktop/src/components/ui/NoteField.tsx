import { useRef, type InputHTMLAttributes, type Ref, type TextareaHTMLAttributes } from "react";
import { useMergedRef } from "@/hooks/useMergedRef";
import { useScrollFade } from "@/components/ui/scrollFade";
import clsx from "clsx";

export function NoteInput({
  ref,
  className,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }): React.JSX.Element {
  return <input ref={ref} className={clsx("arden-note-field", className)} {...rest} />;
}

export function NoteTextarea({
  ref,
  className,
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement> & {
  ref?: Ref<HTMLTextAreaElement>;
}): React.JSX.Element {
  const field = useRef<HTMLTextAreaElement>(null);
  const setRef = useMergedRef(field, ref);
  useScrollFade(field, true, rest.value);
  return <textarea ref={setRef} className={clsx("arden-note-field", className)} {...rest} />;
}
