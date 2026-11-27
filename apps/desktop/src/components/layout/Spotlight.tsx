import { useId, type ReactElement, type ReactNode, type Ref } from "react";
import { Text } from "./Text";

export function Spotlight({
  ref,
  cutRef,
  children
}: {
  ref: Ref<HTMLDivElement>;
  cutRef: Ref<SVGRectElement>;
  children: ReactNode;
}): ReactElement {
  const mask = useId();
  return (
    <div ref={ref} className="fixed inset-0 z-[var(--z-nested)]">
      <svg aria-hidden className="absolute inset-0 size-full">
        <defs>
          <mask id={mask} maskUnits="userSpaceOnUse">
            <rect x="0" y="0" width="100%" height="100%" fill="white" />
            <rect ref={cutRef} fill="black" />
          </mask>
        </defs>
        <rect
          className="fill-[var(--shade-20)] dark:fill-[var(--shade-50)]"
          x="0"
          y="0"
          width="100%"
          height="100%"
          mask={`url(#${mask})`}
        />
      </svg>
      {children}
    </div>
  );
}

export function SpotlightPanel({
  ref,
  leaving,
  labelledBy,
  describedBy,
  children
}: {
  ref: Ref<HTMLDivElement>;
  leaving: boolean;
  labelledBy: string;
  describedBy: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      ref={ref}
      className="surface-panel surface-popover absolute top-0 left-0 py-3 will-change-transform"
      style={{ width: "calc(var(--space-4) * 21)" }}
      data-column="pop"
      role="dialog"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      inert={leaving}
    >
      {children}
    </div>
  );
}

export function SpotlightBody({
  ref,
  contentRef,
  children
}: {
  ref: Ref<HTMLDivElement>;
  contentRef: Ref<HTMLDivElement>;
  children: ReactNode;
}): ReactElement {
  return (
    <div ref={ref} className="overflow-hidden">
      <div
        ref={contentRef}
        className='grid gap-y-1 [&>[data-text="meta"]]:flex [&>[data-text="meta"]]:gap-[0.25em] [&>[data-text="meta"]]:items-baseline [&_[data-text="label"]]:pt-1'
      >
        {children}
      </div>
    </div>
  );
}

export function SpotlightFoot({
  start,
  children
}: {
  start: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="flex gap-1.5 items-center pt-3" data-line="">
      <div className="me-auto">{start}</div>
      {children}
    </div>
  );
}

export function SpotlightCount({
  lead,
  roll,
  tail
}: {
  lead: ReactNode;
  roll: ReactNode;
  tail: string;
}): ReactElement {
  return (
    <Text size="meta" tone="muted" tabular>
      {lead}
      <span className="inline-flex min-w-[1ch]">{roll}</span>
      <span>{tail}</span>
    </Text>
  );
}
