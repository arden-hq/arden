import type { Automation } from "@arden-hq/protocol/automations";
import {
  SIGNAL_ERROR_KIND,
  SIGNAL_LAST_ERROR,
  type ConnectionEventType,
  type SignalConnectionId,
  type SignalsOverviewWire
} from "@arden-hq/protocol/signals";
import { useQuery } from "@tanstack/react-query";
import { Fragment, useState, type JSX, type ReactNode } from "react";
import { navigateToAutomations } from "@/actions/navigation";
import { invalidateEventCatalog } from "@/api/eventCatalog";
import { getSignalsOverview, setSignalEventEnabled, triggerSignalPoll } from "@/api/signals";
import { Section, Stack } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { PendingText } from "@/components/ui/PendingText";
import {
  SettingsError,
  SettingsLink,
  SettingsSwitchRow
} from "@/features/settings/components/SettingsPage";
import {
  CONNECTION_EVENT_ROW_LABEL,
  SIGNALS_QUERY_KEY,
  applySignalEventToggle,
  automationsListeningToEvent,
  deriveConnectionEventsView,
  eventTypesForConnection,
  unscheduledPollMessage,
  type ConnectionEventActionError
} from "@/features/settings/lib/connectionEvents";
import { CONNECTION_EVENTS_ANCHOR } from "@/features/settings/lib/settingsTarget";
import { queryClient } from "@/lib/data/queryClient";
import { userErrorText } from "@/lib/format/userErrorText";
import { useAutomations } from "@/stores/server-lists";

function renderAutomationDetail(matched: ReadonlyArray<Automation>, paused: boolean): ReactNode {
  if (matched.length === 0) return undefined;
  return (
    <>
      {paused ? "Paused for " : "Used by "}
      {matched.map((automation, index) => (
        <Fragment key={automation.task_id}>
          {index > 0 && ", "}
          <SettingsLink onClick={() => void navigateToAutomations(automation.task_id)}>
            {automation.name}
          </SettingsLink>
        </Fragment>
      ))}
    </>
  );
}

export function ConnectionEventsSection({
  connectionId,
  connectionTitle,
  authLapsed = false,
  connectionDisabled = false
}: {
  readonly connectionId: SignalConnectionId;
  readonly connectionTitle: string;
  readonly authLapsed?: boolean;
  readonly connectionDisabled?: boolean;
}): JSX.Element | null {
  const read = useQuery(
    {
      queryKey: SIGNALS_QUERY_KEY,
      queryFn: getSignalsOverview
    },
    queryClient
  );
  const automations = useAutomations() ?? [];
  const [pendingToggles, setPendingToggles] = useState<
    Partial<Record<ConnectionEventType, boolean>>
  >({});
  const [toggling, setToggling] = useState<ReadonlySet<ConnectionEventType>>(new Set());
  const [checking, setChecking] = useState(false);
  const [actionError, setActionError] = useState<ConnectionEventActionError | null>(null);

  const knownEvents = eventTypesForConnection(connectionId);
  if (knownEvents.length === 0) return null;

  const eventsAnchor = CONNECTION_EVENTS_ANCHOR[connectionId];
  const loadError = read.isFetching || read.error === null ? null : userErrorText(read.error);
  const overview = read.data;

  if (overview === undefined) {
    if (loadError !== null) {
      return (
        <Section label="Events" anchor={eventsAnchor}>
          <SettingsError
            title="Couldn’t load events"
            message={loadError}
            onRetry={() => void read.refetch()}
          />
        </Section>
      );
    }
    return (
      <Section label="Events">
        <SettingsRows>
          {knownEvents.map((eventType) => (
            <SettingsSwitchRow
              key={eventType}
              title={CONNECTION_EVENT_ROW_LABEL[eventType]}
              checked={null}
              disabled
              onChange={() => {}}
            />
          ))}
        </SettingsRows>
      </Section>
    );
  }

  const view = deriveConnectionEventsView({
    connectionId,
    connectionTitle,
    overview,
    pendingToggles,
    authLapsed,
    connectionDisabled,
    actionError
  });

  if (view.events.length === 0) return null;

  const handleToggle = (eventType: ConnectionEventType, next: boolean): void => {
    setActionError(null);
    setPendingToggles((current) => ({ ...current, [eventType]: next }));
    setToggling((current) => {
      const updated = new Set(current);
      updated.add(eventType);
      return updated;
    });
    void setSignalEventEnabled({ eventType, enabled: next })
      .then((updated) => {
        queryClient.setQueryData<SignalsOverviewWire>(SIGNALS_QUERY_KEY, (current) =>
          current === undefined ? current : applySignalEventToggle(current, updated)
        );
        void invalidateEventCatalog();
        void read.refetch();
      })
      .catch((error: unknown) => {
        setActionError({ kind: "toggle", message: userErrorText(error) });
      })
      .finally(() => {
        setPendingToggles((current) => {
          const updated = { ...current };
          delete updated[eventType];
          return updated;
        });
        setToggling((current) => {
          const updated = new Set(current);
          updated.delete(eventType);
          return updated;
        });
      });
  };

  const handleCheckNow = (): void => {
    const source = view.source;
    if (source === undefined || checking) return;
    setActionError(null);
    setChecking(true);
    void triggerSignalPoll(source.source)
      .then((result) =>
        read.refetch({ throwOnError: true }).then((refreshed) => ({ result, refreshed }))
      )
      .then(({ result, refreshed }) => {
        if (result.scheduled) return;
        const latestSource = refreshed.data?.sources.find(
          (candidate) => candidate.source === source.source
        );
        const alreadyExplainedByBanner =
          latestSource?.last_error.kind === SIGNAL_LAST_ERROR.error &&
          latestSource.last_error.error_kind !== SIGNAL_ERROR_KIND.auth &&
          latestSource.last_error.error_kind !== SIGNAL_ERROR_KIND.permission;
        if (!alreadyExplainedByBanner) {
          setActionError({ kind: "check", message: unscheduledPollMessage(latestSource) });
        }
      })
      .catch((error: unknown) => {
        setActionError({ kind: "check", message: userErrorText(error) });
      })
      .finally(() => {
        setChecking(false);
      });
  };

  let foot: ReactNode;
  if (view.foot.kind === "note") {
    foot = <span>{view.foot.text}</span>;
  } else if (view.foot.kind === "checked") {
    foot = (
      <Stack row gap="sm">
        <span>{checking ? <PendingText>Checking</PendingText> : view.foot.label}</span>
        {!checking && view.source !== undefined && (
          <SettingsLink onClick={handleCheckNow}>Check now</SettingsLink>
        )}
      </Stack>
    );
  }

  return (
    <Section label="Events" meta={view.meta} foot={foot} anchor={eventsAnchor}>
      <Stack gap="md">
        {view.banner.kind === "rate_limit" && (
          <Callout
            tone="warn"
            title={view.banner.title}
            action={
              <Button size="sm" disabled={checking} onClick={handleCheckNow}>
                {checking ? "Checking…" : "Check now"}
              </Button>
            }
          >
            {view.banner.message}
          </Callout>
        )}
        {view.banner.kind === "error" && (
          <SettingsError
            title={view.banner.title}
            message={view.banner.message}
            onRetry={view.banner.retryable ? handleCheckNow : undefined}
          />
        )}
        <SettingsRows>
          {view.events.map((event) => {
            const matched = automationsListeningToEvent(automations, event.eventType);
            return (
              <SettingsSwitchRow
                key={event.eventType}
                title={event.label}
                detail={renderAutomationDetail(matched, !event.enabled || view.switchesDisabled)}
                checked={event.enabled}
                disabled={view.switchesDisabled || toggling.has(event.eventType)}
                ariaLabel={event.label}
                onChange={(next) => handleToggle(event.eventType, next)}
              />
            );
          })}
        </SettingsRows>
      </Stack>
    </Section>
  );
}
