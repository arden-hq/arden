import type { ReactElement, ReactNode } from "react";
import { PresenceRise } from "@/components/ui/PresenceRise";
import { POSE_PORTALED_POPOVER_IN, POSE_PORTALED_POPOVER_OUT } from "@/lib/motion/tokens";
import "./top-banner.css";

export function TopBanner({
  sidebarHidden,
  children
}: {
  sidebarHidden: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <PresenceRise
      from={POSE_PORTALED_POPOVER_IN}
      to={POSE_PORTALED_POPOVER_OUT}
      className="top-banner"
      data-sidebar-hidden={sidebarHidden ? "true" : "false"}
      role="status"
    >
      {children}
    </PresenceRise>
  );
}

export function BannerText({ children }: { children: ReactNode }): ReactElement {
  return <span className="top-banner__text">{children}</span>;
}
