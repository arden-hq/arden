import { useRef, type InputHTMLAttributes, type Ref, type TextareaHTMLAttributes } from "react";
import { useMergedRef } from "@/hooks/useMergedRef";
import { useScrollFade } from "@/components/ui/scrollFade";
import clsx from "clsx";

const NOTE_FIELD_CLASS =
  "arden-note-field w-full p-0 border-0 outline-none text-ink bg-transparent [font:var(--type-body)] resize-none placeholder:text-[var(--placeholder)]";

export function NoteInput({
  ref,
  className,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }): React.JSX.Element {
  return <input ref={ref} className={clsx(NOTE_FIELD_CLASS, className)} {...rest} />;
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
  return <textarea ref={setRef} className={clsx(NOTE_FIELD_CLASS, className)} {...rest} />;
}
