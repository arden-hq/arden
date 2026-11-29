import type { ReactElement, ReactNode } from "react";
import clsx from "clsx";

export function EmptyMessage({
  kind,
  title,
  detail,
  illustration,
  actions
}: {
  kind: EmptyMessageKind;
  title: ReactNode;
  detail?: ReactNode;
  illustration?: ReactNode;
  actions?: ReactNode;
}): ReactElement {
  const Heading = kind === "memory" ? "h1" : "h2";
  const Host = kind === "memory" ? "div" : "section";
  const isMemory = kind === "memory";
  return (
    <Host
      className={clsx(
        "reading-column",
        isMemory ? "min-h-full text-ink-soft" : "h-full [&_svg]:text-muted"
      )}
      data-empty-kind={kind}
    >
      <div
        className={clsx(
          "grid min-w-0",
          isMemory
            ? "min-h-full pt-[calc(6.875rem+4.5rem)] pb-35"
            : "h-full py-8 content-center justify-items-start gap-y-4"
        )}
        data-empty-kind={kind}
      >
        {illustration}
        <div
          className={clsx(
            "grid min-w-0 [&>:is(h1,h2,p)]:my-0 [&>:is(h1,h2)]:text-ink [&>:is(h1,h2)]:font-semibold [&>:is(h1,h2)]:tracking-[var(--tracking-heading)] [&>h2]:text-subsection [&>h1]:text-[length:var(--text-section)] [&>h1]:text-balance [&>p]:text-muted [&>p]:text-body [&>p]:leading-[var(--leading-body)]",
            isMemory ? "content-start gap-y-4.5" : "gap-y-1 [&>p]:max-w-[42ch]"
          )}
        >
          <Heading>{title}</Heading>
          {detail !== undefined && <p>{detail}</p>}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
    </Host>
  );
}

type EmptyMessageKind = "automation" | "memory";
