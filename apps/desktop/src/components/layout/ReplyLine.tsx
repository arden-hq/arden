import type { ReactNode, RefCallback } from "react";
import clsx from "clsx";
import { Reply } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";

export type ReplySide = "start" | "end";

export function ReplyLine({
  excerpt,
  side,
  onActivate,
  menuRef
}: {
  readonly excerpt: string;
  readonly side: ReplySide;
  readonly onActivate: () => void;
  readonly menuRef: RefCallback<HTMLButtonElement>;
}): ReactNode {
  return (
    <button
      ref={menuRef}
      type="button"
      className={clsx(
        "flex items-center gap-1.5 w-max min-w-0 max-w-[max(100%,24ch)] px-[var(--chat-line)] [font:var(--type-meta)] text-whisper text-start cursor-pointer transition-colors duration-panel ease-out hover:text-ink-soft [&>svg]:flex-none",
        side === "end" ? "self-end justify-end" : "self-start"
      )}
      data-side={side}
      title={excerpt}
      onClick={onActivate}
    >
      <Reply size={ICON.XS} aria-hidden />
      <span className="min-w-0 truncate">{excerpt}</span>
    </button>
  );
}

export function ReplyCount({
  count,
  side,
  open,
  onToggle
}: {
  readonly count: number;
  readonly side: ReplySide;
  readonly open: boolean;
  readonly onToggle: () => void;
}): ReactNode {
  return (
    <button
      type="button"
      className="px-[var(--chat-line)] [font:var(--type-meta)] text-muted cursor-pointer transition-colors duration-panel ease-out hover:text-ink aria-expanded:text-ink aria-expanded:underline [aria-expanded='true']:[text-underline-position:from-font]"
      data-side={side}
      aria-expanded={open}
      onClick={onToggle}
    >
      {count === 1 ? "1 reply" : `${count} replies`}
    </button>
  );
}
