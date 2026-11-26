import "./source-textarea.css";
import type { Ref } from "react";

const SOURCE_TEXTAREA_PLACE = {
  overlay: "overlay",
  flow: "flow"
} as const;
type SourceTextareaPlace = (typeof SOURCE_TEXTAREA_PLACE)[keyof typeof SOURCE_TEXTAREA_PLACE];

export function SourceTextarea({
  ref,
  place,
  value,
  label,
  describedBy,
  spellCheck,
  onChange
}: {
  ref?: Ref<HTMLTextAreaElement>;
  place: SourceTextareaPlace;
  value: string;
  label: string;
  describedBy?: string;
  spellCheck: boolean;
  onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => void;
}): React.JSX.Element {
  return (
    <textarea
      ref={ref}
      className="source-textarea"
      data-place={place}
      value={value}
      spellCheck={spellCheck}
      aria-label={label}
      aria-describedby={describedBy}
      onChange={onChange}
    />
  );
}
