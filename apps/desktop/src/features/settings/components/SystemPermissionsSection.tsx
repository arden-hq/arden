import { SettingsRows } from "@/components/layout/SettingsRows";
import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import { ICON } from "@/lib/theme/icons";
import { useState, type ReactNode } from "react";
import { useMutationState } from "@/hooks/useMutationState";
import { permissionsBridge } from "@/lib/desktop/bridge";
import { Button } from "@/components/ui/Button";
import { StatusMark } from "@/components/ui/StatusMark";
import type { StatusTone } from "@/lib/theme/statusTone";
import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  Circle,
  DashedCircle,
  type ArdenIcon
} from "@/components/icons";
import { Section, Stack } from "@/components/layout/Layout";
import {
  SettingsLink,
  SettingsSettingRow,
  SettingsSkeleton,
  SettingsSubHint,
  SettingsSubRow
} from "./SettingsPage";
import {
  parseSystemPermissions,
  type GuardedFolderId,
  type SystemPermissionId,
  type SystemPermissionSnapshot
} from "@/lib/desktop/systemPermissions";
import { useSubscription } from "@/lib/react/useSubscription";
import { GUARDED_FOLDER_STATUS, SYSTEM_PERMISSION_STATUS } from "@/lib/desktop/bridgeValues";
import { LOAD_PHASE } from "@/lib/data/loadView";

type State =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; value: SystemPermissionSnapshot };

type Busy = SystemPermissionId | GuardedFolderId | "recheck" | "reopen";

const LOAD_FAILED = "Couldn’t check permissions. Try Check again.";
const FOLDER_NAMES: Record<GuardedFolderId, string> = {
  desktop: "Desktop",
  documents: "Documents",
  downloads: "Downloads"
};

const MARK = {
  allowed: "allowed",
  denied: "denied",
  notAsked: "notAsked",
  asking: "asking",
  off: "off",
  reopen: "reopen",
  unknown: "unknown"
} as const;
type Mark = (typeof MARK)[keyof typeof MARK];
const MARKS: Record<Mark, { icon: ArdenIcon; label: string; tone: StatusTone }> = {
  allowed: { icon: CheckCircle2, label: DECISION_WORD.allowed, tone: "ok" },
  denied: { icon: AlertCircle, label: "Not allowed", tone: "warn" },
  notAsked: { icon: DashedCircle, label: "Not asked yet", tone: "neutral" },
  asking: { icon: DashedCircle, label: "Asking macOS…", tone: "neutral" },
  off: { icon: Circle, label: "Off", tone: "neutral" },
  reopen: { icon: DashedCircle, label: "Applies after Arden restarts", tone: "neutral" },
  unknown: { icon: Circle, label: "Can’t check", tone: "neutral" }
};

function StateMark({ mark }: { mark: Mark }) {
  const { icon: Glyph, label, tone } = MARKS[mark];
  return (
    <StatusMark kind="glyph" tone={tone} label={label}>
      <Glyph size={ICON.MD} spin={mark === MARK.asking ? "ring" : undefined} aria-hidden />
    </StatusMark>
  );
}

export function SystemPermissionsSection(): React.JSX.Element | null {
  const bridge = permissionsBridge();
  const [state, setState] = useState<State>({ kind: "loading" });
  const mutation = useMutationState<Busy>();
  useSubscription(() => {
    if (!bridge) return;
    let active = true;
    const update = (value: unknown) => {
      if (!active) return;
      try {
        setState({ kind: "ready", value: parseSystemPermissions(value) });
      } catch {
        setState({ kind: "error", message: LOAD_FAILED });
      }
    };
    const unsubscribe = bridge.onChanged(update);
    void bridge
      .status()
      .then(update)
      .catch(() => {
        if (active) setState({ kind: "error", message: LOAD_FAILED });
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [bridge]);
  if (!bridge) return null;

  const perform = async (id: Busy, action: () => Promise<unknown>) => {
    await mutation.runAs(
      id,
      async () => {
        setState({ kind: "ready", value: parseSystemPermissions(await action()) });
      },
      () => "Open System Settings → Privacy & Security to change permissions."
    );
  };
  const snapshot = state.kind === LOAD_PHASE.ready ? state.value : undefined;
  const asking =
    snapshot?.folders.some((folder) => folder.status === GUARDED_FOLDER_STATUS.asking) ?? false;
  const locked = mutation.busy || asking;
  const statusOf = (id: SystemPermissionId) =>
    snapshot?.permissions.find((item) => item.id === id)?.status;
  const fullDisk = statusOf("fullDiskAccess") === SYSTEM_PERMISSION_STATUS.granted;
  const reopening = (id: "fullDiskAccess" | "screenRecording") =>
    snapshot?.reopen.includes(id) ?? false;

  const settings = (id: SystemPermissionId, label: "Turn on" | "Turn off", strong: boolean) => (
    <Button
      size="sm"
      variant={strong ? "secondary" : "ghost"}
      trailingIcon={ArrowUpRight}
      title="Opens System Settings"
      disabled={locked}
      onClick={() => void perform(id, () => bridge.guide(id))}
    >
      {label}
    </Button>
  );
  const reopen = (
    <Button
      size="sm"
      title="macOS applies this after Arden restarts"
      disabled={locked}
      onClick={() => void perform("reopen", () => bridge.reopen())}
    >
      Restart Arden
    </Button>
  );
  const loading = (control: ReactNode) =>
    state.kind === LOAD_PHASE.ready ? control : <SettingsSkeleton width={90} />;

  const folderRows = (snapshot?.folders ?? [])
    .filter((folder) => folder.status !== GUARDED_FOLDER_STATUS.missing)
    .map((folder) => {
      const title = FOLDER_NAMES[folder.id];
      if (fullDisk)
        return (
          <SettingsSubRow
            key={folder.id}
            lead={<StateMark mark="allowed" />}
            title={title}
            control={null}
          />
        );
      switch (folder.status) {
        case GUARDED_FOLDER_STATUS.granted:
          return (
            <SettingsSubRow
              key={folder.id}
              lead={<StateMark mark="allowed" />}
              title={title}
              control={settings("files", "Turn off", false)}
            />
          );
        case GUARDED_FOLDER_STATUS.denied:
          return (
            <SettingsSubRow
              key={folder.id}
              lead={<StateMark mark="denied" />}
              title={title}
              control={settings("files", "Turn on", true)}
            />
          );
        case GUARDED_FOLDER_STATUS.asking:
          return (
            <SettingsSubRow
              key={folder.id}
              lead={<StateMark mark="asking" />}
              title={title}
              control={
                <Button size="sm" variant="ghost" disabled>
                  Waiting for macOS
                </Button>
              }
            />
          );
        case GUARDED_FOLDER_STATUS.notDetermined:
        case GUARDED_FOLDER_STATUS.missing:
          return (
            <SettingsSubRow
              key={folder.id}
              lead={<StateMark mark="notAsked" />}
              title={title}
              control={
                <Button
                  size="sm"
                  variant="ghost"
                  title="macOS asks you now"
                  disabled={locked}
                  onClick={() => void perform(folder.id, () => bridge.ask(folder.id))}
                >
                  Allow…
                </Button>
              }
            />
          );
      }
    });
  const fullDiskRow = (() => {
    switch (statusOf("fullDiskAccess")) {
      case SYSTEM_PERMISSION_STATUS.granted:
        return { mark: "allowed" as const, control: settings("fullDiskAccess", "Turn off", false) };
      case SYSTEM_PERMISSION_STATUS.denied:
        if (reopening("fullDiskAccess")) return { mark: "reopen" as const, control: reopen };
        return { mark: "off" as const, control: settings("fullDiskAccess", "Turn on", false) };
      case SYSTEM_PERMISSION_STATUS.notDetermined:
      case SYSTEM_PERMISSION_STATUS.unknown:
      case SYSTEM_PERMISSION_STATUS.unavailable:
      case undefined:
        return { mark: "unknown" as const, control: settings("fullDiskAccess", "Turn on", false) };
    }
  })();
  const screenRow = (() => {
    switch (statusOf("screenRecording")) {
      case SYSTEM_PERMISSION_STATUS.granted:
        return {
          mark: "allowed" as const,
          control: settings("screenRecording", "Turn off", false)
        };
      case SYSTEM_PERMISSION_STATUS.denied:
        if (reopening("screenRecording")) return { mark: "reopen" as const, control: reopen };
        return { mark: "denied" as const, control: settings("screenRecording", "Turn on", true) };
      case SYSTEM_PERMISSION_STATUS.notDetermined:
        return {
          mark: "notAsked" as const,
          control: (
            <Button
              size="sm"
              title="macOS asks you now"
              disabled={locked}
              onClick={() => void perform("screenRecording", () => bridge.guide("screenRecording"))}
            >
              Allow…
            </Button>
          )
        };
      case SYSTEM_PERMISSION_STATUS.unknown:
      case SYSTEM_PERMISSION_STATUS.unavailable:
      case undefined:
        return { mark: "unknown" as const, control: settings("screenRecording", "Turn on", false) };
    }
  })();
  const notificationsRow = (() => {
    switch (statusOf("notifications")) {
      case SYSTEM_PERMISSION_STATUS.granted:
        return { mark: "allowed" as const, control: settings("notifications", "Turn off", false) };
      case SYSTEM_PERMISSION_STATUS.denied:
        return { mark: "denied" as const, control: settings("notifications", "Turn on", true) };
      case SYSTEM_PERMISSION_STATUS.notDetermined:
        return { mark: "notAsked" as const, control: settings("notifications", "Turn on", false) };
      case SYSTEM_PERMISSION_STATUS.unknown:
      case SYSTEM_PERMISSION_STATUS.unavailable:
      case undefined:
        return { mark: "unknown" as const, control: settings("notifications", "Turn on", false) };
    }
  })();
  const microphoneRow = (() => {
    switch (statusOf("microphone")) {
      case SYSTEM_PERMISSION_STATUS.granted:
        return { mark: "allowed" as const, control: settings("microphone", "Turn off", false) };
      case SYSTEM_PERMISSION_STATUS.denied:
        return { mark: "denied" as const, control: settings("microphone", "Turn on", true) };
      case SYSTEM_PERMISSION_STATUS.notDetermined:
        return {
          mark: "notAsked" as const,
          control: (
            <Button
              size="sm"
              variant="ghost"
              title="macOS asks you now"
              disabled={locked}
              onClick={() => void perform("microphone", () => bridge.guide("microphone"))}
            >
              Allow…
            </Button>
          )
        };
      case SYSTEM_PERMISSION_STATUS.unknown:
      case SYSTEM_PERMISSION_STATUS.unavailable:
      case undefined:
        return { mark: "unknown" as const, control: settings("microphone", "Turn on", false) };
    }
  })();
  const locationControl = settings("location", "Turn on", false);
  const status = state.kind === LOAD_PHASE.error ? state.message : (mutation.error ?? undefined);

  return (
    <>
      <Section
        label="On this Mac"
        foot={
          <Stack row gap="xs">
            {status !== undefined && <span role="status">{status}</span>}
            {mutation.isBusy("recheck") ? (
              "Checking…"
            ) : (
              <SettingsLink onClick={() => void perform("recheck", () => bridge.recheck())}>
                Check again
              </SettingsLink>
            )}
          </Stack>
        }
      >
        <SettingsRows>
          <SettingsSettingRow
            title="Full Disk Access"
            lead={
              <StateMark mark={state.kind === LOAD_PHASE.ready ? fullDiskRow.mark : "unknown"} />
            }
            control={loading(fullDiskRow.control)}
          />
          {!fullDisk && folderRows.length > 0 && (
            <SettingsSubHint>Or allow just these folders:</SettingsSubHint>
          )}
          {folderRows}
          <SettingsSettingRow
            title="Screen Recording"
            lead={<StateMark mark={state.kind === LOAD_PHASE.ready ? screenRow.mark : "unknown"} />}
            control={loading(screenRow.control)}
          />
          <SettingsSettingRow
            title="Notifications"
            lead={
              <StateMark
                mark={state.kind === LOAD_PHASE.ready ? notificationsRow.mark : "unknown"}
              />
            }
            control={loading(notificationsRow.control)}
          />
          <SettingsSettingRow
            title="Microphone"
            lead={
              <StateMark mark={state.kind === LOAD_PHASE.ready ? microphoneRow.mark : "unknown"} />
            }
            control={loading(microphoneRow.control)}
          />
          <SettingsSettingRow
            title="Location"
            lead={<StateMark mark="unknown" />}
            control={loading(locationControl)}
          />
        </SettingsRows>
      </Section>
    </>
  );
}
