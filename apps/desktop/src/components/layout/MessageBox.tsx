import type { ReactNode } from "react";
import "./message-box.css";
import "./reaction.css";

export function MessageBox({
  tray,
  above,
  foot,
  children
}: {
  readonly tray?: ReactNode;
  readonly above?: ReactNode;
  readonly foot?: ReactNode;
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
      {foot && <div className="layout-message-box__foot">{foot}</div>}
    </div>
  );
}
