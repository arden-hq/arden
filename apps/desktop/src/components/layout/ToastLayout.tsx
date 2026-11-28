import type { ReactElement, ReactNode } from "react";
import clsx from "clsx";

type ToastActions = {
  kind: "lane" | "flow";
  controls: ReactNode;
};

const TOAST_BODY_CLASS =
  "flex-1 min-w-0 grid gap-y-1.5 p-0 border-0 text-inherit bg-transparent text-left";

const TONE_STATUS_CLASS: Record<"success" | "warning" | "danger" | "info", string> = {
  success: "text-ok",
  warning: "text-warn",
  danger: "text-bad",
  info: "text-muted"
};

const TOAST_CLASS =
  String.raw`arden-toast relative w-[min(21.25rem,calc(100vw-2rem))] py-3 ps-4 pe-3 flex items-start gap-2 text-left border border-edge rounded-[var(--r-shell-square)] text-ink bg-[var(--panel-strong)] shadow-[var(--shadow-5)] pointer-events-auto [&_.arden-toast\_\_close]:flex-none [&_.arden-toast\_\_close]:mt-[calc((var(--control-size-sm)-var(--control-size-2xs))/2)]`;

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
  const flow = actions.kind === "flow";
  const content = (
    <ToastCopy
      tone={tone}
      title={title}
      detail={detail}
      status={status}
      revealStatus={!flow}
      flow={flow}
    />
  );
  return (
    <div
      data-tone={tone}
      data-actions={actions.kind}
      className={clsx(
        TOAST_CLASS,
        flow &&
          "pe-[max(0px,calc(var(--space-3)-((var(--control-size-2xs)-var(--icon-size))/2+var(--control-glyph-bearing))))] [&>.arden-button]:flex-none"
      )}
      data-reveal-scope
    >
      {onOpen ? (
        <button type="button" onClick={onOpen} className={TOAST_BODY_CLASS}>
          {content}
        </button>
      ) : (
        <div className={TOAST_BODY_CLASS}>{content}</div>
      )}
      {actions.kind === "lane" ? (
        <span
          className="arden-toast__lane absolute top-3 end-[max(0px,calc(var(--space-3)-((var(--control-size-2xs)-var(--icon-size))/2+var(--control-glyph-bearing))))] h-[calc(var(--text-label)*var(--leading-body))] flex items-center gap-0.5 [&_.arden-toast\_\_close]:mt-0"
          data-reveal
        >
          {actions.controls}
        </span>
      ) : (
        actions.controls
      )}
    </div>
  );
}

function ToastCopy({
  tone,
  title,
  detail,
  status,
  revealStatus,
  flow
}: {
  tone: "success" | "warning" | "danger" | "info";
  title: string;
  detail?: string | undefined;
  status?: string | undefined;
  revealStatus: boolean;
  flow: boolean;
}): ReactElement {
  return (
    <>
      <span className={clsx("flex items-center gap-2.5", flow && "min-h-[var(--control-size-sm)]")}>
        <strong className="min-w-0 line-clamp-2 text-[length:var(--text-label)] font-semibold">
          {title}
        </strong>
        {status && (
          <span
            className={clsx(
              "flex-none ml-auto text-[length:var(--text-label)] font-normal leading-[var(--leading-body)] whitespace-nowrap",
              TONE_STATUS_CLASS[tone]
            )}
            data-reveal-away={revealStatus ? "" : undefined}
          >
            {status}
          </span>
        )}
      </span>
      {detail && (
        <span className="my-0 line-clamp-3 text-muted text-[length:var(--text-label)] leading-[var(--leading-body)]">
          {detail}
        </span>
      )}
    </>
  );
}
