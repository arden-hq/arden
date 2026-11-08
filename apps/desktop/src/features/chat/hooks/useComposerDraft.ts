import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "@/stores";
import { composerDraftKey, selectDraftAt } from "@/stores/composer-draft";

const DRAFT_WRITE_BACK_MS = 250;

export interface ComposerDraftText {
  readonly draft: string;
  readonly typeDraft: (text: string) => void;
  readonly writeDraft: (text: string) => void;
  readonly flushDraft: () => void;
}

export function useComposerDraft(sessionId: string | null): ComposerDraftText {
  const key = composerDraftKey(sessionId);
  const stored = useStore((state) => selectDraftAt(state, key));
  const patchComposerDraft = useStore((state) => state.patchComposerDraft);
  const [draft, setDraft] = useState(stored);
  const written = useRef(stored);
  const pending = useRef<{ readonly timer: number; readonly text: string } | null>(null);

  const cancelPending = useCallback(() => {
    if (pending.current !== null) window.clearTimeout(pending.current.timer);
    pending.current = null;
  }, []);

  const commit = useCallback(
    (text: string) => {
      cancelPending();
      written.current = text;
      patchComposerDraft(key, { text });
    },
    [cancelPending, key, patchComposerDraft]
  );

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
      if ((text.trim().length === 0) !== (written.current.trim().length === 0)) {
        commit(text);
        return;
      }
      cancelPending();
      pending.current = { timer: window.setTimeout(() => commit(text), DRAFT_WRITE_BACK_MS), text };
    },
    [cancelPending, commit]
  );

  const flushDraft = useCallback(() => {
    if (pending.current !== null) commit(pending.current.text);
  }, [commit]);

  useLayoutEffect(() => {
    if (stored === written.current) return;
    written.current = stored;
    cancelPending();
    setDraft(stored);
  }, [cancelPending, stored]);

  useLayoutEffect(() => flushDraft, [flushDraft]);

  return { draft, typeDraft, writeDraft, flushDraft };
}
