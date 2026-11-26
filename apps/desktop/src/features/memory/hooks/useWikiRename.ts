import type { ValueTable } from "@/lib/valueTable";
import { useCallback, useState } from "react";
import { invalidateMemoryArtifactCache } from "@/api/memoryArtifacts";
import {
  previewWikiRename,
  renameWikiPage,
  wikiRevisionConflict,
  type WikiRenamePlan,
  type WikiRenamePreview
} from "@/api/wiki";
import { useMutationState } from "@/hooks/useMutationState";
import { userErrorText } from "@/lib/format/userErrorText";

export interface WikiRenameAsk {
  pageId: string;
  oldPath: string;
  newPath: string;
  newTitle: string;
}

export type WikiRenameStep =
  | { kind: "edit"; ask: WikiRenameAsk }
  | { kind: "review"; ask: WikiRenameAsk; preview: WikiRenamePreview; changed: boolean };

export const WIKI_RENAME_STEP_KIND: ValueTable<WikiRenameStep["kind"]> = {
  edit: "edit",
  review: "review"
};

const describe = (reason: unknown): string =>
  wikiRevisionConflict(reason)
    ? "Memory changed while Arden checked the rename. Try again."
    : userErrorText(reason);

export type UseWikiRenameResult = {
  step: WikiRenameStep | null;
  pending: boolean;
  error: string | null;
  open: (page: { pageId: string; path: string; title: string }) => void;
  close: () => void;
  edit: () => void;
  preview: (ask: WikiRenameAsk) => Promise<void>;
  confirm: (review: Extract<WikiRenameStep, { kind: "review" }>) => Promise<void>;
};

export function useWikiRename(onRenamed: (plan: WikiRenamePlan) => void): UseWikiRenameResult {
  const [step, setStep] = useState<WikiRenameStep | null>(null);
  const { busy: pending, error, run, reset } = useMutationState();

  const open = useCallback(
    (page: { pageId: string; path: string; title: string }) => {
      reset();
      setStep({
        kind: "edit",
        ask: { pageId: page.pageId, oldPath: page.path, newPath: page.path, newTitle: page.title }
      });
    },
    [reset]
  );

  const close = useCallback(() => {
    if (pending) return;
    reset();
    setStep(null);
  }, [pending, reset]);

  const edit = useCallback(() => {
    if (pending) return;
    reset();
    setStep((current) => current && { kind: "edit", ask: current.ask });
  }, [pending, reset]);

  const preview = useCallback(
    async (ask: WikiRenameAsk) => {
      if (pending) return;
      await run(async () => {
        const result = await previewWikiRename({
          pageId: ask.pageId,
          newPath: ask.newPath,
          newTitle: ask.newTitle
        });
        setStep({ kind: "review", ask, preview: result, changed: false });
      }, describe);
    },
    [pending, run]
  );

  const confirm = useCallback(
    async (review: Extract<WikiRenameStep, { kind: "review" }>) => {
      if (pending) return;
      await run(async () => {
        let plan: WikiRenamePlan;
        try {
          plan = await renameWikiPage(review.preview.request);
        } catch (reason) {
          if (!wikiRevisionConflict(reason)) throw reason;
          setStep({ ...review, changed: true });
          return;
        }
        invalidateMemoryArtifactCache();
        setStep(null);
        onRenamed(plan);
      }, describe);
    },
    [onRenamed, pending, run]
  );

  return { step, pending, error, open, close, edit, preview, confirm };
}
