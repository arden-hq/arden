import { use, useState, type ReactNode } from "react";
import clsx from "clsx";
import { appDestinationRefResolvesIn, refNeedsLookup } from "@/actions/appDestinationRef";
import { loadedRefOf, loadedTaskIn, spaceRecordIn, withRef } from "@/actions/linkRecords";
import { navigateToAppDestinationRef } from "@/actions/navigation";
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
  settingsTargetMeta,
  type AppDestinationRef,
  APP_DESTINATION_REF_KIND
} from "@/lib/navigation/appDestination";
import { GENERIC_DESTINATION_LABELS } from "@arden-hq/protocol/destinations";
import { useStore } from "@/stores";
import { sessionByRef } from "@/stores/session-sets";
import { automationsRemote } from "@/stores/server-lists";
import { useTaskStore } from "@/stores/tasks";
import { previewTargetOf } from "./preview/previewTarget";
import { usePreview } from "./preview/usePreview";
import { LinkActionContext, LinkGlyphContext } from "@/lib/markdown/proseLinkContext";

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
  const loadedTask = useTaskStore((state) =>
    destinationRef.kind === APP_DESTINATION_REF_KIND.task ||
    destinationRef.kind === APP_DESTINATION_REF_KIND.taskFile
      ? loadedTaskIn(state, destinationRef)
      : undefined
  );
  const loadedRef = useStore((state) => loadedRefOf(state, loadedTask, destinationRef));
  const href = writtenHref ?? appDestinationHref(withRef(destinationRef, loadedRef));
  const [unavailableHref, setUnavailableHref] = useState<string | null>(null);
  const sessionRef =
    destinationRef.kind === APP_DESTINATION_REF_KIND.session ? destinationRef.session_ref : null;
  const preview = usePreview(previewTargetOf(destinationRef), {
    label: children,
    revealTruncatedLabel: true
  });
  const resolvesFromProjection = useStore((state) =>
    appDestinationRefResolvesIn(state, destinationRef, loadedTask)
  );
  const canResolveRemotely =
    (destinationRef.kind === APP_DESTINATION_REF_KIND.session ||
      destinationRef.kind === APP_DESTINATION_REF_KIND.automation ||
      refNeedsLookup(destinationRef)) &&
    unavailableHref !== href;
  const resolved = resolvesFromProjection || canResolveRemotely;
  const knownAgent = useStore(
    (state) =>
      sessionRef !== null &&
      Object.values(state.backgroundAgents.rows).some(
        (agent) => agent.childSessionId === sessionRef || agent.agentRef === sessionRef
      )
  );
  const DestinationIcon = knownAgent ? Bot : DESTINATION_ICONS[destinationRef.kind];
  const spaceRecord = useStore((state) =>
    destinationRef.kind === APP_DESTINATION_REF_KIND.space
      ? spaceRecordIn(state, destinationRef)
      : undefined
  );
  const spaceKey = spaceRecord?.space_id;
  const sessionTitle = useStore((state) => {
    if (sessionRef === null) return undefined;
    const found = sessionByRef(state.sessions, sessionRef);
    return found?.name.kind === "named" ? found.name.name : undefined;
  });
  const automationTitle =
    destinationRef.kind === APP_DESTINATION_REF_KIND.automation && destinationRef.automation_ref
      ? automationsRemote
          .get()
          ?.find(
            (candidate) =>
              candidate.automation_ref === destinationRef.automation_ref ||
              candidate.task_id === destinationRef.automation_ref
          )?.name
      : undefined;
  const settingsTarget =
    destinationRef.kind === APP_DESTINATION_REF_KIND.settings && "target" in destinationRef
      ? settingsTargetMeta(destinationRef.target)
      : undefined;
  const genericLabel =
    typeof children === "string" && GENERIC_DESTINATION_LABELS.has(children.trim().toLowerCase());
  let resolvedLabel: ReactNode = children;
  if (genericLabel) {
    const liveTitle =
      sessionTitle?.trim() ||
      loadedTask?.text.trim() ||
      spaceRecord?.name.trim() ||
      automationTitle?.trim() ||
      settingsTarget?.label;
    if (liveTitle) resolvedLabel = liveTitle;
  }
  const glyph =
    spaceKey !== undefined ? (
      <SpaceStateMark spaceKey={spaceKey} size={ICON.SM} />
    ) : (
      <DestinationIcon />
    );
  const content = <DestinationLinkLabel icon={glyph}>{resolvedLabel}</DestinationLinkLabel>;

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
        title={
          settingsTarget !== undefined
            ? `Settings › ${settingsTarget.section} › ${settingsTarget.label}`
            : undefined
        }
        onClick={(event) => {
          event.preventDefault();
          void navigateToAppDestinationRef(destinationRef).then((result) => {
            if (!result.ok && result.reason === "unavailable") {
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

export function DestinationLinkLabel({
  icon,
  children
}: {
  icon: ReactNode;
  children: ReactNode;
}): React.JSX.Element {
  const showGlyph = use(LinkGlyphContext);
  const action = use(LinkActionContext);
  if (!showGlyph) return <>{children}</>;
  if (action) {
    return (
      <>
        <span
          className="flex-none inline-flex items-center justify-center size-3.5 text-current opacity-72 [&>svg]:size-3.5"
          aria-hidden="true"
        >
          {icon}
        </span>
        <span className="min-w-0 text-left">{children}</span>
      </>
    );
  }
  const parts: readonly ReactNode[] = Array.isArray(children) ? children : [children];
  const first = parts[0];
  const words = typeof first === "string" ? /^(\S+)([\s\S]*)$/.exec(first) : null;
  const lead = (
    <span
      className="flex-none self-center w-[1em] h-[1em] me-[0.3em] inline-flex items-center justify-center text-current opacity-72 align-[-0.14em] [&>svg]:w-[0.9em] [&>svg]:h-[0.9em] [.board-chat_.chat-reference-line_&]:inline-grid [.board-chat_.chat-reference-line_&]:place-items-center [.board-chat_.chat-reference-line_&]:w-[var(--trail-gutter)] [.board-chat_.chat-reference-line_&]:h-[var(--trail-gutter)] [.board-chat_.chat-reference-line_&]:me-[var(--trail-gap)] [.board-chat_.chat-reference-line_&]:align-middle [.board-chat_.chat-reference-line_&]:[&>svg]:w-[var(--trail-glyph)] [.board-chat_.chat-reference-line_&]:[&>svg]:h-[var(--trail-glyph)] [.board-chat_.chat-reference-line_&]:[&>svg]:my-0"
      aria-hidden="true"
    >
      {icon}
    </span>
  );
  if (words === null)
    return (
      <>
        {lead}
        {children}
      </>
    );
  return (
    <>
      <span className="inline-flex items-baseline [line-height:inherit] whitespace-nowrap [text-decoration:inherit]">
        {lead}
        {words[1]}
      </span>
      {words[2]}
      {parts.slice(1)}
    </>
  );
}
