import type { ReactNode } from "react";
import "./message-box.css";

export function MessageBox({
  kind = "plain",
  children
}: {
  readonly kind?: "plain" | "reply";
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="board-message layout-message-box" data-kind={kind}>
      {children}
    </div>
  );
}
