import { Spinner } from "@/components/ui/Spinner";
import { useEffect } from "react";
import { AnimatePresence } from "motion/react";
import { serviceBridge } from "@/lib/desktop/bridge";
import {
  openProblemReport,
  serviceScreenStore,
  useServiceScreen,
  type ServiceScreen
} from "@/lib/desktop/serviceScreen";
import { Button } from "@/components/ui/Button";
import { PresenceRise } from "@/components/ui/PresenceRise";
import { POSE_PORTALED_POPOVER_IN, POSE_PORTALED_POPOVER_OUT } from "@/lib/motion/tokens";
import { Flag, RefreshCw } from "@/components/icons";
import { attemptLabel } from "./copy";
import "./serviceStatus.css";
import { StatusMark } from "@/components/ui/StatusMark";

const BACK_NOTE_MS = 2_000;

export function ServiceBanner({
  sidebarHidden
}: {
  readonly sidebarHidden: boolean;
}): React.JSX.Element {
  const screen = useServiceScreen();
  useEffect(() => {
    if (screen.kind !== "back") return;
    const timer = window.setTimeout(serviceScreenStore.settleBack, BACK_NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [screen.kind]);
  return (
    <AnimatePresence>
      {(screen.kind === "outage" || screen.kind === "back") && (
        <PresenceRise
          key={screen.kind === "outage" ? screen.phase : "back"}
          from={POSE_PORTALED_POPOVER_IN}
          to={POSE_PORTALED_POPOVER_OUT}
          className="service-banner"
          data-sidebar-hidden={sidebarHidden ? "true" : "false"}
          role="status"
        >
          <BannerBody screen={screen} />
        </PresenceRise>
      )}
    </AnimatePresence>
  );
}

function BannerBody({
  screen
}: {
  readonly screen: Extract<ServiceScreen, { kind: "outage" } | { kind: "back" }>;
}): React.JSX.Element {
  if (screen.kind === "back")
    return (
      <>
        <StatusMark kind="dot" tone="ok" />
        <span className="service-banner__text">Running again.</span>
      </>
    );
  const restart = (label: string) => (
    <Button
      variant="primary"
      size="sm"
      leadingIcon={RefreshCw}
      onClick={() => void serviceBridge().restart()}
    >
      {label}
    </Button>
  );
  const report = (
    <Button variant="ghost" size="sm" leadingIcon={Flag} onClick={() => openProblemReport()}>
      Report
    </Button>
  );
  switch (screen.phase) {
    case "stopped":
      return (
        <>
          <StatusMark kind="dot" tone="warn" />
          <span className="service-banner__text">
            Arden stopped working. <span>Your chats are saved.</span>
          </span>
          {report}
          {restart("Restart")}
        </>
      );
    case "restarting": {
      const attempt = attemptLabel(screen.attempt);
      return (
        <>
          <Spinner delay={false} />
          <span className="service-banner__text">
            Arden is restarting… {attempt !== undefined && <span>{attempt}</span>}
          </span>
        </>
      );
    }
    case "gaveup":
      return (
        <>
          <StatusMark kind="dot" tone="warn" />
          <span className="service-banner__text">
            Arden couldn’t restart. <span>It stopped {Math.max(screen.attempt, 1)} times.</span>
          </span>
          {report}
          {restart("Try again")}
        </>
      );
  }
}
