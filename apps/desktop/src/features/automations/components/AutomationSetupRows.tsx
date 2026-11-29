import { useState, type ReactNode } from "react";
import type { ArdenIcon } from "@/components/icons";
import { SetupGroupFrame, SetupLabel, SetupRow, SetupValue } from "@/components/layout/SetupRows";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { ValueTrigger } from "@/components/ui/ValueTrigger";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import type { SummaryPart } from "@/features/automations/lib/schedule";
import type { MenuEntry } from "@/lib/menu/model";

export function SetupMenuRow({
  icon,
  label,
  value,
  title,
  menuLabel,
  disabled = false,
  set = false,
  entries
}: {
  icon?: ArdenIcon | undefined;
  label: string;
  value: ReactNode;
  title: string;
  menuLabel: string;
  disabled?: boolean;
  set?: boolean;
  entries: readonly MenuEntry[];
}): ReactNode {
  const [at, setAt] = useState<MenuAt | null>(null);
  return (
    <>
      <SetupRow
        as="div"
        title={`${label}: ${title}`}
        end={{
          kind: "value",
          node: (
            <ValueTrigger
              label={`${label}: ${title}`}
              open={at !== null}
              disabled={disabled}
              onOpen={(e) => setAt(at !== null ? null : menuUnder(e, "end"))}
            >
              <span data-set={set || undefined}>{value}</span>
            </ValueTrigger>
          )
        }}
      >
        <SetupLabel icon={icon} label={label} />
      </SetupRow>
      <ContextMenu state={at} onClose={() => setAt(null)} ariaLabel={menuLabel} entries={entries} />
    </>
  );
}

export function SetupGroup({
  icon,
  label,
  summary,
  note,
  changed = false,
  open,
  onToggle,
  children
}: {
  icon: ArdenIcon;
  label: string;
  summary: readonly SummaryPart[];
  note?: string | undefined;
  changed?: boolean;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}): ReactNode {
  return (
    <SetupGroupFrame
      open={open}
      head={
        <SetupRow
          as="button"
          role="group"
          aria-expanded={open}
          title={summary.map((p) => p.text).join(" ")}
          onClick={onToggle}
        >
          <SetupLabel icon={icon} label={label} changed={changed} depth="group" />
          <SetupValue summary note={note}>
            {summary.map((part, i) => (
              <span key={`${i}:${part.text}`} data-set={part.set || undefined}>
                {part.text}
              </span>
            ))}
          </SetupValue>
        </SetupRow>
      }
    >
      {children}
    </SetupGroupFrame>
  );
}
