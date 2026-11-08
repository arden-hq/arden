import type { ReactNode, RefCallback } from "react";
import "./quote.css";

export function Quote({
  author,
  excerpt,
  placement = "column",
  onActivate,
  menuRef
}: {
  readonly author: string;
  readonly excerpt: string;
  readonly placement?: "column" | "standalone";
  readonly onActivate: () => void;
  readonly menuRef: RefCallback<HTMLButtonElement>;
}): ReactNode {
  return (
    <button
      ref={menuRef}
      type="button"
      className="layout-quote"
      data-placement={placement}
      title="Show the original"
      onClick={onActivate}
    >
      <span className="layout-quote__author">{author}</span>
      <span className="layout-quote__excerpt">{excerpt}</span>
    </button>
  );
}
