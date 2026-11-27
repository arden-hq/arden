import type { ReactElement, ReactNode } from "react";
import { PresenceRise } from "@/components/ui/PresenceRise";
import { POSE_PORTALED_POPOVER_IN } from "@/lib/motion/tokens";

const SERVICE_COL_CLASS =
  "w-[min(100%,32rem)] grid justify-items-center text-center [&>[data-text=display]]:my-0 [&>[data-text=display]]:pt-5 [&>[data-text=note]]:my-0 [&>[data-text=note]]:pt-2 [&>.service-fail__acts]:pt-5 [&>.service-fail__acts]:flex [&>.service-fail__acts]:flex-wrap [&>.service-fail__acts]:justify-center [&>.service-fail__acts]:gap-2 [&>.service-updating__progress]:pt-5 [&>.service-updating__progress]:w-[min(100%,16rem)] [&>.service-fail__details]:pt-5 [&_.service-fail__details]:w-full [&_.service-fail__details]:text-left [&_.service-fail__details_.disclosure__body>.arden-code-well]:mt-2.5 [&>[data-text=meta]]:inline-flex [&>[data-text=meta]]:items-center [&>[data-text=meta]]:gap-2 [&>[data-text=meta]]:min-h-4.5 [&>[data-text=meta]]:mt-2.5";

export function ServiceColumn({
  entrance = false,
  children
}: {
  entrance?: boolean;
  children: ReactNode;
}): ReactElement {
  return entrance ? (
    <PresenceRise className={SERVICE_COL_CLASS} from={POSE_PORTALED_POPOVER_IN}>
      {children}
    </PresenceRise>
  ) : (
    <div className={SERVICE_COL_CLASS}>{children}</div>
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
    <div className="absolute inset-0 grid place-items-center p-8">
      <div className="surface-panel surface-radius-md max-w-120 p-6 grid gap-y-2">
        <div>{title}</div>
        <div>{description}</div>
        <div className="pt-1">{detail}</div>
        <div className="pt-2 flex items-center gap-2">{actions}</div>
      </div>
    </div>
  );
}
