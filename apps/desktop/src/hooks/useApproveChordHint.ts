import { useState } from "react";
import { useMirror } from "@/lib/react/useMirror";
import { useStore } from "@/stores";
import { approveChordHintShown } from "@/domain/approval/approveChordHint";

export function useApproveChordHint(wanted: boolean): boolean {
  const hint = useStore((s) => s.prefs.approveChordHint);
  const [now] = useState(() => Date.now());
  const shown = wanted && approveChordHintShown(hint, now);
  useMirror(
    shown,
    (visible) => {
      if (visible && hint.firstShownAt === null) {
        useStore
          .getState()
          .setPref("approveChordHint", { ...hint, firstShownAt: new Date().toISOString() });
      }
    },
    { restartOn: [hint] }
  );
  return shown;
}

export function recordChordApproval(): void {
  const { prefs, setPref } = useStore.getState();
  setPref("approveChordHint", { ...prefs.approveChordHint, used: prefs.approveChordHint.used + 1 });
}
