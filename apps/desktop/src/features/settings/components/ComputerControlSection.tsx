import { SettingsRows } from "@/components/layout/SettingsRows";
import { type ReactNode } from "react";
import { useMutationState } from "@/hooks/useMutationState";
import type { ComputerSetup } from "@arden-hq/protocol/computer";
import { Button } from "@/components/ui/Button";
import { useComputerControl } from "@/hooks/useComputerControl";
import { usePolledRead } from "@/hooks/usePolledRead";
import { readComputerSetup, changeComputerSetup } from "@/api/computer";
import { userErrorText } from "@/lib/format/userErrorText";
import { Meter } from "@/components/ui/Meter";
import { Section } from "@/components/layout/Layout";
import { SettingsSettingRow } from "./SettingsPage";
import { formatBytes } from "@arden-hq/std/count";

const setupRunning = (setup: ComputerSetup): boolean =>
  setup.permissions.kind === "running" ||
  setup.installation.kind === "downloading" ||
  setup.installation.kind === "verifying" ||
  setup.installation.kind === "waiting";

type SetupAction = "install" | "stopInstall" | "permissions";

function setupParts(setup: ComputerSetup): {
  readonly detail: ReactNode;
  readonly control: { readonly label: string; readonly action: SetupAction } | undefined;
} {
  const state = setup.installation;
  if (state.kind === "installed") {
    if (setup.permissions.kind === "granted")
      return {
        detail: "Permissions granted",
        control: { label: "Check permissions", action: "permissions" }
      };
    if (setup.permissions.kind === "running")
      return {
        detail: "Waiting for permissions in System Settings",
        control: undefined
      };
    if (setup.permissions.kind === "failed")
      return {
        detail: setup.permissions.message,
        control: { label: "Set permissions", action: "permissions" }
      };
  }
  switch (state.kind) {
    case "unsupported":
      return { detail: "Available on macOS", control: undefined };
    case "disabled":
      return {
        detail: "Off",
        control: { label: "Enable computer use", action: "install" }
      };
    case "downloading":
      return {
        detail: (
          <span className="model-progress">
            <Meter
              value={state.receivedBytes}
              max={state.totalBytes}
              label="Download"
              className="w-32 flex-none"
            />
            <span>
              {formatBytes(state.receivedBytes, { base: 1000 })} of{" "}
              {formatBytes(state.totalBytes, { base: 1000 })}
            </span>
          </span>
        ),
        control: { label: "Stop download", action: "stopInstall" }
      };
    case "verifying":
      return {
        detail: "Verifying and installing…",
        control: { label: "Stop", action: "stopInstall" }
      };
    case "waiting":
      return {
        detail: "Waiting for computer use to be idle",
        control: { label: "Stop update", action: "stopInstall" }
      };
    case "failed":
      return { detail: state.message, control: { label: "Retry", action: "install" } };
    case "installed":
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
  const parts = setup.state.kind === "ready" ? setupParts(setup.state.value) : undefined;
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
  } else if (setup.state.kind === "failed") {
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
            (setup.state.kind === "failed" ? setup.state.message : "Checking setup…")
          }
          control={helperControl}
        />
        <SettingsSettingRow
          title={control.status?.mode === "paused" ? "Paused by you" : "Native app control"}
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
