import type { ReactNode, RefCallback } from "react";
import { Reply } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import "./reply-line.css";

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
      className="layout-reply-line"
      data-side={side}
      title={excerpt}
      onClick={onActivate}
    >
      <Reply size={ICON.XS} aria-hidden />
      <span className="layout-reply-line__excerpt">{excerpt}</span>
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
      className="layout-reply-count"
      data-side={side}
      aria-expanded={open}
      onClick={onToggle}
    >
      {count === 1 ? "1 reply" : `${count} replies`}
    </button>
  );
}
