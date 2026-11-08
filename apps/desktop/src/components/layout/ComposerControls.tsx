import type { JSX, ReactNode } from "react";
import { Toolbar } from "@/components/ui/Toolbar";
import "./composer-controls.css";

export function ComposerControls({
  start,
  children
}: {
  start: ReactNode;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="composer-controls">
      <Toolbar label="Composer" gap="sm" arrows>
        {start}
        <span className="composer-controls__space" />
        {children}
      </Toolbar>
    </div>
  );
}
