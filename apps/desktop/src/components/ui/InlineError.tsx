import type { ReactNode } from "react";
import clsx from "clsx";
import { Button } from "@/components/ui/Button";
import { type TextTone } from "@/lib/theme/textTone";

export function InlineError({
  children,
  onRetry,
  action,
  tone = "bad",
  className,
  id,
  role
}: {
  readonly id?: string | undefined;
  readonly tone?: TextTone;
  readonly role?: "alert" | "status";
  readonly children: ReactNode;
  readonly onRetry?: () => void;
  readonly action?: ReactNode;
  readonly className?: string;
}): React.JSX.Element {
  return (
    <p
      id={id}
      role={role ?? (tone === "bad" ? "alert" : "status")}
      data-tone={tone}
      className={clsx(
        "inline-error text-label leading-[var(--leading-body)] [overflow-wrap:anywhere]",
        tone === "muted" ? "text-muted" : "text-bad",
        className
      )}
    >
      {children}
      {(onRetry || action) && (
        <span className="inline-flex items-center gap-2 ms-2 align-middle">
          {onRetry && (
            <Button variant="quiet" size="sm" onClick={onRetry}>
              Retry
            </Button>
          )}
          {action}
        </span>
      )}
    </p>
  );
}
