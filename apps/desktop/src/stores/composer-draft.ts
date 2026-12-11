import { UI_ROLE } from "@/stores/message-types";
import type { ChatReplyContext } from "@arden-hq/protocol/chat";
import { isRecord } from "@arden-hq/std/json";
import type { StoreApi } from "zustand";
import { readStored, removeStored, writeStored } from "@/lib/data/storage";
import { after, type Cancel } from "@/lib/dom/schedule";
import type { Actions, State } from "@/stores/types";
import type { UiMessageImage } from "@/stores/message-types";

export interface AttachedFile {
  readonly path: string;
  readonly name: string;
  readonly entry: AttachedFileEntry;
}

type AttachedFileEntry = "file" | "directory";

export type ReplyQuotes = ReadonlyArray<ChatReplyContext>;

type ComposerDraftMode = "message" | "queue-edit";
export type DraftSettlement = (restore: boolean) => boolean;

export interface ComposerDraft {
  readonly mode: ComposerDraftMode;
  readonly text: string;
  readonly images: UiMessageImage[];
  readonly files: ReadonlyArray<AttachedFile>;
  readonly replyTo: ReplyQuotes | null;
  readonly answerText: string | null;
  readonly editedAt: number;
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

const NEW_CHAT_DRAFT_KEY = "new-chat";

export const EMPTY_COMPOSER_DRAFT: ComposerDraft = Object.freeze({
  mode: "message",
  text: "",
  images: [] as UiMessageImage[],
  files: [],
  replyTo: null,
  answerText: null,
  editedAt: 0
});

export function composerDraftKey(sessionId: string | null): string {
  return sessionId ?? NEW_CHAT_DRAFT_KEY;
}

function draftAt(composers: State["composers"], key: string): ComposerDraft {
  return composers.get(key) ?? EMPTY_COMPOSER_DRAFT;
}

export function draftFor(state: Pick<State, "composers">, key: string): ComposerDraft {
  return draftAt(state.composers, key);
}

export function selectComposerDraft(
  state: Pick<State, "currentSessionId" | "composers">
): ComposerDraft {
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

export function selectAnswerSentFrom(
  state: Pick<State, "currentSessionId" | "composers">,
  attached: boolean
): "answer" | undefined {
  return answerSentFrom(selectComposerDraft(state), attached);
}

export function selectReplyTo(
  state: Pick<State, "currentSessionId" | "composers">
): ReplyQuotes | null {
  return selectComposerDraft(state).replyTo;
}

const STORAGE_KEY = "arden.desktop.composerDrafts.v1";

const DRAFT_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
const DRAFTS_KEPT = 100;
const PERSIST_DELAY_MS = 350;

function retained(
  drafts: ReadonlyArray<readonly [string, ComposerDraft]>,
  now: number
): Array<readonly [string, ComposerDraft]> {
  return drafts
    .filter(([, draft]) => now - draft.editedAt <= DRAFT_LIFETIME_MS)
    .toSorted(([, a], [, b]) => b.editedAt - a.editedAt)
    .slice(0, DRAFTS_KEPT);
}

type Images = "kept" | "dropped";

function storedDrafts(
  composers: State["composers"],
  images: Images
): Record<string, ComposerDraft> {
  const drafts: Record<string, ComposerDraft> = {};
  for (const [key, draft] of retained([...composers], Date.now())) {
    const kept = images === "kept" ? draft : { ...draft, images: [] };
    if (
      kept.mode === "queue-edit" ||
      kept.text.length > 0 ||
      kept.images.length > 0 ||
      kept.files.length > 0 ||
      kept.replyTo !== null
    )
      drafts[key] = kept;
  }
  return drafts;
}

function persistComposerDrafts(composers: State["composers"]): boolean {
  const save = (drafts: Record<string, ComposerDraft>) =>
    Object.keys(drafts).length === 0 ? removeStored(STORAGE_KEY) : writeStored(STORAGE_KEY, drafts);
  return save(storedDrafts(composers, "kept")) || save(storedDrafts(composers, "dropped"));
}

function createDraftPersistence(): {
  readonly soon: (composers: State["composers"]) => void;
} {
  let queued: State["composers"] | undefined;
  let timer: Cancel | undefined;
  const flush = () => {
    timer?.();
    timer = undefined;
    const composers = queued;
    queued = undefined;
    if (composers !== undefined) persistComposerDrafts(composers);
  };
  if (typeof window !== "undefined" && typeof document !== "undefined") {
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flush();
    });
  }
  return {
    soon: (composers) => {
      queued = composers;
      timer ??= after(PERSIST_DELAY_MS, flush);
    }
  };
}

export function loadComposerDrafts(): Map<string, ComposerDraft> {
  return readStored(STORAGE_KEY, decodeComposerDrafts) ?? new Map();
}

function decodeComposerDrafts(value: unknown): Map<string, ComposerDraft> | undefined {
  if (!isRecord(value)) return undefined;
  const now = Date.now();
  const drafts = Object.entries(value).flatMap(([key, stored]) => {
    const draft = decodeComposerDraft(stored, now);
    return draft ? [[key, draft] as const] : [];
  });
  return new Map(retained(drafts, now));
}

function decodeReplyTo(value: unknown): ReplyQuotes | null {
  const quotes = (Array.isArray(value) ? value : [value]).flatMap((quote) => {
    const decoded = decodeReplyQuote(quote);
    return decoded === null ? [] : [decoded];
  });
  return quotes.length === 0 ? null : quotes;
}

function decodeReplyQuote(value: unknown): ChatReplyContext | null {
  if (!isRecord(value)) return null;
  const { messageId, role, content } = value;
  if (typeof messageId !== "string" || typeof content !== "string") return null;
  if (role !== UI_ROLE.user && role !== UI_ROLE.assistant) return null;
  return { messageId, role, content };
}

function decodeComposerDraft(value: unknown, now: number): ComposerDraft | undefined {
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
  const images = (Array.isArray(value["images"]) ? value["images"] : []).flatMap(
    (image): UiMessageImage[] => {
      if (!isRecord(image)) return [];
      const { mediaType, data } = image;
      return (mediaType === "image/png" || mediaType === "image/jpeg") && typeof data === "string"
        ? [{ mediaType, data }]
        : [];
    }
  );
  const answerText = value["answerText"];
  return {
    mode: value["mode"] === "queue-edit" ? "queue-edit" : "message",
    text,
    images,
    files,
    replyTo,
    answerText: typeof answerText === "string" ? answerText : null,
    editedAt: typeof value["editedAt"] === "number" ? value["editedAt"] : now
  };
}

function reduceComposerDraft(
  composers: State["composers"],
  key: string,
  patch: Partial<ComposerDraft>
): Pick<State, "composers"> {
  const merged = { ...draftAt(composers, key), ...patch, editedAt: Date.now() };
  const emptied = merged.text.length === 0;
  const edited = merged.answerText !== null && merged.text.trim() !== merged.answerText.trim();
  const next = {
    ...merged,
    ...(emptied || edited ? { answerText: null } : {})
  };
  const nextComposers = new Map(composers);
  if (
    next.mode === "message" &&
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
  | "setEditingDraft"
  | "consumeComposerDraft"
  | "appendDraftImages"
  | "appendDraftFiles"
  | "removePendingFile"
  | "setDraft"
  | "setReplyTo"
  | "addPendingImages"
  | "removePendingImage"
>;

export function createComposerDraftActions(
  set: StoreApi<State & Actions>["setState"]
): ComposerDraftActions {
  const pending = new Map<string, symbol>();
  const persist = createDraftPersistence();
  const write = (
    keyOf: (state: State) => string,
    patch: (draft: ComposerDraft) => Partial<ComposerDraft>,
    extra?:
      | { readonly kind: "claim"; readonly claim: symbol }
      | { readonly kind: "edit"; readonly editingId: string | null }
  ) =>
    set((state) => {
      const key = keyOf(state);
      const next = reduceComposerDraft(state.composers, key, patch(draftAt(state.composers, key)));
      if (extra?.kind === "claim") pending.set(key, extra.claim);
      else pending.delete(key);
      persist.soon(next.composers);
      return extra?.kind === "edit" ? { ...next, editingId: extra.editingId } : next;
    });
  const patchStage = (patch: (draft: ComposerDraft) => Partial<ComposerDraft>) =>
    write((state) => composerDraftKey(state.currentSessionId), patch);
  return {
    patchComposerDraft: (key, patch) =>
      write(
        () => key,
        () => patch
      ),
    setEditingDraft: (editingId, key, patch) =>
      write(
        () => key,
        () => patch,
        { kind: "edit", editingId }
      ),
    consumeComposerDraft: (key, clear) => {
      const claim = Symbol();
      let submitted = EMPTY_COMPOSER_DRAFT;
      write(
        () => key,
        (draft) => {
          submitted = draft;
          return clear;
        },
        { kind: "claim", claim }
      );
      return (restore) => {
        if (pending.get(key) !== claim) return false;
        pending.delete(key);
        if (restore)
          write(
            () => key,
            () => submitted
          );
        return restore;
      };
    },
    appendDraftImages: (key, images) =>
      write(
        () => key,
        (draft) => ({ images: [...draft.images, ...images] })
      ),
    appendDraftFiles: (key, files) =>
      write(
        () => key,
        (draft) => ({ files: withAddedFiles(draft.files, files) })
      ),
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
      }))
  };
}
