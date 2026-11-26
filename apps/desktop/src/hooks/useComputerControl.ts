import { useRef, useState } from "react";
import { usePollLoop } from "@/lib/react/usePollLoop";
import { useMutationState } from "@/hooks/useMutationState";
import type { ComputerStatus } from "@arden-hq/protocol/computer";
import { attempt } from "@arden-hq/std/attempt";
import { changeComputerControl, readComputerStatus } from "@/api/computer";
import { userErrorText } from "@/lib/format/userErrorText";
import { COMPUTER_STATUS_MODE } from "@/lib/protocolValues/computer";

export interface ComputerControlState {
  status: ComputerStatus | undefined;
  error: string | undefined;
  pending: boolean;
  label: string;
  change: () => Promise<void>;
}

export function useComputerControl(): ComputerControlState {
  const [status, setStatus] = useState<ComputerStatus>();
  const { error, busy: pending, run } = useMutationState();
  const revision = useRef(0);
  const changing = useRef(false);
  usePollLoop((signal) => async () => {
    const before = revision.current;
    await attempt(() => readComputerStatus(signal))
      .then((next) => {
        if (!signal.aborted && !changing.current && before === revision.current) setStatus(next);
      })
      .catch(() => undefined);
    return 1000;
  });
  const perform = async (operation: () => Promise<ComputerStatus>) => {
    if (changing.current) return;
    revision.current++;
    changing.current = true;
    await run(
      async () => setStatus(await operation()),
      (cause) => userErrorText(cause, "Could not change computer control. Try again.")
    ).finally(() => {
      changing.current = false;
    });
  };
  const change = () =>
    perform(() =>
      changeComputerControl(status?.mode === COMPUTER_STATUS_MODE.paused ? "resume" : "pause")
    );
  const action = status?.mode === COMPUTER_STATUS_MODE.paused ? "Give back" : "Take control";
  return {
    status,
    error: error ?? undefined,
    pending,
    label: pending ? "Updating…" : action,
    change
  };
}
