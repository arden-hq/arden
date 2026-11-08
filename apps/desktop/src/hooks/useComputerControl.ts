import { useEffect, useRef, useState } from "react";
import { useMutationState } from "@/hooks/useMutationState";
import type { ComputerStatus } from "@arden-hq/protocol/computer";
import { attempt } from "@arden-hq/std/attempt";
import { changeComputerControl, readComputerStatus } from "@/api/computer";
import { userErrorText } from "@/lib/format/userErrorText";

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
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const before = revision.current;
      await attempt(() => readComputerStatus(abort.signal))
        .then((next) => {
          if (!abort.signal.aborted && !changing.current && before === revision.current)
            setStatus(next);
        })
        .catch(() => {
          // Keep takeover available through a temporary connection failure.
        })
        .finally(() => {
          if (!abort.signal.aborted) timer = setTimeout(() => void refresh(), 1000);
        });
    };
    void refresh();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, []);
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
    perform(() => changeComputerControl(status?.mode === "paused" ? "resume" : "pause"));
  const action = status?.mode === "paused" ? "Give back" : "Take control";
  return {
    status,
    error: error ?? undefined,
    pending,
    label: pending ? "Updating…" : action,
    change
  };
}
