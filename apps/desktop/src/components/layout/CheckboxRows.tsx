import { cloneElement, useId, type ComponentProps, type ReactElement, type ReactNode } from "react";
import type { Checkbox } from "@/components/ui/Checkbox";
import { BareButton } from "@/components/ui/Button";

export function CheckboxRows({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className="checkbox-rows [--row-pad-inline:var(--space-3)] overflow-hidden rounded-control shadow-[inset_0_0_0_1px_var(--line)] type-body">
      {children}
    </div>
  );
}

export function CheckboxPreview({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className="checkbox-rows__preview scroll-frame max-h-37.5 mt-0 me-3 mb-2.5 ms-[calc(var(--space-3)+var(--checkbox-size)+var(--space-1)+var(--space-2-5))] rounded-tag bg-[var(--panel)]">
      {children}
    </div>
  );
}

export function CheckboxRow({
  checkbox,
  label,
  detail,
  end,
  muted = false,
  density = "card"
}: {
  checkbox: ReactElement<ComponentProps<typeof Checkbox>>;
  label: ReactNode;
  detail?: ReactNode;
  end?: ReactNode;
  muted?: boolean;
  density?: "card" | "compact";
}): ReactElement {
  const labelId = useId();
  const detailId = useId();
  return (
    <div
      className={
        density === "compact"
          ? "checkbox-row group/cbrow grid grid-cols-[calc(var(--checkbox-size)+var(--space-1))_minmax(0,1fr)_auto] items-start gap-2.5 py-1 px-0 cursor-default"
          : "checkbox-row group/cbrow grid grid-cols-[calc(var(--checkbox-size)+var(--space-1))_minmax(0,1fr)_auto] items-start gap-2.5 py-2.5 px-3 cursor-default"
      }
      data-muted={muted || undefined}
      onClick={(event) => {
        if (event.defaultPrevented || !(event.target instanceof Element)) return;
        if (
          event.target.closest(
            "a, button, input, textarea, select, label, [role=button], [role=link], [contenteditable=true]"
          )
        )
          return;
        const input = event.currentTarget.querySelector<HTMLInputElement>(
          ":scope > .checkbox-row__control > input"
        );
        if (!input || input.disabled) return;
        input.focus();
        input.click();
      }}
    >
      <span className="checkbox-row__control flex items-center h-[1lh]">
        {cloneElement(checkbox, {
          "aria-labelledby": [checkbox.props["aria-labelledby"], labelId].filter(Boolean).join(" "),
          "aria-describedby":
            [checkbox.props["aria-describedby"], detail == null ? undefined : detailId]
              .filter(Boolean)
              .join(" ") || undefined
        })}
      </span>
      <div className="grid min-w-0 gap-[1px]">
        <div className="min-w-0 text-ink group-data-[muted]/cbrow:opacity-50" id={labelId}>
          {label}
        </div>
        {detail != null && (
          <div
            className="type-meta text-muted group-data-[muted]/cbrow:opacity-50 [&_code]:type-[12px/var(--leading-body)_var(--mono)] [&_code]:text-ink-soft"
            id={detailId}
          >
            {detail}
          </div>
        )}
      </div>
      {end != null && <span className="inline-flex items-center min-h-[1lh]">{end}</span>}
    </div>
  );
}

export function CheckboxRowAction({
  onClick,
  children
}: {
  onClick: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <BareButton
      className="type-meta text-ink-soft underline underline-offset-[3px] decoration-1"
      onClick={(event) => {
        event.preventDefault();
        onClick();
      }}
    >
      {children}
    </BareButton>
  );
}
