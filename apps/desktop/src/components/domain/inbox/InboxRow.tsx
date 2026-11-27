import "@/components/layout/hit-reach.css";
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
import { markInboxRead } from "@/actions/inbox";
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
import { InboxRowActions } from "@/components/domain/inbox/InboxRowActions";
import { useAfterLayout } from "@/lib/react/observeLayout";
import type { IconSwapState } from "@/components/ui/IconSwap";

const KIND_TONE: Record<InboxRowKind, string | undefined> = {
  question: "accent",
  approval: undefined,
  blocked: "warning",
  failure: "danger",
  incident: "danger",
  limit: "warning"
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
    <span className="inbox-row__slot t-icon-swap" data-state={slot}>
      <time className="inbox-row__when t-icon" data-icon="a" dateTime={item.at}>
        {formatRelativePast(item.at)}
      </time>
      {dismissWord === null ? (
        <Button
          iconOnly
          size="2xs"
          iconTone="faint"
          className="inbox-row__dismiss t-icon"
          data-hit="24"
          data-hit-reach="inbox"
          data-icon="b"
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
          className="inbox-row__dismiss t-icon"
          data-hit="24"
          data-hit-reach="inbox"
          data-icon="b"
          tabIndex={slot === "a" ? -1 : 0}
          disabled={!mutable}
          onClick={() => void onDismiss(item)}
        >
          {dismissWord}
        </Button>
      )}
    </span>
  );

  return (
    <ListRow
      as="li"
      ref={shell}
      interactive
      highlighted={slot === "b"}
      className="inbox-row-shell rail-track-row"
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
        className="inbox-row"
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
          <span className="inbox-row__visual" data-lane="dot" aria-hidden="true">
            {railDot(inboxStatus(item, kind)).mark}
          </span>
        ) : (
          <span
            className="inbox-row__visual arden-disc"
            data-tone={KIND_TONE[kind]}
            data-muted={item.unread ? undefined : ""}
            aria-hidden="true"
          >
            <Kind size={ICON.MD} />
          </span>
        )}
        <span className="inbox-row__copy">
          <span className="inbox-row__line">
            <span className="inbox-row__title">
              {item.unread && <span className="sr-only">Unread, </span>}
              <InlineMarkup text={rowTitle(item)} />
            </span>
          </span>
          <span className="inbox-row__meta">
            {meta.map((part, index) => (
              <span
                key={`${part.text}-${index}`}
                className={clsx("inbox-row__meta-part", index > 0 && "ml-1.5")}
              >
                <span className={clsx(part.mono && "inbox-row__meta-mono")}>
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
