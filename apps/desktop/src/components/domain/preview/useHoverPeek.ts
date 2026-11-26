import { useTimerSlot } from "@/lib/react/useTimeout";
import { useRef, useState } from "react";
import { HOLD, MOTION } from "@/lib/motion/tokens";
import { useOnMount } from "@/lib/react/useOnMount";

const SHOW_DELAY_MS = MOTION.tooltipDelay * 1_000;
const INTENT_MS = HOLD.beat * 1_000;
const HIDE_DELAY_MS = HOLD.beat * 1_000;
const WARM_MS = HOLD.grace * 1_000;
let warmUntil = 0;
let active: { readonly replace: () => void } | null = null;

export type UseHoverPeekResult = {
  open: boolean;
  instant: boolean;
  leaveInstantly: boolean;
  show: ({ now }?: { readonly now?: boolean }) => void;
  scheduleHide: () => void;
  cancelHide: () => void;
  close: () => void;
  dismiss: () => void;
};

export function useHoverPeek(onStart: () => void): UseHoverPeekResult {
  const showTimer = useTimerSlot();
  const startTimer = useTimerSlot();
  const hideTimer = useTimerSlot();
  const [open, setOpen] = useState(false);
  const [instant, setInstant] = useState(false);
  const [leaveInstantly, setLeaveInstantly] = useState(false);
  const openRef = useRef(false);
  const self = useRef({
    replace: () => {
      cancelShow();
      cancelHide();
      openRef.current = false;
      setLeaveInstantly(true);
      setOpen(false);
    }
  });

  const cancelHide = hideTimer.cancel;
  const cancelShow = () => {
    showTimer.cancel();
    startTimer.cancel();
  };
  const reveal = (skipEntrance: boolean) => {
    showTimer.cancel();
    if (active !== null && active !== self.current) active.replace();
    active = self.current;
    openRef.current = true;
    setInstant(skipEntrance);
    setLeaveInstantly(false);
    setOpen(true);
  };
  const release = () => {
    if (active === self.current) active = null;
  };
  const conceal = () => {
    if (openRef.current) warmUntil = performance.now() + WARM_MS;
    openRef.current = false;
    release();
    setOpen(false);
  };
  const show = ({ now = false }: { readonly now?: boolean } = {}) => {
    cancelHide();
    if (openRef.current || showTimer.pending()) return;
    const replacing = active !== null && active !== self.current;
    const warm = replacing || performance.now() < warmUntil;
    if (now || warm) {
      onStart();
      reveal(warm);
      return;
    }
    startTimer.start(INTENT_MS, onStart);
    showTimer.start(SHOW_DELAY_MS, () => reveal(false));
  };
  const scheduleHide = () => {
    cancelShow();
    cancelHide();
    hideTimer.start(HIDE_DELAY_MS, conceal);
  };
  const close = () => {
    cancelShow();
    cancelHide();
    conceal();
  };
  const dismiss = () => {
    cancelShow();
    cancelHide();
    openRef.current = false;
    release();
    setOpen(false);
  };

  useOnMount(() => () => release());

  return { open, instant, leaveInstantly, show, scheduleHide, cancelHide, close, dismiss };
}
