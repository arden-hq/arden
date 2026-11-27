import type { ReactElement, ReactNode } from "react";
import { SkeletonGroup } from "@/components/ui/Skeleton";

export function ListState({ children }: { children: ReactNode }): ReactElement {
  return <div className="min-w-0 [&>.empty-line]:p-0">{children}</div>;
}

export function ListLoading({
  children,
  label
}: {
  children: ReactNode;
  label: string;
}): ReactElement {
  return (
    <SkeletonGroup className="grid gap-1 py-2" label={label}>
      {children}
    </SkeletonGroup>
  );
}
