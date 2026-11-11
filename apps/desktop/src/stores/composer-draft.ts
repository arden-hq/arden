import type { ChatReplyContext } from "@arden-hq/protocol/chat";
import { isRecord } from "@arden-hq/std/json";
import type { StoreApi } from "zustand";
import { readStored, removeStored, writeStored } from "@/lib/data/storage";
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

const STORAGE_KEY = "arden.desktop.composerDrafts.v1";

type StoredDraft = Omit<ComposerDraft, "images">;

/** Drafts survive a restart (owner decision, 2026-11-11). Images stay in memory
 *  only: they are inline base64 and would fill the storage quota. */
function storedDraft(draft: ComposerDraft): StoredDraft | undefined {
  if (draft.text.length === 0 && draft.files.length === 0 && draft.replyTo === null)
    return undefined;
  return {
    text: draft.text,
    files: draft.files,
    replyTo: draft.replyTo,
    recipe: draft.recipe,
    answerText: draft.answerText
  };
}

function persistComposerDrafts(
  composers: State["composers"],
  options: { readonly storage?: Pick<Storage, "removeItem" | "setItem"> } = {}
): boolean {
  const drafts: Record<string, StoredDraft> = {};
  for (const [key, draft] of composers) {
    const kept = storedDraft(draft);
    if (kept) drafts[key] = kept;
  }
  return Object.keys(drafts).length === 0
    ? removeStored(STORAGE_KEY, options.storage)
    : writeStored(STORAGE_KEY, drafts, options.storage);
}

export function loadComposerDrafts(
  options: { readonly storage?: Pick<Storage, "getItem"> } = {}
): Map<string, ComposerDraft> {
  return readStored(STORAGE_KEY, decodeComposerDrafts, options.storage) ?? new Map();
}

function decodeComposerDrafts(value: unknown): Map<string, ComposerDraft> | undefined {
  if (!isRecord(value)) return undefined;
  const drafts = new Map<string, ComposerDraft>();
  for (const [key, stored] of Object.entries(value)) {
    const draft = decodeComposerDraft(stored);
    if (draft) drafts.set(key, draft);
  }
  return drafts;
}

function decodeReplyTo(value: unknown): ChatReplyContext | null {
  if (!isRecord(value)) return null;
  const { messageId, role, content } = value;
  if (typeof messageId !== "string" || typeof content !== "string") return null;
  if (role !== "user" && role !== "assistant") return null;
  return { messageId, role, content };
}

function decodeComposerDraft(value: unknown): ComposerDraft | undefined {
  if (!isRecord(value)) return undefined;
  const text = value["text"];
  const stored = value["files"];
  if (typeof text !== "string" || !Array.isArray(stored)) return undefined;
  const files = stored.flatMap((file): AttachedFile[] => {
    if (!isRecord(file)) return [];
    const { path, name, entry } = file;
    return typeof path === "string" &&
      typeof name === "string" &&
      (entry === "file" || entry === "directory")
      ? [{ path, name, entry }]
      : [];
  });
  const replyTo = decodeReplyTo(value["replyTo"]);
  const recipe = value["recipe"];
  const answerText = value["answerText"];
  return {
    text,
    images: [],
    files,
    replyTo,
    recipe: typeof recipe === "string" ? recipe : null,
    answerText: typeof answerText === "string" ? answerText : null
  };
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
  const write = (update: (state: State & Actions) => Pick<State, "composers">) =>
    set((state) => {
      const next = update(state);
      persistComposerDrafts(next.composers);
      return next;
    });
  const patchStage = (patch: (draft: ComposerDraft) => Partial<ComposerDraft>) =>
    write((state) => {
      const key = composerDraftKey(state.currentSessionId);
      return reduceComposerDraft(state.composers, key, patch(draftAt(state.composers, key)));
    });
  return {
    patchComposerDraft: (key, patch) =>
      write((state) => reduceComposerDraft(state.composers, key, patch)),
    appendDraftImages: (key, images) =>
      write((state) =>
        reduceComposerDraft(state.composers, key, {
          images: [...draftAt(state.composers, key).images, ...images]
        })
      ),
    appendDraftFiles: (key, files) =>
      write((state) => {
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
