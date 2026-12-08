import {
  APPLE_APP,
  APPLE_APP_MODE,
  type AppleApp,
  type AppleAppMode,
  type AppleAppsStateWire
} from "@arden-hq/protocol/apple-apps";
import type { Automation } from "@arden-hq/protocol/automations";
import {
  CONNECTION_EVENT_TYPE,
  SIGNAL_ERROR_KIND,
  SIGNAL_LAST_ERROR,
  SIGNAL_SOURCE,
  type SignalsOverviewWire
} from "@arden-hq/protocol/signals";
import { useQuery } from "@tanstack/react-query";
import { Fragment, useRef, useState, type JSX, type ReactNode } from "react";
import { navigateToAutomations } from "@/actions/navigation";
import { updateAppleAppModes } from "@/api/appleApps";
import { invalidateEventCatalog } from "@/api/eventCatalog";
import { getSignalsOverview, setSignalEventEnabled, triggerSignalPoll } from "@/api/signals";
import {
  ArrowUpRight,
  CalendarDays,
  CheckList,
  MessageCircle,
  Notebook01,
  UserAdd01,
  type ArdenIcon
} from "@/components/icons";
import { Section, Stack } from "@/components/layout/Layout";
import { DependentSettingRow, SettingRow, SettingsRows } from "@/components/layout/SettingsRows";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { PendingText } from "@/components/ui/PendingText";
import { SwitchControl } from "@/components/ui/SwitchControl";
import {
  SettingsEmpty,
  SettingsError,
  SettingsLink,
  SettingsSegmented,
  SettingsSkeleton
} from "@/features/settings/components/SettingsPage";
import { buildAppleAppModeUpdate, deriveAppleAppsView } from "@/features/settings/lib/appleApps";
import { APPLE_APP_ANCHOR } from "@/features/settings/lib/settingsTarget";
import {
  SIGNALS_QUERY_KEY,
  applySignalEventToggle,
  automationsListeningToEvent,
  unscheduledPollMessage
} from "@/features/settings/lib/connectionEvents";
import { queryClient } from "@/lib/data/queryClient";
import { permissionsBridge } from "@/lib/desktop/bridge";
import { parseSystemPermissions } from "@/lib/desktop/systemPermissions";
import { userErrorText } from "@/lib/format/userErrorText";
import { useSubscription } from "@/lib/react/useSubscription";
import { ICON } from "@/lib/theme/icons";
import { useAutomations } from "@/stores/server-lists";

const APPLE_APP_ICONS: Record<AppleApp, ArdenIcon> = {
  calendar: CalendarDays,
  reminders: CheckList,
  contacts: UserAdd01,
  notes: Notebook01,
  messages: MessageCircle
};

const FDA_MANUAL_HINT = "Open System Settings → Privacy & Security → Full Disk Access.";

type ActionError =
  | { readonly kind: "mode"; readonly message: string }
  | { readonly kind: "toggle"; readonly message: string }
  | { readonly kind: "check"; readonly message: string };

function renderAutomationLinks(matched: ReadonlyArray<Automation>, paused: boolean): ReactNode {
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

function parseFdaPendingReopen(value: unknown): boolean | undefined {
  try {
    return parseSystemPermissions(value).reopen.includes("fullDiskAccess");
  } catch (error: unknown) {
    console.warn("[arden] ignoring malformed system permissions snapshot", error);
    return undefined;
  }
}

function messagesSourceErrorText(
  overview: SignalsOverviewWire | undefined,
  active: boolean
): string | undefined {
  if (!active) return undefined;
  const source = overview?.sources.find((candidate) => candidate.source === SIGNAL_SOURCE.imessage);
  if (source === undefined || source.last_error.kind !== SIGNAL_LAST_ERROR.error) {
    return undefined;
  }
  if (source.last_error.error_kind === SIGNAL_ERROR_KIND.permission) return undefined;
  if (source.last_error.error_kind === SIGNAL_ERROR_KIND.rateLimit) {
    return unscheduledPollMessage(source);
  }
  return source.last_error.message;
}

function actionErrorTitle(kind: ActionError["kind"]): string {
  switch (kind) {
    case "mode":
      return "Couldn’t update Apple app access";
    case "toggle":
      return "Couldn’t update Messages events";
    case "check":
      return "Couldn’t check for messages";
  }
}

export function AppleAppsSection({
  state,
  needle,
  onStateChange,
  onModeMutationStart,
  onRefresh
}: {
  readonly state: AppleAppsStateWire;
  readonly needle: string;
  readonly onStateChange: (next: AppleAppsStateWire, app: AppleApp) => void;
  readonly onModeMutationStart?: () => void;
  readonly onRefresh: () => Promise<void>;
}): JSX.Element | null {
  const bridge = permissionsBridge();
  const modeSeqRef = useRef<Record<AppleApp, number>>({
    calendar: 0,
    reminders: 0,
    contacts: 0,
    notes: 0,
    messages: 0
  });
  const [fdaPendingReopen, setFdaPendingReopen] = useState(false);
  const [pendingModes, setPendingModes] = useState<Partial<Record<AppleApp, AppleAppMode>>>({});
  const [pendingMessagesEvent, setPendingMessagesEvent] = useState<boolean | undefined>(undefined);
  const [togglingMessagesEvent, setTogglingMessagesEvent] = useState(false);
  const [checkingMessages, setCheckingMessages] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const [openingSettings, setOpeningSettings] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [footerStatus, setFooterStatus] = useState<string | undefined>(undefined);
  const [actionError, setActionError] = useState<ActionError | undefined>(undefined);

  useSubscription(() => {
    if (!bridge) return;
    let active = true;
    const applySnapshot = (value: unknown) => {
      if (!active) return;
      const pending = parseFdaPendingReopen(value);
      if (pending !== undefined) setFdaPendingReopen(pending);
    };
    const unsubscribe = bridge.onChanged(applySnapshot);
    void bridge
      .status()
      .then(applySnapshot)
      .catch((error: unknown) => {
        console.warn("[arden] failed to read system permissions", error);
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [bridge]);

  const effectiveMessagesMode = pendingModes.messages ?? state.modes.messages;
  const signalsRead = useQuery(
    {
      queryKey: SIGNALS_QUERY_KEY,
      queryFn: getSignalsOverview,
      enabled: effectiveMessagesMode !== APPLE_APP_MODE.off
    },
    queryClient
  );
  const automations = useAutomations() ?? [];

  const view = deriveAppleAppsView({
    state,
    pendingModes,
    needle,
    fdaPendingReopen,
    signalsOverview: signalsRead.data,
    pendingMessagesEvent
  });

  if (view.visibility.kind === "hidden") return null;

  if (view.visibility.kind === "unavailable") {
    return (
      <Section label="Apple apps" meta="Unavailable" anchor="apple-apps">
        <SettingsEmpty title="Apple apps helper isn’t available on this Mac" />
      </Section>
    );
  }

  const handleModeChange = (app: AppleApp, next: AppleAppMode): void => {
    const seq = modeSeqRef.current[app] + 1;
    modeSeqRef.current[app] = seq;
    setActionError(undefined);
    setPendingModes((current) => ({ ...current, [app]: next }));
    onModeMutationStart?.();
    void updateAppleAppModes(buildAppleAppModeUpdate(app, next))
      .then((updated) => {
        if (modeSeqRef.current[app] !== seq) return;
        onStateChange(updated, app);
        void invalidateEventCatalog();
        void queryClient.invalidateQueries({ queryKey: SIGNALS_QUERY_KEY });
      })
      .catch((error: unknown) => {
        if (modeSeqRef.current[app] !== seq) return;
        setActionError({ kind: "mode", message: userErrorText(error) });
      })
      .finally(() => {
        if (modeSeqRef.current[app] !== seq) return;
        setPendingModes((current) => {
          const updated = { ...current };
          delete updated[app];
          return updated;
        });
      });
  };

  const handleToggleMessagesEvent = (next: boolean): void => {
    setActionError(undefined);
    setPendingMessagesEvent(next);
    setTogglingMessagesEvent(true);
    void setSignalEventEnabled({
      eventType: CONNECTION_EVENT_TYPE.imessageReceived,
      enabled: next
    })
      .then((updated) => {
        queryClient.setQueryData<SignalsOverviewWire>(SIGNALS_QUERY_KEY, (current) =>
          current === undefined ? current : applySignalEventToggle(current, updated)
        );
        void invalidateEventCatalog();
        void signalsRead.refetch();
      })
      .catch((error: unknown) => {
        setActionError({ kind: "toggle", message: userErrorText(error) });
      })
      .finally(() => {
        setPendingMessagesEvent(undefined);
        setTogglingMessagesEvent(false);
      });
  };

  const handleCheckMessagesNow = (): void => {
    if (checkingMessages) return;
    setActionError(undefined);
    setCheckingMessages(true);
    void triggerSignalPoll(SIGNAL_SOURCE.imessage)
      .then((result) =>
        signalsRead.refetch({ throwOnError: true }).then((refreshed) => ({ result, refreshed }))
      )
      .then(({ result, refreshed }) => {
        if (result.scheduled) return;
        const sourceError = messagesSourceErrorText(refreshed.data, true);
        if (sourceError !== undefined) return;
        const latestSource = refreshed.data?.sources.find(
          (candidate) => candidate.source === SIGNAL_SOURCE.imessage
        );
        setActionError({ kind: "check", message: unscheduledPollMessage(latestSource) });
      })
      .catch((error: unknown) => {
        setActionError({ kind: "check", message: userErrorText(error) });
      })
      .finally(() => {
        setCheckingMessages(false);
      });
  };

  const handleRecheck = (): void => {
    if (rechecking) return;
    setFooterStatus(undefined);
    setActionError(undefined);
    setRechecking(true);
    const recheckPermissions = bridge
      ? bridge
          .recheck()
          .then((value) => {
            const pending = parseFdaPendingReopen(value);
            if (pending !== undefined) setFdaPendingReopen(pending);
          })
          .catch((error: unknown) => {
            console.warn("[arden] failed to recheck system permissions", error);
          })
      : Promise.resolve();
    const refreshSignals =
      effectiveMessagesMode !== APPLE_APP_MODE.off ? signalsRead.refetch() : Promise.resolve();
    void Promise.all([onRefresh(), recheckPermissions, refreshSignals])
      .catch((error: unknown) => {
        setFooterStatus(userErrorText(error, "Couldn’t check permissions. Try Check again."));
      })
      .finally(() => {
        setRechecking(false);
      });
  };

  const handleOpenFullDiskAccess = (): void => {
    if (!bridge) {
      setFooterStatus(FDA_MANUAL_HINT);
      return;
    }
    setFooterStatus(undefined);
    setOpeningSettings(true);
    void bridge
      .guide("fullDiskAccess")
      .then((value) => {
        const pending = parseFdaPendingReopen(value);
        if (pending !== undefined) setFdaPendingReopen(pending);
      })
      .catch(() => {
        setFooterStatus(FDA_MANUAL_HINT);
      })
      .finally(() => {
        setOpeningSettings(false);
      });
  };

  const handleRestartArden = (): void => {
    if (!bridge || restarting) return;
    setRestarting(true);
    void bridge.reopen().catch(() => {
      setRestarting(false);
      setFooterStatus("Restart Arden manually to apply Full Disk Access.");
    });
  };

  const matchedAutomations = automationsListeningToEvent(
    automations,
    CONNECTION_EVENT_TYPE.imessageReceived
  );
  const automationDetail = renderAutomationLinks(matchedAutomations, view.messagesEvent.paused);
  const showCheckNow = view.messagesEvent.canCheckNow && !checkingMessages;
  let messagesEventDetail: ReactNode;
  if (automationDetail !== undefined && showCheckNow) {
    messagesEventDetail = (
      <Stack row gap="sm">
        <span>{automationDetail}</span>
        <SettingsLink onClick={handleCheckMessagesNow}>Check now</SettingsLink>
      </Stack>
    );
  } else if (automationDetail !== undefined) {
    messagesEventDetail = automationDetail;
  } else if (showCheckNow) {
    messagesEventDetail = <SettingsLink onClick={handleCheckMessagesNow}>Check now</SettingsLink>;
  }

  const messagesEventLabel = "Watch for new messages";
  const messagesSwitchControl =
    signalsRead.data === undefined && !view.messagesEvent.disabled ? (
      <SettingsSkeleton width={32} />
    ) : (
      <SwitchControl
        checked={view.messagesEvent.checked}
        disabled={view.messagesEvent.disabled || togglingMessagesEvent}
        onChange={handleToggleMessagesEvent}
        aria-label={messagesEventLabel}
      />
    );

  const messagesSourceError = messagesSourceErrorText(signalsRead.data, view.messagesEvent.checked);

  const showRecheckFoot =
    footerStatus !== undefined ||
    rechecking ||
    view.fdaBanner.kind !== "none" ||
    view.probeFailed ||
    view.rows.some((row) => row.detail !== undefined);

  return (
    <Section
      label="Apple apps"
      meta={view.meta}
      anchor="apple-apps"
      foot={
        showRecheckFoot ? (
          <Stack row gap="sm">
            {footerStatus !== undefined && <span role="status">{footerStatus}</span>}
            {rechecking ? (
              <PendingText>Checking</PendingText>
            ) : (
              <SettingsLink onClick={handleRecheck}>Check again</SettingsLink>
            )}
          </Stack>
        ) : undefined
      }
    >
      <Stack gap="md">
        {view.fdaBanner.kind === "missing" && (
          <Callout
            tone="warn"
            title={view.fdaBanner.title}
            action={
              <Button
                size="sm"
                trailingIcon={ArrowUpRight}
                disabled={openingSettings}
                onClick={handleOpenFullDiskAccess}
              >
                Open System Settings
              </Button>
            }
          >
            {view.fdaBanner.message}
          </Callout>
        )}
        {view.fdaBanner.kind === "reopen" && (
          <Callout
            tone="neutral"
            title={view.fdaBanner.title}
            action={
              bridge ? (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={restarting}
                  onClick={handleRestartArden}
                >
                  Restart Arden
                </Button>
              ) : undefined
            }
          >
            {view.fdaBanner.message}
          </Callout>
        )}
        {actionError !== undefined && (
          <SettingsError
            title={actionErrorTitle(actionError.kind)}
            message={actionError.message}
            onRetry={actionError.kind === "check" ? handleCheckMessagesNow : undefined}
          />
        )}
        {view.probeFailed && actionError === undefined && (
          <SettingsError
            title="Couldn’t check macOS permissions"
            message="Apple app permissions couldn’t be checked right now."
            onRetry={handleRecheck}
          />
        )}
        {actionError === undefined && !view.probeFailed && messagesSourceError !== undefined && (
          <SettingsError
            title="Couldn’t check for messages"
            message={messagesSourceError}
            onRetry={handleCheckMessagesNow}
          />
        )}
        <SettingsRows>
          {view.rows.map((row) => {
            const Icon = APPLE_APP_ICONS[row.id];
            return (
              <Fragment key={row.id}>
                <SettingRow
                  anchor={APPLE_APP_ANCHOR[row.id]}
                  lead={<Icon size={ICON.MD} aria-hidden />}
                  title={row.title}
                  detail={row.detail}
                  control={
                    <SettingsSegmented
                      label={`${row.title} access`}
                      size="sm"
                      value={row.mode}
                      options={row.options}
                      onChange={(next) => handleModeChange(row.id, next)}
                    />
                  }
                />
                {row.id === APPLE_APP.messages && view.messagesEvent.visible && (
                  <DependentSettingRow
                    anchor="apple-messages-events"
                    title={messagesEventLabel}
                    quiet={view.messagesEvent.disabled}
                    tag={
                      checkingMessages ? (
                        <PendingText>Checking</PendingText>
                      ) : (
                        view.messagesEvent.tag
                      )
                    }
                    detail={messagesEventDetail}
                    control={messagesSwitchControl}
                  />
                )}
              </Fragment>
            );
          })}
        </SettingsRows>
      </Stack>
    </Section>
  );
}
