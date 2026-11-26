import type { ReactNode } from "react";
import { ChevronRight } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { ICON } from "@/lib/theme/icons";
import "@/components/layout/table-layout.css";

export function TableSortButton({
  children,
  numeric = false,
  onSort
}: {
  children: ReactNode;
  numeric?: boolean;
  onSort: () => void;
}): React.JSX.Element {
  return (
    <Button
      variant="bare"
      className="table-sort"
      data-sort-end={numeric || undefined}
      onClick={onSort}
    >
      {children}
      <ChevronRight className="table-sort__caret" size={ICON.XS} aria-hidden />
    </Button>
  );
}
