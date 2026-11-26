import type { ReactNode } from "react";
import { ListRow, type ListRowProps } from "@/components/ui/ListRow";

type PickerRowProps = Omit<ListRowProps, "as" | "selected" | "highlighted"> & {
  active: boolean;
  choice?: boolean;
  children?: ReactNode;
};

export function PickerList({
  label,
  className,
  children
}: {
  label: string;
  className?: string;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <div className={className} role="listbox" aria-label={label}>
      {children}
    </div>
  );
}

export function PickerRow({ active, choice, ...rest }: PickerRowProps): React.JSX.Element {
  return (
    <ListRow
      as="button"
      role={choice === undefined ? undefined : "option"}
      aria-selected={choice}
      selected={active}
      data-active={active ? "true" : undefined}
      data-picker-row="true"
      {...rest}
    />
  );
}
