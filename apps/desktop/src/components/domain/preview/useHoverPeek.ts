import { useEffect, useRef, useState } from "react";
import { HOLD, MOTION } from "@/lib/motion/tokens";

const SHOW_DELAY_MS = MOTION.tooltipDelay * 1_000;
const INTENT_MS = HOLD.beat * 1_000;
const HIDE_DELAY_MS = HOLD.beat * 1_000;
const WARM_MS = HOLD.grace * 1_000;
let warmUntil = 0;
let active: { readonly replace: () => void } | null = null;

export function useHoverPeek(onStart: () => void) {
  const showTimer = useRef<number | null>(null);
  const startTimer = useRef<number | null>(null);
  const hideTimer = useRef<number | null>(null);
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

  const cancelHide = () => {
    if (hideTimer.current !== null) {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  };
  const cancelShow = () => {
    if (showTimer.current !== null) {
      window.clearTimeout(showTimer.current);
      showTimer.current = null;
    }
    if (startTimer.current !== null) {
      window.clearTimeout(startTimer.current);
      startTimer.current = null;
    }
  };
  const reveal = (skipEntrance: boolean) => {
    showTimer.current = null;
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
    if (openRef.current || showTimer.current !== null) return;
    const replacing = active !== null && active !== self.current;
    const warm = replacing || performance.now() < warmUntil;
    if (now || warm) {
      onStart();
      reveal(warm);
      return;
    }
    startTimer.current = window.setTimeout(() => {
      startTimer.current = null;
      onStart();
    }, INTENT_MS);
    showTimer.current = window.setTimeout(() => reveal(false), SHOW_DELAY_MS);
  };
  const scheduleHide = () => {
    cancelShow();
    cancelHide();
    hideTimer.current = window.setTimeout(() => {
      hideTimer.current = null;
      conceal();
    }, HIDE_DELAY_MS);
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

  useEffect(
    () => () => {
      cancelShow();
      cancelHide();
      release();
    },
    []
  );

  return { open, instant, leaveInstantly, show, scheduleHide, cancelHide, close, dismiss };
}
