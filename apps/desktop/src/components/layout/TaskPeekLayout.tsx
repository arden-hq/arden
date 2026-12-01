import { useCallback, useRef, useState, type FormEvent, type ReactNode } from "react";
import clsx from "clsx";
import { motion, useReducedMotionConfig } from "motion/react";
import { ArrowUp, Plus } from "@/components/icons";
import { Card } from "@/components/layout/Layout";
import { CORNER } from "@/components/layout/corners";
import { Button } from "@/components/ui/Button";
import { Collapse } from "@/components/ui/Collapse";
import { Disclosure } from "@/components/ui/Disclosure";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { InlineError } from "@/components/ui/InlineError";
import { ROW_LIST } from "@/components/ui/ListRow";
import { PlainTextField } from "@/components/ui/PlainTextField";
import { Skeleton } from "@/components/ui/Skeleton";
import { EASE_DECELERATE, MOTION } from "@/lib/motion/tokens";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { ICON } from "@/lib/theme/icons";

const COMMENT_MAX_CHARS = 2_000;
const BRIEF_COLLAPSED_HEIGHT = 84;

export function TaskPeekStack({ children }: { readonly children: ReactNode }): React.JSX.Element {
  return (
    <div className="[--section-gap:var(--space-3-5)] [--section-label-height:1.5rem] [--section-label-gap:var(--space-1-5)] flex flex-col min-w-0 [&>*+*]:mt-[var(--section-gap)] [&>[data-collapse-slot]]:mt-0">
      {children}
    </div>
  );
}

export function TaskCollapseSlot({
  open,
  children
}: {
  readonly open: boolean;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <div data-collapse-slot="" className="min-w-0">
      <Collapse open={open} mode="height">
        <div className="pt-[var(--section-gap)]">{children}</div>
      </Collapse>
    </div>
  );
}

export function TaskRule(): React.JSX.Element {
  return <div role="separator" className="layout-card h-px bg-[var(--line)]" />;
}

export function TaskHistorySection({
  label,
  meta,
  defaultOpen = false,
  children
}: {
  readonly label: string;
  readonly meta?: ReactNode;
  readonly defaultOpen?: boolean;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <section
      className={clsx(
        "layout-section [--row-hang-edge:0px] [--row-content-inset:var(--card-inset)] grid min-w-0",
        ROW_LIST
      )}
      aria-label={label}
    >
      <Disclosure
        skin="section"
        metaPosition="label"
        headingLevel={3}
        label={label}
        meta={meta}
        defaultOpen={defaultOpen}
        bodyClassName="pt-2"
      >
        {children}
      </Disclosure>
    </section>
  );
}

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
    <div className="grid gap-1.5">
      <h2 className="my-0 text-[length:var(--text-lede)] font-semibold leading-[var(--leading-subsection)] tracking-[var(--tracking-heading)] text-ink [overflow-wrap:anywhere]">
        {title}
      </h2>
      <div
        data-line=""
        className="flex items-center justify-between gap-2 min-h-[var(--control-size-sm)]"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-grid place-items-center flex-none" aria-hidden>
            {glyph}
          </span>
          <span className="text-ink text-label font-medium whitespace-nowrap">{label}</span>
          {meta != null && (
            <span className="min-w-0 truncate text-muted text-metadata tabular-nums">{meta}</span>
          )}
        </div>
        {action != null && (
          <div className="flex items-center gap-1.5 flex-none [--hang-end:var(--card-inset)]">
            {action}
          </div>
        )}
      </div>
    </div>
  );
}

const NOTICE_TONE_CLASS = {
  danger: "bg-[var(--danger-bg)] shadow-[inset_0_0_0_1px_var(--danger-line)]",
  warn: "bg-[var(--warning-bg)] shadow-[inset_0_0_0_1px_var(--warning-line)]",
  neutral: "bg-[var(--group-fill)] shadow-[inset_0_0_0_1px_var(--line)]"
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
        "layout-card p-[var(--card-inset)] grid gap-2.5 text-label leading-[var(--leading-reading)] text-ink",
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
      className="layout-card p-[var(--card-inset)] bg-[var(--panel-soft)] shadow-[inset_0_0_0_1px_var(--line-strong)] grid gap-2.5 min-w-0"
      {...CORNER.fill}
    >
      {children}
    </div>
  );
}

export function TaskProseCard({ children }: { readonly children: ReactNode }): React.JSX.Element {
  return (
    <div
      className="layout-card p-[var(--card-inset)] bg-[var(--group-fill)] shadow-[inset_0_0_0_1px_var(--line)] min-w-0"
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
    <div
      className={clsx(
        "layout-card border-y border-line py-1.5 flex flex-col [--row-inset:0px] [--row-edge:0px] [--row-hang-edge:0px] [--row-content-inset:var(--card-inset)] [--row-pad-block:var(--space-1)]",
        ROW_LIST
      )}
    >
      {children}
      {footer != null && <div className="mt-1 pt-1 border-t border-line">{footer}</div>}
    </div>
  );
}

export function TaskPlainRows({ children }: { readonly children: ReactNode }): React.JSX.Element {
  return (
    <div
      className={clsx(
        "layout-card flex flex-col [--row-inset:0px] [--row-edge:0px] [--row-hang-edge:0px] [--row-content-inset:var(--card-inset)] [--row-pad-block:var(--space-1)]",
        ROW_LIST
      )}
    >
      {children}
    </div>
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
    <p className="my-0 text-label leading-[var(--leading-reading)] text-ink-soft [overflow-wrap:anywhere]">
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
      <Button
        textRole="inline"
        className="-ms-[var(--button-pad-inline-metadata)]"
        onClick={onToggle}
      >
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
  const reducedMotion = useReducedMotionConfig();
  const innerRef = useRef<HTMLDivElement | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const [contentHeight, setContentHeight] = useState<number | null>(null);

  const measureRef = useCallback((element: HTMLDivElement | null) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    innerRef.current = element;
    if (!element) return;
    if (element.offsetHeight > 0) setContentHeight(element.offsetHeight);
    const observer = new ResizeObserver(() => {
      if (element.offsetHeight > 0) setContentHeight(element.offsetHeight);
    });
    observer.observe(element);
    observerRef.current = observer;
  }, []);

  useAfterLayout(() => {
    if (innerRef.current && innerRef.current.offsetHeight > 0) {
      setContentHeight(innerRef.current.offsetHeight);
    }
  }, [expanded]);

  const overflows = contentHeight !== null && contentHeight > BRIEF_COLLAPSED_HEIGHT + 2;
  let targetHeight = BRIEF_COLLAPSED_HEIGHT;
  if (contentHeight !== null && (expanded || !overflows)) {
    targetHeight = contentHeight;
  }

  return (
    <motion.div
      className="relative overflow-hidden"
      initial={false}
      animate={{ height: targetHeight }}
      transition={
        reducedMotion || contentHeight === null
          ? { duration: 0 }
          : { duration: MOTION.base, ease: EASE_DECELERATE }
      }
    >
      <div ref={measureRef}>{children}</div>
      <div
        aria-hidden
        className={clsx(
          "pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-[var(--group-fill)] to-transparent transition-opacity duration-200 ease-out",
          !expanded && overflows ? "opacity-100" : "opacity-0"
        )}
      />
    </motion.div>
  );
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
    <div className="flex-none">
      <div role="separator" className="mx-[var(--surface-inset)] h-px bg-[var(--line)]" />
      <form className="p-[var(--surface-inset)] grid gap-2" onSubmit={submit}>
        {error && <InlineError>{error}</InlineError>}
        {overflow > 0 && (
          <p className="m-0 text-metadata text-bad" role="status">
            Shorten by {overflow} {overflow === 1 ? "character" : "characters"} to send.
          </p>
        )}
        <div className="flex items-end gap-1.5 min-h-[var(--control-size-lg)] px-1.5 py-1 rounded-pill bg-[var(--well)] shadow-[inset_0_0_0_1px_var(--line)] focus-within:shadow-[inset_0_0_0_1px_var(--line-strong)]">
          {onAttach !== undefined && (
            <Button
              iconOnly
              size="sm"
              shape="circle"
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
            shape="circle"
            variant={canSend ? "primary" : "ghost"}
            disabled={!canSend}
            aria-label="Send note"
            title="Send"
          >
            <ArrowUp size={ICON.SM} />
          </Button>
        </div>
      </form>
    </div>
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
      <div className="grid gap-2">
        {title !== undefined ? (
          <h2 className="my-0 text-[length:var(--text-lede)] font-semibold leading-[var(--leading-subsection)] tracking-[var(--tracking-heading)] text-ink [overflow-wrap:anywhere]">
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
    <span className="inline-flex items-center px-1.5 py-0.5 rounded-tag bg-[var(--card)] shadow-[inset_0_0_0_1px_var(--line)] text-metadata text-ink-soft [&_a]:no-underline [&_a]:text-inherit">
      {children}
    </span>
  );
}
