import { useState } from "react";
import { useTimeout } from "@/lib/react/useTimeout";
import { LIVE_STEP, type LiveReadout } from "@/domain/run/liveStatus";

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
  const same =
    shown.readout.step === readout.step &&
    shown.readout.text === readout.text &&
    shown.readout.callId === readout.callId &&
    shown.readout.work === readout.work &&
    shown.readout.waiting === readout.waiting &&
    shown.readout.title === readout.title;
  const expiredCall = shown.readout.callId !== null && readout.callId === null;
  const readingBoundary =
    (shown.readout.step === LIVE_STEP.reading) !== (readout.step === LIVE_STEP.reading);
  const controlEnded =
    shown.readout.step.startsWith("control:") && !readout.step.startsWith("control:");
  const replace =
    boundary !== shown.boundary || expiredCall || readingBoundary || controlEnded || immediate;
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
