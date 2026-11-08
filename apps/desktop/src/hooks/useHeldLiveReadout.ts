import { useEffect, useState } from "react";
import type { LiveReadout } from "@/domain/run/liveStatus";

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
  const expiredCall = shown.readout.callId !== undefined && readout.callId === undefined;
  const readingBoundary = (shown.readout.step === "reading") !== (readout.step === "reading");
  const controlEnded =
    shown.readout.step.startsWith("control:") && !readout.step.startsWith("control:");
  const replace =
    boundary !== shown.boundary || expiredCall || readingBoundary || controlEnded || immediate;
  if (replace && (!same || boundary !== shown.boundary)) {
    // oxlint-disable-next-line react-hooks-js/purity -- the shared hold uses the render clock
    setShown({ readout, boundary, at: Date.now() });
  }
  useEffect(() => {
    if (replace || same) return;
    const wait = Math.max(0, shown.at + HOLD_MS - Date.now());
    const timer = setTimeout(() => setShown({ readout, boundary, at: Date.now() }), wait);
    return () => clearTimeout(timer);
  }, [readout, boundary, shown, same, replace]);
  return replace ? readout : shown.readout;
}
