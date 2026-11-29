import { useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { ChevronDown, ChevronUp, X } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { AnimatedValue } from "@/components/ui/AnimatedValue";
import { ICON } from "@/lib/theme/icons";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { useLatest } from "@/lib/react/useLatest";

export function FindBar({
  label,
  query,
  onQueryChange,
  count,
  onStep,
  onClose,
  inputRef,
  onKeyDown,
  returnFocus,
  actions
}: {
  label: string;
  query: string;
  onQueryChange: (value: string) => void;
  count: { readonly active: number; readonly total: number } | undefined;
  onStep: (delta: 1 | -1) => void;
  onClose: () => void;
  inputRef: RefObject<HTMLInputElement | null>;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => boolean;
  returnFocus?: () => HTMLElement | null;
  actions?: ReactNode;
}): React.JSX.Element {
  const [opener] = useState(() =>
    document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : null
  );
  const boxRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useLatest(returnFocus);
  useFocusWhen(
    true,
    () => {
      const box = boxRef.current;
      return () => {
        if (box === null || !box.contains(document.activeElement)) return;
        const back = opener?.isConnected === true ? opener : returnFocusRef.current?.();
        back?.focus({ preventScroll: true });
      };
    },
    { restartOn: [opener], beforePaint: true }
  );
  const total = count?.total ?? 0;
  const countText =
    count === undefined || !query.trim() ? "" : `${total ? count.active + 1 : 0} of ${total}`;
  return (
    <div
      ref={boxRef}
      role="search"
      aria-label={label}
      className="find-bar absolute top-[var(--find-bar-top)] right-4 z-[calc(var(--z-popover)+1)] rounded-control text-muted bg-[var(--panel)] shadow-md"
      data-escape-scope
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <div className="arden-icon-row min-h-[var(--control-size-md)] pr-1 pl-2.5">
        <input
          ref={inputRef}
          autoFocus
          value={query}
          placeholder={`${label}…`}
          aria-label={label}
          spellCheck={false}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (onKeyDown?.(event)) return;
            if (event.key !== "Enter") return;
            event.preventDefault();
            onStep(event.shiftKey ? -1 : 1);
          }}
          className="flex-1 w-42 min-h-[var(--control-size-sm)] border-0 outline-none text-ink bg-transparent text-label placeholder:text-[color:var(--placeholder)]"
        />
        <span
          className="min-w-14 text-muted type-meta-strong text-right tabular-nums"
          aria-live="polite"
        >
          <AnimatedValue>{countText}</AnimatedValue>
        </span>
        <Button
          iconOnly
          size="xs"
          iconTone="faint"
          aria-label="Go to previous match"
          disabled={!total}
          onClick={() => onStep(-1)}
        >
          <ChevronUp size={ICON.XS} />
        </Button>
        <Button
          iconOnly
          size="xs"
          iconTone="faint"
          aria-label="Go to next match"
          disabled={!total}
          onClick={() => onStep(1)}
        >
          <ChevronDown size={ICON.XS} />
        </Button>
        {actions}
        <Button iconOnly size="xs" iconTone="faint" aria-label="Close find" onClick={onClose}>
          <X size={ICON.XS} />
        </Button>
      </div>
    </div>
  );
}
