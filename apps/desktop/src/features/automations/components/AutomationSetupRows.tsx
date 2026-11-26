import { useState, type ReactNode } from "react";
import { type ArdenIcon } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { SetupLabel, SetupReset, SetupRow } from "@/components/layout/SetupRows";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { ValueTrigger } from "@/components/ui/ValueTrigger";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import type { MenuEntry } from "@/lib/menu/model";

export function ResettableSetupRow({
  changed,
  disabled,
  onReset,
  children
}: {
  changed: boolean;
  disabled: boolean;
  onReset: () => void;
  children: ReactNode;
}): React.JSX.Element {
  if (!changed) return <>{children}</>;
  return (
    <SetupReset
      action={
        <Button size="sm" variant="quiet" disabled={disabled} onClick={onReset}>
          Reset
        </Button>
      }
    >
      {children}
    </SetupReset>
  );
}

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
}): React.JSX.Element {
  const [at, setAt] = useState<MenuAt | null>(null);
  const open = at !== null;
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
              open={open}
              disabled={disabled}
              onOpen={(event) => setAt(open ? null : menuUnder(event, "end"))}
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
