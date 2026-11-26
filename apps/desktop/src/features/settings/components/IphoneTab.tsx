import { SettingsRows } from "@/components/layout/SettingsRows";
import { useRef, useState } from "react";
import { statusWord } from "@/domain/status/statusWord";
import { useMutationState } from "@/hooks/useMutationState";
import {
  getRelayStatusApi,
  removeRelayDeviceApi,
  RELAY_PAIR_REQUEST,
  RELAY_PRESENCE,
  RELAY_SETTING,
  updateRelaySettingsApi,
  type RelayStatus
} from "@/api/relay";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { SwitchControl } from "@/components/ui/SwitchControl";
import { useVisibilityPoll } from "@/lib/react/useVisibilityPoll";
import { appBridge } from "@/lib/desktop/bridge";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { showNotice } from "@/lib/toast/toast";
import { formatRelativePastAgo } from "@/lib/format/format";
import { PairIphoneDialog } from "./PairIphoneDialog";
import { Section } from "@/components/layout/Layout";
import { SettingsDataRow, SettingsError, SettingsSettingRow } from "./SettingsPage";
import { useOnMount } from "@/lib/react/useOnMount";
import { RELAY_CONNECTION } from "@/lib/protocolValues/relay";

const POLL_MS = 1_500;

export function IphoneTab(): React.JSX.Element {
  const [status, setStatus] = useState<RelayStatus>();
  const [pairing, setPairing] = useState(false);
  const [pairKey, setPairKey] = useState(0);
  const startPairing = () => {
    setPairKey((key) => key + 1);
    setPairing(true);
  };
  const { busy, run } = useMutationState();
  const denial = useRef({ inFlight: 0, epoch: 0 });
  const afterDenial = (settled: Promise<void>) => {
    const state = denial.current;
    state.inFlight += 1;
    state.epoch += 1;
    void settled.finally(() => {
      state.inFlight -= 1;
      state.epoch += 1;
    });
  };

  useVisibilityPoll(async () => {
    if (pairing) return;
    const { epoch } = denial.current;
    const next = await getRelayStatusApi().catch(() => undefined);
    if (next === undefined) return;
    setStatus(next);
    if (
      next.pair_request.kind === RELAY_PAIR_REQUEST.waiting &&
      denial.current.inFlight === 0 &&
      denial.current.epoch === epoch
    )
      startPairing();
  }, POLL_MS);

  const act = async (change: () => Promise<RelayStatus>, action: string) => {
    await run(async () => setStatus(await change()), {
      describe: (error) => reportActionFailure(action, error),
      onError: (detail) => showNotice({ title: `Couldn’t ${action}`, detail })
    });
  };

  const unavailable = status?.connection === RELAY_CONNECTION.unavailable;

  return (
    <>
      <Section label="iPhone" meta={status === undefined ? undefined : connectionWord(status)}>
        {!unavailable && (
          <SettingsRows>
            <SettingsSettingRow
              title="Pair an iPhone"
              control={
                <Button size="sm" variant="primary" onClick={startPairing}>
                  Pair
                </Button>
              }
            />
          </SettingsRows>
        )}
        {unavailable && (
          <SettingsError title="Not available" message="This Mac has no secure storage for keys." />
        )}
      </Section>

      <PairIphoneDialog
        key={pairKey}
        open={pairing}
        onClose={(denied) => {
          setPairing(false);
          if (denied !== undefined) afterDenial(denied);
        }}
        onStatus={setStatus}
      />

      {status !== undefined && status.devices.length > 0 && (
        <Section label="Paired" meta={`${status.devices.length}`}>
          <SettingsRows>
            {status.devices.map((device) => (
              <SettingsDataRow
                key={device.dev}
                columns="skill"
                title={device.name}
                sub={lastSeen(device)}
                end={
                  <ConfirmAction
                    label={`Remove ${device.name}`}
                    description="It can no longer reach this Mac."
                    confirmLabel="Remove"
                    tone="danger"
                    busy={busy}
                    disabled={busy}
                    onConfirm={() =>
                      void act(() => removeRelayDeviceApi(device.dev), `remove ${device.name}`)
                    }
                  >
                    Remove
                  </ConfirmAction>
                }
              />
            ))}
          </SettingsRows>
        </Section>
      )}

      <Section label="This Mac">
        <SettingsRows>
          <SettingsSettingRow
            title="Keep awake while Arden works"
            detail={awakeLine(status)}
            control={
              <SwitchControl
                checked={status?.keep_awake ?? true}
                disabled={status === undefined || busy}
                onChange={(next) =>
                  void act(
                    () =>
                      updateRelaySettingsApi({
                        setting: RELAY_SETTING.keep_awake,
                        keep_awake: next
                      }),
                    "change keep awake"
                  )
                }
                aria-label="Keep awake while Arden works"
              />
            }
          />
          <OpenAtLoginRow />
        </SettingsRows>
      </Section>
    </>
  );
}

function OpenAtLoginRow() {
  const [open, setOpen] = useState<boolean>();
  useOnMount(() => {
    let live = true;
    void appBridge()
      .openAtLogin()
      .then((value) => {
        if (live) setOpen(value);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  });
  return (
    <SettingsSettingRow
      title="Open Arden at login"
      control={
        <SwitchControl
          checked={open ?? false}
          disabled={open === undefined}
          onChange={(next) => {
            setOpen(next);
            void appBridge()
              .setOpenAtLogin(next)
              .then(setOpen, () => setOpen(!next));
          }}
          aria-label="Open Arden at login"
        />
      }
    />
  );
}

const connectionWord = (status: RelayStatus): string | null =>
  statusWord(status.connection, {
    connecting: "Connecting…",
    idle: "Not connected",
    off: "Not connected",
    unavailable: "Not connected"
  });

const lastSeen = (device: RelayStatus["devices"][number]): string => {
  if (device.presence.state === RELAY_PRESENCE.online) return "Online";
  return device.presence.state === RELAY_PRESENCE.unseen
    ? "Not seen yet"
    : `Seen ${formatRelativePastAgo(device.presence.last_seen_at)}`;
};

const awakeLine = (status: RelayStatus | undefined): string => {
  const runs = status?.keeping_awake ?? 0;
  if (runs === 0) return "";
  return runs === 1
    ? "Keeping it awake while 1 run works"
    : `Keeping it awake while ${runs} runs work`;
};
