import { after, type Cancel } from "@/lib/dom/schedule";
import { useCallback, useRef, useState } from "react";
import { useStore } from "@/stores";
import { composerDraftKey, selectDraftAt } from "@/stores/composer-draft";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { useAfterLayout } from "@/lib/react/observeLayout";

const DRAFT_WRITE_BACK_MS = 250;

export interface ComposerDraftText {
  readonly draft: string;
  readonly typeDraft: (text: string) => void;
  readonly writeDraft: (text: string) => void;
  readonly flushDraft: () => void;
}

interface PendingWrite {
  readonly cancel: Cancel;
  readonly text: string;
  readonly over: string;
}

export function useComposerDraft(sessionId: string | null): ComposerDraftText {
  const key = composerDraftKey(sessionId);
  const stored = useStore((state) => selectDraftAt(state, key));
  const patchComposerDraft = useStore((state) => state.patchComposerDraft);
  const [draft, setDraft] = useState(stored);
  const keyChanged = useDepsChanged([key]);
  const storedChanged = useDepsChanged([stored]);
  if ((keyChanged || storedChanged) && stored !== draft) setDraft(stored);
  const pending = useRef<PendingWrite | null>(null);

  const cancelPending = useCallback(() => {
    pending.current?.cancel();
    pending.current = null;
  }, []);

  const commit = useCallback(
    (text: string) => {
      cancelPending();
      patchComposerDraft(key, { text });
    },
    [cancelPending, key, patchComposerDraft]
  );

  const commitPending = useCallback(() => {
    const write = pending.current;
    if (write === null) return;
    if (selectDraftAt(useStore.getState(), key) === write.over) commit(write.text);
    else cancelPending();
  }, [cancelPending, commit, key]);

  const writeDraft = useCallback(
    (text: string) => {
      setDraft(text);
      commit(text);
    },
    [commit]
  );

  const typeDraft = useCallback(
    (text: string) => {
      setDraft(text);
      const over = selectDraftAt(useStore.getState(), key);
      if ((text.trim().length === 0) !== (over.trim().length === 0)) {
        commit(text);
        return;
      }
      cancelPending();
      pending.current = { cancel: after(DRAFT_WRITE_BACK_MS, commitPending), text, over };
    },
    [cancelPending, commit, commitPending, key]
  );

  useAfterLayout(() => commitPending, [commitPending]);

  return { draft: keyChanged ? stored : draft, typeDraft, writeDraft, flushDraft: commitPending };
}
