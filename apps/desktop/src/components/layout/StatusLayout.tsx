import type { ReactElement, ReactNode } from "react";
import { PresenceRise } from "@/components/ui/PresenceRise";
import { POSE_PORTALED_POPOVER_IN } from "@/lib/motion/tokens";
import "./status-layout.css";

export function ServiceColumn({
  entrance = false,
  children
}: {
  entrance?: boolean;
  children: ReactNode;
}): ReactElement {
  return entrance ? (
    <PresenceRise className="service-status-column" from={POSE_PORTALED_POPOVER_IN}>
      {children}
    </PresenceRise>
  ) : (
    <div className="service-status-column">{children}</div>
  );
}

export function RecoveryPanel({
  title,
  description,
  detail,
  actions
}: {
  title: ReactNode;
  description: ReactNode;
  detail: ReactNode;
  actions: ReactNode;
}): ReactElement {
  return (
    <div className="recovery-place">
      <div className="surface-panel surface-radius-md recovery-panel">
        <div>{title}</div>
        <div>{description}</div>
        <div>{detail}</div>
        <div className="recovery-panel__actions">{actions}</div>
      </div>
    </div>
  );
}
