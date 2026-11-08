import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useShortcut } from "@/lib/shell/shortcutLayer";
import { isApiStatus } from "@/api/core";
import { applyPageEdit, previewPageEdit } from "@/api/memoryArtifacts";
import type { MemoryConflict } from "@/features/memory/components/MemoryEditReview";
import {
  clearDraft,
  clearDraftIfMatches,
  getDraft,
  setDraft
} from "@/features/memory/lib/draftStore";
import {
  serializeFrontmatter,
  splitFrontmatter,
  type Frontmatter
} from "@/lib/markdown/frontmatter";
import type { MemoryArtifactDetail, PageEditPreview } from "@/features/memory/lib/notebookTypes";
import { useLatest } from "@/lib/react/useLatest";
import { useExitDeadline } from "@/lib/motion/presence";
import { MOTION } from "@/lib/motion/tokens";
import { useMutationState } from "@/hooks/useMutationState";
import { userErrorText } from "@/lib/format/userErrorText";

export interface EditingSession {
  path: string;
  title: string;
  baseRevision: string;
  baseContent: string;
  draftContent: string;
}

type ReviewState =
  | { kind: "preview"; generation: number; snapshot: EditSnapshot; preview: PageEditPreview }
  | { kind: "conflict"; generation: number; snapshot: EditSnapshot; conflict: MemoryConflict };

interface EditSnapshot {
  requestGeneration: number;
  path: string;
  baseRevision: string;
  baseContent: string;
  candidateContent: string;
}

interface ReviewPresentation {
  path: string;
  baseContent: string;
  draftContent: string;
}

interface UseMemoryEditingOptions {
  detail: MemoryArtifactDetail | null;
  visibleDetail: MemoryArtifactDetail | null;
  selectedPath: string | null;
  layoutRef: RefObject<HTMLDivElement | null>;
  mutationPendingRef: RefObject<boolean>;
  onSaved: (path: string, revision: string) => void;
  onRebased: (path: string, revision: string) => void;
}

function editingMatchesSnapshot(editing: EditingSession | null, snapshot: EditSnapshot): boolean {
  return (
    editing?.path === snapshot.path &&
    editing.baseRevision === snapshot.baseRevision &&
    editing.baseContent === snapshot.baseContent &&
    editing.draftContent === snapshot.candidateContent
  );
}

function snapshotEditing(editing: EditingSession, requestGeneration: number): EditSnapshot {
  return {
    requestGeneration,
    path: editing.path,
    baseRevision: editing.baseRevision,
    baseContent: editing.baseContent,
    candidateContent: editing.draftContent
  };
}

function conflictFromDrift(
  draft: EditingSession,
  detail: MemoryArtifactDetail,
  requestGeneration: number,
  generation: number
): ReviewState {
  return {
    kind: "conflict",
    generation,
    snapshot: snapshotEditing(draft, requestGeneration),
    conflict: {
      currentRevision: detail.revision,
      currentContent: detail.editableContent ?? detail.content
    }
  };
}

function revisionConflict(reason: unknown): MemoryConflict | null {
  if (!isApiStatus(reason, 409) || !reason.data || typeof reason.data !== "object") return null;
  const detail = (reason.data as { detail?: unknown }).detail;
  if (!detail || typeof detail !== "object") return null;
  const value = detail as {
    error?: unknown;
    current_revision?: unknown;
    current_content?: unknown;
  };
  if (
    value.error !== "page_revision_conflict" ||
    typeof value.current_revision !== "string" ||
    typeof value.current_content !== "string"
  )
    return null;
  return { currentRevision: value.current_revision, currentContent: value.current_content };
}

const INTERACTIVE_SELECTOR = [
  "a[href]",
  "button",
  "input",
  "textarea",
  "select",
  "summary",
  "[contenteditable]:not([contenteditable='false'])",
  "[role]",
  "[tabindex]:not([tabindex='-1'])"
].join(",");

function isInteractiveShortcutTarget(element: Element | null): boolean {
  return element instanceof HTMLElement && element.closest(INTERACTIVE_SELECTOR) != null;
}

export function useMemoryEditing({
  detail,
  visibleDetail,
  selectedPath,
  layoutRef,
  mutationPendingRef,
  onSaved,
  onRebased
}: UseMemoryEditingOptions) {
  const [editing, setEditing] = useState<EditingSession | null>(null);
  const [review, setReview] = useState<ReviewState | null>(null);
  const [reviewClosing, setReviewClosing] = useState(false);
  const [editPending, setEditPending] = useState(false);
  const { busy: reviewPending, error, fail: setError, run: runApply } = useMutationState();

  const editingRef = useLatest(editing);
  const reviewRef = useLatest(review);
  const requestGeneration = useRef(0);
  const previewController = useRef<AbortController | null>(null);
  const reviewExitAction = useRef<{
    readonly run: () => void;
    readonly generation: number;
    readonly survivesClear: boolean;
  } | null>(null);
  const reviewGeneration = useRef(0);
  const applyGeneration = useRef(0);
  const restoreNoteFocus = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestGeneration.current += 1;
      applyGeneration.current += 1;
      previewController.current?.abort();
    };
  }, []);

  const closeEditor = useCallback(() => {
    requestGeneration.current += 1;
    previewController.current?.abort();
    setEditPending(false);
    setEditing(null);
  }, []);

  const beginEditing = useCallback(() => {
    if (
      !visibleDetail ||
      visibleDetail.path !== selectedPath ||
      !visibleDetail.editable ||
      visibleDetail.editableContent == null
    )
      return;
    const baseContent = visibleDetail.editableContent;
    requestGeneration.current += 1;
    setEditing({
      path: visibleDetail.path,
      title: visibleDetail.title,
      baseRevision: visibleDetail.revision,
      baseContent,
      draftContent: getDraft(visibleDetail.path, visibleDetail.revision) ?? baseContent
    });
    setReview(null);
    setError(null);
  }, [selectedPath, visibleDetail, setError]);

  const changeDraft = useCallback(
    (draftContent: string) => {
      const current = editingRef.current;
      if (!current) return;
      requestGeneration.current += 1;
      previewController.current?.abort();
      setEditPending(false);
      if (draftContent === current.baseContent) clearDraft(current.path, current.baseRevision);
      else setDraft(current.path, current.baseRevision, draftContent);
      setEditing({ ...current, draftContent });
    },
    [editingRef]
  );

  useEffect(() => {
    if (
      !editing ||
      !detail ||
      detail.path !== editing.path ||
      detail.revision === editing.baseRevision
    )
      return;
    if (reviewPending) return;
    const currentContent = detail.editableContent ?? detail.content;
    if (editing.draftContent === editing.baseContent) {
      clearDraft(editing.path, editing.baseRevision);
      // oxlint-disable-next-line react-hooks-js/set-state-in-effect -- clears the stored draft in the same step
      setEditing({
        path: detail.path,
        title: detail.title,
        baseRevision: detail.revision,
        baseContent: currentContent,
        draftContent: currentContent
      });
      return;
    }
    setReview((current) =>
      current?.kind === "conflict" && current.conflict.currentRevision === detail.revision
        ? current
        : conflictFromDrift(editing, detail, requestGeneration.current, ++reviewGeneration.current)
    );
  }, [detail, editing, reviewPending]);

  const previewSnapshot = useCallback(
    async (snapshot: EditSnapshot, requireCurrentDraft: boolean) => {
      previewController.current?.abort();
      const controller = new AbortController();
      previewController.current = controller;
      setEditPending(true);
      setError(null);
      const superseded = () =>
        controller.signal.aborted ||
        requestGeneration.current !== snapshot.requestGeneration ||
        (requireCurrentDraft && !editingMatchesSnapshot(editingRef.current, snapshot));
      const perform = async (): Promise<void> => {
        try {
          const preview = await previewPageEdit(
            {
              path: snapshot.path,
              baseRevision: snapshot.baseRevision,
              content: snapshot.candidateContent,
              actor: "user:desktop"
            },
            { signal: controller.signal }
          );
          if (superseded()) return;
          setReview({ kind: "preview", generation: ++reviewGeneration.current, snapshot, preview });
        } catch (reason) {
          if (!mountedRef.current || superseded()) return;
          const conflict = revisionConflict(reason);
          if (conflict)
            setReview({
              kind: "conflict",
              generation: ++reviewGeneration.current,
              snapshot,
              conflict
            });
          else setError(userErrorText(reason));
        }
      };
      await perform().finally(() => {
        if (!controller.signal.aborted && requestGeneration.current === snapshot.requestGeneration)
          setEditPending(false);
      });
    },
    [editingRef, setError]
  );

  const saveFrontmatter = useCallback(
    (next: Frontmatter) => {
      if (
        !visibleDetail ||
        visibleDetail.path !== selectedPath ||
        visibleDetail.editableContent == null ||
        mutationPendingRef.current
      )
        return;
      const { body } = splitFrontmatter(visibleDetail.editableContent);
      const candidateContent = serializeFrontmatter(next) + body;
      if (candidateContent === visibleDetail.editableContent) return;
      const snapshot: EditSnapshot = {
        requestGeneration: ++requestGeneration.current,
        path: visibleDetail.path,
        baseRevision: visibleDetail.revision,
        baseContent: visibleDetail.editableContent,
        candidateContent
      };
      void previewSnapshot(snapshot, false);
    },
    [mutationPendingRef, previewSnapshot, selectedPath, visibleDetail]
  );

  const requestEditPreview = useCallback(() => {
    const current = editingRef.current;
    if (!current || current.draftContent === current.baseContent || editPending) return;
    const snapshot = snapshotEditing(current, ++requestGeneration.current);
    void previewSnapshot(snapshot, true);
  }, [editPending, editingRef, previewSnapshot]);

  const requestReviewExit = useCallback(
    (afterExit: () => void, options: { readonly survivesClear?: boolean } = {}) => {
      const current = reviewRef.current;
      if (!current || reviewExitAction.current) return;
      reviewExitAction.current = {
        run: afterExit,
        generation: current.generation,
        survivesClear: options.survivesClear === true
      };
      setReviewClosing(true);
    },
    [reviewRef]
  );

  const runReviewExit = useCallback(() => {
    const afterExit = reviewExitAction.current;
    reviewExitAction.current = null;
    setReviewClosing(false);
    if (afterExit === null) return;
    if (afterExit.survivesClear || reviewRef.current?.generation === afterExit.generation) {
      afterExit.run();
    }
  }, [reviewRef]);
  const reviewExit = useExitDeadline(reviewClosing, reviewClosing, MOTION.base, runReviewExit);
  const finishReviewExit = reviewExit.onExitComplete;
  useEffect(() => {
    if (review === null && reviewClosing) finishReviewExit();
  }, [review, reviewClosing, finishReviewExit]);

  const completeLocalSave = useCallback(
    (revision: string, snapshot: EditSnapshot, activeReviewGeneration: number) => {
      const finish = () => {
        clearDraftIfMatches(snapshot.path, snapshot.baseRevision, snapshot.candidateContent);
        if (!mountedRef.current || reviewRef.current?.generation !== activeReviewGeneration) return;
        if (editingMatchesSnapshot(editingRef.current, snapshot)) setEditing(null);
        setReview((current) => (current?.generation === activeReviewGeneration ? null : current));
        setError(null);
        restoreNoteFocus.current = true;
        onSaved(snapshot.path, revision);
      };
      if (!mountedRef.current) {
        finish();
        return;
      }
      requestReviewExit(finish, { survivesClear: true });
    },
    [editingRef, onSaved, requestReviewExit, reviewRef, setError]
  );

  const returnFromReview = useCallback(() => {
    if (reviewPending) return;
    requestReviewExit(() => {
      setReview(null);
      setError(null);
    });
  }, [requestReviewExit, reviewPending, setError]);

  const rebaseConflict = useCallback(() => {
    if (!editing || review?.kind !== "conflict") return;
    const { currentRevision, currentContent } = review.conflict;
    const { snapshot } = review;
    requestReviewExit(() => {
      setDraft(snapshot.path, currentRevision, snapshot.candidateContent);
      setEditing({
        ...editing,
        path: snapshot.path,
        baseRevision: currentRevision,
        baseContent: currentContent,
        draftContent: snapshot.candidateContent
      });
      onRebased(editing.path, currentRevision);
      setReview(null);
      setError(null);
    });
  }, [editing, onRebased, requestReviewExit, review, setError]);

  const applyReview = useCallback(async () => {
    const activeReview = reviewRef.current;
    if (!activeReview || activeReview.kind === "conflict" || mutationPendingRef.current) return;
    const transactionGeneration = ++applyGeneration.current;
    const activeReviewGeneration = activeReview.generation;
    mutationPendingRef.current = true;
    const gone = () =>
      !mountedRef.current ||
      applyGeneration.current !== transactionGeneration ||
      reviewRef.current?.generation !== activeReviewGeneration;
    const perform = async (): Promise<void> => {
      try {
        const result = await applyPageEdit({
          preview: activeReview.preview
        });
        if (applyGeneration.current !== transactionGeneration) return;
        completeLocalSave(result.revision, activeReview.snapshot, activeReviewGeneration);
      } catch (reason) {
        if (gone()) return;
        const conflict = revisionConflict(reason);
        if (conflict) {
          setReview({
            kind: "conflict",
            generation: ++reviewGeneration.current,
            snapshot: activeReview.snapshot,
            conflict
          });
        } else {
          setError(userErrorText(reason));
        }
      }
    };
    await runApply(perform).finally(() => {
      if (applyGeneration.current === transactionGeneration) mutationPendingRef.current = false;
    });
  }, [runApply, completeLocalSave, mutationPendingRef, reviewRef, setError]);

  useEffect(() => {
    if (mutationPendingRef.current || !editing || selectedPath === editing.path) return;
    setEditing(null);
    setReview(null);
    setError(null);
  }, [editing, mutationPendingRef, selectedPath, setError]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !editingRef.current || reviewRef.current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closeEditor();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [closeEditor, editingRef, reviewRef]);

  const editorOwnsKey = (event: KeyboardEvent): boolean => {
    if (mutationPendingRef.current) return false;
    const target = event.target instanceof Element ? event.target : null;
    const focused = document.activeElement;
    const editorTextarea = [target, focused].some(
      (element) =>
        element instanceof HTMLTextAreaElement && element.closest("[data-memory-editor]") != null
    );
    const editButton = [target, focused].some(
      (element) =>
        element instanceof HTMLElement &&
        element.closest('button[aria-label="Edit memory note"]') != null
    );
    return editorTextarea || editButton || ![target, focused].some(isInteractiveShortcutTarget);
  };
  useShortcut("editMemoryPage", (event) => {
    if (!editorOwnsKey(event)) return false;
    if (!editing && (!visibleDetail?.editable || visibleDetail.editableContent == null))
      return false;
    event.preventDefault();
    if (editing) closeEditor();
    else beginEditing();
    return true;
  });
  useShortcut("previewMemoryEdit", (event) => {
    if (!editorOwnsKey(event) || !editing || review) return false;
    event.preventDefault();
    requestEditPreview();
    return true;
  });

  useEffect(() => {
    if (!restoreNoteFocus.current || editing || review || !visibleDetail) return;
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
        !restoreNoteFocus.current
      )
        return;
      article.focus({ preventScroll: true });
      if (document.activeElement === article) restoreNoteFocus.current = false;
    };
    queueMicrotask(tryFocus);
    const retry = window.setTimeout(tryFocus, 260);
    return () => window.clearTimeout(retry);
  }, [editing, layoutRef, review, visibleDetail]);

  const reviewPresentation = useMemo<ReviewPresentation | null>(() => {
    if (!review) return null;
    return {
      path: review.snapshot.path,
      baseContent: review.snapshot.baseContent,
      draftContent: review.snapshot.candidateContent
    };
  }, [review]);

  return {
    editing,
    review,
    reviewClosing,
    editPending,
    reviewPending,
    error,
    reviewPresentation,
    beginEditing,
    closeEditor,
    changeDraft,
    saveFrontmatter,
    finishReviewExit,
    returnFromReview,
    rebaseConflict,
    applyReview
  };
}
