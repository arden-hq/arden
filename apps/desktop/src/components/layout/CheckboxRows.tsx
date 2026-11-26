import { cloneElement, useId, type ComponentProps, type ReactElement, type ReactNode } from "react";
import type { Checkbox } from "@/components/ui/Checkbox";
import { Button } from "@/components/ui/Button";
import "./checkbox-rows.css";

export function CheckboxRows({ children }: { children: ReactNode }): ReactElement {
  return <div className="checkbox-rows">{children}</div>;
}

export function CheckboxPreview({ children }: { children: ReactNode }): ReactElement {
  return <div className="checkbox-rows__preview scroll-frame">{children}</div>;
}

export function CheckboxRow({
  checkbox,
  label,
  detail,
  end,
  muted = false
}: {
  checkbox: ReactElement<ComponentProps<typeof Checkbox>>;
  label: ReactNode;
  detail?: ReactNode;
  end?: ReactNode;
  muted?: boolean;
}): ReactElement {
  const labelId = useId();
  const detailId = useId();
  return (
    <div
      className="checkbox-row"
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
      <span className="checkbox-row__control">
        {cloneElement(checkbox, {
          "aria-labelledby": [checkbox.props["aria-labelledby"], labelId].filter(Boolean).join(" "),
          "aria-describedby":
            [checkbox.props["aria-describedby"], detail == null ? undefined : detailId]
              .filter(Boolean)
              .join(" ") || undefined
        })}
      </span>
      <div className="checkbox-row__body">
        <div className="checkbox-row__label" id={labelId}>
          {label}
        </div>
        {detail != null && (
          <div className="checkbox-row__detail" id={detailId}>
            {detail}
          </div>
        )}
      </div>
      {end != null && <span className="checkbox-row__end">{end}</span>}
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
    <Button
      variant="bare"
      className="checkbox-row__action"
      onClick={(event) => {
        event.preventDefault();
        onClick();
      }}
    >
      {children}
    </Button>
  );
}
