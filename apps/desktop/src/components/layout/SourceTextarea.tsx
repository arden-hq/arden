import type { Ref } from "react";
import clsx from "clsx";

type SourceTextareaPlace = "overlay" | "flow";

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
      className={clsx(
        "w-full p-0 border-0 outline-none resize-none bg-transparent",
        place === "overlay"
          ? "absolute inset-0 h-full pt-4 px-5 pb-8 text-ink [font:var(--type-code)] [tab-size:2] focus-visible:outline-none focus-visible:shadow-none selection:bg-[color-mix(in_oklab,var(--accent)_22%,transparent)]"
          : "min-h-88 mt-5 text-ink-soft [font:var(--weight-heading)_var(--text-label)/1.75_var(--mono)]"
      )}
      data-place={place}
      value={value}
      spellCheck={spellCheck}
      aria-label={label}
      aria-describedby={describedBy}
      onChange={onChange}
    />
  );
}
