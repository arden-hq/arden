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
    <div className="board-message layout-message-box w-fit max-w-full">
      {tray}
      {above && (
        <div className="layout-message-box__above flex flex-col gap-1 [contain:inline-size] mb-1.5">
          {above}
        </div>
      )}
      {children}
      <div className="flex justify-start not-empty:mt-1.5 has-[>[data-side=end]]:justify-end">
        {below}
      </div>
    </div>
  );
}
