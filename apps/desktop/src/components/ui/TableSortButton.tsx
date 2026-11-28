import type { ReactNode } from "react";
import clsx from "clsx";
import { ChevronRight } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";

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
    <button
      type="button"
      className={clsx(
        'table-sort inline-flex items-center gap-1 border-0 bg-none rounded-row text-inherit type-[inherit] [text-align:inherit] cursor-default transition-colors duration-[var(--motion-snap)] ease-[var(--smooth-out)] hover:text-ink focus-visible:text-ink focus-visible:outline-none focus-visible:shadow-[var(--focus-ring-inset)] [&:hover>svg]:opacity-50 [&:focus-visible>svg]:opacity-50 [[aria-sort="ascending"]_&]:text-ink [[aria-sort="descending"]_&]:text-ink [.md-table_&]:px-1 [.md-table_thead_th:first-child_&]:ps-0 [[data-column]>.md-table_thead_th:first-child_&]:ps-1 [.au-block_&]:w-full [.au-block_&]:p-0',
        numeric && "flex-row-reverse"
      )}
      data-sort-end={numeric || undefined}
      onClick={onSort}
    >
      {children}
      <ChevronRight
        className='flex-none opacity-0 rotate-90 transition-[opacity,transform] duration-[var(--motion-snap)] ease-[var(--smooth-out)] [[aria-sort="ascending"]_&]:opacity-100 [[aria-sort="descending"]_&]:opacity-100 [[aria-sort="ascending"]_&]:-rotate-90'
        size={ICON.XS}
        aria-hidden
      />
    </button>
  );
}
