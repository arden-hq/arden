import type { ReactNode } from "react";

const present = (node: ReactNode): boolean => node !== undefined && node !== null && node !== "";

export function SurfaceFoot({
  start,
  note,
  children
}: {
  start?: ReactNode;
  note?: string | undefined;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <footer className="layout-foot flex flex-none items-center justify-end min-w-0 my-0 gap-2 pt-0 px-[var(--surface-inset)] pb-[var(--surface-inset)] [[data-page=editor]>&]:py-2 [[data-page=editor]>&]:border-t [[data-page=editor]>&]:border-edge">
      {present(start) && <div className="flex items-center min-w-0 me-auto gap-2">{start}</div>}
      {present(note) && <span className="me-auto text-muted [font:var(--type-meta)]">{note}</span>}
      {children}
    </footer>
  );
}
