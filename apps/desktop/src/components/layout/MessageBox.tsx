import type { ReactNode } from "react";
import "./message-box.css";

export function MessageBox({
  tray,
  above,
  children
}: {
  readonly tray?: ReactNode;
  readonly above?: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="board-message layout-message-box">
      {tray}
      {above && (
        <div className="layout-message-box__above flex flex-col gap-1 [contain:inline-size] mb-1.5">
          {above}
        </div>
      )}
      {children}
    </div>
  );
}
