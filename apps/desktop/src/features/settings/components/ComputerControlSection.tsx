import { SettingsRows } from "@/components/layout/SettingsRows";
import { type ReactNode } from "react";
import { useMutationState } from "@/hooks/useMutationState";
import { Button } from "@/components/ui/Button";
import { useComputerControl } from "@/hooks/useComputerControl";
import { usePolledRead } from "@/hooks/usePolledRead";
import { readComputerSetup, changeComputerSetup } from "@/api/computer";
import { userErrorText } from "@/lib/format/userErrorText";
import { Meter, MeterField } from "@/components/ui/Meter";
import { Section } from "@/components/layout/Layout";
import { SettingsSettingRow } from "./SettingsPage";
import { formatBytes } from "@arden-hq/std/count";
import {
  COMPUTER_INSTALLATION,
  COMPUTER_MODE,
  COMPUTER_PERMISSIONS,
  type ComputerSetup
} from "@arden-hq/protocol/computer";
import { LOAD_PHASE } from "@/lib/data/loadView";

const setupRunning = (setup: ComputerSetup): boolean =>
  setup.permissions.kind === COMPUTER_PERMISSIONS.running ||
  setup.installation.kind === COMPUTER_INSTALLATION.downloading ||
  setup.installation.kind === COMPUTER_INSTALLATION.verifying ||
  setup.installation.kind === COMPUTER_INSTALLATION.waiting;

type SetupAction = "install" | "stopInstall" | "permissions";

function setupParts(setup: ComputerSetup): {
  readonly detail: ReactNode;
  readonly control: { readonly label: string; readonly action: SetupAction } | undefined;
} {
  const state = setup.installation;
  if (state.kind === COMPUTER_INSTALLATION.installed) {
    if (setup.permissions.kind === COMPUTER_PERMISSIONS.granted)
      return {
        detail: "Permissions granted",
        control: { label: "Check permissions", action: "permissions" }
      };
    if (setup.permissions.kind === COMPUTER_PERMISSIONS.running)
      return {
        detail: "Waiting for permissions in System Settings",
        control: undefined
      };
    if (setup.permissions.kind === COMPUTER_PERMISSIONS.failed)
      return {
        detail: setup.permissions.message,
        control: { label: "Set permissions", action: "permissions" }
      };
  }
  switch (state.kind) {
    case COMPUTER_INSTALLATION.unsupported:
      return { detail: "Available on macOS", control: undefined };
    case COMPUTER_INSTALLATION.disabled:
      return {
        detail: "Off",
        control: { label: "Enable computer use", action: "install" }
      };
    case COMPUTER_INSTALLATION.downloading:
      return {
        detail: (
          <MeterField
            compact
            readout={`${formatBytes(state.receivedBytes, { base: 1000 })} of ${formatBytes(state.totalBytes, { base: 1000 })}`}
          >
            <Meter value={state.receivedBytes} max={state.totalBytes} label="Download" />
          </MeterField>
        ),
        control: { label: "Stop download", action: "stopInstall" }
      };
    case COMPUTER_INSTALLATION.verifying:
      return {
        detail: "Verifying and installing…",
        control: { label: "Stop", action: "stopInstall" }
      };
    case COMPUTER_INSTALLATION.waiting:
      return {
        detail: "Waiting for computer use to be idle",
        control: { label: "Stop update", action: "stopInstall" }
      };
    case COMPUTER_INSTALLATION.failed:
      return { detail: state.message, control: { label: "Retry", action: "install" } };
    case COMPUTER_INSTALLATION.installed:
      return {
        detail: `Cua Driver ${setup.version} installed`,
        control: { label: "Set permissions", action: "permissions" }
      };
  }
}

export function ComputerControlSection(): React.JSX.Element {
  const control = useComputerControl();
  const setup = usePolledRead({ read: readComputerSetup, running: setupRunning, everyMs: 1000 });
  const { busy: pending, error, run } = useMutationState();
  const parts = setup.state.kind === LOAD_PHASE.ready ? setupParts(setup.state.value) : undefined;
  const perform = async (action: SetupAction) => {
    if (pending) return;
    await run(
      () => setup.apply(() => changeComputerSetup(action)),
      (cause) => userErrorText(cause, "Could not set up computer use. Try again.")
    );
  };
  let helperControl: ReactNode;
  if (parts?.control !== undefined) {
    const { action, label } = parts.control;
    helperControl = (
      <Button size="sm" variant="secondary" disabled={pending} onClick={() => void perform(action)}>
        {pending ? "Updating…" : label}
      </Button>
    );
  } else if (setup.state.kind === LOAD_PHASE.failed) {
    helperControl = (
      <Button size="sm" variant="secondary" onClick={setup.retry}>
        Retry
      </Button>
    );
  }
  return (
    <Section label="Computer control" foot={error ?? control.error}>
      <SettingsRows>
        <SettingsSettingRow
          title="Native helper"
          detail={
            parts?.detail ??
            (setup.state.kind === LOAD_PHASE.failed ? setup.state.message : "Checking setup…")
          }
          control={helperControl}
        />
        <SettingsSettingRow
          title={
            control.status?.mode === COMPUTER_MODE.paused ? "Paused by you" : "Native app control"
          }
          control={
            <Button
              size="sm"
              variant="secondary"
              disabled={control.pending || control.status === undefined}
              onClick={() => void control.change()}
            >
              {control.label}
            </Button>
          }
        />
      </SettingsRows>
    </Section>
  );
}
