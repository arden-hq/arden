import type { ReactElement, ReactNode } from "react";
import { PresenceRise } from "@/components/ui/PresenceRise";
import { POSE_PORTALED_POPOVER_IN } from "@/lib/motion/tokens";

const SERVICE_COL_CLASS = String.raw`w-[min(100%,32rem)] grid justify-items-center text-center [&>[data-text=display]]:my-0 [&>[data-text=display]]:pt-5 [&>[data-text=note]]:my-0 [&>[data-text=note]]:pt-2 [&>.service-fail\_\_acts]:pt-5 [&>.service-fail\_\_acts]:flex [&>.service-fail\_\_acts]:flex-wrap [&>.service-fail\_\_acts]:justify-center [&>.service-fail\_\_acts]:gap-2 [&>.service-updating\_\_progress]:pt-5 [&>.service-updating\_\_progress]:w-[min(100%,16rem)] [&>.service-fail\_\_details]:pt-5 [&_.service-fail\_\_details]:w-full [&_.service-fail\_\_details]:text-left [&_.service-fail\_\_details_.disclosure\_\_body>.arden-code-well]:mt-2.5 [&>[data-text=meta]]:inline-flex [&>[data-text=meta]]:items-center [&>[data-text=meta]]:gap-2 [&>[data-text=meta]]:min-h-4.5 [&>[data-text=meta]]:mt-2.5`;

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
