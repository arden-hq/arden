import type { ReactNode } from "react";
import clsx from "clsx";
import { usePreview } from "./preview/usePreview";

export function MemoryLink({
  path,
  anchor,
  href,
  className,
  onOpen,
  children
}: {
  path: string;
  anchor?: string | null | undefined;
  href?: string | undefined;
  className?: string | undefined;
  onOpen: () => void;
  children: ReactNode;
}): React.JSX.Element {
  const preview = usePreview(
    { kind: "memory", path },
    { label: children, revealTruncatedLabel: true }
  );
  return (
    <>
      <a
        href={href ?? path}
        className={clsx("wikilink", className)}
        data-memory-path={path}
        data-memory-anchor={anchor ?? undefined}
        onClick={(event) => {
          event.preventDefault();
          onOpen();
        }}
        {...preview.triggerProps}
      >
        {children}
      </a>
      {preview.card}
    </>
  );
}
