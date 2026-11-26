import type { ReactNode } from "react";
import { ListRow, type ListRowProps } from "@/components/ui/ListRow";

type PickerRowProps = Omit<ListRowProps, "as" | "selected" | "highlighted"> & {
  active: boolean;
  children?: ReactNode;
};

export function PickerRow({ active, ...rest }: PickerRowProps): React.JSX.Element {
  return (
    <ListRow
      as="button"
      selected={active}
      data-active={active ? "true" : undefined}
      data-picker-row="true"
      {...rest}
    />
  );
}
