import type { ReactElement } from "react";
import { X } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { EndSlot } from "@/components/ui/EndSlot";
import { endMarks, type LineEnd } from "@/components/ui/lineEnd";
import { Textarea } from "@/components/ui/Textarea";
import { ICON } from "@/lib/theme/icons";
import { CORNER } from "./corners";
import "./only-if.css";

const ONLY_IF_CLASS =
  "grid grid-cols-[0.625rem_auto_minmax(0,1fr)] items-start gap-x-1.5 text-muted text-[length:var(--text-label)] before:content-[''] before:h-3.5 before:-mt-1 before:ml-1 before:border-l before:border-b before:border-line-strong before:rounded-bl-mark";

export function OnlyIfField({
  value,
  maxLength,
  placeholder,
  autoFocus,
  onChange,
  onFocus,
  onBlur,
  onClear
}: {
  value: string;
  maxLength: number;
  placeholder: string;
  autoFocus: boolean;
  onChange: (value: string) => void;
  onFocus: () => void;
  onBlur: () => void;
  onClear: () => void;
}): ReactElement {
  const clear: LineEnd = {
    kind: "icon",
    node: (
      <Button
        iconOnly
        size="2xs"
        className="only-if__clear"
        data-reveal
        aria-label="Remove condition"
        title="Run on every event"
        onMouseDown={(event) => event.preventDefault()}
        onClick={onClear}
      >
        <X size={ICON.XS} />
      </Button>
    )
  };
  return (
    <div className={ONLY_IF_CLASS}>
      <span className="h-[var(--control-size-xs)] flex items-center">only if</span>
      <span
        className="only-if__token line-field"
        {...CORNER.fill}
        {...endMarks(clear)}
        data-reveal-scope
      >
        <Textarea
          className="only-if__text"
          rows={1}
          maxLength={maxLength}
          value={value}
          placeholder={placeholder}
          aria-label="Run only if"
          autoFocus={autoFocus}
          onChange={(event) => onChange(event.target.value)}
          onFocus={onFocus}
          onBlur={onBlur}
        />
        <EndSlot end={clear} part="automation-trigger-editor" />
      </span>
    </div>
  );
}

export function OnlyIfAdd({ onAdd }: { onAdd: () => void }): ReactElement {
  return (
    <div
      className={`${ONLY_IF_CLASS} [&>.arden-button]:col-[2/-1] [&>.arden-button]:justify-self-start`}
    >
      <Button variant="ghost" size="xs" textRole="add" onClick={onAdd}>
        Only if…
      </Button>
    </div>
  );
}
