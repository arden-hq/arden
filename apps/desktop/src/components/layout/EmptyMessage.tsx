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
  const Heading = kind === "memory" ? "h1" : "h2";
  const Host = kind === "memory" ? "div" : "section";
  return (
    <Host className="empty-message-host reading-column" data-empty-kind={kind}>
      <div className="empty-message-layout" data-empty-kind={kind}>
        {illustration}
        <div className="empty-message-layout__copy">
          <Heading>{title}</Heading>
          {detail !== undefined && <p>{detail}</p>}
        </div>
        {actions && <div className="empty-message-layout__actions">{actions}</div>}
      </div>
    </Host>
  );
}

type EmptyMessageKind = "automation" | "memory";
