import { WIKI_CONFLICT_CURRENT } from "@arden-hq/protocol/wiki";
import { useCallback, useRef, useState, type RefObject } from "react";
import { invalidateMemoryPages } from "@/api/memoryArtifacts";
import { applyPageEdit, previewPageEdit } from "@/api/memoryPageEdits";
import {
  previewWikiRename,
  renameWikiPage,
  wikiRevisionConflict,
  type WikiRenamePlan,
  type WikiRenamePreview
} from "@/api/wiki";
import type { MemoryConflict } from "@/features/memory/components/MemoryEditReview";
import {
  clearDraft,
  clearDraftIfMatches,
  getDraft,
  setDraft,
  type MemoryArtifactDetail,
  type PageEditPreview
} from "@/features/memory/lib/memoryModel";
import { useMutationState } from "@/hooks/useMutationState";
import { after } from "@/lib/dom/schedule";
import { userErrorText } from "@/lib/format/userErrorText";
import {
  serializeFrontmatter,
  splitFrontmatter,
  type Frontmatter
} from "@/lib/markdown/frontmatter";
import { useExitDeadline } from "@/lib/motion/presence";
import { MOTION } from "@/lib/motion/tokens";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useEventListener } from "@/lib/react/useEventListener";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { useLatest } from "@/lib/react/useLatest";
import { useMirror } from "@/lib/react/useMirror";
import { useMounted } from "@/lib/react/useMounted";
import { useOnMount } from "@/lib/react/useOnMount";
import { useShortcut } from "@/lib/shell/shortcutLayer";

interface EditingSession {
  path: string;
  title: string;
  baseRevision: string;
  baseContent: string;
  draftContent: string;
}

interface EditSnapshot {
  requestGeneration: number;
  path: string;
  baseRevision: string;
  baseContent: string;
  candidateContent: string;
}

type ReviewState =
  | { kind: "preview"; generation: number; snapshot: EditSnapshot; preview: PageEditPreview }
  | { kind: "conflict"; generation: number; snapshot: EditSnapshot; conflict: MemoryConflict };

const INTERACTIVE_SELECTOR =
  "a[href],button,input,textarea,select,summary,[contenteditable]:not([contenteditable='false']),[role],[tabindex]:not([tabindex='-1'])";

const matchesSnap = (e: EditingSession | null, s: EditSnapshot) =>
  e?.path === s.path &&
  e.baseRevision === s.baseRevision &&
  e.baseContent === s.baseContent &&
  e.draftContent === s.candidateContent;

const snapshotOf = (e: EditingSession, requestGeneration: number): EditSnapshot => ({
  requestGeneration,
  path: e.path,
  baseRevision: e.baseRevision,
  baseContent: e.baseContent,
  candidateContent: e.draftContent
});

function editConflict(reason: unknown): MemoryConflict | null {
  const c = wikiRevisionConflict(reason);
  return c?.current.kind === WIKI_CONFLICT_CURRENT.page
    ? { currentRevision: c.current.version, currentContent: c.current.content }
    : null;
}

export function useMemoryEditing({
  detail,
  visibleDetail,
  selectedPath,
  layoutRef,
  mutationPendingRef,
  onSaved,
  onRebased
}: {
  detail: MemoryArtifactDetail | null;
  visibleDetail: MemoryArtifactDetail | null;
  selectedPath: string | null;
  layoutRef: RefObject<HTMLDivElement | null>;
  mutationPendingRef: RefObject<boolean>;
  onSaved: (path: string, revision: string) => void;
  onRebased: (path: string, revision: string) => void;
}): {
  editing: EditingSession | null;
  review: ReviewState | null;
  reviewClosing: boolean;
  editPending: boolean;
  reviewPending: boolean;
  error: string | null;
  reviewPresentation: { path: string; baseContent: string; draftContent: string } | null;
  beginEditing: () => void;
  closeEditor: () => void;
  changeDraft: (draftContent: string) => void;
  saveFrontmatter: (next: Frontmatter) => void;
  finishReviewExit: () => void;
  returnFromReview: () => void;
  rebaseConflict: () => void;
  applyReview: () => Promise<void>;
} {
  const [editing, setEditing] = useState<EditingSession | null>(null);
  const [review, setReview] = useState<ReviewState | null>(null);
  const [reviewClosing, setReviewClosing] = useState(false);
  const { busy: reviewPending, error, fail: setError, run: runApply } = useMutationState();
  const { busy: editPending, run: runPreview } = useMutationState();

  const editingRef = useLatest(editing);
  const reviewRef = useLatest(review);
  const requestGen = useRef(0);
  const reviewGen = useRef(0);
  const applyGen = useRef(0);
  const previewCtrl = useRef<AbortController | null>(null);
  const exitAction = useRef<{ run: () => void; generation: number; survivesClear: boolean } | null>(
    null
  );
  const restoreNoteFocus = useRef(false);
  const mountedRef = useMounted();

  useOnMount(() => () => {
    requestGen.current += 1;
    applyGen.current += 1;
    previewCtrl.current?.abort();
  });

  const handleEditError = (reason: unknown, snapshot: EditSnapshot) => {
    const conflict = editConflict(reason);
    if (conflict)
      setReview({ kind: "conflict", generation: ++reviewGen.current, snapshot, conflict });
    else setError(userErrorText(reason));
  };

  const closeEditor = () => {
    requestGen.current += 1;
    previewCtrl.current?.abort();
    setEditing(null);
  };

  const beginEditing = () => {
    if (
      !visibleDetail ||
      visibleDetail.path !== selectedPath ||
      !visibleDetail.editable ||
      visibleDetail.editableContent == null
    )
      return;
    const baseContent = visibleDetail.editableContent;
    requestGen.current += 1;
    setEditing({
      path: visibleDetail.path,
      title: visibleDetail.title,
      baseRevision: visibleDetail.revision,
      baseContent,
      draftContent: getDraft(visibleDetail.path, visibleDetail.revision) ?? baseContent
    });
    setReview(null);
    setError(null);
  };

  const changeDraft = (draftContent: string) => {
    const cur = editingRef.current;
    if (!cur) return;
    requestGen.current += 1;
    previewCtrl.current?.abort();
    if (draftContent === cur.baseContent) clearDraft(cur.path, cur.baseRevision);
    else setDraft(cur.path, cur.baseRevision, draftContent);
    setEditing({ ...cur, draftContent });
  };

  useAfterLayout(() => {
    if (
      !editing ||
      !detail ||
      detail.path !== editing.path ||
      detail.revision === editing.baseRevision ||
      reviewPending
    )
      return;
    const currentContent = detail.editableContent ?? detail.content;
    if (editing.draftContent === editing.baseContent) {
      clearDraft(editing.path, editing.baseRevision);
      setEditing({
        path: detail.path,
        title: detail.title,
        baseRevision: detail.revision,
        baseContent: currentContent,
        draftContent: currentContent
      });
      return;
    }
    setReview((cur) =>
      cur?.kind === "conflict" && cur.conflict.currentRevision === detail.revision
        ? cur
        : {
            kind: "conflict",
            generation: ++reviewGen.current,
            snapshot: snapshotOf(editing, requestGen.current),
            conflict: { currentRevision: detail.revision, currentContent }
          }
    );
  }, [detail, editing, reviewPending]);

  const previewSnapshot = async (snapshot: EditSnapshot, requireCurrentDraft: boolean) => {
    previewCtrl.current?.abort();
    const ctrl = new AbortController();
    previewCtrl.current = ctrl;
    setError(null);
    const superseded = () =>
      ctrl.signal.aborted ||
      requestGen.current !== snapshot.requestGeneration ||
      (requireCurrentDraft && !matchesSnap(editingRef.current, snapshot));
    await runPreview(async () => {
      try {
        const preview = await previewPageEdit(
          {
            path: snapshot.path,
            baseRevision: snapshot.baseRevision,
            content: snapshot.candidateContent,
            actor: "user:desktop"
          },
          { signal: ctrl.signal }
        );
        if (!superseded())
          setReview({ kind: "preview", generation: ++reviewGen.current, snapshot, preview });
      } catch (reason: unknown) {
        if (mountedRef.current && !superseded()) handleEditError(reason, snapshot);
      }
    });
  };

  const saveFrontmatter = (next: Frontmatter) => {
    if (
      !visibleDetail ||
      visibleDetail.path !== selectedPath ||
      visibleDetail.editableContent == null ||
      mutationPendingRef.current
    )
      return;
    const candidateContent =
      serializeFrontmatter(next) + splitFrontmatter(visibleDetail.editableContent).body;
    if (candidateContent === visibleDetail.editableContent) return;
    void previewSnapshot(
      {
        requestGeneration: ++requestGen.current,
        path: visibleDetail.path,
        baseRevision: visibleDetail.revision,
        baseContent: visibleDetail.editableContent,
        candidateContent
      },
      false
    );
  };

  const requestReviewExit = (run: () => void, survivesClear = false) => {
    const cur = reviewRef.current;
    if (!cur || exitAction.current) return;
    exitAction.current = { run, generation: cur.generation, survivesClear };
    setReviewClosing(true);
  };

  const runReviewExit = useCallback(() => {
    const action = exitAction.current;
    exitAction.current = null;
    setReviewClosing(false);
    if (action && (action.survivesClear || reviewRef.current?.generation === action.generation))
      action.run();
  }, [reviewRef]);

  const finishReviewExit = useExitDeadline(
    reviewClosing,
    reviewClosing,
    MOTION.base,
    runReviewExit
  ).onExitComplete;
  useMirror(
    review === null && reviewClosing,
    (exited) => {
      if (exited) finishReviewExit();
    },
    { restartOn: [finishReviewExit] }
  );

  const returnFromReview = () => {
    if (!reviewPending)
      requestReviewExit(() => {
        setReview(null);
        setError(null);
      });
  };

  const rebaseConflict = () => {
    if (!editing || review?.kind !== "conflict") return;
    const {
      conflict: { currentRevision, currentContent },
      snapshot
    } = review;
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
  };

  const applyReview = async () => {
    const active = reviewRef.current;
    if (!active || active.kind === "conflict" || mutationPendingRef.current) return;
    const txGen = ++applyGen.current;
    const revGen = active.generation;
    mutationPendingRef.current = true;
    await runApply(async () => {
      try {
        const result = await applyPageEdit({ preview: active.preview });
        if (applyGen.current !== txGen) return;
        const finish = () => {
          clearDraftIfMatches(
            active.snapshot.path,
            active.snapshot.baseRevision,
            active.snapshot.candidateContent
          );
          if (!mountedRef.current || reviewRef.current?.generation !== revGen) return;
          if (matchesSnap(editingRef.current, active.snapshot)) setEditing(null);
          setReview((cur) => (cur?.generation === revGen ? null : cur));
          setError(null);
          restoreNoteFocus.current = true;
          onSaved(active.snapshot.path, result.revision);
        };
        if (mountedRef.current) requestReviewExit(finish, true);
        else finish();
      } catch (reason: unknown) {
        if (
          mountedRef.current &&
          applyGen.current === txGen &&
          reviewRef.current?.generation === revGen
        )
          handleEditError(reason, active.snapshot);
      }
    }).finally(() => {
      if (applyGen.current === txGen) mutationPendingRef.current = false;
    });
  };

  useAfterLayout(() => {
    if (mutationPendingRef.current || !editing || selectedPath === editing.path) return;
    setEditing(null);
    setReview(null);
    setError(null);
  }, [editing, mutationPendingRef, selectedPath, setError]);

  useEventListener(
    window,
    "keydown",
    (event) => {
      if (event.key !== "Escape" || !editingRef.current || reviewRef.current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closeEditor();
    },
    { capture: true }
  );

  const editorOwnsKey = (event: KeyboardEvent): boolean => {
    if (mutationPendingRef.current) return false;
    const els = [event.target instanceof Element ? event.target : null, document.activeElement];
    return (
      els.some(
        (el) =>
          (el instanceof HTMLTextAreaElement && el.closest("[data-memory-editor]") != null) ||
          (el instanceof HTMLElement && el.closest('button[aria-label="Edit memory note"]') != null)
      ) || !els.some((el) => el instanceof HTMLElement && el.closest(INTERACTIVE_SELECTOR) != null)
    );
  };

  useShortcut("editMemoryPage", (event) => {
    if (!editorOwnsKey(event)) return false;
    if (!editing && (!visibleDetail?.editable || visibleDetail.editableContent == null))
      return false;
    event.preventDefault();
    (editing ? closeEditor : beginEditing)();
    return true;
  });

  useShortcut("previewMemoryEdit", (event) => {
    if (!editorOwnsKey(event) || !editing || review) return false;
    event.preventDefault();
    const cur = editingRef.current;
    if (cur && cur.draftContent !== cur.baseContent && !editPending)
      void previewSnapshot(snapshotOf(cur, ++requestGen.current), true);
    return true;
  });

  useFocusWhen(
    !editing && !review && visibleDetail !== null,
    () => {
      if (!restoreNoteFocus.current || !visibleDetail) return;
      const tryFocus = () => {
        const article = Array.from(
          layoutRef.current?.querySelectorAll<HTMLElement>("[data-memory-note-path]") ?? []
        )
          .filter((el) => el.dataset.memoryNotePath === visibleDetail.path)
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
      return after(260, tryFocus);
    },
    { restartOn: [layoutRef, visibleDetail] }
  );

  return {
    editing,
    review,
    reviewClosing,
    editPending,
    reviewPending,
    error,
    reviewPresentation: review
      ? {
          path: review.snapshot.path,
          baseContent: review.snapshot.baseContent,
          draftContent: review.snapshot.candidateContent
        }
      : null,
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

export interface WikiRenameAsk {
  pageId: string;
  oldPath: string;
  newPath: string;
  newTitle: string;
}

export type WikiRenameStep =
  | { kind: "edit"; ask: WikiRenameAsk }
  | { kind: "review"; ask: WikiRenameAsk; preview: WikiRenamePreview; changed: boolean };

const describeRenameError = (reason: unknown): string =>
  wikiRevisionConflict(reason)
    ? "Memory changed while Arden checked the rename. Try again."
    : userErrorText(reason);

export function useWikiRename(onRenamed: (plan: WikiRenamePlan) => void): {
  step: WikiRenameStep | null;
  pending: boolean;
  error: string | null;
  open: (page: { pageId: string; path: string; title: string }) => void;
  close: () => void;
  edit: () => void;
  preview: (ask: WikiRenameAsk) => Promise<void>;
  confirm: (review: Extract<WikiRenameStep, { kind: "review" }>) => Promise<void>;
} {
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
    setStep((cur) => cur && { kind: "edit", ask: cur.ask });
  }, [pending, reset]);

  const preview = useCallback(
    async (ask: WikiRenameAsk) => {
      if (pending) return;
      await run(async () => {
        const res = await previewWikiRename({
          pageId: ask.pageId,
          newPath: ask.newPath,
          newTitle: ask.newTitle
        });
        setStep({ kind: "review", ask, preview: res, changed: false });
      }, describeRenameError);
    },
    [pending, run]
  );

  const confirm = useCallback(
    async (review: Extract<WikiRenameStep, { kind: "review" }>) => {
      if (pending) return;
      await run(async () => {
        try {
          const plan = await renameWikiPage(review.preview.request);
          invalidateMemoryPages();
          setStep(null);
          onRenamed(plan);
        } catch (reason: unknown) {
          if (!wikiRevisionConflict(reason)) throw reason;
          setStep({ ...review, changed: true });
        }
      }, describeRenameError);
    },
    [onRenamed, pending, run]
  );

  return { step, pending, error, open, close, edit, preview, confirm };
}
