import type { RefObject } from "react";
import { after } from "@/lib/dom/schedule";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import type { MemoryArtifactDetail } from "@/features/memory/lib/notebookTypes";

export function useNoteFocusReturn({
  pending,
  layoutRef,
  visibleDetail,
  overlaid
}: {
  pending: RefObject<boolean>;
  layoutRef: RefObject<HTMLElement | null>;
  visibleDetail: MemoryArtifactDetail | null;
  overlaid: boolean;
}): void {
  useFocusWhen(
    !overlaid && visibleDetail !== null,
    () => {
      if (!pending.current || !visibleDetail) return;
      const tryFocus = () => {
        const article = Array.from(
          layoutRef.current?.querySelectorAll<HTMLElement>("[data-memory-note-path]") ?? []
        )
          .filter((candidate) => candidate.dataset.memoryNotePath === visibleDetail.path)
          .at(-1);
        if (!article) return;
        if (
          document.activeElement !== document.body &&
          document.activeElement !== article &&
          !pending.current
        )
          return;
        article.focus({ preventScroll: true });
        if (document.activeElement === article) pending.current = false;
      };
      queueMicrotask(tryFocus);
      return after(260, tryFocus);
    },
    { restartOn: [layoutRef, visibleDetail] }
  );
}
