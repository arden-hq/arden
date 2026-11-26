import type { ReactElement, ReactNode } from "react";
import "./empty-message.css";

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
  const Heading = kind === EMPTY_MESSAGE_KIND.memory ? "h1" : "h2";
  return (
    <div className="empty-message-layout" data-empty-kind={kind}>
      {illustration}
      <div className="empty-message-layout__copy">
        <Heading>{title}</Heading>
        {detail !== undefined && <p>{detail}</p>}
      </div>
      {actions && <div className="empty-message-layout__actions">{actions}</div>}
    </div>
  );
}

const EMPTY_MESSAGE_KIND = { automation: "automation", memory: "memory" } as const;
type EmptyMessageKind = (typeof EMPTY_MESSAGE_KIND)[keyof typeof EMPTY_MESSAGE_KIND];
