import type { FormEvent, ReactNode } from "react";
import clsx from "clsx";
import { ArrowUp, Plus } from "@/components/icons";
import { Card } from "@/components/layout/Layout";
import { CORNER } from "@/components/layout/corners";
import { Button } from "@/components/ui/Button";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { InlineError } from "@/components/ui/InlineError";
import { PlainTextField } from "@/components/ui/PlainTextField";
import { Skeleton } from "@/components/ui/Skeleton";
import { ICON } from "@/lib/theme/icons";

const COMMENT_MAX_CHARS = 2_000;

export function TaskHero({
  title,
  glyph,
  label,
  meta,
  action
}: {
  readonly title: string;
  readonly glyph: ReactNode;
  readonly label: string;
  readonly meta?: ReactNode;
  readonly action?: ReactNode;
}): React.JSX.Element {
  return (
    <div className="px-[var(--card-inset)] grid gap-2">
      <h2 className="m-0 text-[length:var(--text-lede)] font-semibold leading-[var(--leading-subsection)] tracking-[var(--tracking-heading)] text-ink [overflow-wrap:anywhere]">
        {title}
      </h2>
      <div className="flex items-center justify-between gap-2 min-h-[var(--control-size-sm)]">
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-grid place-items-center flex-none" aria-hidden>
            {glyph}
          </span>
          <span className="text-ink text-label font-medium whitespace-nowrap">{label}</span>
          {meta != null && (
            <span className="min-w-0 truncate text-muted text-metadata tabular-nums">{meta}</span>
          )}
        </div>
        {action != null && <div className="flex items-center gap-1.5 flex-none">{action}</div>}
      </div>
    </div>
  );
}

const NOTICE_TONE_CLASS = {
  danger: "bg-[var(--danger-bg)] shadow-[inset_0_0_0_1px_var(--danger-line)]",
  warn: "bg-[var(--warning-bg)] shadow-[inset_0_0_0_1px_var(--warning-line)]",
  neutral: "bg-[var(--group-fill)]"
} as const;

export function TaskNoticeCard({
  tone = "neutral",
  children,
  actions
}: {
  readonly tone?: keyof typeof NOTICE_TONE_CLASS;
  readonly children: ReactNode;
  readonly actions?: ReactNode;
}): React.JSX.Element {
  return (
    <div
      className={clsx(
        "p-[var(--card-inset)] grid gap-2.5 text-label leading-[var(--leading-reading)] text-ink",
        NOTICE_TONE_CLASS[tone]
      )}
      {...CORNER.fill}
    >
      <div className="grid gap-1 min-w-0 [&_p]:m-0">{children}</div>
      {actions != null && (
        <div className="flex flex-wrap items-center justify-between gap-2">{actions}</div>
      )}
    </div>
  );
}

export function TaskAskCard({ children }: { readonly children: ReactNode }): React.JSX.Element {
  return (
    <div
      className="p-[var(--card-inset)] bg-[var(--group-fill)] shadow-[inset_0_0_0_1px_var(--warning-line)] grid gap-2.5 min-w-0"
      {...CORNER.fill}
    >
      {children}
    </div>
  );
}

export function TaskLiveCard({
  children,
  footer
}: {
  readonly children: ReactNode;
  readonly footer?: ReactNode;
}): React.JSX.Element {
  return (
    <Card kind="rows">
      {children}
      {footer != null && <div className="mt-1 pt-1 border-t border-line">{footer}</div>}
    </Card>
  );
}

export function TaskCapChoiceGroup({
  choices,
  action
}: {
  readonly choices: ReactNode;
  readonly action: ReactNode;
}): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-1.5">{choices}</div>
      <div className="flex-none">{action}</div>
    </div>
  );
}

export function TaskProseLine({ children }: { readonly children: ReactNode }): React.JSX.Element {
  return (
    <p className="m-0 px-[var(--card-inset)] text-label leading-[var(--leading-reading)] text-ink-soft [overflow-wrap:anywhere]">
      {children}
    </p>
  );
}

export function TaskBriefToggle({
  expanded,
  onToggle
}: {
  readonly expanded: boolean;
  readonly onToggle: () => void;
}): React.JSX.Element {
  return (
    <div className="mt-2">
      <Button textRole="inline" onClick={onToggle}>
        {expanded ? "Show less" : "Read full brief"}
      </Button>
    </div>
  );
}

export function TaskBriefPreview({
  expanded,
  children
}: {
  readonly expanded: boolean;
  readonly children: ReactNode;
}): React.JSX.Element {
  return <div className={expanded ? undefined : "max-h-20 overflow-hidden"}>{children}</div>;
}

export function TaskSteerBar({
  value,
  onValueChange,
  onSend,
  onAttach,
  disabled,
  busy,
  error,
  placeholder = "Add a note for Arden…"
}: {
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly onSend: () => void;
  readonly onAttach?: () => void;
  readonly disabled: boolean;
  readonly busy: boolean;
  readonly error?: string | null | undefined;
  readonly placeholder?: string;
}): React.JSX.Element {
  const trimmedLength = value.trim().length;
  const overflow = Math.max(0, trimmedLength - COMMENT_MAX_CHARS);
  const canSend = !disabled && !busy && trimmedLength > 0 && overflow === 0;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (canSend) onSend();
  };
  return (
    <form
      className="flex-none border-t border-line p-[var(--surface-inset)] grid gap-2"
      onSubmit={submit}
    >
      {error && <InlineError>{error}</InlineError>}
      {overflow > 0 && (
        <p className="m-0 text-metadata text-bad" role="status">
          Shorten by {overflow} {overflow === 1 ? "character" : "characters"} to send.
        </p>
      )}
      <div className="flex items-end gap-1.5 min-h-[var(--control-size-lg)] p-1 rounded-control bg-[var(--well)] shadow-[inset_0_0_0_1px_var(--line)] focus-within:shadow-[inset_0_0_0_1px_var(--line-strong)]">
        {onAttach !== undefined && (
          <Button
            iconOnly
            size="sm"
            variant="ghost"
            disabled={disabled || busy}
            aria-label="Add file"
            title="Add file"
            onClick={onAttach}
          >
            <Plus size={ICON.SM} />
          </Button>
        )}
        <PlainTextField
          value={value}
          onValueChange={onValueChange}
          readOnly={disabled || busy}
          aria-label="Add a note for Arden"
          placeholder={placeholder}
          className="flex-1 min-w-0 py-[5px] px-1 max-h-24 text-label leading-[var(--leading-body)] text-ink"
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (canSend) event.currentTarget.closest("form")?.requestSubmit();
            }
          }}
        />
        <Button
          type="submit"
          iconOnly
          size="sm"
          variant={canSend ? "primary" : "ghost"}
          disabled={!canSend}
          aria-label="Send note"
          title="Send"
        >
          <ArrowUp size={ICON.SM} />
        </Button>
      </div>
    </form>
  );
}

export function TaskMenuPanel({ children }: { readonly children: ReactNode }): React.JSX.Element {
  return <div className="w-56 grid gap-2.5 p-1">{children}</div>;
}

export function TaskMenuActions({ children }: { readonly children: ReactNode }): React.JSX.Element {
  return <div className="flex items-center gap-2">{children}</div>;
}

export function TaskMenuList({ children }: { readonly children: ReactNode }): React.JSX.Element {
  return <EdgeScroll className="max-h-52 grid gap-0.5">{children}</EdgeScroll>;
}

export function TaskSkeletonBody({
  title
}: {
  readonly title: string | undefined;
}): React.JSX.Element {
  return (
    <div className="grid gap-4">
      <div className="px-[var(--card-inset)] grid gap-2">
        {title !== undefined ? (
          <h2 className="m-0 text-[length:var(--text-lede)] font-semibold leading-[var(--leading-subsection)] tracking-[var(--tracking-heading)] text-ink [overflow-wrap:anywhere]">
            {title}
          </h2>
        ) : (
          <Skeleton height="1.25rem" width="75%" />
        )}
        <Skeleton height="1rem" width="42%" />
      </div>
      <Card>
        <div className="grid gap-2">
          <Skeleton height="1rem" width="85%" />
          <Skeleton height="1rem" width="70%" />
          <Skeleton height="1rem" width="55%" />
        </div>
      </Card>
      <Card>
        <div className="grid gap-2">
          <Skeleton height="1rem" width="92%" />
          <Skeleton height="1rem" width="68%" />
        </div>
      </Card>
    </div>
  );
}

export function TaskEvidencePill({
  children
}: {
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <span className="inline-flex items-center px-1.5 py-0.5 rounded-tag bg-[var(--well)] shadow-[inset_0_0_0_1px_var(--line)] text-metadata text-ink-soft [&_a]:no-underline [&_a]:text-inherit">
      {children}
    </span>
  );
}
