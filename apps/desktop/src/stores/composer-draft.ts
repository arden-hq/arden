import type { ChatReplyContext } from "@arden-hq/protocol/chat";
import type { StoreApi } from "zustand";
import type { Actions, State, UiMessageImage } from "./types";

export interface AttachedFile {
  readonly path: string;
  readonly name: string;
  readonly entry: "file" | "directory";
}

export interface ComposerDraft {
  readonly text: string;
  readonly images: UiMessageImage[];
  readonly files: ReadonlyArray<AttachedFile>;
  readonly replyTo: ChatReplyContext | null;
  readonly recipe: string | null;
  readonly answerText: string | null;
}

function answerSentFrom(
  draft: Pick<ComposerDraft, "text" | "answerText">,
  attached: boolean
): "answer" | undefined {
  return !attached && draft.answerText !== null && draft.text.trim() === draft.answerText.trim()
    ? "answer"
    : undefined;
}

export function buttonDraftPatch(
  current: string,
  buttonText: string
): Pick<ComposerDraft, "text" | "answerText"> {
  return current.trim().length === 0
    ? { text: buttonText, answerText: buttonText }
    : { text: `${current.replace(/\s+$/, "")}\n\n${buttonText}`, answerText: null };
}

export const NEW_CHAT_DRAFT_KEY = "new-chat";

const EMPTY_DRAFT: ComposerDraft = Object.freeze({
  text: "",
  images: [] as UiMessageImage[],
  files: [],
  replyTo: null,
  recipe: null,
  answerText: null
});

export function composerDraftKey(sessionId: string | null): string {
  return sessionId ?? NEW_CHAT_DRAFT_KEY;
}

function draftAt(composers: State["composers"], key: string): ComposerDraft {
  return composers.get(key) ?? EMPTY_DRAFT;
}

export function draftFor(state: Pick<State, "composers">, key: string): ComposerDraft {
  return draftAt(state.composers, key);
}

function selectComposerDraft(state: Pick<State, "currentSessionId" | "composers">): ComposerDraft {
  return draftAt(state.composers, composerDraftKey(state.currentSessionId));
}

export function selectDraftAt(state: Pick<State, "composers">, key: string): string {
  return draftAt(state.composers, key).text;
}

export function selectDraft(state: Pick<State, "currentSessionId" | "composers">): string {
  return selectComposerDraft(state).text;
}

export function selectPendingImages(
  state: Pick<State, "currentSessionId" | "composers">
): UiMessageImage[] {
  return selectComposerDraft(state).images;
}

export function withAddedFiles(
  current: ReadonlyArray<AttachedFile>,
  files: ReadonlyArray<AttachedFile>
): AttachedFile[] {
  return [...current, ...files.filter((file) => !current.some((held) => held.path === file.path))];
}

const NO_FILES: ReadonlyArray<AttachedFile> = [];

export function selectPendingFiles(
  state: Pick<State, "currentSessionId" | "composers">
): ReadonlyArray<AttachedFile> {
  const files = selectComposerDraft(state).files;
  return files.length === 0 ? NO_FILES : files;
}

export function selectDraftRecipe(
  state: Pick<State, "currentSessionId" | "composers">
): string | null {
  return selectComposerDraft(state).recipe;
}

export function selectAnswerSentFrom(
  state: Pick<State, "currentSessionId" | "composers">,
  attached: boolean
): "answer" | undefined {
  return answerSentFrom(selectComposerDraft(state), attached);
}

export function selectReplyTo(
  state: Pick<State, "currentSessionId" | "composers">
): ChatReplyContext | null {
  return selectComposerDraft(state).replyTo;
}

function reduceComposerDraft(
  composers: State["composers"],
  key: string,
  patch: Partial<ComposerDraft>
): Pick<State, "composers"> {
  const merged = { ...draftAt(composers, key), ...patch };
  const emptied = merged.text.length === 0;
  const edited = merged.answerText !== null && merged.text.trim() !== merged.answerText.trim();
  const next = {
    ...merged,
    ...(emptied ? { recipe: null } : {}),
    ...(emptied || edited ? { answerText: null } : {})
  };
  const nextComposers = new Map(composers);
  if (
    next.text.length === 0 &&
    next.images.length === 0 &&
    next.files.length === 0 &&
    next.replyTo === null
  )
    nextComposers.delete(key);
  else nextComposers.set(key, next);
  return { composers: nextComposers };
}

type ComposerDraftActions = Pick<
  Actions,
  | "patchComposerDraft"
  | "appendDraftImages"
  | "appendDraftFiles"
  | "removePendingFile"
  | "setDraft"
  | "setReplyTo"
  | "addPendingImages"
  | "removePendingImage"
  | "clearPendingImages"
>;

export function createComposerDraftActions(
  set: StoreApi<State & Actions>["setState"]
): ComposerDraftActions {
  const patchStage = (patch: (draft: ComposerDraft) => Partial<ComposerDraft>) =>
    set((state) => {
      const key = composerDraftKey(state.currentSessionId);
      return reduceComposerDraft(state.composers, key, patch(draftAt(state.composers, key)));
    });
  return {
    patchComposerDraft: (key, patch) =>
      set((state) => reduceComposerDraft(state.composers, key, patch)),
    appendDraftImages: (key, images) =>
      set((state) =>
        reduceComposerDraft(state.composers, key, {
          images: [...draftAt(state.composers, key).images, ...images]
        })
      ),
    appendDraftFiles: (key, files) =>
      set((state) => {
        const current = draftAt(state.composers, key).files;
        return reduceComposerDraft(state.composers, key, { files: withAddedFiles(current, files) });
      }),
    removePendingFile: (index) =>
      patchStage((draft) => ({
        files: draft.files.filter((_, itemIndex) => itemIndex !== index)
      })),
    setDraft: (text) => patchStage(() => ({ text })),
    setReplyTo: (replyTo) => patchStage(() => ({ replyTo })),
    addPendingImages: (images) => patchStage((draft) => ({ images: [...draft.images, ...images] })),
    removePendingImage: (index) =>
      patchStage((draft) => ({
        images: draft.images.filter((_, itemIndex) => itemIndex !== index)
      })),
    clearPendingImages: () => patchStage(() => ({ images: [] }))
  };
}
