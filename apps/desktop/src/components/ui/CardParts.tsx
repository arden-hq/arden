import clsx from "clsx";
import type { FormEvent, ReactElement, ReactNode } from "react";
import "@/components/layout/card-layout.css";
import { Stack } from "@/components/layout/Layout";
import { EdgeScroll } from "@/components/ui/EdgeScroll";

export function CardHead({
  lead,
  source,
  when,
  trail,
  title,
  tight = false,
  className
}: {
  lead?: ReactNode | undefined;
  source?: ReactNode | undefined;
  when?: ReactNode | undefined;
  trail?: ReactNode | undefined;
  title?: ReactNode | undefined;
  tight?: boolean | undefined;
  className?: string | undefined;
}): React.ReactNode {
  if (!said(source) && !said(when)) {
    if (!said(trail)) return title;
    if (said(title))
      return (
        <div className={clsx("card-head-row flex items-baseline gap-2", className)} data-line="">
          {title}
          <Stack row nowrap baseline push>
            <span className="text-muted type-meta tabular-nums">{trail}</span>
          </Stack>
        </div>
      );
  }
  return (
    <>
      <p
        className={clsx(
          "flex items-center min-h-4.5 mt-0 text-muted type-meta last:mb-0",
          tight ? "gap-1.5 mb-0 [&_.arden-mark]:text-ink" : "gap-3 mb-1.5",
          className
        )}
        data-tight={tight || undefined}
      >
        {lead}
        <span className="flex-1 min-w-0 truncate empty:hidden">{source}</span>
        {said(when) && (
          <span className="flex-none tabular-nums [&_b]:text-warn [&_b]:font-medium">{when}</span>
        )}
        {trail}
      </p>
      {title}
    </>
  );
}

function said(part: ReactNode): boolean {
  return part !== undefined && part !== null && part !== false && part !== "";
}

const CARD_FOOT_CLASS =
  "flex flex-wrap items-center gap-2 [[data-column]>&]:px-[var(--column-room,0px)] [[data-column]>&]:[--line-room:0px] [&_.arden-button[data-variant=secondary]]:bg-[var(--panel-strong)] [&_.arden-button[data-variant=secondary]:hover]:bg-fill-hover [&>.arden-field]:flex-[1_1_14rem] [&>.arden-field]:min-w-0";

export function CardFoot({
  children,
  end,
  onSubmit,
  lifted = false
}: {
  children?: ReactNode;
  end?: ReactNode | undefined;
  onSubmit?: ((event: FormEvent<HTMLFormElement>) => void) | undefined;
  lifted?: boolean | undefined;
}): React.JSX.Element {
  const parts = (
    <>
      {children}
      {end !== undefined && (
        <Stack row end push>
          {end}
        </Stack>
      )}
    </>
  );
  const footClass = clsx(CARD_FOOT_CLASS, lifted && "mt-1");
  return onSubmit === undefined ? (
    <div className={footClass} data-line="" data-lifted={lifted || undefined}>
      {parts}
    </div>
  ) : (
    <form
      className={footClass}
      data-line=""
      data-lifted={lifted || undefined}
      data-escape-scope
      onSubmit={onSubmit}
    >
      {parts}
    </form>
  );
}

export function CardContent({
  kind,
  children,
  actions
}: {
  kind: CardContentKind;
  children?: ReactNode;
  actions?: ReactNode;
}): ReactElement {
  const bodyClass = {
    ask: "ask-block__body [--hang-start:var(--space-2)] [--hang-end:var(--space-2)]",
    proposal: "proposal-offer__body",
    approval: "approval-decision__details",
    security: "board-capability__body"
  }[kind];
  return (
    <>
      {said(children) && (
        <EdgeScroll
          className={`card-content__body ${bodyClass}`}
          data-column={kind === "ask" || kind === "proposal" ? "" : undefined}
          tabIndex={kind === "approval" ? 0 : undefined}
        >
          {children}
        </EdgeScroll>
      )}
      {said(actions) && <CardActions>{actions}</CardActions>}
    </>
  );
}

type CardContentKind = "ask" | "proposal" | "approval" | "security";

export function CardActions({
  label,
  children
}: {
  label?: string | undefined;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      data-card-actions=""
      data-column=""
      role={label === undefined ? undefined : "group"}
      aria-label={label}
    >
      {children}
    </div>
  );
}
