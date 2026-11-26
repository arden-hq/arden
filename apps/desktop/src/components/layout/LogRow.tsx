import type { ReactElement } from "react";
import { ListRow } from "@/components/ui/ListRow";

export function LogRow({
  ordinal,
  name,
  count,
  time,
  expanded,
  onToggle
}: {
  ordinal: number;
  name: string;
  count: number;
  time: string;
  expanded: boolean;
  onToggle: () => void;
}): ReactElement {
  return (
    <ListRow
      as="button"
      density="compact"
      lead={ordinal}
      label={name}
      end={{ kind: "value", node: count > 1 ? `×${count} ${time}` : time }}
      aria-expanded={expanded}
      onClick={onToggle}
    />
  );
}
