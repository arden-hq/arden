import { useState } from "react";
import clsx from "clsx";
import { appDestinationRefResolvesIn } from "@/actions/appDestinationRef";
import { navigateToAppDestinationRef } from "@/actions/navigation";
import { APP_NAVIGATION_FAILURE_REASON } from "@/actions/navigationResult";
import {
  BookOpen01,
  Bot,
  CheckList,
  File01,
  House,
  MessageCircle,
  MessageSquare,
  Settings,
  TimeSchedule,
  type ArdenIcon
} from "@/components/icons";
import { SpaceStateMark } from "./space-mark/SpaceName";
import { ICON } from "@/lib/theme/icons";
import {
  appDestinationHref,
  type AppDestinationRef,
  APP_DESTINATION_REF_KIND
} from "@/lib/navigation/appDestination";
import { useStore } from "@/stores";
import { previewTargetOf } from "./preview/previewTarget";
import { usePreview } from "./preview/usePreview";
import { DestinationLinkLabel } from "./DestinationLinkLabel";

export const DESTINATION_ICONS: Record<AppDestinationRef["kind"], ArdenIcon> = {
  automation: TimeSchedule,
  space: MessageSquare,
  home: House,
  memory: BookOpen01,
  session: MessageCircle,
  settings: Settings,
  task: CheckList,
  task_file: File01
};

export function DestinationLink({
  destinationRef,
  href: writtenHref,
  className,
  children
}: {
  destinationRef: AppDestinationRef;
  href?: string | undefined;
  className?: string | undefined;
  children: React.ReactNode;
}): React.JSX.Element {
  const href = writtenHref ?? appDestinationHref(destinationRef);
  const [unavailableHref, setUnavailableHref] = useState<string | null>(null);
  const sessionRef =
    destinationRef.kind === APP_DESTINATION_REF_KIND.session ? destinationRef.session_ref : null;
  const preview = usePreview(previewTargetOf(destinationRef), {
    label: children,
    revealTruncatedLabel: true
  });
  const resolvesFromProjection = useStore((state) =>
    appDestinationRefResolvesIn(state, destinationRef)
  );
  const canResolveRemotely =
    destinationRef.kind === APP_DESTINATION_REF_KIND.session && unavailableHref !== href;
  const resolved = resolvesFromProjection || canResolveRemotely;
  const knownAgent = useStore(
    (state) =>
      sessionRef !== null &&
      Object.values(state.backgroundAgents.rows).some(
        (agent) => agent.childSessionId === sessionRef || agent.agentRef === sessionRef
      )
  );
  const DestinationIcon = knownAgent ? Bot : DESTINATION_ICONS[destinationRef.kind];
  const glyph =
    destinationRef.kind === APP_DESTINATION_REF_KIND.space ? (
      <SpaceStateMark spaceKey={destinationRef.space_id} size={ICON.SM} />
    ) : (
      <DestinationIcon />
    );
  const content = <DestinationLinkLabel icon={glyph}>{children}</DestinationLinkLabel>;

  if (!resolved) {
    return (
      <span
        className={clsx("wikilink", "destination-link", "wikilink--unresolved", className)}
        data-destination-kind={destinationRef.kind}
        data-destination-unavailable="true"
        title="This destination is no longer available."
      >
        {content}
      </span>
    );
  }

  return (
    <>
      <a
        href={href}
        className={clsx("wikilink", "destination-link", className)}
        data-destination-kind={destinationRef.kind}
        onClick={(event) => {
          event.preventDefault();
          void navigateToAppDestinationRef(destinationRef).then((result) => {
            if (!result.ok && result.reason === APP_NAVIGATION_FAILURE_REASON.unavailable) {
              setUnavailableHref(href);
            }
          });
        }}
        {...preview.triggerProps}
      >
        {content}
      </a>
      {preview.card}
    </>
  );
}
