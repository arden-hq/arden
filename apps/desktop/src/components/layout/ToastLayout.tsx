import type { ReactElement, ReactNode } from "react";
import "./toast-layout.css";

const TOAST_ACTIONS_KIND = { lane: "lane", flow: "flow" } as const;

type ToastActions = {
  kind: (typeof TOAST_ACTIONS_KIND)[keyof typeof TOAST_ACTIONS_KIND];
  controls: ReactNode;
};

export function ToastLayout({
  tone,
  title,
  detail,
  status,
  actions,
  onOpen
}: {
  tone: "success" | "warning" | "danger" | "info";
  title: string;
  detail?: string | undefined;
  status?: string | undefined;
  actions: ToastActions;
  onOpen?: (() => void) | undefined;
}): ReactElement {
  const content = (
    <ToastCopy
      title={title}
      detail={detail}
      status={status}
      revealStatus={actions.kind === TOAST_ACTIONS_KIND.lane}
    />
  );
  return (
    <div data-tone={tone} data-actions={actions.kind} className="arden-toast" data-reveal-scope>
      {onOpen ? (
        <button type="button" onClick={onOpen} className="arden-toast__body">
          {content}
        </button>
      ) : (
        <div className="arden-toast__body">{content}</div>
      )}
      {actions.kind === TOAST_ACTIONS_KIND.lane ? (
        <span className="arden-toast__lane" data-reveal>
          {actions.controls}
        </span>
      ) : (
        actions.controls
      )}
    </div>
  );
}

function ToastCopy({
  title,
  detail,
  status,
  revealStatus
}: {
  title: string;
  detail?: string | undefined;
  status?: string | undefined;
  revealStatus: boolean;
}): ReactElement {
  return (
    <>
      <span className="arden-toast__head">
        <strong className="arden-toast__title">{title}</strong>
        {status && (
          <span className="arden-toast__status" data-reveal-away={revealStatus ? "" : undefined}>
            {status}
          </span>
        )}
      </span>
      {detail && <span className="arden-toast__description">{detail}</span>}
    </>
  );
}
