import clsx from "clsx";
import type { FormEvent, ReactElement, ReactNode } from "react";
import "@/components/ui/card-parts.css";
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
        <div className={clsx("card-head-row", className)} data-line="">
          {title}
          <Stack row nowrap baseline push>
            <span className="card-head__trail">{trail}</span>
          </Stack>
        </div>
      );
  }
  return (
    <>
      <p className={clsx("card-head", className)} data-tight={tight || undefined}>
        {lead}
        <span className="card-head__source">{source}</span>
        {said(when) && <span className="card-head__when">{when}</span>}
        {trail}
      </p>
      {title}
    </>
  );
}

function said(part: ReactNode): boolean {
  return part !== undefined && part !== null && part !== false && part !== "";
}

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
  return onSubmit === undefined ? (
    <div className="card-foot" data-line="" data-lifted={lifted || undefined}>
      {parts}
    </div>
  ) : (
    <form
      className="card-foot"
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
    ask: "ask-block__body",
    proposal: "proposal-offer__body",
    approval: "approval-decision__details",
    security: "board-capability__body"
  }[kind];
  return (
    <>
      {said(children) && (
        <EdgeScroll
          className={`card-content__body ${bodyClass}`}
          data-column={
            kind === CARD_CONTENT_KIND.ask || kind === CARD_CONTENT_KIND.proposal ? "" : undefined
          }
          tabIndex={kind === CARD_CONTENT_KIND.approval ? 0 : undefined}
        >
          {children}
        </EdgeScroll>
      )}
      {said(actions) && <CardActions>{actions}</CardActions>}
    </>
  );
}

const CARD_CONTENT_KIND = {
  ask: "ask",
  proposal: "proposal",
  approval: "approval",
  security: "security"
} as const;
type CardContentKind = (typeof CARD_CONTENT_KIND)[keyof typeof CARD_CONTENT_KIND];

export function CardActions({
  children,
  label
}: {
  children: ReactNode;
  label?: string;
}): ReactElement {
  return (
    <div data-card-actions="" role={label ? "group" : undefined} aria-label={label}>
      {children}
    </div>
  );
}
