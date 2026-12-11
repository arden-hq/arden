import { useState } from "react";
import { useTimeout } from "@/lib/react/useTimeout";
import { liveStepKind, sameLiveReadout, type LiveReadout } from "@/domain/run/liveStatus";

const HOLD_MS = 800;

export function useHeldLiveReadout({
  readout,
  boundary,
  immediate
}: {
  readonly readout: LiveReadout;
  readonly boundary: string;
  readonly immediate: boolean;
}): LiveReadout {
  const [shown, setShown] = useState(() => ({ readout, boundary, at: Date.now() }));
  const same = sameLiveReadout(shown.readout, readout);
  const kindChanged =
    liveStepKind(shown.readout.step) !== liveStepKind(readout.step) ||
    shown.readout.work !== readout.work ||
    shown.readout.callId !== readout.callId;
  const replace = boundary !== shown.boundary || kindChanged || immediate;
  if (replace && (!same || boundary !== shown.boundary)) {
    // oxlint-disable-next-line react-hooks-js/purity -- the shared hold uses the render clock
    setShown({ readout, boundary, at: Date.now() });
  }
  useTimeout(
    () => setShown({ readout, boundary, at: Date.now() }),
    replace || same ? null : { at: shown.at + HOLD_MS }
  );
  return replace ? readout : shown.readout;
}
