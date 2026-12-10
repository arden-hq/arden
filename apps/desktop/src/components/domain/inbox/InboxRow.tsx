import { isMenuKey, menuAtPointer, menuAtRow } from "@/components/ui/rowMenu";
import type { MenuEntry } from "@/lib/menu/model";
import clsx from "clsx";
import { useRef, useState, type FocusEvent } from "react";
import type { InboxItem } from "@/api/inbox";
import { AlertCircle, Check, Clock, HelpCircle, PauseCircle, X } from "@/components/icons";
import { ContextMenu, type ContextMenuPosition } from "@/components/ui/ContextMenu";
import { Button } from "@/components/ui/Button";
import { ListRow } from "@/components/ui/ListRow";
import { railDot, type RailStatus } from "@/components/workspace/RailDot";
import { markInboxRead, resumePausedAutomation } from "@/actions/inbox";
import { InlineError } from "@/components/ui/InlineError";
import { useMutationState } from "@/hooks/useMutationState";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { ICON } from "@/lib/theme/icons";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { activatesRow } from "@/lib/dom/rowButton";
import { formatRelativePast } from "@/lib/format/format";
import {
  rowKind,
  rowMeta,
  rowTitle,
  type InboxLookup,
  type InboxRowKind
} from "@/domain/inbox/inboxView";
import { useAfterLayout } from "@/lib/react/observeLayout";
import type { IconSwapState } from "@/components/ui/IconSwap";

const KIND_TONE_CLASS: Record<InboxRowKind, string> = {
  question: "text-accent-strong",
  approval: "text-ink-soft",
  blocked: "text-warn",
  failure: "text-bad",
  incident: "text-bad",
  limit: "text-warn"
};

const KIND_ICON: Record<InboxRowKind, typeof HelpCircle> = {
  question: HelpCircle,
  approval: Check,
  blocked: Clock,
  failure: AlertCircle,
  incident: AlertCircle,
  limit: PauseCircle
};

const WAITS_ON_YOU: Record<InboxRowKind, boolean> = {
  question: true,
  approval: true,
  blocked: true,
  limit: true,
  failure: false,
  incident: false
};

function inboxStatus(item: InboxItem, kind: InboxRowKind): RailStatus {
  if (!item.unread) return "calm";
  if (item.source === "blocked_task" && item.waiting_on === "external") return "unread";
  return WAITS_ON_YOU[kind] ? "ask" : "unread";
}

const KIND_DISMISS_WORD: Record<InboxRowKind, string | null> = {
  question: null,
  approval: null,
  blocked: null,
  failure: "Clear",
  incident: "Clear",
  limit: "Clear"
};

export function InboxRow({
  item,
  lookup,
  onOpen,
  onDismiss,
  actionsEnabled,
  mutable,
  leaving = false,
  lane = "kind"
}: {
  item: InboxItem;
  lookup: InboxLookup;
  onOpen: (item: InboxItem) => void;
  onDismiss: (item: InboxItem) => Promise<void>;
  actionsEnabled: boolean;
  mutable: boolean;
  leaving?: boolean;
  lane?: InboxRowLane;
}): React.JSX.Element {
  const meta = rowMeta(item, lookup);
  const kind = rowKind(item);
  const Kind = KIND_ICON[kind];
  const dismissWord = KIND_DISMISS_WORD[kind];
  const shell = useRef<HTMLLIElement>(null);
  const [slot, setSlot] = useState<IconSwapState>("a");
  const [menu, setMenu] = useState<ContextMenuPosition | null>(null);

  useAfterLayout(() => {
    const el = shell.current;
    if (!el) return;
    if (!leaving) {
      el.removeAttribute("data-leaving");
      el.style.removeProperty("height");
      return;
    }
    el.style.height = `${el.offsetHeight}px`;
    void el.offsetHeight;
    el.setAttribute("data-leaving", "");
  }, [leaving]);

  const onBlur = (event: FocusEvent<HTMLLIElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget)) setSlot("a");
  };

  const end = (
    <span
      className="relative inline-grid h-[var(--control-size-2xs)] justify-items-end items-center leading-0"
      data-state={slot}
    >
      <time
        className={clsx(
          "col-start-1 row-start-1 inline-flex text-muted type-meta leading-[var(--control-size-2xs)] tabular-nums whitespace-nowrap transition-[opacity,filter,transform] duration-fast ease-[ease] [[data-reduce-motion=true]_&]:transition-none!",
          slot === "a"
            ? "opacity-100 blur-none scale-100"
            : "opacity-0 blur-[var(--icon-swap-blur)] scale-90"
        )}
        data-icon="a"
        dateTime={item.at}
      >
        {formatRelativePast(item.at)}
      </time>
      <span
        className={clsx(
          "col-start-1 row-start-1 relative grid place-items-center transition-[opacity,filter,transform] duration-fast ease-[ease] [[data-reduce-motion=true]_&]:transition-none!",
          slot === "b"
            ? "opacity-100 blur-none scale-100"
            : "opacity-0 blur-[var(--icon-swap-blur)] scale-90 pointer-events-none"
        )}
        data-icon="b"
      >
        {dismissWord === null ? (
          <Button
            iconOnly
            size="2xs"
            iconTone="faint"
            className="[--hit-inset:-0.5rem]"
            data-hit="24"
            title="Dismiss"
            tabIndex={slot === "a" ? -1 : 0}
            disabled={!mutable}
            onClick={() => void onDismiss(item)}
          >
            <X size={ICON.XS} />
          </Button>
        ) : (
          <Button
            size="2xs"
            variant="ghost"
            className="[--hit-inset:-0.5rem]"
            data-hit="24"
            tabIndex={slot === "a" ? -1 : 0}
            disabled={!mutable}
            onClick={() => void onDismiss(item)}
          >
            {dismissWord}
          </Button>
        )}
      </span>
    </span>
  );

  return (
    <ListRow
      as="li"
      ref={shell}
      interactive
      highlighted={slot === "b"}
      className="inbox-row-shell rail-track-row [--row-height:0px] text-inherit! [font-size:inherit]! [line-height:inherit]! py-[0.3125rem]! [&>.line\_\_end]:col-start-3 [&>.line\_\_end]:row-start-1 [&>.line\_\_end]:self-start data-[leaving]:overflow-hidden data-[leaving]:h-0! data-[leaving]:my-0! data-[leaving]:opacity-0 data-[leaving]:translate-y-[calc(-1*var(--motion-distance-dissolve))] data-[leaving]:pointer-events-none data-[leaving]:[transition:opacity_var(--motion-snap)_var(--smooth-out),transform_var(--motion-snap)_var(--smooth-out),height_var(--motion-snap)_var(--smooth-out)] [[data-reduce-motion=true]_&[data-leaving]]:transform-none [[data-reduce-motion=true]_&[data-leaving]]:[transition:opacity_var(--motion-snap)_var(--smooth-out),height_0s_linear]"
      data-rail-end=""
      data-rail-mark=""
      data-rail-dot={lane === "dot" ? "" : undefined}
      end={{ kind: "value", node: end }}
      data-kind={kind}
      data-lane={lane === "dot" ? "dot" : undefined}
      data-actions={actionsEnabled || undefined}
      onMouseEnter={() => setSlot("b")}
      onMouseLeave={() => setSlot("a")}
      onFocus={() => setSlot("b")}
      onBlur={onBlur}
    >
      <div
        role="button"
        tabIndex={0}
        className={clsx(
          "inbox-row grid w-full col-span-full row-start-1 grid-cols-subgrid items-start p-0 [border-radius:var(--r-self)] text-left focus-visible:outline-none focus-visible:shadow-[var(--focus-ring-inset)]",
          actionsEnabled && "pb-1"
        )}
        data-unread={item.unread ? "true" : undefined}
        onClick={() => onOpen(item)}
        onKeyDown={(e) => {
          if (activatesRow(e)) {
            e.preventDefault();
            onOpen(item);
            return;
          }
          if (e.target !== e.currentTarget) return;
          if (!isMenuKey(e)) return;
          e.preventDefault();
          setMenu(menuAtRow(e.currentTarget));
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu(menuAtPointer(e));
        }}
      >
        {lane === "dot" ? (
          <span
            className="inbox-row__visual grid w-1.5 h-[1lh] place-items-center [&_svg]:[--glyph-size:var(--icon-size)] [&_svg]:size-[var(--icon-size)]"
            data-lane="dot"
            aria-hidden="true"
          >
            {railDot(inboxStatus(item, kind)).mark}
          </span>
        ) : (
          <span
            className={clsx(
              "inbox-row__visual grid flex-none w-[var(--rail-row-lead-size)] h-[1lh] place-items-center justify-items-start bg-none transition-colors duration-fast ease-out [&_svg]:[--glyph-size:var(--icon-size)] [&_svg]:size-[var(--icon-size)]",
              item.unread ? KIND_TONE_CLASS[kind] : "text-muted"
            )}
            data-muted={item.unread ? undefined : ""}
            aria-hidden="true"
          >
            <Kind size={ICON.MD} />
          </span>
        )}
        <span className="col-start-2 flex min-w-0 flex-col gap-0">
          <span className="flex min-w-0 min-h-[var(--control-size-2xs)] items-center">
            <span
              className={clsx(
                "line-clamp-1 min-w-0 text-[length:var(--workspace-rail-label-size)] leading-[var(--workspace-rail-label-leading)] text-pretty transition-colors duration-fast ease-out",
                item.unread ? "text-ink font-medium" : "text-ink-soft"
              )}
            >
              {item.unread && <span className="sr-only">Unread, </span>}
              <InlineMarkup text={rowTitle(item)} />
            </span>
          </span>
          <span className="flex min-w-0 items-center text-muted type-meta">
            {meta.map((part, index) => (
              <span
                key={`${part.text}-${index}`}
                className={clsx(
                  "inline-flex min-w-0 flex-[0_1_auto] items-center [&>span:last-child]:truncate",
                  index > 0 && "ml-1.5"
                )}
              >
                <span className={clsx(part.mono && "font-mono")}>
                  {part.mono ? part.text : <InlineMarkup text={part.text} />}
                </span>
              </span>
            ))}
          </span>
        </span>
      </div>
      {actionsEnabled && <InboxRowActions item={item} mutable={mutable} />}
      <ContextMenu
        state={menu}
        onClose={() => setMenu(null)}
        ariaLabel="Inbox item actions"
        entries={menuEntries(item, { mutable, dismissWord, onOpen, onDismiss })}
      />
    </ListRow>
  );
}

type InboxRowLane = "kind" | "dot";

function menuEntries(
  item: InboxItem,
  row: {
    mutable: boolean;
    dismissWord: string | null;
    onOpen: (item: InboxItem) => void;
    onDismiss: (item: InboxItem) => Promise<void>;
  }
): MenuEntry[] {
  return [
    { id: "open", label: "Open", run: () => row.onOpen(item) },
    ...(item.unread
      ? [{ id: "read", label: "Mark as read", run: () => void markInboxRead([item.key]) }]
      : []),
    { id: "sep", type: "separator" },
    {
      id: "dismiss",
      label: row.dismissWord ?? "Dismiss",
      disabled: !row.mutable,
      run: () => void row.onDismiss(item)
    }
  ];
}

function InboxRowActions({ item, mutable }: { item: InboxItem; mutable: boolean }) {
  return item.source === "failure" &&
    item.automation_paused &&
    item.origin.kind === "automation" ? (
    <ResumeAutomation taskId={item.origin.automation_task_id} mutable={mutable} />
  ) : null;
}

function ResumeAutomation({ taskId, mutable }: { taskId: string; mutable: boolean }) {
  const { busy, error: failure, run } = useMutationState();
  const resume = async () => {
    if (busy || !mutable) return;
    await run(
      () => resumePausedAutomation(taskId),
      (error) => reportActionFailure("resume paused Automation", error, { context: { taskId } })
    );
  };
  return (
    <div className="inbox-row-answer">
      <span>
        <Button
          size="sm"
          variant="primary"
          disabled={busy || !mutable}
          onClick={() => void resume()}
        >
          {busy ? "Resuming…" : "Resume"}
        </Button>
      </span>
      {failure !== null && <InlineError>Couldn’t resume this Automation. {failure}</InlineError>}
    </div>
  );
}
