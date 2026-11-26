import { useId, type ReactElement, type ReactNode, type Ref } from "react";
import { Text } from "./Text";
import "./spotlight.css";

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
    <div ref={ref} className="spotlight">
      <svg aria-hidden>
        <defs>
          <mask id={mask} maskUnits="userSpaceOnUse">
            <rect x="0" y="0" width="100%" height="100%" fill="white" />
            <rect ref={cutRef} fill="black" />
          </mask>
        </defs>
        <rect
          className="spotlight__dim"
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
      className="spotlight__panel surface-panel surface-popover"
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
    <div ref={ref} className="spotlight__size">
      <div ref={contentRef} className="spotlight__text">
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
    <div className="spotlight__foot" data-line="">
      <div className="spotlight__start">{start}</div>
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
      <span className="spotlight__roll">{roll}</span>
      <span>{tail}</span>
    </Text>
  );
}
