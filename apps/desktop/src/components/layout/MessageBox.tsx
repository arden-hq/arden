import type { ReactNode } from "react";
import "./message-box.css";

export function MessageBox({
  tray,
  above,
  below,
  children
}: {
  readonly tray?: ReactNode;
  readonly above?: ReactNode;
  readonly below?: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="board-message layout-message-box">
      {tray}
      {above && <div className="layout-message-box__above">{above}</div>}
      {children}
      <div className="layout-message-box__below">{below}</div>
    </div>
  );
}
