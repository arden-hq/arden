import { useSyncExternalStore } from "react";
import { setHapticsPref } from "@/lib/desktop/haptics";
import { useMirror } from "@/lib/react/useMirror";
import { useStore } from "@/stores";
import {
  reduceMotion,
  setReduceMotionPref,
  subscribeReduceMotion
} from "@/lib/motion/reduceMotion";

export function useReduceMotion(): boolean {
  return useSyncExternalStore(subscribeReduceMotion, reduceMotion);
}

export function useReduceMotionPref(): void {
  const pref = useStore((s) => s.prefs.reduceMotion);
  const haptics = useStore((s) => s.prefs.haptics);
  useMirror(pref, setReduceMotionPref);
  useMirror(haptics, setHapticsPref);
}
